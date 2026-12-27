import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check } from "./helpers.mjs";
const N=40,P=19000;
const teacher=await startInstance(P);
const students=[];
for(let i=0;i<N;i++) students.push(await startInstance(P+1+i));
const tLocal=client("127.0.0.1","tui","TeacherUI","pc");
const code=teacher.getCode();
for(const st of students){ const c=client("127.0.0.1","sui","StudentUI","pc");
  await c.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:P}); }
let near=await tLocal.get(teacher.url,"/api/nearby");
const targets=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}));
console.log("joined linked",targets.length);
// Q1 queue overflow: 30 targets x 25 files = 750 jobs, queue cap 600
const items=[];
for(let i=0;i<25;i++){ const p=path.join(teacher.base,"q"+i+".bin");
  fs.writeFileSync(p,crypto.randomBytes(50000)); items.push({name:"q"+i+".bin",path:p}); }
const r=await tLocal.post(teacher.url,"/api/send-to-pc",{targets:targets.slice(0,30),items});
console.log("Q1 response",r.status,JSON.stringify(r.json));
const t0=Date.now(); let d=[];
while(Date.now()-t0<180000){
  d=(await tLocal.get(teacher.url,"/api/deliveries")).json;
  const q=d.filter(x=>/^q\d+\.bin$/.test(x.name));
  if(Date.now()-t0>20000) break;
  await new Promise(r2=>setTimeout(r2,500));
}
const q=d.filter(x=>/^q\d+\.bin$/.test(x.name));
console.log("Q1 visible records",q.length,"delivered",q.filter(x=>x.status==="delivered").length,"failed",q.filter(x=>x.status==="failed").length,"time",Date.now()-t0);
let copies=0;
for(const st of students.slice(0,30)) copies+=st.shared().filter(f=>/^q\d+\.bin$/.test(f)).length;
console.log("Q1 actual file copies on 30 students:",copies,"of 750");
check("Q1 all 750 jobs actually delivered", copies===750, copies+"/750, reported started="+r.json.started);
// Q2 approval mode: enable, 45 fresh phones try clipboard read
await tLocal.post(teacher.url,"/api/settings",{require_approval:true}).catch(()=>{});
let codes={};
for(let i=0;i<45;i++){ const c=client("127.0.3."+(i+1),"appr"+i,"Appr"+i,"phone");
  const rr=await c.get(teacher.url,"/api/clipboard");
  codes[rr.status]=(codes[rr.status]||0)+1; }
console.log("Q2 approval-on clipboard statuses",JSON.stringify(codes));
const pend=await tLocal.get(teacher.url,"/api/approvals").catch(()=>null);
console.log("Q2 approvals endpoint",pend?.status,JSON.stringify(pend?.json)?.slice(0,300));
await tLocal.post(teacher.url,"/api/settings",{require_approval:false}).catch(()=>{});
const info=await tLocal.get(teacher.url,"/api/info");
check("Q3 teacher responsive", info.status===200);
console.log("RSS "+Math.round(process.memoryUsage().rss/1048576)+"MB");
await teacher.close(); for(const st of students) await st.close().catch(()=>{});
process.exit(process.exitCode||0);
