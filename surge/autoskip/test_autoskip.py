#!/usr/bin/env python3
"""wechat_ad_autoskip.py 自测：用 mock 覆盖配置/OCR/触发/触控四条链路。"""
import json, os, sys, types, unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wechat_ad_autoskip as m


class TestConfig(unittest.TestCase):
    def test_load_and_defaults(self):
        c = m.Config()
        self.assertTrue(c.enabled)
        self.assertIn('wximg.wxs.qq.com', c.trigger['surge_keyword'])
        x, y = c.skip_xy
        self.assertIsInstance(x, int)
        self.assertTrue(c.safety['dry_run'])

    def test_set_skip_xy_roundtrip(self):
        import tempfile
        c = m.Config()
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8') as tf:
            json.dump(c.data, tf, ensure_ascii=False)
            tmp = tf.name
        try:
            c2 = m.Config(tmp)
            c2.set_skip_xy(123, 456, 'test')
            self.assertEqual(c2.skip_xy, (123, 456))
        finally:
            os.unlink(tmp)


class TestCalibrate(unittest.TestCase):
    def test_bbox_center_list(self):
        self.assertEqual(m.Calibrate._bbox_center([100, 200, 40, 20]), (120.0, 210.0))

    def test_bbox_center_dict(self):
        self.assertEqual(
            m.Calibrate._bbox_center({'x': 10, 'y': 20, 'width': 30, 'height': 40}),
            (25.0, 40.0))

    def test_bbox_center_polygon(self):
        self.assertEqual(
            m.Calibrate._bbox_center([[0, 0], [10, 0], [10, 10], [0, 10]]),
            (5.0, 5.0))

    def test_find_skip_prefers_skip_over_close(self):
        ocr = {'results': [
            {'text': '关闭', 'bbox': [10, 10, 20, 10]},
            {'text': '跳过 05', 'bbox': [300, 50, 40, 20]},
        ]}
        found = m.Calibrate(m.Config()).find_skip(ocr)
        self.assertIsNotNone(found)
        self.assertEqual(found[2], '跳过')
        self.assertEqual((found[0], found[1]), (320.0, 60.0))

    def test_find_skip_none(self):
        ocr = {'results': [{'text': '广告', 'bbox': [0, 0, 10, 10]}]}
        self.assertIsNone(m.Calibrate(m.Config()).find_skip(ocr))


class TestTrigger(unittest.TestCase):
    def test_dedup_same_minute(self):
        t = m.Trigger(m.Config())
        payload = json.dumps({'requests': [
            {'URL': 'https://wximg.wxs.qq.com/141/20204/snscosdownload/a?posid=1'},
            {'URL': 'https://wximg.wxs.qq.com/141/20204/snscosdownload/b?posid=2'},
            {'URL': 'https://api.weixin.qq.com/normal'},
        ]})
        with mock.patch.object(t, '_call', return_value=payload):
            first = t.fetch_requests()
            second = t.fetch_requests()
        self.assertEqual(len(first), 2)
        self.assertEqual(len(second), 0)

    def test_remotehost_fallback(self):
        """未解密/被 REJECT 的广告素材请求只有 remoteHost，没有完整 URL。"""
        t = m.Trigger(m.Config())
        payload = json.dumps({'requests': [
            {'remoteHost': 'wximg.wxs.qq.com:443', 'URL': ''},
            {'remoteHost': 'api.weixin.qq.com:443', 'URL': ''},
        ]})
        with mock.patch.object(t, '_call', return_value=payload):
            hits = t.fetch_requests()
        self.assertEqual(len(hits), 1)
        self.assertIn('wximg.wxs.qq.com', hits[0])

    def test_blob_fallback(self):
        t = m.Trigger(m.Config())
        with mock.patch.object(t, '_call', return_value='{"raw":"wximg.wxs.qq.com/141/20204/snscosdownload"}'):
            self.assertEqual(len(t.fetch_requests()), 1)

    def test_surge_alive_false_on_error(self):
        t = m.Trigger(m.Config())
        with mock.patch.object(t, '_call', side_effect=Exception('refused')):
            self.assertFalse(t.surge_alive())


class TestActuator(unittest.TestCase):
    def test_dry_run_no_subprocess(self):
        c = m.Config()
        a = m.Actuator(c)
        a.dry = True
        with mock.patch('subprocess.run', side_effect=AssertionError('should not run')):
            self.assertTrue(a.tap(100, 200))

    def test_real_tap_invokes_cdtk(self):
        c = m.Config()
        a = m.Actuator(c)
        a.dry = False
        r = types.SimpleNamespace(returncode=0, stdout='ok', stderr='')
        with mock.patch('subprocess.run', return_value=r) as run:
            self.assertTrue(a.tap(100, 200, 257))
            args = run.call_args[0][0]
            self.assertEqual(args[:4], [c.paths['cdtk_ctrl'], 'tap', '100', '200'])

    def test_refuse_uncalibrated(self):
        c = m.Config()
        c.data['tap']['skip_button']['x'] = -1
        a = m.Actuator(c)
        a.dry = True
        with mock.patch('time.sleep'):
            self.assertFalse(a.tap_skip())


if __name__ == '__main__':
    unittest.main(verbosity=2)
