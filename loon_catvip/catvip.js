/**
 * 猫咪聊 / 漂流瓶 VIP 解锁 —— Loon Response Script
 * 原理：解析 $response.body(JSON)，按 URL 路径改写 VIP 字段，再用 $done() 回写。
 * Loon 修改 body 后会自动处理 Content-Encoding（br/gzip），脚本里拿到的是明文。
 * $argument 由配置传入，格式见 loon.conf。
 */
(function () {
  var url = $request.url || "";
  var body = $response.body;

  // body 可能是字符串或 Uint8Array
  var text = typeof body === "string" ? body : (body ? String.fromCharCode.apply(null, new Uint8Array(body)) : "");
  if (!text) { $done({}); return; }

  var json;
  try { json = JSON.parse(text); }
  catch (e) { console.log("JSON parse failed: " + e); $done({}); return; }

  // result 不存在时不动
  if (!json.result || typeof json.result !== "object") { $done({}); return; }
  var r = json.result;

  // 所有命中的接口都强制置 VIP
  r.is_vip = 1;
  r.vip_endtime = 2147483647;

  // userInfo 接口额外补齐身份/等级字段
  if (/\/api\/user\/userInfo/.test(url)) {
    r.vip_date = 36500;
    r.user_identity = 2;
    r.level = 10;
    r.exp_num = 999999;
  }
  // im/userInfo 接口
  else if (/\/api\/im\/userInfo/.test(url)) {
    r.vip_date = 36500;
  }
  // wechatLogin 接口（vip_date 用 0，避免异常）
  else if (/\/api\/login\/wechatLogin/.test(url)) {
    r.vip_date = 0;
  }
  // hasRecharged 接口
  else if (/\/api\/wallet\/hasRecharged/.test(url)) {
    r.has_recharged = 1;
  }

  var out = JSON.stringify(json);
  var headers = Object.assign({}, $response.headers || {});
  $done({ status: $response.status, headers: headers, body: out });
})();
