/**
 * wxad-loon-response.js 本地自测（Node.js，零依赖）
 * 运行：node test-loon.js
 * 覆盖：配置解析 / JSON 净化 / 保护名单 / aggressive 模式 / 降级放行 /
 *       Loon http-response 的 $done 契约（无 $script）。
 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var vm = require('vm');

var SRC = fs.readFileSync(__dirname + '/wxad-loon-response.js', 'utf8');

function load(opts) {
  opts = opts || {};
  var calls = [], logs = [];
  var sandbox = {
    console: { log: function () { logs.push(Array.prototype.join.call(arguments, ' ')); } },
    JSON: JSON, Object: Object, Array: Array, String: String, Number: Number,
    RegExp: RegExp, parseInt: parseInt, decodeURIComponent: decodeURIComponent,
    $argument: opts.argument || '',
    $done: function (v) { calls.push(v === undefined ? {} : v); },
    module: { exports: {} }
  };
  // 注意：故意不注入 $script —— Loon 不提供
  if (opts.request) sandbox.$request = opts.request;
  if (opts.response) sandbox.$response = opts.response;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'wxad-loon-response.js' });
  return { done: calls, logs: logs, api: sandbox.module.exports };
}

var passed = 0;
function eq(a, b, msg) { assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg); }
function it(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; }
}
function resp(body, ct) {
  return { status: 200, headers: { 'Content-Type': ct || 'application/json', 'X-Trace': 'abc' }, body: body };
}

console.log('\n=== 配置层 ===');
it('默认 mode=normal', function () {
  assert.strictEqual(load().api.Config.get().mode, 'normal');
});
it('mode=off 全放行（只调一次 $done({})）', function () {
  var r = load({ argument: 'mode=off', response: resp('{"adList":[1]}'), request: { url: 'https://x.com/api' } });
  assert.strictEqual(r.done.length, 1);
  eq(r.done[0], {});
});
it('$argument 支持对象形态（Loon 可扩展）', function () {
  var r = load({ argument: { mode: 'normal', log: '1', keys: 'myAd' } });
  assert.strictEqual(r.api.Config.get().log, '1');
  eq(r.api.Config.extraKeys(), ['myad']);
});

console.log('\n=== JSON 净化 ===');
it('删除嵌套广告键，保留业务键', function () {
  var body = JSON.stringify({ code: 0, data: { city: '深圳', busList: [{ line: 'M123' }], adList: [1], banner: {}, config: { timeout: 30, adUnitId: 'x' } } });
  var r = load({ response: resp(body) });
  var o = JSON.parse(r.done[0].body);
  assert.strictEqual(o.data.city, '深圳');
  assert.strictEqual(o.data.busList[0].line, 'M123');
  assert.strictEqual(o.data.config.timeout, 30);
  assert.strictEqual('adList' in o.data, false);
  assert.strictEqual('banner' in o.data, false);
  assert.strictEqual('adUnitId' in o.data.config, false);
});
it('保护名单：address/adcode/xmark/feedback 不删', function () {
  var body = JSON.stringify({ address: '科技园', adcode: '440305', adapter: 'v2', xmark_black: 'close.png', feedback_icon: 'f.png', ads: [] });
  var o = JSON.parse(load({ response: resp(body) }).done[0].body);
  ['address', 'adcode', 'adapter', 'xmark_black', 'feedback_icon'].forEach(function (k) {
    assert.strictEqual(k in o, true, k);
  });
  assert.strictEqual('ads' in o, false);
});
it('驼峰 adInfo 命中，小写 adcode 不命中', function () {
  var p = load().api.Purifier;
  assert.strictEqual(p.isAdKey('adInfo'), true);
  assert.strictEqual(p.isAdKey('ad_list'), true);
  assert.strictEqual(p.isAdKey('adcode'), false);
  assert.strictEqual(p.isAdKey('address'), false);
});
it('aggressive 额外清弹窗键与整条广告卡片', function () {
  var body = JSON.stringify({ items: [{ id: 1, title: '车来了' }, { isAd: true, title: '广告' }], popup: { show: true }, city: 'SZ' });
  var o = JSON.parse(load({ argument: 'mode=aggressive', response: resp(body) }).done[0].body);
  assert.strictEqual(o.items.length, 1);
  assert.strictEqual(o.items[0].title, '车来了');
  assert.strictEqual('popup' in o, false);
  assert.strictEqual(o.city, 'SZ');
});
it('自定义 keys 生效', function () {
  var body = JSON.stringify({ myAd: 1, city: 'SZ' });
  var o = JSON.parse(load({ argument: 'keys=myAd', response: resp(body) }).done[0].body);
  assert.strictEqual('myAd' in o, false);
  assert.strictEqual(o.city, 'SZ');
});

console.log('\n=== $done 契约 / 降级 ===');
it('非 JSON Content-Type 原样放行', function () {
  var r = load({ response: resp('fakebinary', 'image/png') });
  eq(r.done[0], {});
});
it('畸形 JSON 降级放行，不抛异常', function () {
  var r = load({ response: resp('{"adList": [oops') });
  eq(r.done[0], {});
});
it('超大 body 降级放行', function () {
  var r = load({ response: resp('{"adList":' + 'x'.repeat(2 * 1024 * 1024) + '}') });
  eq(r.done[0], {});
});
it('净化后过滤掉 Content-Length / Content-Encoding，保留 X-Trace', function () {
  var body = JSON.stringify({ adList: [1], city: 'SZ' });
  var r = load({ response: resp(body) });
  assert.strictEqual(r.done[0].headers['X-Trace'], 'abc');
  assert.strictEqual(r.done[0].headers['Content-Length'], undefined);
});
it('log=1 输出命中日志', function () {
  var r = load({ argument: 'log=1', response: resp('{"adList":[1]}'), request: { url: 'https://x.com/api' } });
  assert.ok(/\[wxad-loon\] purified/.test(r.logs.join('\n')));
});
it('无广告键的 JSON 不改写（只调一次 $done({})）', function () {
  var r = load({ response: resp('{"code":0,"city":"SZ"}') });
  eq(r.done[0], {});
});

console.log('\n' + (process.exitCode ? 'FAILED' : 'ALL PASS') + ' — ' + passed + ' cases\n');
