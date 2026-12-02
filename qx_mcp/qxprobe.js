/**
 * QX HTTP Backend — 能力探测 + 配置读取探针
 * 导入格式（在 QX HTTP Backend 页点 + 粘贴）：
 *   https://raw.githubusercontent.com/975286094/rea/main/qx_mcp/qxprobe.js, tag=qxprobe, path=^/qxprobe/
 * 访问：http://127.0.0.1:9999/qxprobe/
 * 返回 JSON：caps（可用 API）、cfg（读到的配置）、prefs（持久化存储）、req（请求信息）
 */
(function () {
  var out = {
    ok: true,
    ts: new Date().toISOString(),
    caps: {
      $configuration: typeof $configuration,
      $prefs: typeof $prefs,
      $task: typeof $task,
      $notify: typeof $notify,
      $request: typeof $request,
      $done: typeof $done
    },
    cfg: {},
    errs: {},
    prefs: null,
    req: null
  };
  var finished = false;
  function finish(extra) {
    if (finished) return;
    finished = true;
    if (extra) out.extra = extra;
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
  // 兜底超时：sendMessage 若不支持会挂起，6 秒后强制返回
  setTimeout(function () { finish({ timeout: true }); }, 6000);

  try {
    out.req = {
      url: $request && $request.url,
      path: $request && $request.path,
      method: $request && $request.method,
      headers: $request && $request.headers,
      body: $request && $request.body
    };
  } catch (e) { out.errs.req = String(e); }

  // 读取 $prefs（backend 里可用的持久化存储，可能含配置片段）
  try {
    if (typeof $prefs !== "undefined" && $prefs) {
      var p = {};
      for (var k in $prefs) { if (Object.prototype.hasOwnProperty.call($prefs, k)) p[k] = $prefs[k]; }
      out.prefs = p;
    }
  } catch (e) { out.errs.prefs = String(e); }

  // 通过 $configuration.sendMessage 读配置/状态（官方 sample-configuration-api.js 的 actions）
  var actions = [
    "get_running_mode",
    "get_policy_state",
    "get_customized_policy"
  ];
  if (typeof $configuration === "undefined" || !$configuration.sendMessage) {
    finish({ skip_cfg: "no $configuration.sendMessage" });
    return;
  }
  var pending = actions.length;
  actions.forEach(function (a) {
    var pr;
    try {
      pr = $configuration.sendMessage({ action: a });
    } catch (e) {
      out.errs[a] = String(e);
      if (--pending === 0) finish();
      return;
    }
    Promise.resolve(pr)
      .then(function (r) { out.cfg[a] = r; })
      .catch(function (e) { out.errs[a] = String(e); })
      .then(function () { if (--pending === 0) finish(); });
  });
})();
