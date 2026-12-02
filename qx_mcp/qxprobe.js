/**
 * QX HTTP Backend — 配置/状态读取控制器 v2
 * 导入：https://raw.githubusercontent.com/975286094/rea/main/qx_mcp/qxprobe.js, tag=qxprobe, path=^/qxprobe/
 *
 * 路由（http://127.0.0.1:9999/qxprobe/?action=xxx）：
 *   caps        — 可用 API 能力
 *   mode        — 运行模式
 *   policy      — 策略组当前状态
 *   custom      — 自定义策略组定义
 *   traffic     — 流量统计
 *   dns         — DNS 占位 IP / 缓存
 *   files       — 尝试列 iCloud Quantumult X/Data 目录（build 717+）
 *   file        — 读指定文件内容（?path=xxx）
 *   all         — 一次性读全部（除 file）
 */
(function () {
  var $ = function (k) { return k && k.length ? k : ""; };
  var q = {};
  try {
    var u = new URL($request.url);
    u.searchParams.forEach(function (v, k) { q[k] = v; });
  } catch (e) {}
  var action = q.action || "all";
  var out = { ok: true, action: action, ts: new Date().toISOString(), data: {}, errs: {} };

  function done(extra) {
    if (extra) out.meta = extra;
    try {
      $done({
        status: "HTTP/1.1 200 OK",
        headers: { "Content-Type": "application/json; charset=utf-8", "Connection": "Close" },
        body: JSON.stringify(out)
      });
    } catch (e) {
      $done({ status: "HTTP/1.1 500 Error", headers: { "Connection": "Close" }, body: String(e) });
    }
  }
  setTimeout(function () { done({ timeout: true }); }, 8000);

  function send(msg) {
    return new Promise(function (res, rej) {
      try { Promise.resolve($configuration.sendMessage(msg)).then(res, rej); }
      catch (e) { rej(e); }
    });
  }

  var map = {
    mode: { action: "get_running_mode" },
    policy: { action: "get_policy_state" },
    custom: { action: "get_customized_policy" },
    traffic: { action: "get_traffic_statistics" },
    dns: { action: "dns_get_placeholder_ip" }
  };
  // 写操作：?action=setmode&mode=all_proxy|all_direct|filter
  //         ?action=setpolicy&group=xxx&node=yyy
  if (action === "setmode" || action === "setpolicy") {
    var msg = action === "setmode"
      ? { action: "set_running_mode", content: { running_mode: q.mode } }
      : { action: "set_policy_state", content: (function () { var o = {}; o[q.group] = q.node; return o; })() };
    send(msg).then(function (r) { out.data.set = r; })
      .catch(function (e) { out.errs.set = String(e); })
      .then(function () { done(); });
    return;
  }
  // 内置策略组候选（get_server_description 仅 event-interaction 可用，这里试一次）
  if (action === "servers") {
    send({ action: "get_server_description", content: q.tag || "" })
      .then(function (r) { out.data.servers = r; })
      .catch(function (e) { out.errs.servers = String(e); })
      .then(function () { done(); });
    return;
  }
  var want = action === "all" ? Object.keys(map) : (map[action] ? [action] : []);
  var pending = want.length;
  if (pending === 0) {
    // 文件相关 action 或未知 action
    if (action === "files" || action === "file" || action === "all") {
      fileAction(action, q.path, out, done);
    } else {
      out.errs.action = "unknown action: " + action;
      done();
    }
    return;
  }
  want.forEach(function (a) {
    send(map[a]).then(function (r) { out.data[a] = r; }).catch(function (e) { out.errs[a] = String(e); })
      .then(function () {
        if (--pending === 0) {
          if (action === "all") fileAction("files", null, out, done);
          else done();
        }
      });
  });

  function fileAction(act, path, out, done) {
    // build 717+：脚本可读 iCloud Quantumult X/Data 目录
    // 尝试多种 API 形态，取第一个能用的
    var fn = null, fname = "";
    var cands = [
      ["readFile", ["readFile", "read", "fileRead"]],
      ["listFiles", ["listFiles", "listDirectory", "readdir", "files"]]
    ];
    try {
      for (var i = 0; i < cands.length; i++) {
        var names = cands[i][1];
        for (var j = 0; j < names.length; j++) {
          var scope = (typeof FileManager !== "undefined" && FileManager) ||
                      (typeof $file !== "undefined" && $file) ||
                      (typeof $files !== "undefined" && $files) ||
                      (typeof $fs !== "undefined" && $fs) ||
                      (typeof $configuration !== "undefined" && $configuration) || {};
          if (typeof scope[names[j]] === "function") { fn = scope[names[j]]; fname = names[j]; break; }
        }
        if (fn) break;
      }
    } catch (e) { out.errs.fileapi = String(e); }

    if (!fn) {
      out.data.files = { available: false, note: "no file API exposed in backend script env", tried: ["FileManager","$file","$files","$fs","$configuration"] };
      done();
      return;
    }
    try {
      var arg = act === "file" && path ? path : "Quantumult X/Data";
      Promise.resolve(fn.call(scope, arg)).then(function (r) {
        out.data.files = { available: true, api: fname, arg: arg, result: r };
        done();
      }).catch(function (e) { out.errs.files = String(e); done(); });
    } catch (e) { out.errs.files = String(e); done(); }
  }
})();
