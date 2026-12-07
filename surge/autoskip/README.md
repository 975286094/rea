# 微信广告自动跳过器（非越狱 iOS）

按你的三个选择做的成品：**触发器用 Surge 日志 + 截图 OCR 定坐标 + 无障碍走 cdtk-ctrl 硬件触控**。不重写微信、不碰 MMTLS、不越狱。

## 原理（一句话）

广告素材请求（`wximg.wxs.qq.com/.../snscosdownload`）一出现，就说明广告容器弹出来了 → 立即用硬件触控点掉「跳过」按钮。素材请求是普通 HTTPS、Surge 日志看得见；跳过按钮是 UI、硬件触控点得到；两边都不碰 MMTLS。

## 你现在要补的两步（补完就能跑）

### 第 1 步：放截图，我校准坐标

把微信广告页截图放到 `/var/minis/attachments/`，文件名随意（如 `ad.png`），然后告诉我，我执行：

```bash
python3 /var/minis/workspace/wxad/autoskip/wechat_ad_autoskip.py calibrate /var/minis/attachments/ad.png
```

`apple-vision` 会 OCR 出「跳过/关闭」文字的 bbox 中心坐标，自动写进 `config.json`。校准后 `doctor` 会显示「已校准」。

> 想自己来也行：把广告截图发我，我直接给坐标；或者你用任意截图工具量出「跳过」按钮中心的屏幕坐标（pts），手动填进 `config.json` 的 `tap.skip_button.x/y`。

### 第 2 步：放配对文件（无障碍触控的钥匙）

`cdtk-ctrl tap` 需要 CoreDevice 配对文件。放到：

```
/var/minis/workspace/cdtk/pairing.plist
```

权限 `chmod 600`。配对文件就是你电脑和手机配对时生成的那个 `.plist`（SideStore 的也行），拿不到的话按 `coredevice-toolkit` 技能的 `references/PAIRING_GUIDE.md` 生成。

### 第 3 步：开干

```bash
cd /var/minis/workspace/wxad/autoskip

# 自检
python3 wechat_ad_autoskip.py doctor

# 先干跑（只打印将点的坐标，不真点）——确认坐标对
python3 wechat_ad_autoskip.py once

# 确认无误后，把 config.json 里 safety.dry_run 改成 false，正式启动
python3 wechat_ad_autoskip.py run
```

`run` 启动后：每 0.5s 查一次 Surge 最近请求 → 命中广告素材 → 防抖 2s → 连点 3 次跳过（间隔 0.4s，防第一次没点上）。Ctrl-C 停止。

## 文件结构（模块化，各自独立可跑）

| 文件 | 模块 | 职责 |
|---|---|---|
| `wechat_ad_autoskip.py` | Config | 配置管理，读/写 `config.json` |
| 同上 | Calibrate | 数据处理层，`apple-vision` OCR 定位跳过按钮 |
| 同上 | Trigger | 任务调度/触发层，轮询 Surge 日志识别广告 |
| 同上 | Actuator | 网络通信/执行层，调 `cdtk-ctrl tap` 注入硬件触控 |
| 同上 | Main | `doctor`/`calibrate`/`once`/`run` 四个入口 |
| `config.json` | 配置 | 触发关键字、坐标、触控参数、路径、安全开关 |
| `test_autoskip.py` | 自测 | 13 例，mock 覆盖四条链路 |

## 配置参数速查

| 键 | 默认 | 说明 |
|---|---|---|
| `ad_trigger.surge_keyword` | `wximg.wxs.qq.com/141/20204/snscosdownload` | 广告特征，命中即触发 |
| `ad_trigger.poll_interval_sec` | `0.5` | 轮询间隔 |
| `ad_trigger.debounce_sec` | `2.0` | 同一广告防重复触发窗口 |
| `tap.skip_button.x/y` | `-1/-1` | 跳过按钮坐标（未校准） |
| `tap.tap_delay_after_trigger_sec` | `0.8` | 触发后等多久点（等按钮出现） |
| `tap.max_taps_per_ad` | `3` | 每次广告最多点几次 |
| `tap.service_id` | `257` | 物理触摸屏 HID ServiceID |
| `safety.dry_run` | `true` | `true` 只打印不点；校准完改 `false` |

## 验证

- 自测 **13/13** 全过（配置 / OCR bbox 解析 / 触发去重 / 触控调用 / 未校准拒绝）。
- `doctor` 实测：Surge 控制器可达（你已开），坐标未校准、配对文件缺失——这两项补齐后即显示可运行。
- 未做真实广告页点击（需要你提供截图 + 配对文件，且要真有广告弹出来才能验证）。

## 边界与兜底

- **覆盖的是有素材请求的广告**：开屏/小程序里走 `wximg.wxs.qq.com` 素材桶的广告能触发。纯 MMTLS、完全没有素材请求的广告，日志里看不到，触发不了——这类只能靠前面那套 Loon/Surge 净化脚本做留白。
- **坐标是硬编码的**：不同小程序、不同机型的「跳过」按钮位置不一样。一个坐标只对一个布局准。要通杀得接截图识别（当前缺截图通道，循环截图不可行），或者你给每个常用小程序各配一份坐标、按触发 URL 选。
- **dry_run 默认开**：没校准、没配对、没确认坐标前不会真点，避免乱触。

下一步：把广告截图丢进 `/var/minis/attachments/`，我立刻跑 `calibrate` 把坐标填好。
