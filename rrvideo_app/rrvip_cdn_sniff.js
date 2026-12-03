/**
 * 人人抢先剧场 App —— CDN 播放地址嗅探器 (Loon http-request)
 * 拦截 ws-302-cdn-play.syycwlkj.com 的 .mp4 请求
 * 提取完整播放 URL 发通知，点按跳外部播放器
 * 不改包，只读放行
 */
(function () {
  var url = $request.url || "";
  
  // 只处理 CDN 播放请求
  if (url.indexOf("cdn-play.syycwlkj.com") === -1 || url.indexOf(".mp4") === -1) {
    $done({}); return;
  }

  // 提取关键信息
  var quality = "unknown";
  var m = url.match(/-(\w+)\.mp4/);
  if (m) quality = m[1];

  var seasonId = "";
  m = url.match(/seasonId=(\d+)/);
  if (m) seasonId = m[1];

  var uid = "";
  m = url.match(/uid=(\d+)/);
  if (m) uid = m[1];

  // 完整 URL 存到 persistentStore
  try {
    $persistentStore.write(url, "rrvip_cdn_url");
    $persistentStore.write(JSON.stringify({
      url: url,
      quality: quality,
      seasonId: seasonId,
      uid: uid,
      ts: Date.now()
    }), "rrvip_cdn_info");
  } catch (e) {}

  // 发通知，body 是完整 URL，点按可复制/打开
  $notification.post(
    "人人视频 CDN 播放地址",
    "清晰度: " + quality + " | 剧集ID: " + seasonId,
    url,
    {openUrl: url}  // 点按直接在浏览器打开（会触发下载或播放）
  );

  $done({}); // 原样放行
})();
