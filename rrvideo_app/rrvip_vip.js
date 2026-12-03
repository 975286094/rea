/**
 * 人人视频/抢先剧场/多多视频 —— VIP 会员字段伪造 (Loon http-response)
 * 覆盖新旧两套字段：vipMedal/vipInfo(新) + medalList/privilegeList(老 rr.tv)。
 * 只改目标接口，其它秒放行；配额类字段(ruby/quota/coin)绝不动。
 * 注意：这是前端字段伪造，让 App 显示会员/放开前端限制；真实 VIP 片源仍需服务端 token。
 */
(function () {
  var url = $request.url || "";
  var body = $response.body;
  var text = typeof body === "string" ? body : (body ? String.fromCharCode.apply(null, new Uint8Array(body)) : "");
  if (!text) { $done({}); return; }

  // 用户资料/会员接口 + 剧集详情(播放权限)。用宽松匹配兼容多域名/新旧路径。
  var TARGET = /(\/user\/(personal|profile|info)|\/m-station\/user\/profile|\/api\/(user\/profile|users\/medals\/vip|union-vip)|\/centreapi\/user\/personal\/information|\/m-station\/drama\/(page|play))|medals\/vip/;
  if (!TARGET.test(url)) { $done({}); return; }

  var json;
  try { json = JSON.parse(text); } catch (e) { $done({}); return; }
  if (!json || typeof json !== "object") { $done({}); return; }

  var changed = [];
  var FUTURE_STR = "2099-12-31 23:59:59";
  var FUTURE_ISO = "2099-12-31T23:59:59+08:00";
  var FUTURE_TS = 4102444800000;

  var SKIP = ["ruby", "expiringruby", "comparequota", "livenessquota", "itemcount",
    "remaining", "balance", "coin", "integral", "point", "diamond", "gift"];
  function isSkipped(k) {
    var lk = k.toLowerCase();
    for (var i = 0; i < SKIP.length; i++) if (lk.indexOf(SKIP[i]) >= 0) return true;
    return false;
  }

  var MEDAL = {name:"大魔王", endTime:FUTURE_STR, imgUrl:"http://img.rr.tv/cover/20200424/o_1587720799676.png", id:1, isExpired:false};
  var PRIVS = [
    {id:null,createTimeStr:"",createTime:null,updateTime:null,effectObject:"video",action:"play",function:"noLimit",func:"noLimit",description:"看剧无限制",icon:"kanjuwuxianzhi",endTime:9999987654321},
    {id:null,createTimeStr:"",createTime:null,updateTime:null,effectObject:"video",action:"play",function:"noAd",func:"noAd",description:"看剧无广告",icon:"kanjuwuguanggao",endTime:9999987654321},
    {id:null,createTimeStr:"",createTime:null,updateTime:null,effectObject:"video",action:"play",function:"noLimit",func:"noLimit",description:"高速下载",icon:"gaosuxiazai",endTime:9999987654321}
  ];

  function patchUser(u, path) {
    if (!u || typeof u !== "object") return;
    // 新版字段
    if ("isVip" in u) { u.isVip = true; changed.push(path + "isVip=true"); }
    if ("isVipUser" in u) { u.isVipUser = true; changed.push(path + "isVipUser=true"); }
    if ("hasActiveSubscription" in u) { u.hasActiveSubscription = true; changed.push(path + "hasActiveSubscription=true"); }
    if (u.vipMedal && typeof u.vipMedal === "object") {
      u.vipMedal.isExpired = false;
      u.vipMedal.endTime = FUTURE_STR;
      u.vipMedal.name = "大魔王";
      changed.push(path + "vipMedal解锁");
    } else {
      u.vipMedal = JSON.parse(JSON.stringify(MEDAL));
      changed.push(path + "vipMedal注入");
    }
    if (u.vipInfo && typeof u.vipInfo === "object") {
      u.vipInfo.valid = true;
      u.vipInfo.expiredTime = FUTURE_TS;
      u.vipInfo.level = "10";
      changed.push(path + "vipInfo解锁");
    } else {
      u.vipInfo = {level:"10", expiredTime:FUTURE_TS, valid:true};
      changed.push(path + "vipInfo注入");
    }
    // 老版 rr.tv 字段
    if ("medalList" in u) { u.medalList = [JSON.parse(JSON.stringify(MEDAL))]; changed.push(path + "medalList注入"); }
    if ("privilegeList" in u) { u.privilegeList = JSON.parse(JSON.stringify(PRIVS)); changed.push(path + "privilegeList注入"); }
    if ("vipLevel" in u) { u.vipLevel = 10; }
    if ("level" in u && typeof u.level === "number") { u.level = Math.max(u.level, 10); }
    if ("endTime" in u) { u.endTime = FUTURE_STR; }
  }

  function walk(o, path, depth) {
    if (depth > 10 || !o || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (var i = 0; i < o.length; i++) walk(o[i], path + "[" + i + "].", depth + 1);
      return;
    }
    // 命中 user 对象就整体伪造
    if (path === "data." && o.user && typeof o.user === "object" && /\/(user|personal|profile)/.test(url)) {
      patchUser(o.user, path + "user.");
    }
    var keys = Object.keys(o);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k], v = o[key], lk = key.toLowerCase();
      if (isSkipped(key)) continue;
      if (lk === "user" && v && typeof v === "object" && /\/(user|personal|profile)/.test(url)) {
        patchUser(v, path + key + ".");
      }
      if (lk === "authorityinfo" && v && typeof v === "object") {
        if ("playRestricted" in v) { v.playRestricted = 0; changed.push(path + key + ".playRestricted=0"); }
        if ("downloadRestricted" in v) v.downloadRestricted = false;
        if ("shareRestricted" in v) v.shareRestricted = false;
      }
      if (lk === "privilege" && typeof v === "boolean") { o[key] = true; changed.push(path + key + "=true"); }
      if (lk === "vipmedal" && v && typeof v === "object") { v.isExpired = false; v.endTime = FUTURE_STR; }
      if (v && typeof v === "object") walk(v, path + key + ".", depth + 1);
    }
  }
  walk(json, "", 0);

  if (!changed.length) { $done({}); return; }
  try {
    $notification.post("人人视频 VIP 伪造 " + changed.length + " 项", changed.slice(0, 8).join("\n"), {openUrl:"loon://editconfig"});
  } catch (e) {}

  var headers = Object.assign({}, $response.headers || {});
  delete headers["content-length"]; delete headers["Content-Length"];
  delete headers["content-encoding"]; delete headers["Content-Encoding"];
  $done({status: $response.status || 200, headers: headers, body: JSON.stringify(json)});
})();
