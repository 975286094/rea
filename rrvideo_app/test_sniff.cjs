const fs = require('fs'), vm = require('vm');
const code = fs.readFileSync('rrvip_sniff.js','utf8');
const store = {}, notes = [];
function makeCtx(url, bodyObj){
  const ctx = {
    $request: {url},
    $response: {body: JSON.stringify(bodyObj), status:200, headers:{}},
    $persistentStore: {read:k=>store[k]||null, write:(v,k)=>{store[k]=v}},
    $notification: {post:(...a)=>notes.push(a)},
    $done: (o)=>{ctx.doneResult=o},
    console
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx;
}
const body = {code:"0000", data:{user:{id:1, vipMedal:{isExpired:true, endTime:"2026-01-01"}, isVip:false, level:2}, authorityInfo:{playRestricted:2}, watchInfo:{m3u8:null, privilege:false}}};
const c = makeCtx("https://api.yichengwlkj.com/m-station/user/profile", body);
console.log("done:", JSON.stringify(c.doneResult));
console.log("notes:", notes.length, notes[0] && notes[0][1].slice(0,300));
console.log("store keys:", Object.keys(store).slice(0,12));
