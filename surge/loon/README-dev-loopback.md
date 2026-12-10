# 本机开发服务回环（Loon dev-loopback）

备份自 [ios151/Rewrite](https://github.com/ios151/Rewrite) 的 `dev-loopback.lpx`，防止上游删库后无法使用。原插件作者 bb，需 Loon Build 1007+。

## 一键导入

插件（plugin）导入地址：

```
https://raw.githubusercontent.com/975286094/rea/main/surge/loon/dev-loopback.plugin
```

通用链接（拉起 Loon App 导入）：

```
https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/975286094/rea/main/surge/loon/dev-loopback.plugin
```

## 安装步骤

1. 复制上面的导入地址。
2. Loon → 配置 → 插件 → 右上角 `+` → 粘贴地址 → 下载。
3. 打开插件开关（导入 ≠ 启用，必须手动打开开关）。
4. 重启 Loon 使 TUN 路由生效。

## 这个插件做什么

把 App 沙盒内访问 `10.7.0.1:<port>` 的流量折回本机同端口的开发服务，绕过 iOS App 沙盒通常连不到 `localhost` 的限制。CDTK（CoreDevice RSD 工具链）靠它在 iPhone 单机建立本地回环隧道。

有效配置只有三行：

```
[General]
ipv6-vif = off
include-tun = 10.7.0.1/32

[IP Rewrite]
10.7.0.1 = reflect
```

| 项 | 作用 |
|---|---|
| `include-tun = 10.7.0.1/32` | Build 1007+ 新增，与 `bypass-tun` 相反，强制把发往 10.7.0.1 这一个 IP 的流量纳入 TUN。只收带前缀长度的 IPv4 CIDR；与 bypass 冲突时掩码更具体者优先 |
| `10.7.0.1 = reflect` | `[IP Rewrite]` 动作，仅限插件声明（主配置不支持）。命中后交换源/目的 IP 回注本机协议栈，端口与载荷不变；先于规则匹配、策略、HTTP Rewrite、脚本、MitM 短路，不走代理、不转发出网 |
| `ipv6-vif = off` | `include-tun` 只支持 IPv4，关掉 IPv6 虚拟接口避免干扰 |

## 为什么不需要 Surge 的 always-raw-tcp-keywords

Surge 版回环要额外写 `always-raw-tcp-keywords = "Content-Type: application/pairing+tlv8"`，防止苹果配对二进制流被 MitM 嗅探破坏。Loon 的 `reflect` 命中即在常规处理最前面短路，天然不走 MitM/脚本/规则，所以不需要这条，Loon 文档也无此参数。

## 验证

```bash
nc -zv 10.7.0.1 49152   # remoted 守护进程默认端口，open 说明回环打通
```

## 出处

- Loon 官方文档：[General#include-tun](https://nsloon.app/docs/General/#include-tun)、[Plugin#ip-rewrite](https://nsloon.app/docs/Plugin/#ip-rewrite)
- 原插件：https://github.com/ios151/Rewrite/tree/main/dev-loopback
- 图标已本地化到 `dev-loopback.png`，避免上游删图后插件图标丢失。
