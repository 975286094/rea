/*
 * MEEFF 会员解锁 — Surge http-response 脚本  v2.0（真机字段精确版）
 * ------------------------------------------------------------------
 * v2 更新（2026-12-02 真机抓包一手证据）：
 *   1. 新增 EXACT 精确字段表，直接命中 MEEFF 真实会员字段
 *   2. 修复词根 bug：subscrip 覆盖 subscription（subscribe/subscription 拼写不同）
 *   3. 排除 ruby/quota/itemCount 等服务端权威字段，避免误伤
 *
 * 真实字段来源：GET api.meeff.com/user/info/v1/ 响应 user 对象
 *   isVipUser / isVipTrialUser / hasActiveSubscription / isAdBlockByLogic
 *
 * 环境：Surge JSC 脚本引擎（纯 ES5）。
 * ------------------------------------------------------------------
 */
var LOG_KEY = 'meeff_vip_fields';
var NOTIFIED_KEY = 'meeff_vip_notified';
var MAX_DEPTH = 14;

function lc(s) { return String(s).toLowerCase(); }
function cn(s) { return lc(s).replace(/[\-_]/g, ''); }

// 【精确字段表】MEEFF 真实会员字段（cn() 规范化后匹配）
var EXACT = {
  isvipuser: true,               // VIP 主标志
  isviptrialuser: true,          // VIP 试用
  hasactivesubscription: true,   // 订阅校验
  isadblockbylogic: true         // 广告拦截逻辑（去广告）
};

// 【词根兜底】覆盖其它接口/未来版本。修正 subscription 拼写。
var ROOTS = [
  'vip', 'premium', 'membership', 'membertype',
  'subscrip', 'subscrib',       // subscrip=subscription, subscrib=subscribe
  'ticket', 'haspaid', 'ispaid', 'ispro'
];
var EXCLUDE = [
  'ruby', 'ads', 'advert', 'recommend', 'friendcount', 'likecount',
  'matchcount', 'report', 'block', 'badge', 'notification',
  'quota', 'itemcount', 'expiringruby'   // v2: 服务端权威配额/货币，不动
];
function isTimeField(k) {
  return /expire|until|endtime|endat|validto|duedate|period|expiry/.test(cn(k));
}
function isMemberField(k) {
  var n = cn(k);
  if (EXACT[n] !== undefined) return false;  // 已由精确表处理
  for (var i = 0; i < EXCLUDE.length; i++) if (n.indexOf(EXCLUDE[i]) >= 0) return false;
  for (var j = 0; j < ROOTS.length; j++) if (n.indexOf(ROOTS[j]) >= 0) return true;
  return false;
}
function upgrade(k, v) {
  var n = cn(k);
  if (v === null || v === undefined) return v;
  if (typeof v === 'boolean') return true;
  if (typeof v === 'number') {
    if (isTimeField(k)) return 4102444800;
    if (/^(is|has)/.test(n)) return 1;
    if (/grade|tier|type|level/.test(n)) return 3;
    if (v === 0) return 1;
    return v;
  }
  if (typeof v === 'string') {
    if (isTimeField(k) || /^\d{4}-\d{2}-\d{2}/.test(v)) return '2099-12-31T23:59:59Z';
    if (/^(false|0|free|none|no|n|basic|normal)$/.test(lc(v))) return 'PLUS';
    return v;
  }
  return v;
}

var hits = [];
function walk(node, path, depth) {
  if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (var i = 0; i < node.length; i++) node[i] = walk(node[i], path + '[' + i + ']', depth + 1);
    return node;
  }
  var keys = Object.keys(node);
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j];
    var p = path ? path + '.' + k : k;
    var nk = cn(k);
    var before = node[k];
    if (EXACT[nk] !== undefined) {
      var target = EXACT[nk];
      if (before !== target) {
        node[k] = target;
        hits.push(p + ' : ' + JSON.stringify(before) + ' -> ' + JSON.stringify(target));
      }
    } else if (isMemberField(k)) {
      var after = upgrade(k, before);
      if (after !== before) {
        node[k] = after;
        hits.push(p + ' : ' + JSON.stringify(before) + ' -> ' + JSON.stringify(after));
      }
    } else {
      node[k] = walk(node[k], p, depth + 1);
    }
  }
  return node;
}

try {
  // 【v2.1 关键修复】只处理真正带会员字段的接口，其它一律秒放行，
  // 杜绝登录/初始化接口被脚本卡住导致 App 进不去页面。
  var reqUrl = ($request && $request.url) ? $request.url : '';
  if (reqUrl.indexOf('/user/info') < 0 && reqUrl.indexOf('/user/me') < 0) {
    $done({});
  } else {
  var body = $response.body;
  if (!body) { $done({}); }
  else {
    var obj = JSON.parse(body);
    var out = walk(obj, '', 0);
    if (hits.length) {
      var notified = $persistentStore.read(NOTIFIED_KEY) || '';
      var fresh = [];
      for (var x = 0; x < hits.length; x++) {
        var fieldPath = hits[x].split(' : ')[0];
        if (notified.indexOf(fieldPath) < 0) fresh.push(hits[x]);
      }
      var prev = $persistentStore.read(LOG_KEY) || '';
      $persistentStore.write((hits.join('\n') + '\n---\n' + prev).slice(0, 4000), LOG_KEY);
      if (fresh.length) {
        $notification.post('MEEFF 会员解锁 · 命中', fresh.length + ' 项已提升', fresh.slice(0, 10).join('\n'));
        $persistentStore.write((notified + '|' + fresh.map(function (s) { return s.split(' : ')[0]; }).join('|')).slice(0, 4000), NOTIFIED_KEY);
      }
      console.log('[MEEFF VIP] ' + hits.join(' | '));
      $done({ body: JSON.stringify(out) });
    } else {
      $done({});
    }
  }
  }
} catch (e) {
  console.log('[MEEFF VIP] error: ' + e);
  $done({});
}
