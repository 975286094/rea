/**
 * 人人视频/抢先剧场 —— VIP token 请求头注入 (Loon http-request)
 * 把你账号的有效 token（形如 rrtv-xxx，从嗅探脚本/抓包拿到）填进 $argument，
 * 脚本会在播放请求上强制加 token 头，让服务端下发完整 m3u8。
 * $argument 格式：token=rrtv-xxxxxxxx ; deviceId=你的UUID(可选，留空则用原请求)
 */
(function () {
  var url = $request.url || "";
  // 只处理播放接口
  if (!/\/m-station\/drama\/play/.test(url)) { $done({}); return; }

  // $argument 可能是对象 {token, deviceId} 或字符串 "token=xxx&deviceId=yyy"
  var arg = $argument || "";
  var token = "", device = "";
  if (typeof arg === "object") {
    token = arg.token || "";
    device = arg.deviceId || "";
  } else {
    // 先试 JSON 字符串 {"token":"...","deviceId":"..."}
    try {
      var jo = JSON.parse(arg);
      if (jo && typeof jo === "object") { token = jo.token || ""; device = jo.deviceId || ""; }
    } catch (e) {}
    // 再试 key=value& 字符串
    if (!token) {
      var m1 = /token["'=:\s]+(rrtv-[0-9a-fA-F]+)/.exec(arg);
      var m2 = /deviceId["'=:\s]+([0-9A-Fa-f-]{32,36})/.exec(arg);
      if (m1) token = m1[1];
      if (m2) device = m2[1];
    }
  }
  if (!token || /^(REPLACE_ME|none)$/i.test(token)) { $done({}); return; }

  var headers = Object.assign({}, $request.headers || {});
  headers["token"] = token;
  if (device) {
    headers["aliId"] = device;
    headers["umid"] = device;
    headers["deviceId"] = device;
  }

  try {
    $notification.post("人人视频 token 已注入", token.slice(0, 18) + "...", {openUrl:"loon://editconfig"});
  } catch (e) {}

  // 注意：Loon request 脚本 $done({headers}) 只改 headers，不动 body/url
  $done({ headers: headers });
})();
