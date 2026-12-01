#!/usr/bin/env node
/*
 * rrvideo web (mh.yichengwlkj.com) 播放地址解密 & 4K 解锁
 *
 * 作为 Surge http-response script 使用（requires_body=true）。
 * 拦截 api.yichengwlkj.com 的 /m-station/drama/play 与 /drama/page 响应，
 * 1) 把 AES-CBC 加密的 m3u8.url 解密成明文并写回响应（字段 decryptedM3u8）
 * 2) 把当前画质强制切到 UHD4K（若存在 tria4kPlayInfo）
 * 3) console.log 明文地址，方便外部播放器 / 日志抓取
 *
 * 解密算法（来自站点 JS 模块 38186.e2）：
 *   AES-CBC-PKCS7, key = newSign.substring(4,20), iv = "b1da7878016e4e2b"
 */
const crypto = require('crypto');

const IV = 'b1da7878016e4e2b';

function aesCbcDecrypt(cipherTextB64, keyStr, ivStr) {
  try {
    const key = Buffer.from(keyStr, 'utf8');
    const iv = Buffer.from(ivStr, 'utf8');
    const cipherBuf = Buffer.from(cipherTextB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    decipher.setAutoPadding(true);
    let out = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
    return out.toString('utf8');
  } catch (e) {
    return null;
  }
}

function decryptM3u8(urlEnc, newSign) {
  if (!urlEnc || !newSign || newSign.length < 20) return null;
  const key = newSign.substring(4, 20);
  return aesCbcDecrypt(urlEnc, key, IV);
}

function processBody(raw) {
  let obj;
  try {
    // 响应可能被外层 AES-ECB 加密（needDecrypt）。若解密失败则按明文 JSON 处理。
    try { obj = JSON.parse(raw); }
    catch (e) {
      const DES_KEY = '3b744389882a4067';
      const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from(DES_KEY, 'utf8'), null);
      d.setAutoPadding(true);
      const dec = Buffer.concat([d.update(Buffer.from(raw, 'base64')), d.final()]).toString('utf8');
      obj = JSON.parse(dec);
    }
  } catch (e) {
    return null;
  }

  const data = obj && obj.data;
  if (!data) return obj;

  const newSign = data.newSign || (data.watchInfo && data.watchInfo.newSign);
  const m3u8Obj = data.m3u8 || (data.watchInfo && data.watchInfo.m3u8);
  const tria4k = data.tria4kPlayInfo || (data.watchInfo && data.watchInfo.tria4kPlayInfo);

  let plain = null;
  if (m3u8Obj && m3u8Obj.url && newSign) {
    plain = decryptM3u8(m3u8Obj.url, newSign);
    if (plain) {
      m3u8Obj.decryptedM3u8 = plain;
      console.log('[rrvideo] m3u8:', plain);
    }
  }
  if (tria4k && tria4k.url && newSign) {
    const p4k = decryptM3u8(tria4k.url, newSign);
    if (p4k) {
      tria4k.decryptedM3u8 = p4k;
      console.log('[rrvideo] 4K m3u8:', p4k);
    }
  }

  // 强制 4K：把 currentQuality 改成 UHD4K（若响应里有 4K 信息）
  if (tria4k && (tria4k.url || tria4k.decryptedM3u8)) {
    data.currentQuality = 'UHD4K';
    if (data.sortedItems && Array.isArray(data.sortedItems)) {
      const has4k = data.sortedItems.some(x => /4K/i.test(x.qualityCode || ''));
      if (!has4k) data.sortedItems.push({ qualityCode: 'UHD4K', qualityDescription: '4K 超高清' });
    }
  }
  return obj;
}

// Surge 环境
if (typeof $response !== 'undefined' && $response) {
  const body = $response.body;
  if (body) {
    const out = processBody(body);
    if (out) {
      $done({ body: JSON.stringify(out) });
    } else {
      $done({});
    }
  } else {
    $done({});
  }
} else {
  // Node 本地自测
  const fs = require('fs');
  const input = process.argv[2];
  if (input && fs.existsSync(input)) {
    const r = processBody(fs.readFileSync(input, 'utf8'));
    console.log(JSON.stringify(r, null, 2).substring(0, 2000));
  } else {
    console.log('usage: node rrvideo_response.js <response.json>');
  }
}
