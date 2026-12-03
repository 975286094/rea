/**
 * 人人视频/抢先剧场 —— VIP 播放请求注入 (Loon http-request)
 * 两种模式：
 *  A) 可靠模式（默认）：复用 rrvip_capture.js 抓到的 App 原生签名头（token + x-ca-sign + t + umid...），
 *     原样覆盖到当前播放请求。因为签名和 token 来自同一个真实请求，服务端一定认。
 *  B) 简易模式：仅用参数里的 token 覆盖 token 头（签名不变，可能失败，仅当 A 无捕获时用）。
 * $argument: token=rrtv-xxx（可选），use_capture=1（默认）
 */
(function () {
  var url = $request.url || "";
  if (!/\/m-station\/drama\/play/.test(url)) { $done({}); return; }

  var arg = $argument || "";
  var ptoken = "", useCapture = true;
  if (typeof arg === "object") {
    ptoken = arg.token || "";
    if (arg.use_capture === "0" || arg.use_capture === 0) useCapture = false;
  } else {
    var jo = null;
    try { jo = JSON.parse(arg); } catch (e) {}
    if (jo && typeof jo === "object") {
      ptoken = jo.token || "";
      if (jo.use_capture === "0" || jo.use_capture === 0) useCapture = false;
    } else {
      var m = /token["'=:\s]+(rrtv-[0-9a-fA-F]+)/.exec(arg);
      if (m) ptoken = m[1];
      if (/use_capture=0/.test(arg)) useCapture = false;
    }
  }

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
        // 只复用 24 小时内的捕获（token 时效 18-23h）
        if (age < 24 * 3600 * 1000) {
          var ch = cap.headers;
          ["token","x-ca-sign","t","aliId","umid","deviceId","ct","cv","uet"].forEach(function (k) {
            if (ch[k]) headers[k] = ch[k];
          });
          try {
            $notification.post("人人视频 已复用捕获签名",
              "token=" + ch.token.slice(0,16) + "...\n捕获于 " + Math.round(age/60000) + " 分钟前",
              {openUrl:"loon://editconfig"});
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
    $notification.post("人人视频 token 已注入(简易)", ptoken.slice(0,18) + "...", {openUrl:"loon://editconfig"});
  } catch (e) {}
  $done({ headers: headers });
})();
