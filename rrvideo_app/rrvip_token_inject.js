/**
 * 人人视频/抢先剧场 —— VIP 播放请求注入 (Surge http-request)
 * 两种模式：
 *  A) 可靠模式（默认）：复用 rrvip_capture.js 抓到的 App 原生签名头，原样覆盖到当前播放请求。
 *  B) 简易模式：仅用参数里的 token 覆盖 token 头（签名不变，可能失败）。
 * $argument: token=rrtv-xxx（可选），use_capture=1（默认）
 */
(function () {
  var url = $request.url || "";
  if (!/\/m-station\/drama\/play/.test(url)) { $done({}); return; }

  var arg = $argument || "";
  var ptoken = "", useCapture = true;
  // Surge $argument 是 key=value&key=value 格式字符串
  var m = /token=([^\s&]+)/.exec(arg);
  if (m) ptoken = m[1];
  if (/use_capture=0/.test(arg)) useCapture = false;

  var headers = Object.assign({}, $request.headers || {});

  // ---- 模式 A：复用捕获的完整签名头 ----
  if (useCapture) {
    var capRaw = null;
    try { capRaw = $persistentStore.read("rrvip_play_capture"); } catch (e) {}
    if (capRaw) {
      var cap = null;
      try { cap = JSON.parse(capRaw); } catch (e) {}
      if (cap && cap.headers && cap.headers.token) {
        var age = Date.now() - (cap.ts || 0);
        if (age < 24 * 3600 * 1000) {
          var ch = cap.headers;
          ["token","x-ca-sign","t","aliId","umid","deviceId","ct","cv","uet"].forEach(function (k) {
            if (ch[k]) headers[k] = ch[k];
          });
          try {
            $notification.post("人人视频 已复用捕获签名",
              "token=" + ch.token.slice(0,16) + "...",
              "捕获于 " + Math.round(age/60000) + " 分钟前");
          } catch (e) {}
          $done({ headers: headers }); return;
        }
      }
    }
  }

  // ---- 模式 B：仅覆盖 token 头 ----
  if (!ptoken || /^(REPLACE_ME|none)$/i.test(ptoken)) { $done({}); return; }
  headers["token"] = ptoken;
  try {
    $notification.post("人人视频 token 已注入(简易)", ptoken.slice(0,18) + "...", "");
  } catch (e) {}
  $done({ headers: headers });
})();
