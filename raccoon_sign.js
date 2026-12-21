/* 小浣熊自动签到 - 多账号版（纯 cron，不需要 MITM、不打开 app、不换号）
 * 机制：GET /api/web/office/v3/setting_info 时服务端按北京时间业务日幂等发放积分。
 * 凭据：$argument = accounts=名字:手机号:密码或JWT,名字2:手机号2:JWT2
 *   - 第三段以 eyJ 开头视为 JWT token 直填（无需密码，如旧号）
 *   - 否则视为密码（走登录，token 自动缓存 + /refresh 续期）
 * 也兼容单账号 phone=&password=&token= 老写法。
 */
var _A = (function (s) {
  var o = {};
  if (s && typeof s === "object") {
    for (var k in s) if (s.hasOwnProperty(k)) o[k] = String(s[k]);
    return o;
  }
  String(s || "").split(/[&|]/).forEach(function (p) {
    var i = p.indexOf("=");
    if (i > 0) {
      var k = p.slice(0, i).trim(), v = p.slice(i + 1).trim();
      if (v && v !== "none" && v !== "REPLACE_ME") o[k] = v;
    }
  });
  return o;
})(typeof $argument !== "undefined" ? $argument : "");

var AUTH = "https://xiaohuanxiong.com/api/web/auth/v1";
var BASE = "https://xiaohuanxiong.com";
var TS_PREFIX = "raccoon_sign_tokens_";
var ENC_KEY = "senseraccoon2023";

/* 解析账号列表 */
function parseAccounts() {
  var out = [];
  if (_A.accounts) {
    String(_A.accounts).split(/[,，]/).forEach(function (seg, idx) {
      var p = seg.split(":");
      if (p.length < 3) return;
      var name = p[0].trim(), phone = p[1].trim(), cred = p.slice(2).join(":").trim();
      if (!phone || !cred) return;
      out.push({ name: name || ("账号" + (idx + 1)), phone: phone, cred: cred,
        token: cred.indexOf("eyJ") === 0 ? cred : "", password: cred.indexOf("eyJ") === 0 ? "" : cred });
    });
  } else if (_A.phone) {
    out.push({ name: "主号", phone: _A.phone,
      token: _A.token || "", password: _A.password || "", cred: _A.token || _A.password || "" });
  }
  return out;
}

/* ---------- AES-128-CFB（无 padding，iv 拼密文前 base64） ---------- */
function gfMul(a, b) {
  var r = 0;
  while (b) {
    if (b & 1) r ^= a;
    var hi = a & 0x80;
    a = ((a << 1) & 0xff) ^ (hi ? 0x1b : 0);
    b >>= 1;
  }
  return r;
}
function gfInv(x) {
  if (!x) return 0;
  var r = 1;
  for (var e = 0; e < 8; e++) {
    if ((254 >> e) & 1) r = gfMul(r, x);
    x = gfMul(x, x);
  }
  return r;
}
function rotl(x, n) { return ((x << n) | (x >> (8 - n))) & 0xff; }
var SBOX = (function () {
  var s = new Uint8Array(256);
  for (var i = 0; i < 256; i++) {
    var v = gfInv(i);
    s[i] = v ^ rotl(v, 1) ^ rotl(v, 2) ^ rotl(v, 3) ^ rotl(v, 4) ^ 0x63;
  }
  return s;
})();
function expandKey(k) {
  var w = new Uint8Array(176), i;
  for (i = 0; i < 16; i++) w[i] = k[i];
  var rcon = 1;
  for (i = 16; i < 176; i += 4) {
    var t0 = w[i - 4], t1 = w[i - 3], t2 = w[i - 2], t3 = w[i - 1];
    if (i % 16 === 0) {
      var t = t0;
      t0 = SBOX[t1] ^ rcon; t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[t];
      rcon = gfMul(rcon, 2);
    }
    w[i] = w[i - 16] ^ t0; w[i + 1] = w[i - 15] ^ t1;
    w[i + 2] = w[i - 14] ^ t2; w[i + 3] = w[i - 13] ^ t3;
  }
  return w;
}
function encBlock(w, b) {
  var j, t;
  for (j = 0; j < 16; j++) b[j] ^= w[j];
  for (var round = 1; round <= 10; round++) {
    for (j = 0; j < 16; j++) b[j] = SBOX[b[j]];
    t = b[1]; b[1] = b[5]; b[5] = b[9]; b[9] = b[13]; b[13] = t;
    t = b[2]; b[2] = b[10]; b[10] = t; t = b[6]; b[6] = b[14]; b[14] = t;
    t = b[15]; b[15] = b[11]; b[11] = b[7]; b[7] = b[3]; b[3] = t;
    if (round < 10) {
      for (var c = 0; c < 4; c++) {
        var i = c * 4, a0 = b[i], a1 = b[i + 1], a2 = b[i + 2], a3 = b[i + 3];
        var x = a0 ^ a1 ^ a2 ^ a3;
        b[i] ^= x ^ gfMul(a0 ^ a1, 2);
        b[i + 1] ^= x ^ gfMul(a1 ^ a2, 2);
        b[i + 2] ^= x ^ gfMul(a2 ^ a3, 2);
        b[i + 3] ^= x ^ gfMul(a3 ^ a0, 2);
      }
    }
    for (j = 0; j < 16; j++) b[j] ^= w[round * 16 + j];
  }
}
function utf8Bytes(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xd800 && c <= 0xdbff) {
      var c2 = s.charCodeAt(++i);
      c = 0x10000 | ((c - 0xd800) << 10) | (c2 - 0xdc00);
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}
var B64T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i += 3) {
    var n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += B64T[(n >> 18) & 63] + B64T[(n >> 12) & 63] +
      (i + 1 < bytes.length ? B64T[(n >> 6) & 63] : "=") +
      (i + 2 < bytes.length ? B64T[n & 63] : "=");
  }
  return out;
}
function encryptField(plain) {
  var key = expandKey(utf8Bytes(ENC_KEY)), pt = utf8Bytes(plain);
  var iv = new Uint8Array(16);
  for (var i = 0; i < 16; i++) iv[i] = Math.floor(Math.random() * 256);
  var out = new Uint8Array(16 + pt.length);
  for (i = 0; i < 16; i++) out[i] = iv[i];
  var prev = iv;
  for (var off = 0; off < pt.length; off += 16) {
    var ks = prev.slice(0);
    encBlock(key, ks);
    var n = Math.min(16, pt.length - off), ct = new Uint8Array(16);
    for (i = 0; i < n; i++) { ct[i] = pt[off + i] ^ ks[i]; out[16 + off + i] = ct[i]; }
    prev = ct;
  }
  return b64(out);
}

/* ---------- 工具 ---------- */
function jwtExp(token) {
  try {
    var p = token.split(".");
    if (p.length < 2) return 0;
    var b = p[1].replace(/-/g, "+").replace(/_/g, "/");
    b += "===".slice((b.length + 3) % 4);
    var json = decodeURIComponent(atob(b).split("").map(function (c) {
      return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
    }).join(""));
    return Number(JSON.parse(json).exp || 0) * 1000;
  } catch (e) { return 0; }
}
function loadTokens(acc) {
  try { return JSON.parse($persistentStore.read(TS_PREFIX + acc.name) || "null"); } catch (e) { return null; }
}
function saveTokens(acc, access, refresh) {
  $persistentStore.write(JSON.stringify({ access: access, refresh: refresh || "", at: Date.now() }), TS_PREFIX + acc.name);
}
function http(method, url, body, headers, cb) {
  var opt = { url: url, headers: headers || {}, timeout: 25000, node: "DIRECT" };
  if (body !== undefined) opt.body = body;
  var fn = method === "POST" ? $httpClient.post : $httpClient.get;
  fn(opt, function (err, resp, data) {
    if (err) return cb(new Error("网络失败: " + err), null);
    if (!resp || resp.status !== 200) return cb(new Error("HTTP " + (resp ? resp.status : 0)), null);
    var j;
    try { j = JSON.parse(data); } catch (e) { return cb(new Error("响应解析失败"), null); }
    if (typeof j.code === "number" && j.code !== 0) return cb(new Error(j.message || ("code=" + j.code)), null);
    cb(null, j.data !== undefined && j.data !== null ? j.data : j);
  });
}
function login(acc, cb) {
  if (!acc.phone || !acc.password) return cb(new Error("未配置手机号/密码"), null);
  var body = JSON.stringify({
    nation_code: _A.nation || "86",
    phone: encryptField(acc.phone),
    password: encryptField(acc.password)
  });
  http("POST", AUTH + "/login_with_password", body, { "Content-Type": "application/json" }, function (e, d) {
    if (e) return cb(e, null);
    if (!d || !d.access_token) return cb(new Error("登录失败"), null);
    saveTokens(acc, d.access_token, d.refresh_token);
    cb(null, d.access_token);
  });
}
function refresh(acc, cb) {
  var t = loadTokens(acc);
  if (!t || !t.refresh) return login(acc, cb);
  http("POST", AUTH + "/refresh", JSON.stringify({ refresh_token: t.refresh }),
    { "Content-Type": "application/json" }, function (e, d) {
      if (e || !d || !d.access_token) return login(acc, cb);
      saveTokens(acc, d.access_token, d.refresh_token || t.refresh);
      cb(null, d.access_token);
    });
}
function ensureToken(acc, cb) {
  // JWT 直填账号：检查过期，过期则提示重抓（无 refresh_token 无法续）
  if (acc.token) {
    var exp = jwtExp(acc.token);
    if (exp && exp < Date.now() + 300000) return cb(new Error("直填 token 已过期，需重新抓取"), null);
    return cb(null, acc.token.replace(/^Bearer\s+/i, ""));
  }
  var t = loadTokens(acc);
  if (!t || !t.access) return login(acc, cb);
  var e2 = jwtExp(t.access);
  if (e2 && e2 < Date.now() + 300000) return refresh(acc, cb);
  cb(null, t.access);
}

/* ---------- 单账号签到 ---------- */
function beijingToday() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }
function signOne(acc, cb) {
  ensureToken(acc, function (e, token) {
    if (e) return cb({ name: acc.name, ok: false, line: acc.name + " ✗ " + e.message });
    var h = { Accept: "application/json", Authorization: "Bearer " + token,
      "X-Client-Platform": "desktop-windows", "X-Client-Version": "v1.0.0", "X-Raccoon-Language": "zh" };
    http("GET", BASE + "/api/web/office/v3/setting_info", undefined, h, function (e1, info) {
      var st = info && info.daily_point_claim ? info.daily_point_claim.status : "?";
      var pts = info && info.daily_point_claim ? info.daily_point_claim.points : "?";
      http("GET", BASE + "/api/web/points/v1/bills?paging.limit=20&paging.offset=0", undefined,
        { Accept: "application/json", Authorization: "Bearer " + token }, function (e2, bills) {
          var sum = 0, today = beijingToday(), items = (bills && bills.items) || [];
          for (var i = 0; i < items.length; i++) {
            var it = items[i], p = Number(it.points || 0);
            if (p > 0 && String(it.created_at || "").slice(0, 10) === today) sum += p;
          }
          http("GET", BASE + "/api/web/points/v1/balance", undefined,
            { Accept: "application/json", Authorization: "Bearer " + token }, function (e3, bal) {
              var avail = bal ? Number(bal.available_points) : NaN;
              var ok = sum > 0;
              var line = acc.name + " " + (ok ? "✓" : "·") + " 今日+" + sum +
                " · " + (isNaN(avail) ? "余额?" : "余额" + avail) +
                " [" + st + "/" + pts + "]" + (e1 ? " 发放Err:" + e1.message : "");
              cb({ name: acc.name, ok: ok, sum: sum, avail: avail, line: line });
            });
        });
    });
  });
}

/* ---------- 主流程：串行遍历账号 ---------- */
function run() {
  var accounts = parseAccounts();
  if (!accounts.length) return finish(false, "小浣熊签到失败", "未配置账号", "请在插件参数 accounts 填 名字:手机号:密码/JWT");
  var results = [], i = 0;
  (function next() {
    if (i >= accounts.length) {
      var total = 0, okCnt = 0;
      for (var k = 0; k < results.length; k++) { total += results[k].sum || 0; if (results[k].ok) okCnt++; }
      var title = okCnt > 0 ? "小浣熊签到成功" : "小浣熊签到";
      var sub = okCnt + "/" + accounts.length + " 号成功 · 共 +" + total;
      return finish(okCnt > 0, title, sub, results.map(function (r) { return r.line; }).join("；"));
    }
    signOne(accounts[i], function (r) { results.push(r); i++; next(); });
  })();
}
function finish(ok, title, sub, body) {
  console.log("[xhsb-sign] " + JSON.stringify({ ok: ok, title: title, sub: sub, body: body }));
  if (typeof $notification !== "undefined" && $notification.post) $notification.post(title, sub, body);
  $done({});
}
run();
