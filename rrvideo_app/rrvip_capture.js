/**
 * 人人视频/抢先剧场 —— 播放请求签名头嗅探器 (Loon http-request)
 * 用途：抓取 App 自己发出的 /m-station/drama/play 请求【完整的签名头 + URL】，
 *       连同时间戳一起存进 $persistentStore。注入脚本原样复用，免去设备端重算 HMAC-SHA256。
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

  // 只要带 token 的（说明是登录态/VIP 请求），并校验 token 非空
  if (!cap.headers.token || cap.headers.token.indexOf("rrtv-") !== 0) {
    $done({}); return;
  }

  try {
    $persistentStore.write(JSON.stringify(cap), "rrvip_play_capture");
    $notification.post("人人视频 已抓到播放签名",
      "token=" + cap.headers.token.slice(0, 16) + "...\n" +
      "umid=" + String(cap.headers.umid).slice(0, 12) + "...\n" +
      "时间=" + new Date().toLocaleString(),
      {openUrl: "loon://editconfig"});
  } catch (e) {}

  $done({}); // 原样放行
})();
