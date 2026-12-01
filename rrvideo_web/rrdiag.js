// 极简诊断：收到响应就发通知，不做任何解密
try {
  var b = ($response && $response.body) ? String($response.body).substring(0,60) : 'NO_BODY';
  $notification.post('人人视频 脚本已触发', '模块工作正常', 'body=' + b, {'auto-dismiss': false});
  console.log('[rrdiag] body len=' + (($response&&$response.body)?String($response.body).length:0));
} catch(e) {
  $notification.post('人人视频 脚本出错', e.toString(), '', {'auto-dismiss': false});
}
$done({});
