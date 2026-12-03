/**
 * 人人视频/抢先剧场 App —— 全量嗅探器 (Surge http-response)
 * App API 域名 playground.syycwlkj.com，路径 /homework/*
 * 抓所有 /homework/ 响应，把 JSON 结构+token头+播放地址发通知
 */
(function () {
  var url = $request.url || "";
  if (url.indexOf("/homework/") === -1) { $done({}); return; }

  var body = $response.body;
  var text = typeof body === "string" ? body : "";
  if (!text) { $done({}); return; }

  var h = $request.headers || {};
  var token = h.token || h.Token || h.authorization || h.Authorization || "";
  
  // Extract short path for notification
  var path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
  
  // Try to parse JSON and find interesting fields
  var summary = [];
  try {
    var json = JSON.parse(text);
    var flat = JSON.stringify(json);
    // Look for token, vip, play, url, m3u8, mp4, auth keys
    var KEYS = ["token","vip","play","url","m3u8","mp4","auth","sign","quality","episode","drama","watch","restrict","permission","medal","privilege","subscription","expire"];
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i];
      var re = new RegExp('"' + k + '"\\s*:\\s*("[^"]*"|true|false|\\d+)', "gi");
      var m;
      while ((m = re.exec(flat)) !== null) {
        summary.push(k + "=" + m[1].slice(0, 60));
      }
    }
  } catch (e) {
    summary.push("(non-JSON body, len=" + text.length + ")");
  }

  // Store full data for inspection
  try {
    $persistentStore.write(JSON.stringify({
      url: url,
      path: path,
      token: token,
      headers: h,
      body: text.slice(0, 5000),
      ts: Date.now()
    }), "rrvip_sniff_" + path.replace(/[^a-z0-9]/gi, "_").slice(0, 30));
  } catch (e) {}

  $notification.post("人人视频 嗅探 " + path,
    "token=" + (token ? token.slice(0, 20) + "..." : "(none)"),
    summary.slice(0, 8).join("\n") || "(no interesting fields)");

  $done({});
})();
