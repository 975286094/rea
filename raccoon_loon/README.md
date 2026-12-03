# 小浣熊 多账号反代 · Loon 插件

## 安装
在 Loon → 配置 → 插件 → 右上角 + → 粘贴：

https://raw.githubusercontent.com/975286094/rea/main/raccoon_loon/raccoon.loon.plugin

安装后在插件详情页填 `accounts`：
```
新号:13008815213:A12345678a,旧号:19964083769:eyJhbGciOiJIUzI1NiJ9...
```
格式 `名字:手机号:密码` 或 `名字:手机号:JWT`，多个用英文逗号分隔。

## 用法
| 地址 | 说明 |
|---|---|
| `https://xiaohuanxiong.com/v1/chat/completions` | 默认账号（accounts 第一个） |
| `https://xiaohuanxiong.com/v1/a/旧号/chat/completions` | 指定账号 |
| `https://xiaohuanxiong.com/v1/models` | 模型列表 |
| `https://xiaohuanxiong.com/v1/accounts` | 查看已配置账号（手机号打码） |
| `https://xiaohuanxiong.com/v1/checkin` | 手动签到 |
| `https://xiaohuanxiong.com/v1/probe` | 诊断 token |

API Key 随便填（鉴权靠 Loon 的 MITM + 脚本换 token）。

## 签到
每天 01:05 自动给**所有账号**签到，结果合并成一条通知。

## 与原 Surge 版的差异
1. **修了多账号串号 bug**：原版两个反代共用同一个 token 缓存 key，新号登录后旧号会读到新号的 token。现按账号名隔离。
2. **Loon 不能脚本改 body**：模型别名（glm-5.3 → sn-glm-5-3-flash）改由 `[Rewrite]` 段的 `request.body.replace` 处理。
3. **18 秒超时兜底**：上游卡死时自动放行，不会让请求挂起。
4. **去掉了 webview 引擎**：Loon 无此概念，也不需要。
