/**
 * ============================================================================
 * wxad-blocker.js — 微信小程序广告净化脚本（Surge iOS 6 / Mac 5+）
 * ----------------------------------------------------------------------------
 * 用途：一个文件同时承担 http-request 与 http-response 两类脚本，靠 $script.type
 *      分发。http-request 阶段把广告素材/广告接口/曝光上报在发出去之前替成
 *      无害响应；http-response 阶段递归净化小程序业务 JSON 里的广告字段。
 *
 * 依赖：仅 Surge 脚本引擎内建全局（$request / $response / $script / $argument /
 *      $done / console）。无第三方库、无网络请求、无 atob/btoa/TextEncoder。
 *      Node.js 下可直接 require 做单测（此时不自动执行 main）。
 *
 * 分层：模块一 配置管理层 Config  —— 解析 $argument，统一默认值与开关
 *      模块二 网络通信层 Network —— 构造 mock 响应与响应头（1px GIF / 空 JSON）
 *      模块三 数据处理层 Purifier—— JSON 递归净化、计数、保护名单、上限保护
 *      模块四 规则判定层 Matcher —— URL/头 → 动作分类（pass/creative/adapi/report）
 *      模块五 任务调度层 Runner  —— 按脚本类型分发，统一 $done
 *
 * 作者：小雅    版本：1.0.0    日期：2026-12-07
 * ============================================================================
 */
(function () {
  'use strict';

  // ==========================================================================
  // 模块一：配置管理层
  // 输入：$argument，形如 mode=normal&log=1&domains=api.foo.com,api.bar.com
  // 输出：Config.get() → 全量配置对象；Config.extra*() → 用户追加项
  // 为什么独立：所有策略开关集中在这里，改行为不用动下面四层。
  // ==========================================================================
  var Config = (function () {
    var DEFAULTS = {
      mode: 'normal',      // off | normal | aggressive
      log: '0',            // 1 时输出 console.log 到 Surge 请求备注
      depth: 12,           // JSON 递归最大深度，防栈溢出
      maxNodes: 20000,     // JSON 遍历最大节点数，防大对象拖慢引擎
      maxBody: 1048576,    // 只处理 ≤1MB 的响应体（与 max-size 对齐）
      gif: '1',            // 素材用 1x1 透明 GIF 替换；0 则用 204 空响应
      domains: '',         // 追加：视为业务接口的域名（逗号分隔）
      apis: '',            // 追加：视为广告接口的 URL 子串（逗号分隔）
      keys: '',            // 追加：视为广告的 JSON 键名（逗号分隔）
      hosts: ''            // 追加：视为广告素材主机的域名（逗号分隔）
    };

    function parseArgument(raw) {
      var out = {};
      if (!raw) return out;
      String(raw).split('&').forEach(function (kv) {
        if (!kv) return;
        var i = kv.indexOf('=');
        var k = (i < 0 ? kv : kv.slice(0, i)).toLowerCase();
        var v = i < 0 ? '' : kv.slice(i + 1).replace(/\+/g, ' ');
        try { v = decodeURIComponent(v); } catch (e) { /* 保留原值 */ }
        out[k] = v;
      });
      return out;
    }

    var supplied = {};
    try {
      if (typeof $argument !== 'undefined' && $argument) supplied = parseArgument($argument);
    } catch (e) { supplied = {}; }

    var merged = {};
    Object.keys(DEFAULTS).forEach(function (k) {
      merged[k] = Object.prototype.hasOwnProperty.call(supplied, k) ? supplied[k] : DEFAULTS[k];
    });
    merged.depth = parseInt(merged.depth, 10) || DEFAULTS.depth;
    merged.maxNodes = parseInt(merged.maxNodes, 10) || DEFAULTS.maxNodes;
    merged.maxBody = parseInt(merged.maxBody, 10) || DEFAULTS.maxBody;
    if (['off', 'normal', 'aggressive'].indexOf(merged.mode) < 0) merged.mode = 'normal';

    function list(v) {
      if (!v) return [];
      return String(v).split(',').map(function (s) { return s.trim().toLowerCase(); })
        .filter(function (s) { return !!s; });
    }

    return {
      get: function () { return merged; },
      extraDomains: function () { return list(merged.domains); },
      extraApis: function () { return list(merged.apis); },
      extraKeys: function () { return list(merged.keys); },
      extraHosts: function () { return list(merged.hosts); },
      isOff: function () { return merged.mode === 'off'; },
      isAggressive: function () { return merged.mode === 'aggressive'; }
    };
  })();

  // ==========================================================================
  // 模块二：网络通信层
  // 输入：URL / 配置；输出：可直接塞给 $done({response:{...}}) 的完整响应对象
  // 为什么独立：mock 响应是脚本唯一的"出站行为"，集中构造便于单独验证。
  // ==========================================================================
  var Network = (function () {
    // 1x1 透明 GIF（43 字节，硬编码字节数组，不依赖 atob/btoa）
    var GIF_1X1 = [
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00,
      0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF,
      0x21, 0xF9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00,
      0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      0x02, 0x02, 0x44, 0x01, 0x00, 0x3B
    ];

    var EMPTY_AD_JSON =
      '{"ret":0,"code":0,"errcode":0,"msg":"ok","success":true,' +
      '"data":{"list":[],"ads":[],"adList":[],"count":0,"total":0,' +
      '"hasAd":false,"showAd":false,"enable":false,"interval":0},' +
      '"list":[],"ads":[],"adList":[],"count":0,"total":0,' +
      '"hasAd":false,"showAd":false,"enable":false}';

    function cors(extra) {
      var h = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Pragma': 'no-cache',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'X-WxAd-Blocker': '1'
      };
      if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
      return h;
    }

    /** 素材响应：默认 1x1 透明 GIF；gif=0 时退化为 204 空响应。 */
    function mockCreative() {
      var cfg = Config.get();
      if (String(cfg.gif) === '0') {
        return {
          status: 204,
          headers: {
            'Content-Type': 'image/gif',
            'Cache-Control': 'no-store',
            'X-WxAd-Blocker': 'creative-empty'
          },
          body: ''
        };
      }
      var bytes;
      try { bytes = new Uint8Array(GIF_1X1); }
      catch (e) { return { status: 204, headers: { 'Cache-Control': 'no-store' }, body: '' }; }
      return {
        status: 200,
        headers: {
          'Content-Type': 'image/gif',
          'Content-Length': String(GIF_1X1.length),
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-WxAd-Blocker': 'creative-gif'
        },
        body: bytes
      };
    }

    /** 广告接口响应：返回结构完整的空 JSON，让小程序解析器走"无广告"分支。 */
    function mockAdApi(url) {
      return { status: 200, headers: cors({ 'X-WxAd-Blocker': 'adapi' }), body: EMPTY_AD_JSON };
    }

    /** 曝光/点击/监控上报：200 空响应，不 abort（abort 会触发客户端重试风暴）。 */
    function mockReport() {
      return {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-WxAd-Blocker': 'report'
        },
        body: ''
      };
    }

    /** 写回净化后 JSON 时用的头；过滤掉会与 Surge 重新组帧冲突的字段。 */
    function jsonHeaders(original) {
      var h = cors({ 'X-WxAd-Blocker': 'purified' });
      if (original) {
        Object.keys(original).forEach(function (k) {
          if (/^(content-type|content-length|content-encoding|transfer-encoding|connection)$/i.test(k)) return;
          h[k] = original[k];
        });
      }
      return h;
    }

    return {
      GIF_1X1: GIF_1X1,
      EMPTY_AD_JSON: EMPTY_AD_JSON,
      cors: cors,
      mockCreative: mockCreative,
      mockAdApi: mockAdApi,
      mockReport: mockReport,
      jsonHeaders: jsonHeaders
    };
  })();

  // ==========================================================================
  // 模块三：数据处理层
  // 输入：响应体字符串；输出 {body, changed, stats, error}
  // 为什么独立：JSON 净化是脚本相对静态规则的核心增量，且最容易误伤业务，
  //             故单独封装并配保护名单 / 深度上限 / 节点上限 / 异常降级。
  // ==========================================================================
  var Purifier = (function () {
    // 明确的广告键（小写比较）。用精确名 + 驼峰前缀，避免误伤 address/adcode。
    var EXACT = [
      'ad', 'ads', 'adinfo', 'adlist', 'addata', 'adconfig', 'adpos', 'adposition',
      'adunit', 'adunitid', 'adslot', 'adslotid', 'adid', 'adtype', 'adurl',
      'adimage', 'advideo', 'adcount', 'adlist', 'adbean', 'aditem', 'aditems',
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

    // 保护名单：这些键含 ad/ feed/ popup 字样但属于业务或广告组件 UI，删了会坏界面。
    var PROTECT = [
      'adcode', 'address', 'adapter', 'adjust', 'admin', 'advanced', 'adname',
      'feedback', 'feedbackicon', 'feedbackurl', 'xmark', 'xmark_black',
      'gradient', 'cover', 'image_cover', 'avatar', 'headimg', 'nickname',
      'adtime', 'addtime', 'adddate', 'adduser', 'adstatus'
    ];

    // aggressive 模式额外删除的宽泛键（可能连带清掉业务弹窗，故默认不开）
    var AGGRESSIVE_EXTRA = [
      'popup', 'popups', 'popupmsg', 'popuplist', 'float', 'floatwindow',
      'recommend', 'recommendlist', 'recommendation', 'activity', 'activities',
      'marketing', 'coupon', 'coupons', 'bubble', 'bubbletip', 'tips',
      'redpacket', 'homemodal', 'modalad', 'guidead'
    ];

    function asSet(arr) {
      var s = {};
      arr.forEach(function (k) { s[k] = true; });
      return s;
    }
    var exactSet = asSet(EXACT);
    var protectSet = asSet(PROTECT);
    var aggressiveSet = asSet(AGGRESSIVE_EXTRA);

    function isAdKey(key) {
      var k = String(key).toLowerCase();
      if (protectSet[k]) return false;
      if (exactSet[k]) return true;
      // 驼峰/下划线前缀：adInfo、ad_list、adUnitId → true；
      // address、adcode、adapter、adjust、admin → ad 后是小写，天然不命中。
      if (/^ad([A-Z_])/.test(String(key))) return true;
      if (Config.extraKeys().indexOf(k) >= 0) return true;
      if (Config.isAggressive() && aggressiveSet[k]) return true;
      return false;
    }

    /** 递归净化；返回删除计数。数组只清广告键，normal 模式不删数组元素。 */
    function walk(node, depth, state) {
      if (depth > state.maxDepth) { state.truncated = true; return node; }
      if (++state.nodes > state.maxNodes) { state.truncated = true; return node; }
      if (!node || typeof node !== 'object') return node;

      if (Object.prototype.toString.call(node) === '[object Array]') {
        for (var i = 0; i < node.length; i++) {
          if (state.nodes > state.maxNodes) { state.truncated = true; break; }
          var item = node[i];
          if (item && typeof item === 'object' && Config.isAggressive()) {
            // 形如 {isAd:true, ...} / {type:"ad",...} 的整条广告卡片整条剔除
            var flag = item.isAd || item.is_ad || item.hasAd ||
              String(item.type || item.itemType || '').toLowerCase() === 'ad';
            if (flag) { node.splice(i, 1); i--; state.removedItems++; continue; }
          }
          node[i] = walk(item, depth + 1, state);
        }
        return node;
      }

      Object.keys(node).forEach(function (key) {
        if (isAdKey(key)) {
          delete node[key];
          state.removedKeys++;
          return;
        }
        node[key] = walk(node[key], depth + 1, state);
      });
      return node;
    }

    /** 轻量预检：响应里完全没有广告键字面量时直接放行，省掉 JSON.parse 开销。 */
    function precheck(body) {
      if (/"(ad|ads|banner|splash|popup|float|reward|interstitial|promotion|sponsor|gdt|adx|advert)/i.test(body)) return true;
      // 自定义 keys 也参与预检；用小写 body 比对，避免 keys=myAd 被大小写放行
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

      var state = { nodes: 0, maxNodes: cfg.maxNodes, maxDepth: cfg.depth, removedKeys: 0, removedItems: 0, truncated: false };
      try { obj = walk(obj, 0, state); }
      catch (e) { return { body: body, changed: false, error: 'walk: ' + e.message }; }

      if (!state.removedKeys && !state.removedItems) {
        return { body: body, changed: false, stats: state };
      }
      var out;
      try { out = JSON.stringify(obj); }
      catch (e) { return { body: body, changed: false, error: 'stringify: ' + e.message }; }

      return { body: out, changed: true, stats: state };
    }

    return { purify: purify, isAdKey: isAdKey, precheck: precheck, EXACT: EXACT, PROTECT: PROTECT };
  })();

  // ==========================================================================
  // 模块四：规则判定层
  // 输入：完整 URL + 请求头；输出 {action, reason}
  //   action ∈ pass | creative | adapi | report
  // 为什么独立：判定表是这套脚本里唯一需要随抓包结果更新的部分，单独抽出，
  //             新增小程序广告接口只需往 TABLE 里加一行，不用碰调度与净化逻辑。
  // 证据来源：uefibin/shadowrocket-rules 2026-11 真机抓包报告（见 README.md）。
  // ==========================================================================
  var Matcher = (function () {
    // ---- 硬放行：微信广告组件 UI 素材与业务网关，拦了会让"跳过/关闭"按钮消失 ----
    var PASS_HOSTS = [
      'wxa.wxs.qq.com',          // xmark_black.png / feedback_icon*.png / image_cover2.png / linear_gradient*
      'wxsnsdythumb.wxs.qq.com', // 黑色渐变遮罩，实测为正常 UI
      'servicewechat.com',       // 小程序代码包 / 基础库
      'wxapp.tc.qq.com',
      'mp.weixin.qq.com',
      'api.weixin.qq.com',
      'weixin.qq.com',
      'tenpay.com',
      'wechatpay.com',
      'qlogo.cn', 'qpic.cn', 'wx.gtimg.cn', 'gtimg.cn'
    ];

    // ---- 广告素材主机：命中即替 1px 透明图 ----
    var CREATIVE_HOSTS = [
      'wximg.wxs.qq.com',        // 报告确认 /141/20204/snscosdownload/ 桶 131 次全是广告素材
      'ugdtimg.com', 'pgdt.gtimg.cn', 'qzs.gdtimg.com',
      'gdtimg.com', 'ad.qq.com', 'e.qq.com', 'gdt.qq.com',
      'lf-cdn-tos.bytescm.com', 'pglstatp-toutiao.com',
      'mobads.baidu.com', 'ugdt.qq.com'
    ];

    // ---- 广告接口 / 配置 / 位：URL 含这些片段即返回空 JSON ----
    var AD_API_FRAGMENTS = [
      // 微信广告组件 & 通用广告位
      'adx.ssp.show', 'adx.ssp.get', 'adx.ssp.callback',
      'platform.wx.popup.msg', 'homepage.mini.popup.window',
      'homepage.recommend.popUp', 'homepage.banner.bubble.tip',
      '/mmad/', '/wxad/', '/wxappad/', 'getad', 'getads', 'pullad',
      'ad/get', 'ad/list', 'ad/config', 'ad/preload', 'ad/pos',
      '/ads/show', '/ads/list', '/ads/preload', '/adunit/', '/adslot/',
      'createrewardedvideoad', 'createinterstitialad', 'createbannerad',
      'splashad', 'splash/list', 'splash/show', 'openingbanner',
      // 车来了小程序（真机确认）
      'goocity/flowpos/listbypos', '/adpub', 'operative_position/infoflow',
      'cdn.web.chelaile.net.cn/info-flow/index.html',
      // 优量汇 / 广点通
      'sdk.e.qq.com', 'gdt.qq.com', 'mi.gdt.qq.com'
    ];

    // ---- 曝光 / 点击 / 监控上报：返回 200 空响应，不 abort ----
    var REPORT_FRAGMENTS = [
      'adx.ssp.callback', 'user.platform.event.upload',
      'adanalysis', 'wx_preloadad', '/adreport', '/adtrace', '/exposure',
      '/impression', '/imp?', '/ad/click', '/ad/expose', '/admonitor',
      '/adx/callback', '/trace/ad', '/apm/ad', '/metrics?ad',
      'pglstatp', 'mobads-logs', '/log/ad', '/beacon/ad'
    ];

    // ---- 需要 http-response 净化 JSON 的业务网关（不 mock，只清字段）----
    var PURIFY_HOSTS = [
      'api.hellobike.com', 'chelaile.net.cn', 'atrace.chelaile.net.cn',
      'servicewechat.com', 'api.itools.cn'
    ];

    function lower(s) { return String(s || '').toLowerCase(); }

    function hostOf(url) {
      var m = /^https?:\/\/([^\/:?#]+)/i.exec(url || '');
      return m ? m[1].toLowerCase() : '';
    }

    function endsWithHost(host, list) {
      for (var i = 0; i < list.length; i++) {
        if (host === list[i] || host.slice(-(list[i].length + 1)) === '.' + list[i]) return list[i];
      }
      return '';
    }

    function hit(url, list) {
      var u = lower(url);
      for (var i = 0; i < list.length; i++) {
        if (u.indexOf(list[i]) >= 0) return list[i];
      }
      return '';
    }

    /** 主判定：优先级 PASS > REPORT > CREATIVE > ADAPI > PURIFY > PASS */
    function classify(url, headers) {
      if (Config.isOff()) return { action: 'pass', reason: 'mode=off' };
      var u = lower(url);
      var host = hostOf(url);
      if (!host) return { action: 'pass', reason: 'no-host' };

      // 1. 硬放行：优先级最高，保护广告组件的关闭按钮与微信核心业务
      var passHost = endsWithHost(host, PASS_HOSTS);
      if (passHost) return { action: 'pass', reason: 'pass-host:' + passHost };

      var extraHosts = Config.extraHosts();
      var extraApis = Config.extraApis();
      var extraDomains = Config.extraDomains();

      // 2. 上报类：先判，避免被后面的素材/接口规则截走
      var rep = hit(u, REPORT_FRAGMENTS);
      if (rep) return { action: 'report', reason: rep };

      // 3. 素材类
      var creativeHost = endsWithHost(host, CREATIVE_HOSTS);
      if (creativeHost) return { action: 'creative', reason: 'creative-host:' + creativeHost };
      if (extraHosts.length && endsWithHost(host, extraHosts)) {
        return { action: 'creative', reason: 'creative-host:extra' };
      }
      // 精确桶：报告里 131 次全为广告素材，无正常图片
      // 全局 posid 只认微信素材域，避免误伤其它域名同名参数的正常图片
      if (/\/141\/20204\/snscosdownload\//.test(u) ||
          (/[?&]posid=[^&#]+/.test(u) && /wxs\.qq\.com|ugdtimg\.com|gdtimg\.com/.test(host))) {
        return { action: 'creative', reason: 'creative-bucket' };
      }

      // 4. 广告接口 / 广告位
      var api = hit(u, AD_API_FRAGMENTS);
      if (api) return { action: 'adapi', reason: api };
      if (extraApis.length && hit(u, extraApis)) return { action: 'adapi', reason: 'extra' };
      if (extraDomains.length && endsWithHost(host, extraDomains)) {
        return { action: 'adapi', reason: 'extra-domain' };
      }
      if (/\/ad\//.test(u) && !/address|adcode|adapter/i.test(u)) {
        return { action: 'adapi', reason: 'generic-/ad/' };
      }

      // 5. 业务网关：交给 http-response 净化 JSON 字段
      if (endsWithHost(host, PURIFY_HOSTS)) return { action: 'pass', reason: 'purify-host' };

      return { action: 'pass', reason: 'default' };
    }

    /** 供配置段生成与外部单测使用的静态表 */
    return {
      classify: classify,
      hostOf: hostOf,
      PASS_HOSTS: PASS_HOSTS,
      CREATIVE_HOSTS: CREATIVE_HOSTS,
      AD_API_FRAGMENTS: AD_API_FRAGMENTS,
      REPORT_FRAGMENTS: REPORT_FRAGMENTS,
      PURIFY_HOSTS: PURIFY_HOSTS
    };
  })();

  // ==========================================================================
  // 模块五：任务调度层
  // 输入：Surge 注入的 $script / $request / $response 全局
  // 输出：恰好一次 $done(...)
  // 为什么独立：同一份文件挂两条 [Script] 行，靠类型分发；任何分支都必须
  //             以 $done 收尾，否则 Surge 会等到 timeout 才放行。
  // ==========================================================================
  var Runner = (function () {
    function note(msg) {
      var cfg = Config.get();
      if (String(cfg.log) === '1' && typeof console !== 'undefined' && console.log) {
        console.log('[wxad] ' + msg);
      }
    }

    /** 判定当前运行上下文；evaluate_script 的 mock 可能不注入 $script，故做降级。 */
    function scriptType() {
      try {
        if (typeof $script !== 'undefined' && $script && $script.type) return $script.type;
      } catch (e) {}
      if (typeof $response !== 'undefined' && $response) return 'http-response';
      if (typeof $request !== 'undefined' && $request) return 'http-request';
      return 'generic';
    }

    function headersOf(o) {
      if (!o || !o.headers) return {};
      // full-header-mode 下 headers 是 [{field,value}]，转成普通对象
      if (Object.prototype.toString.call(o.headers) === '[object Array]') {
        var h = {};
        o.headers.forEach(function (p) { if (p && p.field) h[p.field] = p.value; });
        return h;
      }
      return o.headers;
    }

    /** http-request：素材/接口/上报在出网前直接应答，零网络往返。 */
    function runRequest() {
      var req = (typeof $request !== 'undefined' && $request) || {};
      var url = req.url || '';
      var d = Matcher.classify(url, headersOf(req));

      if (d.action === 'pass') { note('pass ' + url); $done({}); return; }

      var mock;
      if (d.action === 'creative') mock = Network.mockCreative();
      else if (d.action === 'report') mock = Network.mockReport();
      else mock = Network.mockAdApi(url);

      note(d.action + ' <- ' + url + ' (' + d.reason + ')');
      $done({ response: mock });
    }

    /** http-response：只处理 JSON；广告接口强制置空，业务网关递归净化。 */
    function runResponse() {
      var res = (typeof $response !== 'undefined' && $response) || {};
      var req = (typeof $request !== 'undefined' && $request) || {};
      var headerObj = headersOf(res);
      var ct = headerObj['Content-Type'] || headerObj['content-type'] || '';

      if (Config.isOff()) { $done({}); return; }
      if (!/json|javascript|text\/plain/i.test(ct)) { $done({}); return; }
      if (typeof res.body !== 'string') { $done({}); return; }

      var url = req.url || '';
      var d = Matcher.classify(url, headersOf(req));
      if (d.action === 'adapi' || d.action === 'report') {
        note('blank-response ' + url);
        $done({ body: Network.EMPTY_AD_JSON, headers: Network.jsonHeaders(headerObj) });
        return;
      }

      var r = Purifier.purify(res.body);
      if (r.error) { note('skip ' + r.error + ' ' + url); $done({}); return; }
      if (!r.changed) { $done({}); return; }

      note('purified ' + url + ' keys=' + r.stats.removedKeys + ' items=' + r.stats.removedItems +
           (r.stats.truncated ? ' (truncated)' : ''));
      $done({ body: r.body, headers: Network.jsonHeaders(headerObj) });
    }

    function main() {
      var t = scriptType();
      if (t === 'http-response') runResponse();
      else if (t === 'http-request') runRequest();
      else $done({}); // generic / cron / event / 编辑器手动运行：不产生副作用
    }

    return { main: main, scriptType: scriptType, note: note, runRequest: runRequest, runResponse: runResponse };
  })();

  // Surge 引擎里 $done 必然存在 → 自动执行；Node 单测里没有 → 只导出，不执行。
  if (typeof $done !== 'undefined') Runner.main();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Config: Config, Network: Network, Matcher: Matcher, Purifier: Purifier, Runner: Runner };
  }
})();
