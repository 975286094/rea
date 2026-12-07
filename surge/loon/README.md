# 微信小程序广告净化 — Loon 版

## 一键导入链接

**插件（plugin）导入地址**（点开即导入）：

```
https://raw.githubusercontent.com/975286094/rea/main/surge/loon/%E5%BE%AE%E4%BF%A1%E5%B0%8F%E7%A8%8B%E5%BA%8F%E5%B9%BF%E5%91%8A%E5%87%80%E5%8C%96.plugin
```

**脚本（response）独立地址**：

```
https://raw.githubusercontent.com/975286094/rea/main/surge/loon/wxad-loon-response.js
```

也可点这个 Loon 通用链接直接拉起 App 导入：

```
https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/975286094/rea/main/surge/loon/%E5%BE%AE%E4%BF%A1%E5%B0%8F%E7%A8%8B%E5%BA%8F%E5%B9%BF%E5%91%8A%E5%87%80%E5%8C%96.plugin
```

## 安装步骤

1. 复制上面的插件导入地址。
2. Loon → 配置 → 插件 → 右上角 `+` → 粘贴地址 → 下载。
3. 打开插件开关（它会自动带上 MITM 主机与脚本）。
4. 确认「HTTPS 解密」主开关已开、CA 证书已信任并装入系统。
5. 重启 Loon，打开任意小程序验证。

## 这个链接包含什么

`微信小程序广告净化.plugin` 是完整的 Loon 插件，一节到位：

| Section | 内容 |
|---|---|
| `[Rewrite]` | `reject_img(200)` 拦广告素材桶；`reject_dict(200)` 拦广告接口 / 曝光上报 / 车来了广告位 |
| `[Script]` | 1 条 `http-response`，挂 `wxad-loon-response.js` 递归净化业务 JSON 里的广告字段 |
| `[MITM]` | 5 个微信/小程序主机 + 3 个广告图床 + 广点通 SDK |

脚本单独托管是为了 raw 地址稳定、可被 Loon 缓存自动更新；插件里 `script-path` 指向该地址。

## 为什么拆成一个脚本而不是 Surge 那样两个

Loon **不注入 `$script` 全局**，无法靠 `$script.type` 在一文件里分发 request/response。所以：

- 素材 / 接口 / 上报 → 全部用 Loon 原生 `[Rewrite]` 动作，不占脚本；
- JSON 净化 → 只用 1 个 `http-response` 脚本。

这比 Surge 版更省资源，行为一致。

## 自定义参数

插件 `[Script]` 行的 `argument=` 可改：

| 键 | 默认 | 说明 |
|---|---|---|
| `mode` | `normal` | `off` 全放行 / `normal` 只清明确广告键 / `aggressive` 额外清 `popup`、`coupon` 等业务弹窗键与 `{isAd:true}` 卡片 |
| `log` | `0` | `1` 输出结果日志到 Loon 控制台 |
| `keys` | 空 | 追加自定义广告键名，逗号分隔，如 `myAd,promoBanner` |

例：连业务弹窗一起清、追加自家接口返回的键：

```
argument=mode=aggressive&log=1&keys=myAd,promoBanner
```

## 保护名单（不会误删）

`address` / `adcode` / `adapter` / `xmark_black`（跳过按钮）/ `feedback_icon` / `image_cover2` / 渐变遮罩 / `servicewechat.com` 代码包 / `api.weixin.qq.com` 业务 / 支付域。这些含 `ad` 字样但属于业务或广告组件 UI，删了会导致广告关不掉或页面异常。

## 验证

- 本地 Node 自测：Loon 版 **14/14**、Surge 版 **31/31** 全过。
- 契约核对：来自真实 Loon 插件仓库（`harmonizr/loon-plugins`、`BlackSpacee/Loon`）的 `.plugin` / `.lpx` 与脚本样例，确认 `reject_img(200)`、`reject_dict(200)`、`http-response ... script-path`、`$done({body})` 等写法。
- 未在这台 iPhone 上实机导入 Loon（当前只装了 Surge）；导入后若需按某个具体小程序的抓包补规则，把日志给我，我直接往 `[Rewrite]` 里加行。

## 边界

微信原生 5 秒封面广告容器走 **MMTLS** 加密，Loon/Surge 的 HTTPS 解密都够不到。代理层能做到：素材留白、广告接口返空 JSON、吞上报、净化业务 JSON 里的广告字段、保留跳过按钮。**倒计时容器本身消不掉**——那是流量主广告位，只有小程序开发者能在后台关。用户侧彻底关的办法：微信 → 我 → 设置 → 青少年模式 → 小程序权限设为「全部不允许」，或换该小程序的支付宝版。
