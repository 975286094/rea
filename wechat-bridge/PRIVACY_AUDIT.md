# WeChat-bridge 隐私泄漏风险审计

- 审计对象：`Mango123-oss/WeChat-bridge`，克隆于 2026-12-01
- 审计方式：逐行通读全部源码（`daemon.py` / `fastlane.py` / `ilink.py` / `login.py` / `wxcrypto.py` / `wxmedia.py` / `typing_ping.py`）、配置样例、systemd 单元、全部 `docs/` 文档
- 验证：安装依赖 `pycryptodome` + `qrcode[pil]`，全部 `.py` 编译通过，15/15 关键函数自测通过（`selftest.py`，含 AES 往返、四种 key 格式解析、消息抽取、分片、fastlane 路由判定）
- 结论分级：[确认]=代码可证实；[大概率]=机制依赖外部组件、未在本次环境实测

---

## 总览

这是一款把**微信私人消息**经腾讯 iLink Bot 通道落到本地文件队列、再交给 AI 分拣回复的桥接器。隐私面集中在三处：**① 微信消息正文会被发送到第三方大模型 API**；**② 长生命周期的微信 bot token 明文落盘**；**③ 收到的图片/文件/视频解密后以明文存本地且无清理机制**。整体设计是「本地中转」，无对外监听端口，但**消息出本地**这一环是最大的隐私泄漏点。

| # | 风险 | 等级 | 代码位置 |
|---|------|------|----------|
| 1 | 微信消息正文 + 6 轮历史对话外发第三方模型 API | 严重 | `fastlane.py` `_openai_body` |
| 2 | 硬编码身份提示词把用户隐私/场景泄露给模型厂商 | 高 | `fastlane.py` `SYSTEM_PROMPT` |
| 3 | 微信 bot token 明文落盘、长期有效、无加密无轮换 | 高 | `login.py` `save_credentials` |
| 4 | 媒体明文落盘（0600）无过期清理 | 高 | `daemon.py` `save_media` / `wxmedia.py` |
| 5 | 解密失败时把含 aes_key 的完整原始消息落盘取证 | 中 | `daemon.py` `save_media` debug 分支 |
| 6 | 环境变量 `https_proxy` 决定出网路径，存在中间人面 | 中 | `fastlane.py` `_connect` / `ilink.py` |
| 7 | 日志/错误回显可能含 token 片段、消息正文、API 响应 | 中 | 多处 `log.error` / `ApiError` |
| 8 | 白名单「首个发信人自动配对」可被抢注 | 中 | `daemon.py` `allowed` |
| 9 | 硬编码依赖 `/opt/muse/...` 私有凭证库的 VAULT 机制 | 低（可移植性/供应链） | `fastlane.py` `_resolve_api_key` |
| 10 | `base_url` 来自凭证文件、可重定向登录目标 | 低 | `login.py` / `ilink.py` |

---

## 逐条详述

### 1. [确认·严重] 微信消息正文外发第三方大模型 API

- 位置：`fastlane.py` `_openai_body()`、`_call_openai()`、`ask_brain()`、`process_file()`
- 事实：启用快速通道后，每条被判定为「简单」的微信消息，其 `text` 原文会被组装进 OpenAI 兼容格式的 `messages`，连同 `SYSTEM_PROMPT` 和最近 6 轮历史对话（`history[-6:]`，包含用户问过的原话和模型答过的原话），POST 到 `fastlane_config.json` 里配置的任意 `base_url`。

```python
def _openai_body(cfg, history, text):
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    for turn in history[-6:]:
        messages.append({"role": "user", "content": turn["q"]})
        messages.append({"role": "assistant", "content": turn["a"]})
    messages.append({"role": "user", "content": text})
    payload = {"model": cfg["model"], "messages": messages,
               "max_tokens": 1024, "temperature": 0.7}
```

```python
url = cfg["base_url"].rstrip("/") + "/chat/completions"
headers = {"Content-Type": "application/json",
           "Authorization": f"Bearer {_resolve_api_key(cfg.get('api_key', ''))}"}
```

- 泄漏面：
  - 消息正文、聊天上下文**完整离开本机**，进入所选模型厂商（智谱/硅基流动/阿里百炼/火山方舟/DeepSeek 等）的日志与训练/审计链路，取决于各家条款。
  - `base_url` 为任意 URL，无域名白名单、无证书固定；一旦配置被改成恶意地址或遭遇 DNS 劫持，全部聊天内容与 API Key 一起外泄。
  - 历史对话落盘于 `state/fastlane_history.json`（`[-20:]` 条），同样未在文档中被列为敏感数据。
- 注意：文档声称「涉及个人文件/日程/账号的问题会自动转主 Agent」，但**分类靠本地关键词表 + 长度阈值 + 模型自觉输出 ESCALATE**（`TASK_KEYWORDS` / `is_complex_heuristic` / SYSTEM_PROMPT 约束）。这是启发式，**不是保证**：一句「我上次那个账号多少来着」若未命中关键词且模型没输出 ESCALATE，正文照样外发。 [确认：代码逻辑如此；是否真外发取决于模型输出]

### 2. [确认·高] 硬编码身份提示词泄露用户画像给模型厂商

- 位置：`fastlane.py` `SYSTEM_PROMPT`
- 事实：每次请求都携带一段固定系统提示词：

> 你是 Muse，芒果的个人 AI 助手（Muse Spark，Meta 出品），正通过微信和芒果本人聊天。……不要说自己是 Google 的模型；问你是谁就说你是 Muse……

- 泄漏点：把用户昵称（芒果）、AI 助手身份设定（Muse / Muse Spark / Meta 出品）、使用场景（微信私人助理）一并发送给第三方模型。厂商可从请求中稳定识别同一用户与产品。这是对模型厂商的画像泄露，不是代码 bug，但属隐私设计缺陷。
- 附带误导：提示词自称「Meta 出品 / Muse Spark」，与项目实际（个人开源项目、用国内免费模型）不符，属虚假身份设定。

### 3. [确认·高] 微信 bot token 明文落盘、长期有效、无轮换

- 位置：`login.py` `save_credentials()`、`daemon.py` `__init__`
- 事实：扫码登录后，`bot_token` 以 JSON 明文写入 `state/credentials.json`，权限 0600：

```python
payload = {
    "token": data["bot_token"],
    "base_url": data.get("baseurl") or ilink.BASE_URL,
    "account_id": data.get("ilink_bot_id"),
    "user_id": data.get("ilink_user_id"),
    ...
}
CRED_PATH.write_text(json.dumps(payload, indent=2), "utf-8")
os.chmod(CRED_PATH, 0o600)
```

- 泄漏面：
  - 该 token 是**完整控制微信 Bot 收发消息的长期凭证**（登录态约 30 天过期），明文存盘，任何能读该文件的进程/备份/同步工具（如 iCloud、网盘、未加密备份）都能拿到。
  - 无 keychain/系统凭证库集成，无加密，无自动轮换。
  - 0600 仅靠文件权限，root 或同用户进程可读；且 `save_json()`（`daemon.py`）写 `context.json`、`session_expired` 等文件时**未设 0600**，默认跟随 umask（常见 0644）， nearby 状态文件可能 world-readable。

### 4. [确认·高] 媒体明文落盘、无过期清理

- 位置：`daemon.py` `save_media()`、`wxmedia.py` `download_media()`
- 事实：收到的图片/文件/视频从微信 CDN 下载、AES 解密后，**明文**写入 `media/<日期>/` 子目录，临时文件与最终文件均 `chmod 0600`：

```python
tmp = dest_path.with_suffix(dest_path.suffix + ".tmp")
tmp.write_bytes(plain)       # 解密后的明文
os.chmod(tmp, 0o600)
os.replace(tmp, dest_path)
```

- 泄漏面：
  - 全是**用户隐私原件**（聊天图片、语音转写、文件、视频），按日期堆积，代码里**没有任何定时删除或大小上限**（README 也未提清理）。长期运行会无限累积敏感明文。
  - `.gitignore` 排除 `media/`，能防误提交，但挡不住本地磁盘/备份泄漏。
  - 文件名含 `message_id` 与原始文件名（做了 `/\\` 过滤），可能暴露文件性质。

### 5. [确认·中] 解密失败时落盘含 aes_key 的完整原始消息

- 位置：`daemon.py` `save_media()` 的失败分支

```python
if items and not paths:
    dbg = MEDIA / "debug"
    ...
    raw_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2), "utf-8")
    os.chmod(raw_path, 0o600)
```

- 事实：媒体全部解密失败时，把**完整 `raw` 消息对象**落盘。该对象含 `media` 引用（`encrypt_query_param`、`full_url`、`aes_key`）、`context_token` 等。
- 泄漏面：注释称「media keys are message-scoped, not account credentials」属实——不是账号主凭证，但仍是能解开该条媒体的密钥 + CDN 访问参数，集中存于一个可读文件。无清理机制。

### 6. [确认·中] 出网路径由环境变量决定，存在中间人面

- 位置：`fastlane.py` `_connect()`、`ilink.py`（urllib 自动读 `*_proxy`）
- 事实：`_connect()` 读 `https_proxy`/`no_proxy` 决定是否走 CONNECT 隧道；`base_info()` 里没有任何证书校验强化代码，走标准库默认 TLS 校验。
- 泄漏面：
  - 若 `https_proxy` 指向不可信代理（或被篡改），模型 API 请求（含消息正文 + Bearer Key）经过该代理。CONNECT 隧道下 TLS 仍端到端，中间人需伪造证书才能解——标准库默认校验 CA，能挡普通中间人；但装了自定义根证书的环境（企业/抓包工具）则可解。
  - systemd 单元注释示例让用户用 `EnvironmentFile=proxy.env` 注入代理，`proxy.env` 在 `.gitignore` 中，但同样明文存代理凭据。

### 7. [确认·中] 日志与异常回显可能含敏感内容

- 位置：`ilink.py` `_call()`、`daemon.py`、`login.py`、`fastlane.py`
- 事实：
  - `ApiError` 构造时把 HTTP 错误响应体前 300 字节拼进消息：`raise ApiError(f"HTTP {e.code}: {detail}", ...)`，随后 `log.error` 落盘。响应体可能含用户数据。
  - `login.py` `set_status()` 用 `detail=f"二维码接口返回异常：{str(qr)[:200]}"` 落 `state/login_status.json`，可能含二维码内容片段。
  - `fastlane.py` `log(f"brain call failed for {msg_id}: {e!r}; escalating")` 记录模型 API 异常，某些厂商会在错误里回显请求片段。
- 泄漏面：日志（`logs/daemon.log`、`logs/fastlane.log`）被 `.gitignore` 排除但本地明文留存，且 systemd 单元把 stdout/stderr 也追加到同一日志，可能包含上述敏感片段。

### 8. [确认·中] 白名单「首个发信人自动配对」可被抢注

- 位置：`daemon.py` `allowed()`

```python
allowed = self.cfg.get("allowed_users") or []
if not allowed:
    allowed.append(user_id)
    self.cfg["allowed_users"] = allowed
    save_json(CONFIG_PATH, self.cfg)   # 未设 0600
    log.warning("PAIRED with first sender %s (saved to config.json)", user_id)
    return True
```

- 泄漏面：白名单为空时，**第一个给 Bot 发消息的人自动成为永久白名单用户**。若 Bot 的 iLink 账号被他人找到并发消息，对方即获得「消息被处理、AI 会回复」的权限，可套取 AI 回复内容、消耗模型额度。缓解：部署后立刻在 `config.json` 手填白名单，并 `chmod 600`。

### 9. [大概率·低] 硬编码私有凭证库路径（可移植性/供应链）

- 位置：`fastlane.py` `_resolve_api_key()`

```python
if isinstance(raw, str) and raw.startswith("VAULT:"):
    sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
    from dynamic_credential_entry import dynamic_credential_entry
```

- 事实：`VAULT:` 模式依赖 `/opt/muse/skills/...` 这个**特定于作者本机环境**的私有模块。在别处运行会 `ModuleNotFoundError`，导致 fastlane 所有请求失败。
- 泄漏面：本身不是泄漏（反而设计上是避免明文 Key 落盘），但：① 该路径属私有组件，来源与完整性无法审计；② 若 `dynamic_credential_entry` 被替换，可劫持所有模型 API Key。属供应链面。样例配置里的 `VAULT:` 写法对普通用户不可用。

### 10. [确认·低] base_url 可重定向登录/消息目标

- 位置：`login.py` `save_credentials()` 从服务端响应读 `baseurl`；`daemon.py` `__init__` 从凭证文件读 `base_url`
- 事实：`base_url` 可被登录响应中的 `baseurl` 字段覆盖（`scaned_but_redirect` 状态还会按 `redirect_host` 改写）。若上游被攻陷或响应被篡改，后续所有收发、token 使用都会指向攻击者服务器，token 随之送出。
- 说明：这是官方 iLink 协议的重定向机制（应对网关切换），设计有其必要性，但缺少目标域名校验。

---

## 缓解建议（按优先级）

1. **最高优先**：如启用 fastlane，明确知情「所有简单聊天内容会发给第三方模型」；在 `SYSTEM_PROMPT`/关键词基础上，增加本地前置脱敏（手机号/身份证/地址/账号正则替换为占位符再外发）；对敏感话题强制走 `escalated/`。
2. 把 `fastlane_config.json`、`state/credentials.json`、`state/fastlane_history.json` 纳入更高权限管控（0600），`save_json()` 统一加 `os.chmod(path, 0o600)`；考虑用系统 keychain 存 token。
3. 给 `media/` 加定期清理（如保留 N 天）+ 大小上限；debug 取证文件单独隔离并设过期删除。
4. 部署后立即手填 `config.json` 白名单，消除自动配对窗口。
5. `base_url` 增加域名白名单校验（仅允许 `*.weixin.qq.com` 或用户显式确认的域名）。
6. 审查 `https_proxy`/`EnvironmentFile` 来源，避免不可信代理承载含 Key 请求。
7. 普通用户用明文 `api_key` 即可；`VAULT:` 模式仅在作者自有环境可用，移植时需替换或删除。

---

## 附：审计边界说明

- 未审计 `vendor_pkgs/`（运行时第三方包，未随仓库分发）与 `dynamic_credential_entry` 私有模块（不在仓库内）。
- `ilink` 协议与微信服务端行为（如网关是否留存消息）不在本地代码可控范围，未做服务端侧推断。
- 所有「确认」结论均来自本次克隆的源码文本；标注为「大概率」的项涉及未在本环境运行的外部依赖。
