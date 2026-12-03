/**
 * 人人视频/抢先剧场 —— 播放请求签名头抓包器 (Surge http-request)
 * 抓取 App 自己发出的 /m-station/drama/play 请求完整签名头（token+x-ca-sign+t+umid+...），
 * 存进 $persistentStore。注入脚本原样复用，免去设备端重算 HMAC-SHA256。
 * 只读放行：$done({})，不改任何请求。
 */
(function () {
  var url = $request.url || "";
  if (!/\/m-station\/drama\/play/.test(url)) { $done({}); return; }

  var h = $request.headers || {};
  var cap = {
    url: url,
    headers: {
      token: h.token || h.Token || "",
      "x-ca-sign": h["x-ca-sign"] || h["X-CA-SIGN"] || "",
      t: h.t || h.T || "",
      aliId: h.aliId || h.aliid || "",
      umid: h.umid || "",
      deviceId: h.deviceId || "",
      ct: h.ct || h.clientType || "",
      cv: h.cv || h.clientVersion || "",
      uet: h.uet || "9"
    },
    ts: Date.now()
  };

  if (!cap.headers.token || cap.headers.token.indexOf("rrtv-") !== 0) {
    $done({}); return;
  }

  try {
    $persistentStore.write(JSON.stringify(cap), "rrvip_play_capture");
    $notification.post("人人视频 已抓到播放签名",
      "token=" + cap.headers.token.slice(0, 16) + "...",
      "umid=" + String(cap.headers.umid).slice(0, 12) + "...\nct=" + cap.headers.ct + "\n时间=" + new Date().toLocaleString());
  } catch (e) {}

  $done({});
})();
