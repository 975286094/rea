# 小浣熊 多账号反代 · Loon 插件（v4fix）

## 安装
在 Loon → 配置 → 插件 → 右上角 + → 粘贴（**用 v4fix 新链接，绕开 raw CDN 缓存**）：

```
https://raw.githubusercontent.com/975286094/rea/main/raccoon_loon/raccoon_v4fix.loon.plugin
```

**必须**：Loon → 配置 → MITM → 开启并安装/信任证书。插件已自带 `[MitM] hostname = xiaohuanxiong.com`，但证书要用户手动信任。

在插件详情页填 `accounts`（第 1 个=主号，最后 1 个=旧号）：
```
新号:13008815213:A12345678a,旧号:19964083769:eyJhbGciOiJIUzI1NiJ9...
```
格式 `名字:手机号:密码` 或 `名字:手机号:JWT`，多个用英文逗号分隔。API Key 随便填（鉴权靠 MITM + 脚本换 token）。

## 路径（全部兼容，Minis 侧零改动）
| 地址 | 命中账号 | 说明 |
|---|---|---|
| `https://xiaohuanxiong.com/v1/raccoon/chat/completions` | 主号（accounts 第 1 个） | Minis「小浣熊(主)」现用 |
| `https://xiaohuanxiong.com/v1/old/chat/completions` | 旧号（accounts 最后 1 个） | Minis「小浣熊(旧)」现用 |
| `https://xiaohuanxiong.com/v1/a/<账号名>/chat/completions` | 按名字精确选号 | 名字或手机号 |
| `https://xiaohuanxiong.com/v1/chat/completions` | 默认号（第 1 个） | 通用 |
| `https://xiaohuanxiong.com/v1/models` | 默认号 | 模型列表 |
| `https://xiaohuanxiong.com/v1/accounts` | — | 查看已配置账号（打码），纯脚本假响应 |
| `https://xiaohuanxiong.com/v1/checkin` | 默认号 | 手动签到 |
| `https://xiaohuanxiong.com/v1/probe` | 默认号 | 诊断 token |

## 签到
每天 01:05 自动给**所有账号**签到，结果合并成一条通知。

## v4fix 修了什么（2026-12-03 下午）
上午 v4 版两号全 404（官网 Next.js `__next_error__` 页），根因三连：
1. **缺 `[MitM]` 段** → HTTPS 不解密，脚本永不触发，请求直落官网。已补 `hostname = xiaohuanxiong.com`。
2. **URL Guard 对不上**：只认 `/v1/`、`/v1/a/<名>/`，但 Minis 两号 baseURL 是 Surge 时代的 `/v1/raccoon`、`/v1/old`。已放宽 Guard 兼容 `raccoon/`、`old/`，Rewrite 别名规则同步放宽。
3. **账号分流 + endpoint 提取**：`pickAccountFromPath` 现把 `/v1/raccoon`→主号、`/v1/old`→旧号（不串号）；`handleRequest` 修正 `^/v1` 锚定完整 URL 的错误，先去 scheme+host 再剥前缀。

验证：Guard 正则 10 命中/4 不误伤全过、node --check 通过、Loon 运行时冒烟（主/旧/默认/精确选号四种路径改写 URL + Bearer token 全对且不串号）。

## 与原 Surge 版的差异
1. **修了多账号串号 bug**：原版两个反代共用同一个 token 缓存 key，新号登录后旧号会读到新号的 token。现按账号名隔离（NS `raccoon_v4_` + `tok_<账号名>`）。
2. **Loon 不能脚本改 body**：模型别名（glm-5.3 → sn-glm-5-3-flash）改由 `[Rewrite]` 段 `request.body.replace` 处理。
3. **18 秒超时兜底**：上游卡死时自动放行，不会让请求挂起。
4. **去掉 webview 引擎**：Loon 无此概念，也不需要。

## 排障
- 仍 404 官网错误页 = 脚本没拦到 → 查 ①MITM 是否开启+证书信任 ②插件是否启用 ③脚本 URL 是否拉到 v4fix 版 ④Loon VPN 是否开着并接管系统流量。
- 401 = 脚本拦到了但账号/token 有问题 → 打 `/v1/accounts` 看账号列表、`/v1/probe` 看 token。
- Loon 无内置 HTTP API，无法像 Surge 那样读 logbook；只能靠这些假响应端点自诊断。
