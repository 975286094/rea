/*
 * MEEFF 会员字段嗅探器 — Surge http-response 观察脚本（只读，不改包）
 * ------------------------------------------------------------------
 * 用途：首次部署时挂在 api.meeff.com 上，把真实响应里所有"疑似会员字段"
 *       的完整路径和值写入 $persistentStore，并推送一条通知。
 *       根据嗅探结果，可把 meeff_vip.js 的 ROOTS 词根表精调到真机实际字段。
 * 特性：全程 $done({}) 原样放行，不修改任何响应；按字段路径去重，避免刷屏。
 * ------------------------------------------------------------------
 */
var SNIFF_KEY = 'meeff_sniffed_fields';
var MAX_DEPTH = 14;
var ROOTS = ['vip','premium','membership','membertype','subscrib','ticket',
             'pass','grade','tier','level','plan','paid','pro','ruby','item'];
var hits = [];

function cn(s) { return String(s).toLowerCase().replace(/[\-_]/g, ''); }
function isSuspect(k) {
  var n = cn(k);
  for (var i = 0; i < ROOTS.length; i++) if (n.indexOf(ROOTS[i]) >= 0) return true;
  return false;
}
function walk(node, path, depth) {
  if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (var i = 0; i < node.length; i++) walk(node[i], path + '[' + i + ']', depth + 1);
    return;
  }
  var keys = Object.keys(node);
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j], p = path ? path + '.' + k : k;
    if (isSuspect(k)) hits.push(p + '=' + JSON.stringify(node[k]));
    else walk(node[k], p, depth + 1);
  }
}
try {
  if ($response.body) {
    var obj = JSON.parse($response.body);
    walk(obj, '', 0);
  }
} catch (e) { hits.push('parse-error: ' + e); }
if (hits.length) {
  var prev = $persistentStore.read(SNIFF_KEY) || '';
  var merged = {};
  (prev + '\n' + hits.join('\n')).split('\n').forEach(function (l) {
    if (l) merged[l.split('=')[0]] = l;
  });
  var lines = Object.keys(merged).map(function (k) { return merged[k]; });
  $persistentStore.write(lines.slice(0, 120).join('\n').slice(0, 8000), SNIFF_KEY);
  var fresh = hits.filter(function (h) { return prev.indexOf(h.split('=')[0]) < 0; });
  if (fresh.length) $notification.post('MEEFF 字段嗅探', fresh.length + ' 个新字段', fresh.slice(0, 10).join('\n'));
  console.log('[MEEFF SNIFF] ' + hits.join(' | '));
}
$done({}); // 永远原样放行
