#!/usr/bin/env node
/*
 * rrvideo web (mh.yichengwlkj.com) 播放地址解密 & 4K 解锁 & 外部播放器
 * Surge http-response script（无依赖，兼容 Surge JSC 引擎）
 *
 * 拦截 api.yichengwlkj.com 的 /m-station/drama/(play|page) 响应：
 * 1) AES-CBC 解密 m3u8.url  → 明文
 * 2) 强制画质切到 UHD4K
 * 3) 发通知：点一下丢外部播放器
 *
 * 解密（站点 JS 模块 38186.e2）：AES-CBC-PKCS7, key=newSign.substring(4,20), iv="b1da7878016e4e2b"
 *
 * 播放器配置：改 PLAYER_SCHEME / PLAYER_MODE
 *   system  → 点通知用系统「选择打开方式」（默认，最通用）
 *   prefix  → 把 https:// 替换成 scheme，如 nPlayer 用 'nplayer-https://'
 *   prepend → scheme 拼在编码 URL 前，如 Infuse 用 'infuse://x-callback-url/play?url='
 */

// ===== 纯 JS AES-128-CBC 解密（Surge 无 crypto 模块/CryptoJS，内联实现）=====
var SBOX=new Array(256),INV=new Array(256),_i,_x,_y,_s,_k;
function _gfMul(a,b){var r=0;while(b){if(b&1)r^=a;a=((a<<1)^((a&0x80)?0x1b:0))&0xff;b>>=1;}return r&0xff;}
function _gfPow(a,n){var r=1;while(n){if(n&1)r=_gfMul(r,a);a=_gfMul(a,a);n>>=1;}return r;}
for(_i=0;_i<256;_i++){_x=_i===0?0:_gfPow(_i,254);_s=_x;_y=_x;for(_k=0;_k<4;_k++){_x=((_x<<1)|(_x>>7))&0xff;_s^=_x;}SBOX[_i]=_s^0x63;INV[_s^0x63]=_i;}
function xtime(a){return((a<<1)^((a&0x80)?0x1b:0))&0xff;}
function mul(a,b){var r=0;while(b){if(b&1)r^=a;a=xtime(a);b>>=1;}return r&0xff;}
function expandKey(key){var W=[],i,j;for(i=0;i<4;i++)W.push([key[4*i],key[4*i+1],key[4*i+2],key[4*i+3]]);var rcon=1;for(i=4;i<44;i++){var t=W[i-1].slice();if(i%4===0){t=[SBOX[t[1]],SBOX[t[2]],SBOX[t[3]],SBOX[t[0]]];t[0]^=rcon;rcon=xtime(rcon);}W.push([W[i-4][0]^t[0],W[i-4][1]^t[1],W[i-4][2]^t[2],W[i-4][3]^t[3]]);}var w=[];for(i=0;i<44;i++)for(j=0;j<4;j++)w.push(W[i][j]);return w;}
function invShiftRows(s){var o=new Array(16),r,c;for(c=0;c<4;c++)for(r=0;r<4;r++)o[4*c+r]=s[4*((c-r+4)%4)+r];return o;}
function invMixColumns(s){var o=new Array(16),c,a0,a1,a2,a3;for(c=0;c<4;c++){a0=s[4*c];a1=s[4*c+1];a2=s[4*c+2];a3=s[4*c+3];o[4*c]=mul(a0,14)^mul(a1,11)^mul(a2,13)^mul(a3,9);o[4*c+1]=mul(a0,9)^mul(a1,14)^mul(a2,11)^mul(a3,13);o[4*c+2]=mul(a0,13)^mul(a1,9)^mul(a2,14)^mul(a3,11);o[4*c+3]=mul(a0,11)^mul(a1,13)^mul(a2,9)^mul(a3,14);}return o;}
function decryptBlock(inb,w){var s=inb.slice(),i,round;for(i=0;i<16;i++)s[i]^=w[160+i];for(round=9;round>=1;round--){s=invShiftRows(s);for(i=0;i<16;i++)s[i]=INV[s[i]];for(i=0;i<16;i++)s[i]^=w[round*16+i];s=invMixColumns(s);}s=invShiftRows(s);for(i=0;i<16;i++)s[i]=INV[s[i]];for(i=0;i<16;i++)s[i]^=w[i];return s;}
function aesCbcDecryptB64(cipherB64,keyStr,ivStr){var bin=atob(cipherB64),ct=[],i;for(i=0;i<bin.length;i++)ct.push(bin.charCodeAt(i)&0xff);var key=[],iv=[];for(i=0;i<16;i++){key.push(keyStr.charCodeAt(i));iv.push(ivStr.charCodeAt(i));}var w=expandKey(key),out=[],prev=iv,off;for(off=0;off<ct.length;off+=16){var block=ct.slice(off,off+16),dec=decryptBlock(block,w);for(i=0;i<16;i++)dec[i]^=prev[i];out=out.concat(dec);prev=block;}var pad=out[out.length-1];if(pad>0&&pad<=16)out=out.slice(0,out.length-pad);var str='';for(i=0;i<out.length;i++)str+=String.fromCharCode(out[i]);return str;}
// ===== AES 解密结束 =====

var IV='b1da7878016e4e2b';
// 播放器映射（参考 Yu9191/RRSP.js）
var PLAYER_MAP={
  'senplayer':'SenPlayer://x-callback-url/play?url=',
  'infuse':'infuse://x-callback-url/play?url=',
  'fileball':'filebox://play?url=',
  'vidhub':'open-vidhub://x-callback-url/open?url=',
  'alook':'Alook://',
  'vlc':'vlc://',
  'kmplayer':'kmplayer://',
  'iina':'iina://weblink?url=',
  'nplayer':'nplayer-http://',
  'safari':'http://'
};
// 从 $argument 解析播放器名（形如 player=Infuse&...）；默认 SenPlayer
var _player='SenPlayer';
try{
  if(typeof $argument!=='undefined'&&$argument){
    var m=/(?:^|&)player=([^&]+)/.exec($argument);
    if(m&&m[1])_player=decodeURIComponent(m[1]);
    var sm=/(?:^|&)scheme=([^&]+)/.exec($argument);
    if(sm&&sm[1])PLAYER_MAP['custom']=decodeURIComponent(sm[1]);
  }
}catch(e){}
var _scheme=PLAYER_MAP[_player.toLowerCase()]||PLAYER_MAP['senplayer'];
var _custom=PLAYER_MAP['custom'];

function buildPlayerUrl(m3u8){
  var base=m3u8.replace(/^https?:\/\//,''); // 去掉协议头，scheme 里已带
  if(_custom){ // 自定义 scheme，支持 {url} 占位符
    if(_custom.indexOf('{url}')>=0)return _custom.replace('{url}',encodeURIComponent(m3u8));
    return _custom+encodeURIComponent(m3u8);
  }
  var p=_scheme.toLowerCase();
  if(p==='http://'||p==='safari')return m3u8;           // Safari 直接开原链接
  if(p==='alook://'||p==='vlc://'||p==='kmplayer://')return _scheme+base; // 前缀式
  return _scheme+encodeURIComponent(m3u8);              // x-callback-url 式
}
function decryptM3u8(urlEnc,newSign){
  if(!urlEnc||!newSign||newSign.length<20)return null;
  try{return aesCbcDecryptB64(urlEnc,newSign.substring(4,20),IV);}catch(e){return null;}
}
function processBody(raw){
  var obj;
  try{obj=JSON.parse(typeof raw==='string'?raw:raw+'');}catch(e){return null;}
  var data=obj&&obj.data;
  if(!data)return obj;
  var newSign=data.newSign||(data.watchInfo&&data.watchInfo.newSign);
  var m3u8Obj=data.m3u8||(data.watchInfo&&data.watchInfo.m3u8);
  var tria4k=data.tria4kPlayInfo||(data.watchInfo&&data.watchInfo.tria4kPlayInfo);
  var found=[];
  if(m3u8Obj&&m3u8Obj.url&&newSign){var p=decryptM3u8(m3u8Obj.url,newSign);if(p&&p.indexOf('http')===0){m3u8Obj.decryptedM3u8=p;found.push({label:'HD',url:p});console.log('[rrvideo] m3u8:',p);}}
  if(tria4k&&tria4k.url&&newSign){var p4=decryptM3u8(tria4k.url,newSign);if(p4&&p4.indexOf('http')===0){tria4k.decryptedM3u8=p4;found.push({label:'4K',url:p4});console.log('[rrvideo] 4K m3u8:',p4);}}
  if(tria4k&&(tria4k.url||tria4k.decryptedM3u8)){
    data.currentQuality='UHD4K';
    if(Array.isArray(data.sortedItems)&&!data.sortedItems.some(function(x){return /4K/i.test(x.qualityCode||'');}))data.sortedItems.push({qualityCode:'UHD4K',qualityDescription:'4K 超高清'});
  }
  if(found.length&&typeof $notification!=='undefined'&&$notification.post){
    var best=found.filter(function(f){return f.label==='4K';})[0]||found[0];
    var body=best.url.length>90?best.url.substring(0,90)+'…':best.url;
    try{$notification.post('人人视频 '+best.label+' 播放地址','点按用外部播放器播放',body,{url:buildPlayerUrl(best.url),'auto-dismiss':false,sound:true});}catch(e){console.log('[rrvideo] notify err:',e);}
  }
  // 诊断通知：没拿到播放地址时提示原因（便于确认脚本工作 / 判断是否未登录）
  if(!found.length&&typeof $notification!=='undefined'&&$notification.post){
    var auth=data.authorityInfo;
    var reason=(auth&&auth.playRestricted===2)?'未登录或VIP受限，请先网页登录':(newSign?'响应无 m3u8 字段':'无签名');
    try{$notification.post('人人视频 模块已触发','未拿到播放地址',reason,{'auto-dismiss':true});}catch(e){}
  }
  console.log('[rrvideo] processed, found='+found.length);
  return obj;
}

// Surge 环境（v2 加载自检）
if(typeof $response!=='undefined'&&$response&&typeof $notification!=='undefined'&&$notification.post){
  try{$notification.post('人人视频模块 v2 已加载','脚本正在工作','如持续收到此通知但无播放地址，说明未登录',{'auto-dismiss':true});}catch(e){}
}
// Surge 环境
if(typeof $response!=='undefined'&&$response){
  var body=$response.body;
  if(body){var out=processBody(body);$done(out?{body:JSON.stringify(out)}:{});}else{$done({});}
}else{
  // Node 自测
  var fs=require('fs');var input=process.argv[2];
  if(input&&fs.existsSync(input)){var r=processBody(fs.readFileSync(input,'utf8'));console.log(JSON.stringify(r,null,2).substring(0,2000));}
  else{console.log('usage: node rrvideo_response.js <response.json>');}
}
