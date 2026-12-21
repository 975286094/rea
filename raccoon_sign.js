/* 小浣熊自动签到（纯 cron，不需要 MITM、不打开 app、不换号）
 * 机制：GET /api/web/office/v3/setting_info 时服务端按北京时间业务日幂等发放积分。
 * 凭据：$argument = phone=手机号&password=密码 （或 token=完整JWT）
 * token 缓存在 $persistentStore，exp 前 5 分钟自动 /refresh，无 refresh 则重新登录。
 * Loon 标准 API：$httpClient / $persistentStore / $notification / $done
 */
var _A = (function (s) {
  var o = {};
  // Loon 不同版本：$argument 可能是 "phone=x&password=y" 字符串，也可能是对象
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
var TS_KEY = "raccoon_sign_tokens";
var ENC_KEY = "senseraccoon2023";

/* ---------- AES-128-CFB（无 padding，iv 拼密文前 base64），等价 CryptoJS ---------- */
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
function loadTokens() {
  try { return JSON.parse($persistentStore.read(TS_KEY) || "null"); } catch (e) { return null; }
}
function saveTokens(access, refresh) {
  $persistentStore.write(JSON.stringify({ access: access, refresh: refresh || "", at: Date.now() }), TS_KEY);
}
function http(method, url, body, headers, cb) {
  var opt = { url: url, headers: headers || {}, timeout: 25 };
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
function login(cb) {
  if (!_A.phone || !_A.password) return cb(new Error("未配置 phone/password"), null);
  var body = JSON.stringify({
    nation_code: _A.nation || "86",
    phone: encryptField(_A.phone),
    password: encryptField(_A.password)
  });
  http("POST", AUTH + "/login_with_password", body, { "Content-Type": "application/json" }, function (e, d) {
    if (e) return cb(e, null);
    if (!d || !d.access_token) return cb(new Error("登录失败"), null);
    saveTokens(d.access_token, d.refresh_token);
    cb(null, d.access_token);
  });
}
function refresh(cb) {
  var t = loadTokens();
  if (!t || !t.refresh) return login(cb);
  http("POST", AUTH + "/refresh", JSON.stringify({ refresh_token: t.refresh }),
    { "Content-Type": "application/json" }, function (e, d) {
      if (e || !d || !d.access_token) return login(cb);
      saveTokens(d.access_token, d.refresh_token || t.refresh);
      cb(null, d.access_token);
    });
}
function ensureToken(cb) {
  if (_A.token) return cb(null, _A.token.replace(/^Bearer\s+/i, ""));
  var t = loadTokens();
  if (!t || !t.access) return login(cb);
  var exp = jwtExp(t.access);
  if (exp && exp < Date.now() + 300000) return refresh(cb);
  cb(null, t.access);
}

/* ---------- 主流程：触发发放 → 核对今日账单 → 查余额 ---------- */
function beijingToday() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }
function run() {
  ensureToken(function (e, token) {
    if (e) return finish(false, "签到失败", e.message, "");
    var h = { Accept: "application/json", Authorization: "Bearer " + token,
      "X-Client-Platform": "desktop-windows", "X-Client-Version": "v1.0.0", "X-Raccoon-Language": "zh" };
    http("GET", BASE + "/api/web/office/v3/setting_info", undefined, h, function (e1, info) {
      var st = info && info.daily_point_claim ? info.daily_point_claim.status : "?";
      var pts = info && info.daily_point_claim ? info.daily_point_claim.points : "?";
      http("GET", BASE + "/api/web/points/v1/bills?paging.limit=20&paging.offset=0", undefined,
        { Accept: "application/json", Authorization: "Bearer " + token }, function (e2, bills) {
          var sum = 0, names = [], today = beijingToday();
          var items = (bills && bills.items) || [];
          for (var i = 0; i < items.length; i++) {
            var it = items[i], p = Number(it.points || 0);
            if (p > 0 && String(it.created_at || "").slice(0, 10) === today) {
              sum += p; names.push((it.event_name || "积分") + " +" + p);
            }
          }
          http("GET", BASE + "/api/web/points/v1/balance", undefined,
            { Accept: "application/json", Authorization: "Bearer " + token }, function (e3, bal) {
              var avail = bal ? Number(bal.available_points) : NaN;
              var title = sum > 0 ? "小浣熊签到成功" : "小浣熊签到";
              var sub = "今日 +" + sum + " · " + (isNaN(avail) ? "余额未知" : "余额 " + avail);
              var body = "状态 " + st + " · 应发 " + pts + " 分" +
                (names.length ? "；" + names.join("；") : "") +
                (e1 ? "；发放接口: " + e1.message : "") +
                (e2 ? "；账单: " + e2.message : "");
              finish(sum > 0, title, sub, body);
            });
        });
    });
  });
}
function finish(ok, title, sub, body) {
  console.log("[xhsb-sign] " + JSON.stringify({ ok: ok, title: title, sub: sub, body: body }));
  if (typeof $notification !== "undefined" && $notification.post) $notification.post(title, sub, body);
  $done({});
}
run();
