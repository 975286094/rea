# Loon 版 Response Script：拦截 play/page 响应，解密 m3u8，强制 4K，通知跳外部播放器
# 用法：在插件 [Script] 段用 response if ${url} ~= /正则/ then script("<本文件URL>") with requires_body=true 引用
# 配置项：插件里 #!select = player,SenPlayer,Infuse,Fileball,VidHub,Alook,VLC,KMPlayer,IINA,nPlayer,Safari
#         脚本用 $persistentStore.read("player") 读取；自定义 scheme 用 #!input = customScheme

// ===== 纯 JS AES-128-CBC 解密（Loon JSC 无 crypto 模块，内联实现，兼容 Surge JSC）=====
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
// base64 解码：优先用 atob，Loon 无 atob 时纯 JS 兜底
function b64decode(str){
  if(typeof atob==='function'){try{return atob(str);}catch(e){}}
  var chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  var out=[],i=0,len=str.length,c1,c2,c3,c4,o1,o2,o3;
  str=String(str).replace(/[^A-Za-z0-9+\/=]/g,'');
  while(i<len){c1=chars.indexOf(str.charAt(i++));c2=chars.indexOf(str.charAt(i++));c3=chars.indexOf(str.charAt(i++));c4=chars.indexOf(str.charAt(i++));
    o1=(c1<<2)|(c2>>4);o2=((c2&15)<<4)|(c3>>2);o3=((c3&3)<<6)|c4;
    out.push(String.fromCharCode(o1));if(c3!==64)out.push(String.fromCharCode(o2));if(c4!==64)out.push(String.fromCharCode(o3));}
  return out.join('');
}
function aesCbcDecryptB64(cipherB64,keyStr,ivStr){var bin=b64decode(cipherB64),ct=[],i;for(i=0;i<bin.length;i++)ct.push(bin.charCodeAt(i)&0xff);var key=[],iv=[];for(i=0;i<16;i++){key.push(keyStr.charCodeAt(i));iv.push(ivStr.charCodeAt(i));}var w=expandKey(key),out=[],prev=iv,off;for(off=0;off<ct.length;off+=16){var block=ct.slice(off,off+16),dec=decryptBlock(block,w);for(i=0;i<16;i++)dec[i]^=prev[i];out=out.concat(dec);prev=block;}var pad=out[out.length-1];if(pad>0&&pad<=16)out=out.slice(0,out.length-pad);var str='';for(i=0;i<out.length;i++)str+=String.fromCharCode(out[i]);return str;}
// ===== AES 解密结束 =====

var IV='b1da7878016e4e2b';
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
function getCfg(key){
  try{
    if(typeof $persistentStore!=='undefined'&&$persistentStore.read){
      var v=$persistentStore.read(key);if(v)return v;
    }
  }catch(e){}
  try{
    if(typeof $argument!=='undefined'&&$argument){
      var m=new RegExp('(?:^|&)'+key+'=([^&]+)').exec($argument);
      if(m&&m[1])return decodeURIComponent(m[1]);
    }
  }catch(e){}
  return '';
}
var _player=getCfg('player')||'SenPlayer';
var _custom=getCfg('customScheme')||'';
var _scheme=PLAYER_MAP[_player.toLowerCase()]||PLAYER_MAP['senplayer'];

function buildPlayerUrl(m3u8){
  if(_custom){if(_custom.indexOf('{url}')>=0)return _custom.replace('{url}',encodeURIComponent(m3u8));return _custom+encodeURIComponent(m3u8);}
  var base=m3u8.replace(/^https?:\/\//,'');
  var p=_scheme.toLowerCase();
  if(p==='http://'||p==='safari')return m3u8;
  if(p==='alook://'||p==='vlc://'||p==='kmplayer://')return _scheme+base;
  return _scheme+encodeURIComponent(m3u8);
}
function decryptM3u8(urlEnc,newSign){
  if(!urlEnc||!newSign||newSign.length<20)return null;
  try{var p=aesCbcDecryptB64(urlEnc,newSign.substring(4,20),IV);return p.indexOf('http')===0?p:null;}catch(e){return null;}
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
  if(m3u8Obj&&m3u8Obj.url&&newSign){var p=decryptM3u8(m3u8Obj.url,newSign);if(p){m3u8Obj.decryptedM3u8=p;found.push({label:'HD',url:p});console.log('[rrvideo-loon] m3u8:',p);}}
  if(tria4k&&tria4k.url&&newSign){var p4=decryptM3u8(tria4k.url,newSign);if(p4){tria4k.decryptedM3u8=p4;found.push({label:'4K',url:p4});console.log('[rrvideo-loon] 4K m3u8:',p4);}}
  if(tria4k&&(tria4k.url||tria4k.decryptedM3u8)){
    data.currentQuality='UHD4K';
    if(Array.isArray(data.sortedItems)&&!data.sortedItems.some(function(x){return /4K/i.test(x.qualityCode||'');}))data.sortedItems.push({qualityCode:'UHD4K',qualityDescription:'4K 超高清'});
  }
  function notify(title,sub,content,url,autoDismiss){
    try{
      var attach=url?{openUrl:url}:undefined;
      $notification.post(title,sub,content,attach);
    }catch(e){console.log('[rrvideo-loon] notify err:',e);}
  }
  if(found.length){
    var best=found.filter(function(f){return f.label==='4K';})[0]||found[0];
    var body=best.url.length>90?best.url.substring(0,90)+'…':best.url;
    notify('人人视频 '+best.label+' 播放地址','点按用外部播放器播放',body,buildPlayerUrl(best.url),false);
  }else{
    var auth=data.authorityInfo;
    var reason=(auth&&auth.playRestricted===2)?'未登录或VIP受限，请先网页登录':(newSign?'响应无 m3u8 字段':'无签名');
    notify('人人视频 模块已触发','未拿到播放地址',reason,'',true);
  }
  console.log('[rrvideo-loon] processed, found='+found.length);
  return obj;
}

// ===== 入口 =====
if(typeof $response!=='undefined'&&$response){
  var body=$response.body;
  var out=body?processBody(body):null;
  $done(out?{status:$response.status,headers:Object.assign({},$response.headers),body:JSON.stringify(out)}:{});
}else{
  var fs=require('fs');var input=process.argv[2];
  if(input&&fs.existsSync(input)){var r=processBody(fs.readFileSync(input,'utf8'));console.log(JSON.stringify(r,null,2).substring(0,2000));}
  else{console.log('usage: node rrvideo_response.loon.js <response.json>');}
}
