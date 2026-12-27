import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
// 40 students x 16 files = 640 jobs (old cap 600 silently lost 36+)
const N=40,P=18720;
const teacher=await startInstance(P); const students=[];
for(let i=0;i<N;i++) students.push(await startInstance(P+1+i));
const c=client("127.0.0.1","ui","UI","pc"); const code=teacher.getCode();
for(const st of students){ const sc=client("127.0.0.1","sui","SUI","pc");
  await sc.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:P}); }
const near=await c.get(teacher.url,"/api/nearby");
const targets=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}));
check("S7 40 joined", targets.length===N, ""+targets.length);
const items=[]; const bufs=[];
for(let i=0;i<16;i++){ const p=path.join(teacher.base,"q"+i+".bin"); const b=crypto.randomBytes(30000);
  fs.writeFileSync(p,b); items.push({name:"q"+i+".bin",path:p}); bufs.push(b); }
const r=await c.post(teacher.url,"/api/send-to-pc",{targets,items});
check("S7 640 jobs started, 0 rejected", r.status===200 && r.json.started===640 && r.json.rejected===0, JSON.stringify(r.json));
const t0=Date.now(); let copies=0;
while(Date.now()-t0<120000){
  copies=students.reduce((a,st)=>a+st.shared().filter(f=>/^q\d+\.bin$/.test(f)).length,0);
  if(copies>=640) break; await new Promise(r2=>setTimeout(r2,400));
}
check("S7 all 640 copies delivered, none silently lost", copies===640, copies+"/640 in "+(Date.now()-t0)+"ms");
let intact=0;
for(const st of students) for(let i=0;i<16;i++)
  if(st.shared().includes("q"+i+".bin") && sha(st.readShared("q"+i+".bin"))===sha(bufs[i])) intact++;
check("S7 all 640 copies SHA intact", intact===640, intact+"/640");
await teacher.close(); for(const st of students) await st.close();
process.exit(process.exitCode||0);
