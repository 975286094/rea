# QX HTTP Backend 能力探针

## 用途
导入后可从外部 HTTP (`http://127.0.0.1:9999/qxprobe/`) 读到 QX backend 里可用的 API 能力、运行模式、策略组状态、自定义策略、$prefs 存储——用于把「MCP 读 QX 配置」的黑箱敲开。

## 导入
1. 确认 QX Tunnel 处于运行状态（主界面连接开关打开）
2. 设置 → HTTP Backend → 打开总开关（右上斜杠图标变为启用）
3. 点右上角 `+`，粘贴下面这行（或选 remote 并填 URL）：

```
https://raw.githubusercontent.com/975286094/rea/main/qx_mcp/qxprobe.js, tag=qxprobe, path=^/qxprobe/
```

4. 从浏览器或 curl 访问 `http://127.0.0.1:9999/qxprobe/`，应返回 JSON。

## 返回字段
- `caps`：backend 里可用的 QX API（$configuration/$prefs/$task/$notify...）
- `cfg.get_running_mode` / `cfg.get_policy_state` / `cfg.get_customized_policy`
- `prefs`：$prefs 里的全部键值（可能含脚本存储的配置）
- `req`：本次 HTTP 请求信息
- `errs`：各 API 调用的错误

## 说明
- 脚本带 6 秒超时兜底，某 API 不支持也不会挂死。
- 后续可在此基础上扩展：读具体 script/rewrite 文件内容（若 $configuration 支持相应 action）。
