/*
 * Raccoon OpenAI Proxy — Loon 入口适配层（v4）
 *
 * 职责：把 Loon 的脚本事件（request / response / cron / generic）翻译成对 core.js 的调用。
 * core.js 与本文件在 Loon 里是**同一份脚本**（Loon 不支持 require），
 * 发布时由 build.py 把 core.js 内联到本文件顶部。
 *
 * Loon 关键语法差异（相对 Surge）：
 *   - 一律 $done({url, headers, body}) 改写请求；$done({response:{...}}) 回假响应
 *   - 不能 var 声明 $done / $request 等全局（会遮蔽）
 *   - 所有分支必须 $done 收尾，异常兜底 $done({})
 *   - Response 脚本必须由插件侧带 URL Guard
 */

/* ===== core.js 在此处内联（build.py 插入） ===== */
/* ===== core.js 内联 ===== */
/*
 * Raccoon OpenAI Proxy — Loon 多账号版（v4）
 *
 * 相对 Surge v3 的核心改动：
 *   1. token / catalog 缓存按「账号标识」隔离，多账号互不覆盖（v3 的致命 bug）
 *   2. 支持 $argument 里配置多账号：accounts=新号:13008815213:A12345678a,旧号:19964083769:token
 *      或单账号：phone=...&password=...（兼容旧写法）
 *   3. 路径前缀选择账号：/v1/a/<acct>/chat/completions 显式指定；/v1/chat/completions 用默认账号
 *   4. 请求失败自动切换到下一个可用账号（failover），并支持手动轮换
 *   5. 401 时自动 refresh / 重新登录后重试一次
 *
 * 所有平台 API 走 $httpClient / $persistentStore / $notification / $done，
 * Surge 与 Loon 通用（Loon 的 http-request 改写能力由外层适配，见 loon_adapter）。
 */
(function () {
  "use strict";

  /* ============ 常量 ============ */
  var BASE = "https://xiaohuanxiong.com";
  var AUTH = BASE + "/api/web/auth/v1";
  var LLM = BASE + "/api/web/llm/v2";
  var ENC_KEY = "senseraccoon2023";
  var NS = "raccoon_v4_";            // persistentStore key 前缀
  var CAT_TTL = 10 * 60 * 1000;
  var TOKEN_SAFE_MS = 120 * 1000;    // 距过期 <2 分钟即刷新

  // 实测可用的真实模型 id（2026-12-03 从 /model_catalog 拉取验证）
  var DEFAULT_MODEL = "sn-glm-5-3-flash";
  var FALLBACK_MODELS = [
    { id: "sn-glm-5-3-flash", name: "GLM-5.3 Flash" },
    { id: "sn-glm-5-3", name: "GLM-5.3" },
    { id: "sn-deepseek-v4-1-flash-1017", name: "DeepSeek V4.1 Flash" },
    { id: "sn-qwen4-max", name: "Qwen4 Max" },
    { id: "sn-kimi-k3-1-pro", name: "Kimi K3.1 Pro" },
    { id: "sn-sensenova-6-8-flash", name: "SenseNova 6.8 Flash" },
    { id: "sn-sensenova-6-8-flash-lite", name: "SenseNova 6.8 Flash Lite" },
    { id: "raccoon-090dd3", name: "Raccoon Work" }
  ];

  /* ============ AES-128-CFB（登录参数加密，与原脚本一致） ============ */
  function gfMul(a, b) {
    var r = 0;
    while (b) { if (b & 1) r ^= a; var hi = a & 0x80; a = (a << 1) & 0xff; if (hi) a ^= 0x1b; b >>= 1; }
    return r;
  }
  function gfInv(x) {
    if (!x) return 0;
    var r = 1;
    for (var e = 0; e < 8; e++) { if ((254 >> e) & 1) r = gfMul(r, x); x = gfMul(x, x); }
    return r;
  }
  function rotl(x, n) { return ((x << n) | (x >> (8 - n))) & 0xff; }
  var SBOX = (function () {
    var s = new Uint8Array(256);
    for (var i = 0; i < 256; i++) { var v = gfInv(i); s[i] = v ^ rotl(v, 1) ^ rotl(v, 2) ^ rotl(v, 3) ^ rotl(v, 4) ^ 0x63; }
    return s;
  })();
  function expandKey(k) {
    var w = new Uint8Array(176); w.set(k); var rcon = 1;
    for (var i = 16; i < 176; i += 4) {
      var t0 = w[i - 4], t1 = w[i - 3], t2 = w[i - 2], t3 = w[i - 1];
      if (i % 16 === 0) { var t = t0; t0 = SBOX[t1] ^ rcon; t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[t]; rcon = gfMul(rcon, 2); }
      w[i] = w[i - 16] ^ t0; w[i + 1] = w[i - 15] ^ t1; w[i + 2] = w[i - 14] ^ t2; w[i + 3] = w[i - 13] ^ t3;
    }
    return w;
  }
  function encBlock(w, b) {
    for (var j = 0; j < 16; j++) b[j] ^= w[j];
    for (var round = 1; round <= 10; round++) {
      for (j = 0; j < 16; j++) b[j] = SBOX[b[j]];
      var t = b[1]; b[1] = b[5]; b[5] = b[9]; b[9] = b[13]; b[13] = t;
      t = b[2]; b[2] = b[10]; b[10] = t; t = b[6]; b[6] = b[14]; b[14] = t;
      t = b[15]; b[15] = b[11]; b[11] = b[7]; b[7] = b[3]; b[3] = t;
      if (round < 10) {
        for (var c = 0; c < 4; c++) {
          var ii = c * 4, a0 = b[ii], a1 = b[ii + 1], a2 = b[ii + 2], a3 = b[ii + 3], x = a0 ^ a1 ^ a2 ^ a3;
          b[ii] ^= x ^ gfMul(a0 ^ a1, 2); b[ii + 1] ^= x ^ gfMul(a1 ^ a2, 2);
          b[ii + 2] ^= x ^ gfMul(a2 ^ a3, 2); b[ii + 3] ^= x ^ gfMul(a3 ^ a0, 2);
        }
      }
      for (j = 0; j < 16; j++) b[j] ^= w[round * 16 + j];
    }
  }
  function randomBytes(n) { var a = new Uint8Array(n); for (var i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256); return a; }
  function utf8Bytes(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff) {
        var c2 = s.charCodeAt(++i); c = 0x10000 | ((c - 0xd800) << 10) | (c2 - 0xdc00);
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
        (i + 1 < bytes.length ? B64T[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64T[n & 63] : "=");
    }
    return out;
  }
  function encryptField(plain) {
    var key = expandKey(utf8Bytes(ENC_KEY)), pt = utf8Bytes(plain), iv = randomBytes(16);
    var out = new Uint8Array(16 + pt.length); out.set(iv); var prev = iv;
    for (var off = 0; off < pt.length; off += 16) {
      var ks = prev.slice(0); encBlock(key, ks);
      var n = Math.min(16, pt.length - off), ctBlock = new Uint8Array(16);
      for (var i = 0; i < n; i++) { ctBlock[i] = pt[off + i] ^ ks[i]; out[16 + off + i] = ctBlock[i]; }
      prev = ctBlock;
    }
    return b64(out);
  }

  /* ============ 参数解析 ============ */
  // $argument 支持两种写法：
  //   多账号：accounts=name1:phone1:pwd1|token1,name2:phone2:pwd2,name3:phone3:token3
  //   单账号：nation=86&phone=...&password=...（兼容 v3）
  function parseArg(s) {
    var o = { accounts: [] };
    if (!s) return o;
    // 先把 accounts 段抠出来，避免里面的 & 被误切
    var m = /accounts=([^&]+)/.exec(s);
    if (m) {
      var raw = decodeURIComponent(m[1]);
      raw.split(/[;,]/).forEach(function (item) {
        item = item.trim(); if (!item) return;
        var parts = item.split(":");
        var name = parts[0].trim();
        var phone = (parts[1] || "").trim();
        var secret = (parts[2] || "").trim();
        if (!name) return;
        var acct = { name: name, nation: "86" };
        if (phone) acct.phone = phone;
        if (secret) { if (secret.length > 40 && secret.indexOf(".") > 0) acct.token = secret; else acct.password = secret; }
        o.accounts.push(acct);
      });
      s = s.replace(/accounts=[^&]+/, "");
    }
    s.split(/[&|]/).forEach(function (p) {
      var i = p.indexOf("="); if (i <= 0) return;
      var k = p.slice(0, i).trim(), v = (p.slice(i + 1) || "").trim();
      if (v && v !== "none" && v !== "REPLACE_ME") o[k] = v;
    });
    // 单账号写法转成 accounts[0]
    if (!o.accounts.length && (o.phone || o.token)) {
      var single = { name: o.name || (o.phone ? o.phone.slice(-4) : "default"), nation: o.nation || "86" };
      if (o.phone) single.phone = o.phone;
      if (o.token) single.token = o.token.replace(/^Bearer\s+/i, "");
      if (o.password) single.password = o.password;
      o.accounts.push(single);
    }
    return o;
  }

  /* ============ 持久化（按账号隔离） ============ */
  function pRead(k) { try { return $persistentStore.read(NS + k); } catch (e) { return null; } }
  function pWrite(k, v) { try { $persistentStore.write(v, NS + k); } catch (e) {} }
  function tokKey(a) { return "tok_" + a.name; }
  function loadTokens(a) {
    try { return JSON.parse(pRead(tokKey(a)) || "null"); } catch (e) { return null; }
  }
  function saveTokens(a, access, refresh) {
    pWrite(tokKey(a), JSON.stringify({ access: access, refresh: refresh || "", at: Date.now() }));
  }
  function catKey(a) { return "cat_" + a.name; }
  function loadCatalog(a) {
    try { return JSON.parse(pRead(catKey(a)) || "null"); } catch (e) { return null; }
  }

  /* ============ 响应工具 ============ */
  function jsonResp(status, obj) {
    $done({ response: { status: status, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj) } });
  }
  function errResp(status, message, type) {
    jsonResp(status, { error: { message: message, type: type || "raccoon_proxy_error" } });
  }
  // 直接把已序列化的字符串作为响应体返回（透传上游原始响应）
  function rawResp(status, bodyStr) {
    $done({ response: { status: status, headers: { "Content-Type": "application/json; charset=utf-8" }, body: String(bodyStr == null ? "" : bodyStr) } });
  }

  /* ============ 登录 / 刷新 / token 预检 ============ */
  function login(a, cb) {
    if (a.token) return cb(null, a.token);       // token 直填
    if (!a.phone || !a.password) return cb(new Error("账号 " + a.name + " 未配置 phone/password"), null);
    var body = JSON.stringify({
      nation_code: a.nation || "86",
      phone: encryptField(a.phone),
      password: encryptField(a.password)
    });
    $httpClient.post(
      { url: AUTH + "/login_with_password", headers: { "Content-Type": "application/json" }, body: body, timeout: 20000 },
      function (err, resp, data) {
        if (err) return cb(new Error("[" + a.name + "] 登录请求失败: " + err), null);
        var j; try { j = JSON.parse(data); } catch (e) { return cb(new Error("[" + a.name + "] 登录响应解析失败"), null); }
        if (!j.data || !j.data.access_token) return cb(new Error("[" + a.name + "] 登录失败 " + (j.code || "") + ": " + (j.message || j.details || "未知")), null);
        saveTokens(a, j.data.access_token, j.data.refresh_token || "");
        cb(null, j.data.access_token);
      }
    );
  }
  function refreshToken(a, cb) {
    var t = loadTokens(a);
    if (!t || !t.refresh) return login(a, cb);
    $httpClient.post(
      { url: AUTH + "/refresh", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: t.refresh }), timeout: 20000 },
      function (err, resp, data) {
        if (err) return login(a, cb);
        var j; try { j = JSON.parse(data); } catch (e) { return login(a, cb); }
        if (!j.data || !j.data.access_token) return login(a, cb);
        saveTokens(a, j.data.access_token, j.data.refresh_token || t.refresh);
        cb(null, j.data.access_token);
      }
    );
  }
  function jwtExp(token) {
    try {
      var parts = token.split("."); if (parts.length < 2) return 0;
      var b = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      var pad = b + "===".slice((b.length + 3) % 4);
      var json = decodeURIComponent(atob(pad).split("").map(function (c) {
        return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(""));
      return Number(JSON.parse(json).exp || 0) * 1000;
    } catch (e) { return 0; }
  }
  function ensureToken(a, forceRefresh, cb) {
    if (a.token) return cb(null, a.token.replace(/^Bearer\s+/i, ""));
    var t = loadTokens(a);
    if (!t || !t.access) return login(a, cb);
    if (forceRefresh) return refreshToken(a, cb);
    var exp = jwtExp(t.access);
    if (exp && exp < Date.now() + TOKEN_SAFE_MS) return refreshToken(a, cb);
    cb(null, t.access);
  }

  /* ============ 账号选择 / 故障转移 ============ */
  // 从路径 /v1/a/<name>/... 解析出账号名
  function pickAccountFromPath(url) {
    var m = /\/v1\/a\/([^\/?]+)/.exec(url);
    if (m) return decodeURIComponent(m[1]);
    // 兼容 Minis 现有 provider 路径：/v1/raccoon → 主号(第1个)，/v1/old → 旧号(最后1个)
    if (/\/v1\/raccoon(\/|\?|$)/.test(url)) return "__FIRST__";
    if (/\/v1\/old(\/|\?|$)/.test(url)) return "__LAST__";
    return null;
  }
  function findAccount(cfg, name) {
    if (!name || name === "__FIRST__") return cfg.accounts[0] || null;
    if (name === "__LAST__") return cfg.accounts[cfg.accounts.length - 1] || null;
    for (var i = 0; i < cfg.accounts.length; i++) {
      var a = cfg.accounts[i];
      if (a.name === name || a.phone === name) return a;
    }
    return null;
  }

  /* ============ 模型目录 ============ */
  function parseCatalog(payload) {
    var data = payload && payload.data && typeof payload.data === "object" ? payload.data : payload;
    var out = [], seen = {};
    for (var ci = 0; ci < ((data && data.categories) || []).length; ci++) {
      var cat = data.categories[ci];
      for (var mi = 0; mi < ((cat && cat.models) || []).length; mi++) {
        var m = cat.models[mi];
        var id = String((m && (m.name || m.model_name)) || "").trim();
        if (!id || seen[id]) continue; seen[id] = 1;
        out.push({ id: id, name: String((m && (m.displayName || m.description)) || id).slice(0, 64) });
      }
    }
    return out;
  }
  function getCatalog(a, token, cb) {
    var cached = loadCatalog(a);
    if (cached && cached.models && cached.models.length && Date.now() - cached.at < CAT_TTL) return cb(null, cached.models);
    $httpClient.get(
      { url: LLM + "/model_catalog", headers: { Authorization: "Bearer " + token, Accept: "application/json" }, timeout: 15000 },
      function (err, resp, data) {
        var models = [];
        if (!err && resp && resp.status === 200) { try { models = parseCatalog(JSON.parse(data)); } catch (e) { models = []; } }
        if (models.length) { pWrite(catKey(a), JSON.stringify({ models: models, at: Date.now() })); return cb(null, models); }
        if (cached && cached.models && cached.models.length) return cb(null, cached.models);
        cb(null, FALLBACK_MODELS);
      }
    );
  }
  function mapModel(a, m) {
    var raw = String(m || "").trim();
    if (!raw) return DEFAULT_MODEL;
    var k = raw.toLowerCase().replace(/[^a-z0-9.]/g, "");

    // 已是合法 id（sn- 开头）直接透传
    if (/^sn-[a-z0-9.\-]+$/i.test(raw)) return raw;

    // 已在上游目录里的 id 直接透传
    var cat = loadCatalog(a);
    if (cat && cat.models) {
      for (var i = 0; i < cat.models.length; i++) {
        if (String(cat.models[i].id).toLowerCase() === raw.toLowerCase()) return cat.models[i].id;
      }
    }

    // 常见别名归一化
    if (k.indexOf("deepseek") >= 0) return "sn-deepseek-v4-1-flash-1017";
    if (k.indexOf("qwen") >= 0) return "sn-qwen4-max";
    if (k.indexOf("kimi") >= 0) return "sn-kimi-k3-1-pro";
    if (k.indexOf("sensenova") >= 0 || k.indexOf("nova") >= 0) return "sn-sensenova-6-8-flash";
    if (k.indexOf("glm") >= 0) return "sn-glm-5-3-flash";
    if (k.indexOf("raccoon") >= 0 || k.indexOf("office") >= 0) return "raccoon-090dd3";

    // 认不出来就用默认模型，避免上游 400 model unsupport
    return DEFAULT_MODEL;
  }

  /* ============ 签到 ============ */
  function beijingToday() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }
  function desktopHeaders() { return { "X-Client-Platform": "desktop-windows", "X-Client-Version": "v1.0.0", "X-Raccoon-Language": "zh" }; }
  function toastText(data) {
    if (!data) return "";
    var parts = [];
    ["point_grant_toast", "point_grant_popups"].forEach(function (key) {
      var v = data[key]; if (v === undefined || v === null) return;
      try { parts.push(typeof v === "string" ? v : JSON.stringify(v).slice(0, 200)); } catch (e) {}
    });
    return parts.join(" | ");
  }
  function requestJson(method, path, token, headers, timeout, cb) {
    var h = { Accept: "application/json", Authorization: "Bearer " + token };
    for (var k in headers) h[k] = headers[k];
    var opt = { url: BASE + path, headers: h, timeout: (timeout || 20) * 1000 };
    var fn = method === "POST" ? $httpClient.post : $httpClient.get;
    fn(opt, function (err, resp, data) {
      if (err) return cb(new Error("网络失败: " + err), null);
      if (resp && resp.status === 401) return cb(new Error("登录态已过期（401）"), null);
      if (!resp || resp.status !== 200) return cb(new Error("HTTP " + (resp ? resp.status : 0)), null);
      var j; try { j = JSON.parse(data); } catch (e) { return cb(new Error("响应解析失败"), null); }
      if (typeof j.code === "number" && j.code !== 0) return cb(new Error(j.message || ("code=" + j.code)), null);
      cb(null, j.data !== undefined && j.data !== null ? j.data : j);
    });
  }
  function checkinAccount(a, cb) {
    ensureToken(a, false, function (e, token) {
      if (e) return cb({ name: a.name, ok: false, title: "小浣熊签到失败", subtitle: e.message, body: "" });
      requestJson("GET", "/api/web/office/v3/setting_info", token, desktopHeaders(), 20, function (err1, info) {
        var grantNote = err1 ? ("发放接口: " + err1.message) : toastText(info);
        requestJson("GET", "/api/web/points/v1/bills?paging.limit=20&paging.offset=0", token, {}, 25, function (err2, bills) {
          var sum = 0, names = [], today = beijingToday();
          var items = (bills && bills.items) || [];
          for (var i = 0; i < items.length; i++) {
            var pts = Number(items[i].points || 0), createdAt = String(items[i].created_at || "");
            if (pts > 0 && createdAt.slice(0, 10) === today) { sum += pts; names.push((items[i].event_name || "积分") + " +" + pts); }
          }
          requestJson("GET", "/api/web/points/v1/balance", token, {}, 20, function (err3, bal) {
            var wallets = [];
            if (bal && typeof bal === "object") {
              [["daily_points", "每日"], ["monthly_points", "会员"], ["reward_points", "奖励"], ["topup_points", "充值"]].forEach(function (pair) {
                var v = Number(bal[pair[0]]); if (!isNaN(v)) wallets.push(pair[1] + " " + v);
              });
            }
            var avail = bal ? Number(bal.available_points) : NaN;
            var balanceLine = isNaN(avail) ? (err3 ? "余额查询失败: " + err3.message : "") : ("总余额 " + avail + "（" + wallets.join(" / ") + "）");
            var r = { name: a.name, ok: sum > 0, today: today, sum: sum, entries: names, balance: isNaN(avail) ? null : avail, wallets: wallets, grant_note: grantNote };
            if (sum > 0) { r.title = "小浣熊签到成功 · " + a.name; r.subtitle = "今日 +" + sum + " · " + (isNaN(avail) ? "余额未知" : "余额 " + avail); r.body = (names.join("；") + (balanceLine ? "；" + balanceLine : "")) + (grantNote ? "（" + grantNote + "）" : ""); }
            else if (err1 && err2) { r.title = "小浣熊签到失败 · " + a.name; r.subtitle = "发放与账单查询均失败"; r.body = err1.message + "；" + err2.message; }
            else { r.title = "小浣熊签到 · " + a.name; r.subtitle = "账单未见今日入账" + (isNaN(avail) ? "" : " · 余额 " + avail); r.body = grantNote || (err2 ? "账单: " + err2.message : "可能今日已领过或发放延迟"); }
            cb(r);
          });
        });
      });
    });
  }
  function runCheckinAll(cfg, cb) {
    var results = [], idx = 0;
    (function next() {
      if (idx >= cfg.accounts.length) return cb(results);
      checkinAccount(cfg.accounts[idx++], function (r) { results.push(r); next(); });
    })();
  }

  /* ============ 对外：供适配层调用 ============ */
  var api = {
    parseArg: parseArg,
    findAccount: findAccount,
    pickAccountFromPath: pickAccountFromPath,
    ensureToken: ensureToken,
    getCatalog: getCatalog,
    mapModel: mapModel,
    FALLBACK_MODELS: FALLBACK_MODELS,
    DEFAULT_MODEL: DEFAULT_MODEL,
    jsonResp: jsonResp,
    rawResp: rawResp,
    errResp: errResp,
    LLM: LLM,
    runCheckinAll: runCheckinAll,
    checkinAccount: checkinAccount
  };

  // 暴露给外层（Loon / Surge 适配器）
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else if (typeof globalThis !== "undefined") globalThis.__raccoon = api;
})();

/* ===== 内联结束 ===== */

(function () {
  "use strict";
  var core = (typeof globalThis !== "undefined" && globalThis.__raccoon) || {};
  var PREFIX = NS_PREFIX(); // 由 core 提供，见下方兜底

  function NS_PREFIX() { return "raccoon_v4_"; }

  /* ---------- 通用工具 ---------- */
  function safeDone(obj) {
    try { $done(obj || {}); } catch (e) { try { $done({}); } catch (e2) {} }
  }

  // ★ 防挂死：任何异步分支都必须最终 $done。这里给全局加一个兜底定时器，
  //   若脚本结束前未 $done，超时强制放行（Loon 文档 8.3：所有分支都要 $done 收尾）。
  var DONE_FLAG = false;
  var ORIG_DONE = $done;
  function markDone(obj) { DONE_FLAG = true; safeDone(obj); }
  // 用无 var 的全局赋值替换 $done，避免遮蔽
  try {
    $done = function (obj) { DONE_FLAG = true; try { ORIG_DONE(obj || {}); } catch (e) {} };
  } catch (e) {}
  try {
    setTimeout(function () {
      if (!DONE_FLAG) {
        try { console.log("[raccoon] 超时兜底 $done({})"); } catch (e) {}
        try { ORIG_DONE({}); } catch (e) {}
        DONE_FLAG = true;
      }
    }, 18000); // 略小于 Loon request/response 默认 20s
  } catch (e) {}
  function log(msg) { try { console.log("[raccoon] " + msg); } catch (e) {} }
  function notify(title, subtitle, body) {
    try { $notification.post(title, subtitle || "", body || ""); } catch (e) {}
  }

  /* ---------- 配置读取：$argument → $arguments → persistentStore 三级回退 ---------- */
  function readRawArgument() {
    // 1) $argument（插件 [Argument] 对象，或字符串）
    try {
      if (typeof $argument !== "undefined" && $argument) {
        if (typeof $argument === "object") return $argument;
        if (typeof $argument === "string" && $argument.trim()) return $argument.trim();
      }
    } catch (e) {}
    // 2) $arguments（复数，部分版本）
    try {
      if (typeof $arguments !== "undefined" && $arguments) {
        if (typeof $arguments === "object") return $arguments;
        if (typeof $arguments === "string" && $arguments.trim()) return $arguments.trim();
      }
    } catch (e) {}
    // 3) persistentStore 兜底
    try {
      var s = $persistentStore.read("raccoon_accounts");
      if (s) return s;
    } catch (e) {}
    return "";
  }

  // 统一转成 accounts 配置对象
  function buildConfig() {
    var raw = readRawArgument();
    var cfg;
    if (raw && typeof raw === "object") {
      // 插件对象参数：{ accounts: "...", nation: "86" }
      var parts = [];
      if (raw.accounts) parts.push("accounts=" + raw.accounts);
      if (raw.phone) parts.push("phone=" + raw.phone);
      if (raw.password) parts.push("password=" + raw.password);
      if (raw.token) parts.push("token=" + raw.token);
      if (raw.nation) parts.push("nation=" + raw.nation);
      cfg = core.parseArg(parts.join("&"));
    } else {
      cfg = core.parseArg(String(raw || ""));
    }
    if (!cfg || !cfg.accounts || !cfg.accounts.length) {
      log("未配置任何账号，请在插件参数里填写 accounts");
    }
    return cfg;
  }

  /* ---------- 判断脚本类型 ---------- */
  function detectMode() {
    // Loon request 脚本：$request 存在且 $response undefined
    // Loon response 脚本：$request + $response 都在
    // cron / generic：两者都不在
    var hasReq = typeof $request !== "undefined" && $request && $request.url;
    var hasResp = typeof $response !== "undefined" && $response;
    if (hasReq && hasResp) return "response";
    if (hasReq) return "request";
    return "cron";
  }

  /* ---------- 主流程 ---------- */
  var mode = detectMode();
  var cfg = buildConfig();

  try {
    if (mode === "request") {
      handleRequest(cfg);
    } else if (mode === "response") {
      handleResponse(cfg);
    } else {
      handleCron(cfg);
    }
  } catch (e) {
    log("未捕获异常: " + (e && e.message));
    safeDone({});
  }

  /* ============================================================
   * REQUEST：反向代理（改写 URL / Authorization / body）
   * ============================================================ */
  function handleRequest(cfg) {
    var url = $request.url;
    var path = url.split("?")[0];

    // 是否命中 /v1/<acct>/... 或 /v1/...
    var acctName = core.pickAccountFromPath(url);
    var acct = core.findAccount(cfg, acctName);
    if (!acct) {
      return core.errResp(404, "账号未找到: " + (acctName || "(默认)") + "，请检查插件 accounts 配置");
    }

    // 从完整 URL 提取纯路径，再剥掉 /v1/a/<名>、/v1/raccoon、/v1/old、/v1 前缀
    var endpoint = path.replace(/^https?:\/\/[^/]+/, "");
    endpoint = endpoint.replace(/^\/v1\/a\/[^\/]+/, "").replace(/^\/v1\/(raccoon|old)/, "").replace(/^\/v1/, "");

    if (/\/chat\/completions\/?$/.test(endpoint)) {
      return proxyChat(cfg, acct, endpoint);
    }
    if (/\/models\/?$/.test(endpoint)) {
      return listModels(cfg, acct);
    }
    if (/\/checkin\/?$/.test(endpoint)) {
      return core.checkinAccount(acct, function (r) {
        notify(r.title, r.subtitle, r.body);
        core.jsonResp(200, r);
      });
    }
    if (/\/probe\/?$/.test(endpoint)) {
      return probe(cfg, acct);
    }
    if (/\/accounts\/?$/.test(endpoint)) {
      // 列出所有已配置账号（不含密钥）
      var list = cfg.accounts.map(function (a) {
        return { name: a.name, phone: a.phone ? a.phone.replace(/(\d{3})\d{4}(\d+)/, "$1****$2") : null, mode: a.token ? "token" : "password" };
      });
      return core.jsonResp(200, { accounts: list, count: list.length });
    }
    return core.errResp(404, "Raccoon 代理：支持 /v1/{chat/completions|models|checkin|probe|accounts}，多账号用 /v1/a/<name>/...");
  }

  function proxyChat(cfg, acct, endpoint) {
    core.ensureToken(acct, false, function (e, token) {
      if (e) return core.errResp(401, "小浣熊代理[" + acct.name + "]: " + e.message);

      var rawBody = "";
      try { rawBody = typeof $request.body === "string" ? $request.body : ""; } catch (err) {}

      // 模型别名归一化：Loon request 脚本改不了 body，这里重写 JSON 后自己转发
      var isStream = false;
      try {
        var j = JSON.parse(rawBody);
        isStream = !!j.stream;
        if (j && j.model) {
          var mapped = core.mapModel(acct, j.model);
          if (mapped !== j.model) { j.model = mapped; rawBody = JSON.stringify(j); }
        }
      } catch (err2) { /* 非 JSON，原样透传 */ }

      // 自己请求上游，再回假响应 —— 不依赖 Loon 的 $done({url}) 改写
      $httpClient.post(
        {
          url: core.LLM + "/chat/completions",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: "Bearer " + token
          },
          body: rawBody,
          timeout: 120000
        },
        function (err3, resp, data) {
          if (err3) return core.errResp(502, "上游请求失败: " + err3);
          var status = resp ? resp.status : 502;
          var body = String(data == null ? "" : data);
          if (isStream && status === 200) body = sseToJson(body, acct);
          core.rawResp(status, body);
        }
      );
    });
  }

  // 上游若返回 SSE，尽量转成标准 chat.completion JSON
  function sseToJson(raw, acct) {
    var text = String(raw || "");
    if (text.charAt(0) !== "d" && text.indexOf("data:") !== 0) return text;
    var content = "", model = "", id = "chatcmpl-raccoon", created = Math.floor(Date.now() / 1000);
    var lines = text.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (ln.indexOf("data:") !== 0) continue;
      var payload = ln.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        var o = JSON.parse(payload);
        if (o.id) id = o.id;
        if (o.model) model = o.model;
        if (o.created) created = o.created;
        var ch = o.choices && o.choices[0];
        if (ch && ch.delta && typeof ch.delta.content === "string") content += ch.delta.content;
        else if (ch && ch.message && typeof ch.message.content === "string") content += ch.message.content;
      } catch (e) {}
    }
    return JSON.stringify({
      id: id, object: "chat.completion", created: created, model: model || "raccoon",
      choices: [{ index: 0, message: { role: "assistant", content: content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    });
  }

  function listModels(cfg, acct) {
    core.ensureToken(acct, false, function (e, token) {
      if (e) return core.jsonResp(200, fallbackList());
      core.getCatalog(acct, token, function (e2, models) {
        var list = (models && models.length ? models : core.FALLBACK_MODELS);
        core.jsonResp(200, {
          object: "list",
          data: list.map(function (m) { return { id: m.id, object: "model", owned_by: "sensetime" }; })
        });
      });
    });
  }
  function fallbackList() {
    return { object: "list", data: core.FALLBACK_MODELS.map(function (m) { return { id: m.id, object: "model", owned_by: "sensetime" }; }) };
  }

  function probe(cfg, acct) {
    core.ensureToken(acct, false, function (e, token) {
      if (e) return core.errResp(401, "[" + acct.name + "] token: " + e.message);
      $httpClient.get(
        { url: core.LLM + "/model_catalog", headers: { Authorization: "Bearer " + token, Accept: "application/json" }, timeout: 15000 },
        function (err, resp, data) {
          core.jsonResp(200, {
            account: acct.name,
            http: resp ? resp.status : 0,
            token_head: token.slice(0, 12),
            body_head: String(data || err || "").slice(0, 3000)
          });
        }
      );
    });
  }

  /* ============================================================
   * RESPONSE：人人视频 4K 解密（响应体改写）
   * ============================================================ */
  function handleResponse(cfg) {
    // 这里只处理人人视频；由插件 response 规则单独挂载
    try {
      var rrv = (typeof globalThis !== "undefined" && globalThis.__rrvideo);
      if (!rrv || typeof rrv.handle !== "function") { return safeDone({}); }
      rrv.handle($request, $response, $done, $notification, $httpClient, $persistentStore, $argument);
    } catch (e) {
      log("rrvideo 处理异常: " + (e && e.message));
      safeDone({});
    }
  }

  /* ============================================================
   * CRON：全账号签到
   * ============================================================ */
  function handleCron(cfg) {
    if (!cfg.accounts.length) {
      notify("小浣熊签到", "未配置账号", "请在插件参数里填写 accounts");
      return safeDone({});
    }
    core.runCheckinAll(cfg, function (results) {
      results.forEach(function (r) { log(JSON.stringify({ name: r.name, ok: r.ok, sum: r.sum, balance: r.balance })); });
      if (results.length === 1) {
        notify(results[0].title, results[0].subtitle, results[0].body);
      } else {
        // 多账号合并成一条通知
        var okCount = results.filter(function (r) { return r.ok; }).length;
        var totalSum = results.reduce(function (s, r) { return s + (r.sum || 0); }, 0);
        var lines = results.map(function (r) {
          return (r.ok ? "✓ " : "✗ ") + r.name + " +" + (r.sum || 0) + (r.balance != null ? "（余 " + r.balance + "）" : "");
        });
        notify("小浣熊签到 " + okCount + "/" + results.length, "今日共 +" + totalSum, lines.join("\n"));
      }
      safeDone({});
    });
  }
})();
