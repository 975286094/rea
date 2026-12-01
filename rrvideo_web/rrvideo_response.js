#!/usr/bin/env node
/*
 * rrvideo web (mh.yichengwlkj.com) 播放地址解密 & 4K 解锁 & 外部播放器
 *
 * 作为 Surge http-response script 使用（requires_body=true）。
 * 拦截 api.yichengwlkj.com 的 /m-station/drama/play 与 /drama/page 响应：
 * 1) 把 AES-CBC 加密的 m3u8.url 解密成明文
 * 2) 强制画质切到 UHD4K（若响应含 tria4kPlayInfo）
 * 3) 发系统通知：点一下即把明文 m3u8 丢给外部播放器（URL Scheme 可配置）
 *
 * 解密算法（站点 JS 模块 38186.e2）：
 *   AES-CBC-PKCS7, key = newSign.substring(4,20), iv = "b1da7878016e4e2b"
 *
 * === 外部播放器配置 ===
 * 修改下方 PLAYER_SCHEME：
 *   VLC      -> "vlc://"
 *   nPlayer  -> "nplayer-https://"   （把 https:// 换成 nplayer-https://）
 *   Infuse   -> "infuse://x-callback-url/play?url="
 *   IINA     -> "iina://weblink?url="
 *   直接链接 -> ""  （通知点开就用系统默认 App）
 * 留空时通知点开直接用 m3u8 原链接。
 */
const crypto = require('crypto');

const IV = 'b1da7878016e4e2b';
// ↓↓↓ 改成你装的播放器 ↓↓↓
const PLAYER_SCHEME = '';
// 模式：
//   'system'  -> 通知点开直接用 m3u8 原链接，iOS 弹出「选择打开方式」（最通用，推荐）
//   'prefix'  -> 把 https:// 替换成 scheme，如 nPlayer 用 'nplayer-https://'
//   'prepend' -> scheme 拼在编码后的完整 URL 前，如 Infuse 用 'infuse://x-callback-url/play?url='
const PLAYER_MODE = 'system';

function buildPlayerUrl(m3u8) {
  if (PLAYER_MODE === 'none' || !PLAYER_SCHEME) return m3u8;
  if (PLAYER_MODE === 'prefix') {
    // 把 https:// / http:// 替换成 scheme
    return m3u8.replace(/^https?:\/\//, PLAYER_SCHEME);
  }
  // prepend: scheme 直接拼在完整 URL 前
  return PLAYER_SCHEME + encodeURIComponent(m3u8);
}

function aesCbcDecrypt(cipherTextB64, keyStr, ivStr) {
  try {
    const key = Buffer.from(keyStr, 'utf8');
    const iv = Buffer.from(ivStr, 'utf8');
    const cipherBuf = Buffer.from(cipherTextB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(cipherBuf), decipher.final()]).toString('utf8');
  } catch (e) { return null; }
}

function decryptM3u8(urlEnc, newSign) {
  if (!urlEnc || !newSign || newSign.length < 20) return null;
  return aesCbcDecrypt(urlEnc, newSign.substring(4, 20), IV);
}

function processBody(raw) {
  let obj;
  try {
    try { obj = JSON.parse(raw); }
    catch (e) {
      const KEY = '3b744389882a4067';
      const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from(KEY, 'utf8'), null);
      d.setAutoPadding(true);
      const dec = Buffer.concat([d.update(Buffer.from(raw, 'base64')), d.final()]).toString('utf8');
      obj = JSON.parse(dec);
    }
  } catch (e) { return null; }

  const data = obj && obj.data;
  if (!data) return obj;

  const newSign = data.newSign || (data.watchInfo && data.watchInfo.newSign);
  const m3u8Obj = data.m3u8 || (data.watchInfo && data.watchInfo.m3u8);
  const tria4k = data.tria4kPlayInfo || (data.watchInfo && data.watchInfo.tria4kPlayInfo);

  const found = [];
  if (m3u8Obj && m3u8Obj.url && newSign) {
    const p = decryptM3u8(m3u8Obj.url, newSign);
    if (p) { m3u8Obj.decryptedM3u8 = p; found.push({ label: 'HD', url: p }); console.log('[rrvideo] m3u8:', p); }
  }
  if (tria4k && tria4k.url && newSign) {
    const p = decryptM3u8(tria4k.url, newSign);
    if (p) { tria4k.decryptedM3u8 = p; found.push({ label: '4K', url: p }); console.log('[rrvideo] 4K m3u8:', p); }
  }

  // 强制 4K
  if (tria4k && (tria4k.url || tria4k.decryptedM3u8)) {
    data.currentQuality = 'UHD4K';
    if (Array.isArray(data.sortedItems) && !data.sortedItems.some(x => /4K/i.test(x.qualityCode || ''))) {
      data.sortedItems.push({ qualityCode: 'UHD4K', qualityDescription: '4K 超高清' });
    }
  }

  // 通知：点一下丢外部播放器（优先 4K）
  if (typeof $notification !== 'undefined' && $notification.post && found.length) {
    const best = found.find(f => f.label === '4K') || found[0];
    const title = `人人视频 ${best.label} 播放地址`;
    const body = best.url.length > 90 ? best.url.substring(0, 90) + '…' : best.url;
    try {
      $notification.post(title, '点按用外部播放器播放', body, {
        url: buildPlayerUrl(best.url),
        'auto-dismiss': false,
        sound: true
      });
    } catch (e) {
      console.log('[rrvideo] notification failed:', e);
    }
  }
  return obj;
}

// Surge 环境
if (typeof $response !== 'undefined' && $response) {
  const body = $response.body;
  if (body) {
    const out = processBody(body);
    $done(out ? { body: JSON.stringify(out) } : {});
  } else { $done({}); }
} else {
  const fs = require('fs');
  const input = process.argv[2];
  if (input && fs.existsSync(input)) {
    const r = processBody(fs.readFileSync(input, 'utf8'));
    console.log(JSON.stringify(r, null, 2).substring(0, 2000));
  } else { console.log('usage: node rrvideo_response.js <response.json>'); }
}
