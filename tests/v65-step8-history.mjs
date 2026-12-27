import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const N=40,P=18780;
const teacher=await startInstance(P); const students=[];
for(let i=0;i<N;i++) students.push(await startInstance(P+1+i));
const c=client("127.0.0.1","ui","UI","pc"); const code=teacher.getCode();
for(const st of students){ const sc=client("127.0.0.1","sui","SUI","pc");
  await sc.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:P}); }
const near=await c.get(teacher.url,"/api/nearby");
const targets=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}));
const items=[]; const bufs=[];
for(const n of ["lesson-a.bin","lesson-b.bin"]){ const p=path.join(teacher.base,n); const b=crypto.randomBytes(200000);
  fs.writeFileSync(p,b); items.push({name:n,path:p}); bufs.push(b); }
const r=await c.post(teacher.url,"/api/send-to-pc",{targets,items});
check("S8 2x40 started 80 batchId present", r.status===200 && r.json.started===80 && !!r.json.batchId, JSON.stringify(r.json));
async function waitGroups(want,timeout=90000){ const t0=Date.now(); let g=[];
  while(Date.now()-t0<timeout){ const nb=await c.get(teacher.url,"/api/nearby"); g=nb.json.deliveryGroups||[];
    if(g.length>=want && g.slice(0,want).every(x=>x.sending===0)) return {g,nb};
    await new Promise(r2=>setTimeout(r2,300)); } return {g}; }
let {g,nb}=await waitGroups(2);
check("S8 history groups = 2 entries (not 80)", g.length===2, "groups="+g.length+" "+JSON.stringify(g));
check("S8 each group 40/40 delivered 0 failed", g.every(x=>x.total===40&&x.delivered===40&&x.failed===0));
check("S8 detail deliveries 80 visible", nb.json.deliveries.length===80, ""+nb.json.deliveries.length);
let intact=0; for(const st of students) items.forEach((it,i)=>{ if(sha(st.readShared(it.name))===sha(bufs[i])) intact++; });
check("S8 80 copies SHA intact", intact===80, intact+"/80");
// failed summary: 39 real + 1 dead
const dead={id:"deadpc999",name:"Dead PC",ip:"127.0.0.1",port:19997};
const r2=await c.post(teacher.url,"/api/send-to-pc",{targets:[...targets.slice(0,39),dead],items:[items[0]]});
check("S8 mixed batch started 40", r2.json.started===40);
({g}=await waitGroups(3));
const mixed=g.find(x=>x.batchId===r2.json.batchId);
check("S8 mixed group 39/40, 1 failed", !!mixed && mixed.delivered===39 && mixed.failed===1 && mixed.total===40, JSON.stringify(mixed));
// re-send failed path: resend to a real student (UI button calls same API)
const r3=await c.post(teacher.url,"/api/send-to-pc",{targets:[targets[39]],items:[items[0]]});
({g}=await waitGroups(4));
const resent=g.find(x=>x.batchId===r3.json.batchId);
check("S8 re-send delivered 1/1", !!resent && resent.delivered===1 && resent.total===1, JSON.stringify(resent));
await teacher.close(); for(const st of students) await st.close();
process.exit(process.exitCode||0);
