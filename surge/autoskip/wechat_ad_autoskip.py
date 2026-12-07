#!/usr/bin/env python3
"""
wechat_ad_autoskip.py — 微信开屏/小程序广告自动跳过器（非越狱 iOS）

原理（避开 MMTLS，不碰微信本体）：
  1. 触发器：轮询 Surge 控制器日志，发现广告素材请求
     (wximg.wxs.qq.com/141/20204/snscosdownload) 即认定广告容器出现。
  2. 执行器：cdtk-ctrl tap 注入硬件触控，点「跳过」按钮坐标。
  3. 坐标来源：apple-vision OCR 从你发的广告截图里读出「跳过」按钮 bbox 中心，
     写进 config.json。没有校准坐标时拒绝点击（安全默认）。

依赖（这台机器已具备）：
  - Surge HTTP API（127.0.0.1:6171，X-Key=$SURGEKEY）——触发器
  - CoreDevice 配对文件（config.paths.pairing_file）——执行器
  - cdtk-ctrl（/usr/local/bin/cdtk-ctrl）——硬件触控

模块：
  Config   配置管理，读取并校验 config.json
  Trigger  任务调度/触发层，轮询 Surge 日志匹配广告特征
  Actuator 网络通信/执行层，调用 cdtk-ctrl 注入触控
  Calibrate 数据处理层，调用 apple-vision 从截图 OCR 定位按钮
  Main     主循环，串起上述模块

用法：
  python3 wechat_ad_autoskip.py doctor            # 自检：Surge/配对/坐标/dry_run
  python3 wechat_ad_autoskip.py calibrate <图片>   # 从截图 OCR 出「跳过」坐标并写回配置
  python3 wechat_ad_autoskip.py run                # 启动监听+自动跳过
  python3 wechat_ad_autoskip.py once               # 只跑一次触发检测+点击（调试）
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, 'config.json')


# ---------------------------------------------------------------------------
# 模块一：配置管理层
# ---------------------------------------------------------------------------
class Config:
    def __init__(self, path=CONFIG_PATH):
        self.path = path
        with open(path, encoding='utf-8') as f:
            self.data = json.load(f)

    def save(self):
        with open(self.path, 'w', encoding='utf-8') as f:
            json.dump(self.data, f, ensure_ascii=False, indent=2)

    @property
    def enabled(self):
        return bool(self.data.get('enabled', True))

    @property
    def trigger(self):
        return self.data.get('ad_trigger', {})

    @property
    def tap(self):
        return self.data.get('tap', {})

    @property
    def safety(self):
        return self.data.get('safety', {})

    @property
    def paths(self):
        return self.data.get('paths', {})

    @property
    def skip_xy(self):
        b = self.tap.get('skip_button', {})
        return int(b.get('x', -1)), int(b.get('y', -1))

    def set_skip_xy(self, x, y, note=''):
        self.data.setdefault('tap', {}).setdefault('skip_button', {})
        self.data['tap']['skip_button']['x'] = int(x)
        self.data['tap']['skip_button']['y'] = int(y)
        if note:
            self.data['tap']['skip_button']['note'] = note
        self.save()

    def set_skip_alt(self, x, y):
        """逻辑点备选坐标，HID UInt16 点击偏移时供人工切换。"""
        self.data.setdefault('tap', {})['skip_button_alt_logic'] = {'x': int(x), 'y': int(y)}
        self.save()


# ---------------------------------------------------------------------------
# 模块二：数据处理层 — 用 apple-vision 从截图 OCR 出「跳过」按钮坐标
# ---------------------------------------------------------------------------
class Calibrate:
    # 广告页上「跳过」常见文字，按优先级
    LABELS = ['跳过', '跳过广告', '关闭', 'skip', 'Skip', '关闭广告']

    def __init__(self, cfg):
        self.cfg = cfg

    def ocr(self, image_path):
        """调用 apple-vision ocr，返回带 bbox 的结果字典。"""
        r = subprocess.run(
            ['apple-vision', 'ocr', image_path, '--lang', 'zh-Hans,en', '--level', 'accurate'],
            capture_output=True, text=True, timeout=90)
        out = r.stdout.strip() or r.stderr.strip()
        try:
            return json.loads(out)
        except json.JSONDecodeError:
            # apple-vision 可能包一层 {"data": ...}
            import re
            m = re.search(r'\{[\s\S]*\}', out)
            if m:
                return json.loads(m.group(0))
            raise RuntimeError(f'apple-vision OCR 输出无法解析: {out[:400]}')

    def find_skip(self, ocr_result):
        """在 OCR 结果里找「跳过」类文字，返回 (cx, cy, label, raw)。"""
        # 递归收集所有含 bbox 的节点
        nodes = []

        def walk(o):
            if isinstance(o, dict):
                if ('bbox' in o or 'boundingBox' in o or 'text' in o or 'content' in o):
                    nodes.append(o)
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)

        walk(ocr_result)

        best = None
        for n in nodes:
            text = str(n.get('text') or n.get('content') or n.get('string') or '')
            if not text:
                continue
            hit = next((lab for lab in self.LABELS if lab in text), None)
            if not hit:
                continue
            bbox = n.get('bbox') or n.get('boundingBox')
            if not bbox:
                continue
            cx, cy = self._bbox_center(bbox)
            if cx is None:
                continue
            # 「跳过」优先于「关闭」，越靠前的标签优先级越高
            rank = self.LABELS.index(hit)
            if best is None or rank < best[0] or (rank == best[0] and cx > best[1]):
                best = (rank, cx, cy, hit, text)

        if best is None:
            return None
        _, cx, cy, label, raw = best
        return cx, cy, label, raw

    @staticmethod
    def to_top_left(cx, cy_bottom):
        """apple-vision bbox 是归一化 + 左下原点；HID/屏幕用左上原点。"""
        return cx, 1.0 - cy_bottom

    @staticmethod
    def _bbox_center(bbox):
        """兼容 [x,y,w,h]、{x,y,width,height}、[[x1,y1]...] 等 bbox 形态。"""
        try:
            if isinstance(bbox, dict):
                x = float(bbox.get('x', bbox.get('left', 0)))
                y = float(bbox.get('y', bbox.get('top', 0)))
                w = float(bbox.get('width', bbox.get('w', 0)))
                h = float(bbox.get('height', bbox.get('h', 0)))
            elif isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
                if isinstance(bbox[0], (list, tuple)):
                    xs = [float(p[0]) for p in bbox]
                    ys = [float(p[1]) for p in bbox]
                    return sum(xs) / len(xs), sum(ys) / len(ys)
                x, y, w, h = [float(v) for v in bbox[:4]]
            else:
                return None, None
            return x + w / 2, y + h / 2
        except Exception:
            return None, None

    def run(self, image_path):
        if not os.path.exists(image_path):
            raise FileNotFoundError(image_path)
        ocr = self.ocr(image_path)
        found = self.find_skip(ocr)
        if not found:
            print('[calibrate] 未在截图里识别到「跳过/关闭」文字。OCR 全文：')
            print(json.dumps(ocr, ensure_ascii=False)[:1500])
            return False
        cx, cy_bottom, label, raw = found
        # apple-vision bbox 为归一化左下原点；转左上原点
        cx_n, cy_n = self.to_top_left(cx, cy_bottom)
        # HID 报告坐标是 UInt16 (0..65535)，归一化映射到整屏，与机型/缩放无关
        u16_x, u16_y = round(cx_n * 65535), round(cy_n * 65535)
        # 逻辑点备选（iPhone 17 Pro 逻辑分辨率约 393x852）
        lx, ly = round(cx_n * 393), round(cy_n * 852)
        note = (f'由截图 OCR「{label}」({raw}) 得到；归一化=({cx_n:.5f},{cy_n:.5f}) '
                f'左上原点；HID UInt16=({u16_x},{u16_y})；逻辑点=({lx},{ly})')
        self.cfg.set_skip_xy(u16_x, u16_y, note)
        self.cfg.set_skip_alt(lx, ly)
        print(f'[calibrate] 识别到「{label}」= {raw}')
        print(f'[calibrate] 归一化左上原点=({cx_n:.5f},{cy_n:.5f})')
        print(f'[calibrate] 已写入 HID UInt16 坐标=({u16_x},{u16_y})（默认）')
        print(f'[calibrate] 逻辑点备选=({lx},{ly})（若默认点击偏移，用这个）')
        print(f'[calibrate] 已写入 {self.cfg.path}')
        return True
        """兼容 [x,y,w,h]、{x,y,width,height}、[[x1,y1]...] 等 bbox 形态。"""
        try:
            if isinstance(bbox, dict):
                x = float(bbox.get('x', bbox.get('left', 0)))
                y = float(bbox.get('y', bbox.get('top', 0)))
                w = float(bbox.get('width', bbox.get('w', 0)))
                h = float(bbox.get('height', bbox.get('h', 0)))
            elif isinstance(bbox, (list, tuple)) and len(bbox) >= 4:
                if isinstance(bbox[0], (list, tuple)):
                    xs = [float(p[0]) for p in bbox]
                    ys = [float(p[1]) for p in bbox]
                    return sum(xs) / len(xs), sum(ys) / len(ys)
                x, y, w, h = [float(v) for v in bbox[:4]]
            else:
                return None, None
            return x + w / 2, y + h / 2
        except Exception:
            return None, None

    # run() 定义在 find_skip 之后（见上方），此处文件结束。


# ---------------------------------------------------------------------------
# 模块三：网络通信/触发层 — 轮询 Surge 日志识别广告出现
# ---------------------------------------------------------------------------
class Trigger:
    def __init__(self, cfg):
        self.cfg = cfg
        self.keyword = cfg.trigger.get('surge_keyword', '')
        # 完整关键字用于匹配解密后的 URL；host 部分用于匹配未解密请求的 remoteHost
        self.host = self.keyword.split('/')[0] if self.keyword else ''
        self.base = cfg.paths.get('surge_controller', 'http://127.0.0.1:6171').rstrip('/')
        self.seen = set()

    def _call(self, tool, args):
        body = json.dumps({
            'jsonrpc': '2.0', 'id': 1,
            'method': 'tools/call',
            'params': {'name': tool, 'arguments': args},
        }).encode()
        key = os.environ.get('SURGEKEY', '')
        req = urllib.request.Request(
            self.base + '/v1/mcp', data=body,
            headers={'Content-Type': 'application/json', 'X-Key': key,
                     'Accept': 'application/json, text/event-stream'})
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read().decode('utf-8', 'replace')
        data = json.loads(raw)
        return data['result']['content'][0]['text']

    def surge_alive(self):
        try:
            self._call('get_status', {})
            return True
        except Exception:
            return False

    def fetch_requests(self):
        """从 Surge 最近请求里找命中广告特征的 URL，返回新命中的 URL 列表。"""
        try:
            txt = self._call('list_requests', {})
            data = json.loads(txt)
        except Exception as e:
            print(f'[trigger] 读取 Surge 请求失败: {e}')
            return []
        hits = []
        blob = json.dumps(data, ensure_ascii=False)
        # list_requests 请求对象：MITM 解密过的有完整 URL；未解密/被 REJECT 的
        # 只有 remoteHost（形如 "wximg.wxs.qq.com:443"）。两者都要查。
        reqs = data.get('requests') if isinstance(data, dict) else None
        if isinstance(reqs, list):
            for r in reqs:
                url = str(r.get('URL') or '')
                host = str(r.get('remoteHost') or '')
                matched = (self.keyword and self.keyword in url) or \
                          (self.host and self.host in host)
                if matched:
                    hits.append(url or host)
        elif self.keyword and self.keyword in blob:
            hits.append(self.keyword)
        new = []
        for u in hits:
            # 用 URL+分钟级时间窗去重，避免同一广告连续触发
            bucket = (u, int(time.time() // 60))
            if bucket not in self.seen:
                self.seen.add(bucket)
                new.append(u)
        return new


# ---------------------------------------------------------------------------
# 模块四：任务执行层 — 调用 cdtk-ctrl 注入硬件触控
# ---------------------------------------------------------------------------
class Actuator:
    def __init__(self, cfg):
        self.cfg = cfg
        self.ctrl = cfg.paths.get('cdtk_ctrl', '/usr/local/bin/cdtk-ctrl')
        self.dry = bool(cfg.safety.get('dry_run', True))

    def pairing_ok(self):
        p = cfg_path = self.cfg.paths.get('pairing_file', '')
        return bool(p) and os.path.exists(p)

    def tap(self, x, y, service_id=None):
        sid = service_id or self.tap_service_id()
        if self.dry:
            print(f'[actuator][DRY-RUN] 将点击 ({x}, {y}) service={sid}')
            return True
        cmd = [self.ctrl, 'tap', str(x), str(y), '--service-id', str(sid)]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            print(f'[actuator] 点击失败: {r.stderr.strip()[:300]}')
            return False
        print(f'[actuator] 已点击 ({x}, {y}): {r.stdout.strip()[:200]}')
        return True

    def tap_service_id(self):
        return int(self.cfg.tap.get('service_id', 257))

    def tap_skip(self):
        x, y = self.cfg.skip_xy
        if x < 0 or y < 0:
            print('[actuator] 跳过按钮未校准（x/y=-1），拒绝点击。先运行 calibrate。')
            return False
        delay = float(self.cfg.tap.get('tap_delay_after_trigger_sec', 0.8))
        time.sleep(delay)
        ok = self.tap(x, y)
        return ok


# ---------------------------------------------------------------------------
# 模块五：自检与主循环
# ---------------------------------------------------------------------------
def doctor(cfg, trig, act):
    print('=== 自动跳过器自检 ===')
    x, y = cfg.skip_xy
    print(f'配置文件: {cfg.path}')
    print(f'启用: {cfg.enabled}')
    print(f'跳过坐标: ({x}, {y}) {"[已校准]" if x >= 0 and y >= 0 else "[未校准]"}')
    print(f'Surge 控制器: {cfg.paths.get("surge_controller")} -> '
          f'{"可达" if trig.surge_alive() else "不可达"}')
    print(f'配对文件: {cfg.paths.get("pairing_file")} -> '
          f'{"存在" if act.pairing_ok() else "缺失"}')
    print(f'DRY-RUN: {act.dry}')
    ready = trig.surge_alive() and (x >= 0 and y >= 0)
    print(f'结论: {"可运行（执行器还需配对文件）" if ready else "尚不可运行"}')
    return ready


def handle_ad(cfg, act, url):
    print(f'[hit] 检测到广告: {url}')
    max_taps = int(cfg.tap.get('max_taps_per_ad', 3))
    gap = float(cfg.tap.get('interval_between_taps_sec', 0.4))
    for i in range(max_taps):
        if i > 0:
            time.sleep(gap)
        if not act.tap_skip():
            return
    print(f'[hit] 已完成 {max_taps} 次点击尝试')


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    cmd = sys.argv[1]
    cfg = Config()
    trig = Trigger(cfg)
    act = Actuator(cfg)

    if cmd == 'doctor':
        doctor(cfg, trig, act)
    elif cmd == 'calibrate':
        if len(sys.argv) < 3:
            print('用法: python3 wechat_ad_autoskip.py calibrate <截图路径>')
            return
        Calibrate(cfg).run(sys.argv[2])
    elif cmd == 'once':
        hits = trig.fetch_requests()
        print(f'[once] 命中 {len(hits)} 条广告请求')
        for u in hits:
            handle_ad(cfg, act, u)
    elif cmd == 'run':
        if not cfg.enabled:
            print('配置 enabled=false，退出。')
            return
        doctor(cfg, trig, act)
        interval = float(cfg.trigger.get('poll_interval_sec', 0.5))
        debounce = float(cfg.trigger.get('debounce_sec', 2.0))
        print(f'[run] 开始监听广告素材请求，间隔 {interval}s，Ctrl-C 停止。')
        last_fire = 0.0
        while True:
            try:
                hits = trig.fetch_requests()
                now = time.time()
                if hits and (now - last_fire) >= debounce:
                    last_fire = now
                    handle_ad(cfg, act, hits[0])
                time.sleep(interval)
            except KeyboardInterrupt:
                print('\n[run] 已停止。')
                break
            except Exception as e:
                print(f'[run] 异常: {e}')
                time.sleep(interval)
    else:
        print(__doc__)


if __name__ == '__main__':
    main()
