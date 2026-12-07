/**
 * wxad-loon-response.js — 微信小程序广告净化（Loon 版 · http-response 脚本）
 * ----------------------------------------------------------------------------
 * 用途：只做一件事——递归删除业务 JSON 响应里的广告字段。素材/接口/上报的
 *       拦截由 .plugin 的 [Rewrite] 用 reject_img(200)/reject_dict(200) 完成，
 *       不占脚本资源。
 *
 * 依赖：Loon 注入的 $request / $response / $done / $argument / console。
 *       无 $script（Loon 不提供），无第三方库，无 atob/btoa/TextEncoder。
 *       Node.js 下 require 可直接单测（无 $done 时不自动执行）。
 *
 * 分层：
 *   模块一 Config   —— 解析 $argument（off/normal/aggressive/log/keys）
 *   模块二 Purifier —— JSON 递归净化（保护名单 / 深度上限 / 节点上限 / 降级）
 *   模块三 Runner   —— http-response 入口，统一 $done
 *
 * 作者：小雅   版本：1.0.0   日期：2026-12-07
 */
(function () {
  'use strict';

  // ==========================================================================
  // 模块一：配置管理层
  // $argument 形如 mode=normal&log=0&keys=myAd,popupAd
  // ==========================================================================
  var Config = (function () {
    var D = { mode: 'normal', log: '0', depth: 12, maxNodes: 20000, maxBody: 1048576, keys: '' };
    var raw = {};
    try {
      if (typeof $argument !== 'undefined' && $argument) {
        if (typeof $argument === 'object') {
          raw = $argument;
        } else {
          String($argument).split('&').forEach(function (kv) {
            if (!kv) return;
            var i = kv.indexOf('=');
            var k = (i < 0 ? kv : kv.slice(0, i)).toLowerCase();
            var v = i < 0 ? '' : kv.slice(i + 1).replace(/\+/g, ' ');
            try { v = decodeURIComponent(v); } catch (e) {}
            raw[k] = v;
          });
        }
      }
    } catch (e) { raw = {}; }

    var c = {};
    Object.keys(D).forEach(function (k) {
      c[k] = Object.prototype.hasOwnProperty.call(raw, k) ? raw[k] : D[k];
    });
    c.depth = parseInt(c.depth, 10) || D.depth;
    c.maxNodes = parseInt(c.maxNodes, 10) || D.maxNodes;
    c.maxBody = parseInt(c.maxBody, 10) || D.maxBody;
    if (['off', 'normal', 'aggressive'].indexOf(c.mode) < 0) c.mode = 'normal';

    return {
      get: function () { return c; },
      isOff: function () { return c.mode === 'off'; },
      isAggressive: function () { return c.mode === 'aggressive'; },
      extraKeys: function () {
        if (!c.keys) return [];
        return String(c.keys).split(',').map(function (s) { return s.trim().toLowerCase(); })
          .filter(function (s) { return !!s; });
      },
      log: function (m) {
        if (String(c.log) === '1' && typeof console !== 'undefined' && console.log) {
          console.log('[wxad-loon] ' + m);
        }
      }
    };
  })();

  // ==========================================================================
  // 模块二：数据处理层
  // 输入：响应体字符串；输出 {body, changed, stats, error}
  // 与 Surge 版规则一致；保护名单确保关闭按钮/反馈图标/业务地址不被误删。
  // ==========================================================================
  var Purifier = (function () {
    var EXACT = [
      'ad', 'ads', 'adinfo', 'adlist', 'addata', 'adconfig', 'adpos', 'adposition',
      'adunit', 'adunitid', 'adslot', 'adslotid', 'adid', 'adtype', 'adurl',
      'adimage', 'advideo', 'adcount', 'adbean', 'aditem', 'aditems',
      'advert', 'advertisement', 'advertising', 'advertlist', 'advertinfo',
      'banner', 'banners', 'bannerlist', 'bannerad', 'bannerinfo',
      'splash', 'splashad', 'splashscreen', 'splashlist', 'openscreenad',
      'popupad', 'popupwindow', 'popupwindowad', 'floatad', 'floatlayer',
      'feedad', 'feedads', 'rewardad', 'rewardedvideo', 'rewardedvideoad',
      'interstitial', 'interstitialad', 'instreamad', 'insertad',
      'promotion', 'promotions', 'promotionlist', 'sponsor', 'sponsored',
      'gdt', 'gdtad', 'adx', 'adxads', 'admob', 'adsdk', 'wxad', 'miniad',
      'isad', 'isads', 'hasad', 'showad', 'enablead', 'adenable', 'adshow',
      'adtag', 'adscene', 'adext', 'adreport', 'adcallback', 'adtrace'
    ];
    var PROTECT = [
      'adcode', 'address', 'adapter', 'adjust', 'admin', 'advanced', 'adname',
      'feedback', 'feedbackicon', 'feedbackurl', 'xmark', 'xmark_black',
      'gradient', 'cover', 'image_cover', 'avatar', 'headimg', 'nickname',
      'adtime', 'addtime', 'adddate', 'adduser', 'adstatus'
    ];
    var AGGRESSIVE = [
      'popup', 'popups', 'popupmsg', 'popuplist', 'float', 'floatwindow',
      'recommend', 'recommendlist', 'recommendation', 'activity', 'activities',
      'marketing', 'coupon', 'coupons', 'bubble', 'bubbletip', 'tips',
      'redpacket', 'homemodal', 'modalad', 'guidead'
    ];

    function asSet(a) { var s = {}; a.forEach(function (k) { s[k] = true; }); return s; }
    var exactSet = asSet(EXACT), protectSet = asSet(PROTECT), aggrSet = asSet(AGGRESSIVE);

    function isAdKey(key) {
      var k = String(key).toLowerCase();
      if (protectSet[k]) return false;
      if (exactSet[k]) return true;
      // 驼峰/下划线 ad 前缀：adInfo / ad_list / adUnitId；address/adcode 天然不命中
      if (/^ad([A-Z_])/.test(String(key))) return true;
      if (Config.extraKeys().indexOf(k) >= 0) return true;
      if (Config.isAggressive() && aggrSet[k]) return true;
      return false;
    }

    function walk(node, depth, st) {
      if (depth > st.maxDepth) { st.truncated = true; return node; }
      if (++st.nodes > st.maxNodes) { st.truncated = true; return node; }
      if (!node || typeof node !== 'object') return node;

      if (Object.prototype.toString.call(node) === '[object Array]') {
        for (var i = 0; i < node.length; i++) {
          if (st.nodes > st.maxNodes) { st.truncated = true; break; }
          var item = node[i];
          if (item && typeof item === 'object' && Config.isAggressive()) {
            var flag = item.isAd || item.is_ad || item.hasAd ||
              String(item.type || item.itemType || '').toLowerCase() === 'ad';
            if (flag) { node.splice(i, 1); i--; st.removedItems++; continue; }
          }
          node[i] = walk(item, depth + 1, st);
        }
        return node;
      }

      Object.keys(node).forEach(function (key) {
        if (isAdKey(key)) { delete node[key]; st.removedKeys++; return; }
        node[key] = walk(node[key], depth + 1, st);
      });
      return node;
    }

    function precheck(body) {
      if (/"(ad|ads|banner|splash|popup|float|reward|interstitial|promotion|sponsor|gdt|adx|advert)/i.test(body)) return true;
      // 自定义 keys 也要参与预检，否则 keys=myAd 这类会被提前放行
      var extra = Config.extraKeys();
      var lowerBody = String(body).toLowerCase();
      for (var i = 0; i < extra.length; i++) {
        if (lowerBody.indexOf('"' + extra[i] + '"') >= 0) return true;
      }
      return false;
    }

    function purify(body) {
      var cfg = Config.get();
      if (typeof body !== 'string') return { body: body, changed: false, error: 'non-string' };
      if (body.length > cfg.maxBody) return { body: body, changed: false, error: 'too-large' };
      if (!precheck(body)) return { body: body, changed: false, stats: { removedKeys: 0, removedItems: 0 } };

      var obj;
      try { obj = JSON.parse(body); }
      catch (e) { return { body: body, changed: false, error: 'json-parse: ' + e.message }; }

      var st = { nodes: 0, maxNodes: cfg.maxNodes, maxDepth: cfg.depth, removedKeys: 0, removedItems: 0, truncated: false };
      try { obj = walk(obj, 0, st); }
      catch (e) { return { body: body, changed: false, error: 'walk: ' + e.message }; }
      if (!st.removedKeys && !st.removedItems) return { body: body, changed: false, stats: st };

      var out;
      try { out = JSON.stringify(obj); }
      catch (e) { return { body: body, changed: false, error: 'stringify: ' + e.message }; }
      return { body: out, changed: true, stats: st };
    }

    return { purify: purify, isAdKey: isAdKey, precheck: precheck };
  })();

  // ==========================================================================
  // 模块三：任务调度层（Loon 无 $script，本脚本固定为 http-response）
  // ==========================================================================
  function run() {
    if (Config.isOff()) { $done({}); return; }
    var res = (typeof $response !== 'undefined' && $response) || {};
    var req = (typeof $request !== 'undefined' && $request) || {};
    var h = res.headers || {};
    var ct = h['Content-Type'] || h['content-type'] || '';
    if (!/json|javascript|text\/plain/i.test(ct)) { $done({}); return; }
    if (typeof res.body !== 'string') { $done({}); return; }

    var r = Purifier.purify(res.body);
    if (r.error) { Config.log('skip ' + r.error + ' ' + (req.url || '')); $done({}); return; }
    if (!r.changed) { $done({}); return; }

    Config.log('purified ' + (req.url || '') + ' keys=' + r.stats.removedKeys +
               ' items=' + r.stats.removedItems + (r.stats.truncated ? ' (truncated)' : ''));

    var outHeaders = {};
    Object.keys(h).forEach(function (k) {
      if (/^(content-length|content-encoding|transfer-encoding|connection)$/i.test(k)) return;
      outHeaders[k] = h[k];
    });
    $done({ body: r.body, headers: outHeaders });
  }

  if (typeof $done !== 'undefined') run();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Config: Config, Purifier: Purifier, run: run };
  }
})();
