/**
 * 人人视频/抢先剧场/多多视频 —— 会员字段嗅探器 (Loon http-response)
 * 用途：只读抓包，把 App 真实响应里所有 VIP/会员/播放相关字段写进 $persistentStore 并发通知，
 *       不改写任何数据（一律 $done({}) 原样放行），避免 App 白屏/卡死。
 * 抓完在 Loon → 持久化存储 里看 rrvip_sniff_ 开头的键，或看通知内容。
 */
(function () {
  var url = $request.url || "";
  var body = $response.body;
  var text = typeof body === "string" ? body : (body ? String.fromCharCode.apply(null, new Uint8Array(body)) : "");
  if (!text) { $done({}); return; }

  var json;
  try { json = JSON.parse(text); } catch (e) { $done({}); return; }

  // 关键词：命中这些词根的 key 全部记录（大小写不敏感）
  var ROOTS = ["vip", "member", "premium", "subscribe", "subscription", "privilege",
    "expire", "endtime", "endTime", "level", "quota", "fee", "pay", "recharge",
    "m3u8", "playRestricted", "downloadRestricted", "shareRestricted", "trial",
    "authority", "watchInfo", "sortedItems", "tria4k", "quality", "token", "medal"];
  // 排除明显无关的（配额/计次，避免噪音）
  var SKIP = ["ruby", "itemcount", "comparequota", "livenessquota"];

  var hits = [];
  function walk(o, path, depth) {
    if (depth > 8 || hits.length > 120) return;
    if (o === null || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (var i = 0; i < Math.min(o.length, 3); i++) walk(o[i], path + "[" + i + "]", depth + 1);
      return;
    }
    var keys = Object.keys(o);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      var lk = key.toLowerCase();
      var isHit = false;
      for (var r = 0; r < ROOTS.length; r++) {
        if (lk.indexOf(ROOTS[r].toLowerCase()) >= 0) { isHit = true; break; }
      }
      for (var s = 0; s < SKIP.length; s++) {
        if (lk.indexOf(SKIP[s]) >= 0) isHit = false;
      }
      var v = o[key];
      if (isHit) {
        var vs = (typeof v === "object") ? JSON.stringify(v) : String(v);
        if (vs && vs.length > 200) vs = vs.slice(0, 200) + "...";
        hits.push(path + key + " = " + vs);
      }
      if (v && typeof v === "object") walk(v, path + key + ".", depth + 1);
    }
  }
  walk(json, "", 0);

  if (!hits.length) { $done({}); return; }

  // 取 URL 末段做键名，避免长 URL
  var short = url.split("?")[0].replace(/^https?:\/\/[^/]+/, "").slice(0, 60) || "root";
  var rec = { t: new Date().toISOString(), url: url.slice(0, 200), hits: hits };
  try {
    var prev = $persistentStore.read("rrvip_sniff_log") || "[]";
    var arr = JSON.parse(prev);
    arr.push(rec);
    if (arr.length > 30) arr = arr.slice(-30);
    $persistentStore.write(JSON.stringify(arr), "rrvip_sniff_log");
  } catch (e) {}

  // 每条命中也单独存，方便在持久化存储里一眼看到
  for (var h = 0; h < Math.min(hits.length, 40); h++) {
    $persistentStore.write(hits[h], "rrvip_sniff_" + short.replace(/[^a-zA-Z0-9]/g, "_") + "_" + h);
  }

  try {
    $notification.post("人人视频 嗅探 " + short,
      hits.length + " 个字段\n" + hits.slice(0, 8).join("\n"),
      { openUrl: "loon://editconfig" });
  } catch (e) {}

  $done({}); // 原样放行，绝不改包
})();
