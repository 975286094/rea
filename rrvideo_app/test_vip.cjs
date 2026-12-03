const fs=require('fs'),vm=require('vm');
const code=fs.readFileSync('rrvip_vip.js','utf8');
function run(url,obj){
  const ctx={$request:{url},$response:{body:JSON.stringify(obj),status:200,headers:{'content-encoding':'br'}},
    $persistentStore:{read:()=>null,write:()=>{}},$notification:{post:()=>{}},$done:o=>{ctx.r=o},console};
  vm.createContext(ctx);vm.runInContext(code,ctx);return ctx.r;
}
const cases=[
 ["profile",{code:"0000",data:{user:{isVip:false,vipMedal:{isExpired:true,endTime:"2026-01-01"},level:2,vipType:"free"}}}],
 ["page",{code:"0000",data:{authorityInfo:{playRestricted:2,shareRestricted:false},watchInfo:{m3u8:null,privilege:false},dramaInfo:{feeMode:"free"}}}],
 ["unrelated",{code:"0000",data:{foo:1}}]
];
for(const [name,obj] of cases){
  const u=name==="unrelated"?"https://api.x.com/other":"https://api.yichengwlkj.com/m-station/"+(name==="profile"?"user/profile":"drama/page");
  const r=run(u,obj);
  console.log("=== "+name+" ->", r?JSON.stringify(JSON.parse(r.body)):"PASS-THROUGH(empty)");
}
