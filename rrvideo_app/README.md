# 人人视频 / 抢先剧场 App 会员解锁工具包

## 结论先行（实测确认）

这是**服务端 token 鉴权**，不是纯前端字段判定：

- `/m-station/drama/play` 的 `data.m3u8.url` 由服务端根据请求头 `token: rrtv-xxx` 下发；
- 前端 `vipMedal` / `vipInfo` / `privilege` 字段只控制 UI 显示和前端限制（弹窗、画质按钮）；
- 只改前端字段 = 会员 UI 好看，但拿不到真实 VIP 片源。

所以本工具包分两部分：**① 抓有效 token → ② 注入 token 到播放请求**，另附前端字段伪造模块。

## API 关键参数（实测确认）

签名算法（HMAC-SHA256，密钥 `ES513W0B1CsdUrR13Qk5EgDAKPeeKZY`）：

```
signStr = METHOD.upper() + "\n"
        + "aliId:" + deviceId + "\n"
        + "ct:" + ct + "\n"
        + "cv:" + cv + "\n"
        + "t:" + 毫秒时间戳 + "\n"
        + path + "?" + sortedQuery
x-ca-sign = base64(HMAC-SHA256(signStr, SECRET))
```

必需头：`x-ca-sign`, `t`, `aliId`, `umid`, `deviceId`（四者同值）, `clientType/ct`, `clientVersion/cv`, `uet:9`。
VIP 播放额外需要：`token: rrtv-<40位hex>`（服务端签发，18-23 小时有效）。

| 用途 | 接口 | 关键参数 |
|---|---|---|
| 搜索 | `/m-station/search/drama` | keywords, size=20, order=match, search_after="", isExecuteVipActivity=true |
| 详情/分集 | `/m-station/drama/page` | dramaId, hsdrOpen=0, isAgeLimit=0, pageNum=1, pageSize=200 |
| 播放 | `/m-station/drama/play` | dramaId, episodeSid, quality=HD/SD, hevcOpen=0, tria4k=0，**头 token** |

播放地址二次解密：`AES-128-CBC(key=newSign[4:20], iv="b1da7878016e4e2b")` 解 `data.m3u8.url`。

## 工具用法

### 1. `probe2.py` — 通用签名探测（Python）
```bash
cd /var/minis/shared/rrvideo
python3 probe2.py   # 改 DEVICE/TOKEN 后调用 req()
```

## Token 从哪来？（关键）

**不用手填、也不用找共享 token** —— 全网唯一共享源 `t.me/Jsforbaby/219` 的 token 是 2026-03-28 的，实测已过期（带它请求 `/user/profile` 返回"账号未登录"）。

正确做法：用**你自己 App 账号**的 token，通过抓包规则自动拿：

1. 启用插件里的【抓包】规则（`rrvip_capture.js`，默认注释，取消注释即可）。
2. 打开 App 播放**任意一集**（哪怕免费集也行，只要 App 带了 token 头发请求），看到通知"已抓到播放签名"就成功。
3. 抓包脚本会把 App 现算的完整签名头（`token` + `x-ca-sign` + `t` + `umid` + ...）存进 `rrvip_play_capture`。
4. 【注入】规则原样复用这套签名头——**不用重算 HMAC-SHA256，服务端一定认**（因为签名和 token 来自同一个真实请求）。
5. token 时效 18-23 小时，过期后重复第 2 步重抓。

> 为什么不用手填 token 只改 token 头？因为 `x-ca-sign` 是对 `aliId/ct/cv/t/path?query` 的 HMAC 签名，换 token 就得换 umid 并重算签名，否则服务端校验失败。抓包复用整套头最稳。

### 工具清单
- `rrvip_capture.js` — **抓包器**：抓 App 播放请求的完整签名头（核心）
- `rrvip_token_inject.js` — **注入器**：复用捕获签名头 / 简易覆盖 token
- `rrvip_sniff.js` — 只读嗅探：抓所有会员/播放字段（调试）
- `rrvip_vip.js` — 前端会员字段伪造（UI/画质按钮）
- `probe2.py` / `probe3.py` — 正确签名探测（Python）

### 3. `rrvip_vip.js` — 前端会员字段伪造（Loon 改包）
注入 `vipMedal`/`vipInfo`（新）和 `medalList`/`privilegeList`（老 rr.tv）字段，放开前端限制。
配合 `rrvip_token_inject.js` 使用才能真正看 VIP 片源。

### 4. `rrvip_token_inject.js` — token 请求头注入（Loon request 脚本）
把抓到的有效 token 自动加到 `/m-station/drama/play` 请求的 `token` 头。

## 使用步骤

1. 导入本目录的 Loon 插件，开启 MITM 与证书信任。
2. 先用 `rrvip_sniff.js` 在 App 里播放任意一集，从通知/持久化存储读取你的有效 `token`。
3. 把 token 填进 Loon 插件的 `#!input` 参数（导入时可填）。
4. 打开 VIP 剧集，token 注入脚本会自动带上 token 请求服务端，拿到完整 m3u8。
