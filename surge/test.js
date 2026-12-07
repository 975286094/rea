/**
 * wxad-blocker.js 本地自测（Node.js，零依赖）
 * 运行：node test.js
 * 覆盖：配置解析 / 素材与接口 mock / JSON 净化与保护名单 / 分类优先级 /
 *       http-request 与 http-response 两条调度分支的 $done 契约。
 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var vm = require('vm');

var SRC = fs.readFileSync(__dirname + '/wxad-blocker.js', 'utf8');

/** 在沙箱里加载脚本并注入 Surge 全局，返回收集到的 $done 结果 */
function load(opts) {
  opts = opts || {};
  var calls = [];
  var logs = [];
  var sandbox = {
    console: { log: function () { logs.push(Array.prototype.join.call(arguments, ' ')); } },
    Uint8Array: Uint8Array,
    JSON: JSON,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    RegExp: RegExp,
    decodeURIComponent: decodeURIComponent,
    parseInt: parseInt,
    isNaN: isNaN,
    $argument: opts.argument || '',
    $script: { type: opts.type || 'generic', name: 'wxad', startTime: 0, sessionID: 'test' },
    $done: function (v) { calls.push(v === undefined ? {} : v); },
    module: { exports: {} }
  };
  if (opts.request) sandbox.$request = opts.request;
  if (opts.response) sandbox.$response = opts.response;
  // 无 $done 时不自动执行；本测试始终给 $done
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'wxad-blocker.js' });
  return { done: calls, logs: logs, api: sandbox.module.exports, sandbox: sandbox };
}

var passed = 0;
/** vm 沙箱里的对象原型与主 realm 不同，用 JSON 值比较而非 deepStrictEqual */
function eq(actual, expected, msg) {
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected), msg);
}
function it(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

console.log('\n=== 模块一 / 配置管理层 ===');
it('默认 mode=normal，isOff=false', function () {
  var r = load();
  assert.strictEqual(r.api.Config.get().mode, 'normal');
  assert.strictEqual(r.api.Config.isOff(), false);
});
it('$argument 解析 mode=off 后所有请求放行', function () {
  var r = load({
    argument: 'mode=off',
    type: 'http-request',
    request: { url: 'https://wximg.wxs.qq.com/141/20204/snscosdownload/x&posid=123', headers: {} }
  });
  assert.strictEqual(r.done.length, 1);
  eq(r.done[0], {});
});
it('$argument 中文/逗号追加项可解析', function () {
  var r = load({ argument: 'domains=api.foo.com,api.bar.com&keys=myAd&log=1' });
  eq(r.api.Config.extraDomains(), ['api.foo.com', 'api.bar.com']);
  eq(r.api.Config.extraKeys(), ['myad']);
  assert.strictEqual(r.api.Config.get().log, '1');
});

console.log('\n=== 模块二 / 网络通信层 ===');
it('素材返回 200 + 43 字节 1x1 GIF', function () {
  var r = load();
  var m = r.api.Network.mockCreative();
  assert.strictEqual(m.status, 200);
  assert.strictEqual(m.headers['Content-Type'], 'image/gif');
  assert.strictEqual(m.body.length, 43);
  assert.strictEqual(m.body[0], 0x47);
  assert.strictEqual(m.body[1], 0x49);
});
it('gif=0 退化为 204 空响应', function () {
  var r = load({ argument: 'gif=0' });
  assert.strictEqual(r.api.Network.mockCreative().status, 204);
});
it('广告接口响应是合法 JSON 且 list/ads 为空', function () {
  var r = load();
  var o = JSON.parse(r.api.Network.EMPTY_AD_JSON);
  assert.strictEqual(o.ret, 0);
  eq(o.data.list, []);
  eq(o.list, []);
  assert.strictEqual(o.hasAd, false);
});
it('上报响应 200 且不 abort', function () {
  var m = load().api.Network.mockReport();
  assert.strictEqual(m.status, 200);
  assert.strictEqual(m.abort, undefined);
});

console.log('\n=== 模块三 / 数据处理层 ===');
it('删除嵌套广告键，保留业务键', function () {
  var r = load().api.Purifier.purify(JSON.stringify({
    code: 0,
    data: {
      city: '深圳',
      busList: [{ line: 'M123', eta: 3 }],
      adList: [{ id: 1 }],
      banner: { img: 'x' },
      splashAd: null,
      config: { showAd: true, adUnitId: 'xxx', timeout: 30 }
    }
  }));
  assert.strictEqual(r.changed, true);
  var o = JSON.parse(r.body);
  assert.strictEqual(o.code, 0);
  assert.strictEqual(o.data.city, '深圳');
  assert.strictEqual(o.data.busList[0].line, 'M123');
  assert.strictEqual(o.data.config.timeout, 30);
  assert.strictEqual('adList' in o.data, false);
  assert.strictEqual('banner' in o.data, false);
  assert.strictEqual('splashAd' in o.data, false);
  assert.strictEqual('showAd' in o.data.config, false);
  assert.strictEqual('adUnitId' in o.data.config, false);
});
it('保护名单：address/adcode/adapter/xmark/feedback 不删', function () {
  var r = load().api.Purifier.purify(JSON.stringify({
    address: '科技园', adcode: '440305', adapter: 'v2',
    xmark_black: 'close.png', feedback_icon: 'fb.png',
    image_cover2: 'cover.png', addTime: 123, ads: []
  }));
  var o = JSON.parse(r.body);
  ['address', 'adcode', 'adapter', 'xmark_black', 'feedback_icon', 'image_cover2', 'addTime'].forEach(function (k) {
    assert.strictEqual(k in o, true, 'should keep ' + k);
  });
  assert.strictEqual('ads' in o, false);
});
it('驼峰 adXxx 命中，小写 adcode 不命中', function () {
  var p = load().api.Purifier;
  assert.strictEqual(p.isAdKey('adInfo'), true);
  assert.strictEqual(p.isAdKey('ad_list'), true);
  assert.strictEqual(p.isAdKey('adUnitId'), true);
  assert.strictEqual(p.isAdKey('adcode'), false);
  assert.strictEqual(p.isAdKey('address'), false);
  assert.strictEqual(p.isAdKey('adapter'), false);
});
it('非 JSON / 超大 / 无广告键 → 原样放行', function () {
  var p = load().api.Purifier;
  assert.strictEqual(p.purify('<html>not json</html>').changed, false);
  assert.strictEqual(p.purify('x'.repeat(2 * 1024 * 1024)).error, 'too-large');
  assert.strictEqual(p.purify('{"code":0,"city":"SZ"}').changed, false);
});
it('aggressive 模式额外清掉整条广告卡片与弹窗键', function () {
  var r = load({ argument: 'mode=aggressive' }).api.Purifier.purify(JSON.stringify({
    items: [{ id: 1, title: '车来了' }, { isAd: true, title: '广告' }],
    popup: { show: true }, city: 'SZ'
  }));
  var o = JSON.parse(r.body);
  assert.strictEqual(o.items.length, 1);
  assert.strictEqual(o.items[0].title, '车来了');
  assert.strictEqual('popup' in o, false);
  assert.strictEqual(o.city, 'SZ');
});
it('自定义 keys 生效（含预检大小写）', function () {
  var r = load({ argument: 'keys=myAd' }).api.Purifier.purify('{"myAd":1,"city":"SZ"}');
  assert.strictEqual(r.changed, true);
  assert.strictEqual('myAd' in JSON.parse(r.body), false);
});
it('深度/节点上限触发截断但不抛异常', function () {
  var deep = {}; var cur = deep;
  for (var i = 0; i < 30; i++) { cur.next = { ad: 1 }; cur = cur.next; }
  var r = load().api.Purifier.purify(JSON.stringify(deep));
  assert.strictEqual(r.changed, true);
  assert.strictEqual(r.stats.truncated, true);
});

console.log('\n=== 模块四 / 规则判定层 ===');
it('PASS_HOSTS 优先于素材主机（wxa.wxs.qq.com 放行）', function () {
  var c = load().api.Matcher.classify('https://wxa.wxs.qq.com/images/wxapp/xmark_black.png', {});
  assert.strictEqual(c.action, 'pass');
});
it('广告素材桶 → creative', function () {
  var c = load().api.Matcher.classify('https://wximg.wxs.qq.com/141/20204/snscosdownload/SZ&posid=5060180989186180', {});
  assert.strictEqual(c.action, 'creative');
});
it('posid 参数（微信素材域）→ creative', function () {
  var c = load().api.Matcher.classify('https://wximg.wxs.qq.com/a.jpg?fileid=x&posid=123', {});
  assert.strictEqual(c.action, 'creative');
});
it('非微信域的 posid 参数不误伤', function () {
  var c = load().api.Matcher.classify('https://img.example.com/a.jpg?fileid=x&posid=123', {});
  assert.strictEqual(c.action, 'pass');
});
it('哈啰 adx.ssp.show → adapi', function () {
  var c = load().api.Matcher.classify('https://api.hellobike.com/api?adx.ssp.show&x=1', {});
  assert.strictEqual(c.action, 'adapi');
});
it('车来了 flowPos/listByPos → adapi', function () {
  var c = load().api.Matcher.classify('https://api.chelaile.net.cn/goocity/flowPos/listByPos?city=0755', {});
  assert.strictEqual(c.action, 'adapi');
});
it('曝光上报先于素材判定 → report', function () {
  var c = load().api.Matcher.classify('https://wximg.wxs.qq.com/adx.ssp.callback?imp=1', {});
  assert.strictEqual(c.action, 'report');
});
it('微信核心业务域名放行', function () {
  ['https://servicewechat.com/pkg.wxapkg', 'https://api.weixin.qq.com/cgi-bin/token',
   'https://qlogo.cn/a.jpg', 'https://wxa.wxs.qq.com/images/wxapp/linear_gradient.png'].forEach(function (u) {
    assert.strictEqual(load().api.Matcher.classify(u, {}).action, 'pass', u);
  });
});
it('extraDomains / extraApis / extraHosts 生效', function () {
  var api = load({ argument: 'domains=api.myshop.com&apis=/v1/promoad&hosts=cdn.myad.com' }).api;
  assert.strictEqual(api.Matcher.classify('https://api.myshop.com/home', {}).action, 'adapi');
  assert.strictEqual(api.Matcher.classify('https://x.com/v1/promoad?id=1', {}).action, 'adapi');
  assert.strictEqual(api.Matcher.classify('https://cdn.myad.com/banner.png', {}).action, 'creative');
});

console.log('\n=== 模块五 / 任务调度层 ===');
it('http-request：素材只调用一次 $done 且带 response', function () {
  var r = load({
    type: 'http-request',
    request: { url: 'https://wximg.wxs.qq.com/141/20204/snscosdownload/x', method: 'GET', headers: {} }
  });
  assert.strictEqual(r.done.length, 1);
  assert.strictEqual(r.done[0].response.status, 200);
  assert.strictEqual(r.done[0].response.headers['Content-Type'], 'image/gif');
});
it('http-request：非广告请求 $done({})', function () {
  var r = load({
    type: 'http-request',
    request: { url: 'https://api.hellobike.com/api?user.order.list', method: 'POST', headers: {} }
  });
  assert.strictEqual(r.done.length, 1);
  eq(r.done[0], {});
});
it('http-response：JSON 净化后写回 body + 新 headers', function () {
  var body = JSON.stringify({ code: 0, data: { city: 'SZ', adList: [1], banner: {} } });
  var r = load({
    type: 'http-response',
    request: { url: 'https://api.hellobike.com/api?home.page', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length), 'X-Trace': 'abc' }, body: body }
  });
  assert.strictEqual(r.done.length, 1);
  var o = JSON.parse(r.done[0].body);
  assert.strictEqual(o.data.city, 'SZ');
  assert.strictEqual('adList' in o.data, false);
  assert.strictEqual(r.done[0].headers['X-Trace'], 'abc');
  assert.strictEqual(r.done[0].headers['Content-Length'], undefined);
});
it('http-response：广告接口响应强制置空', function () {
  var r = load({
    type: 'http-response',
    request: { url: 'https://api.hellobike.com/api?adx.ssp.show', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{"adList":[{"id":1}]}' }
  });
  var o = JSON.parse(r.done[0].body);
  eq(o.data.ads, []);
  assert.strictEqual(o.hasAd, false);
});
it('http-response：图片 Content-Type 不处理', function () {
  var r = load({
    type: 'http-response',
    request: { url: 'https://x.com/a.png', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'image/png' }, body: 'fakebinary' }
  });
  eq(r.done[0], {});
});
it('http-response：畸形 JSON 降级放行，不抛异常', function () {
  var r = load({
    type: 'http-response',
    request: { url: 'https://x.com/api', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{"adList": [oops' }
  });
  eq(r.done[0], {});
});
it('generic（面板手动运行）无副作用且恰好一次 $done', function () {
  var r = load({ type: 'generic' });
  assert.strictEqual(r.done.length, 1);
  eq(r.done[0], {});
});
it('log=1 输出命中原因', function () {
  var r = load({
    argument: 'log=1', type: 'http-request',
    request: { url: 'https://api.hellobike.com/api?adx.ssp.show', headers: {} }
  });
  assert.strictEqual(r.logs.length >= 1, true);
  assert.ok(/\[wxad\] adapi/.test(r.logs.join('\n')));
});

console.log('\n' + (process.exitCode ? 'FAILED' : 'ALL PASS') + ' — ' + passed + ' cases\n');
