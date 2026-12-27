import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const N=40;
const cpu0=process.cpuUsage(); const tStart=Date.now();
const teacher=await startInstance(18800);
const students=[];
for(let i=0;i<N;i++) students.push(await startInstance(18801+i));
console.log("instances started: teacher + "+students.length+" students in "+(Date.now()-tStart)+"ms");
const tLocal=client("127.0.0.1","tui","TeacherUI","pc");
const code=teacher.getCode();
let joined=0; const joinErrors=[];
const tj=Date.now();
for(const st of students){
  const c=client("127.0.0.1","sui","StudentUI","pc");
  const r=await c.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:18800});
  if(r.status===200) joined++; else joinErrors.push(r.status+" "+r.body);
}
check("40 students joined teacher by code", joined===N, joined+"/"+N+" in "+(Date.now()-tj)+"ms"+(joinErrors.length?" errors: "+joinErrors.slice(0,3).join(" | "):""));
let near=await tLocal.get(teacher.url,"/api/nearby");
check("teacher linked list = 40", near.json.linked.length===N, ""+near.json.linked.length);
await tLocal.post(teacher.url,"/api/classroom",{enabled:true,receiveOnly:true});
const src=path.join(teacher.base,"class-file.bin"); const buf=crypto.randomBytes(2*1024*1024); fs.writeFileSync(src,buf);
const targets=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}));
const t0=Date.now();
let send=await tLocal.post(teacher.url,"/api/send-to-pc",{targets,items:[{name:"class-file.bin",path:src}]});
console.log("send response", send.status, send.body.toString().slice(0,500)); check("send-to-all started 40", send.json.started===N, "started="+send.json.started);
let delivered=0, failed=0;
for(let i=0;i<300;i++){ await new Promise(r=>setTimeout(r,200));
  const d=await tLocal.get(teacher.url,"/api/deliveries");
  delivered=d.json.filter(x=>x.status==="delivered").length;
  failed=d.json.filter(x=>x.status==="failed").length;
  if(delivered+failed>=N) break; }
check("all 40 delivered (single send-to-all)", delivered===N, delivered+"/40, failed="+failed+" in "+(Date.now()-t0)+"ms");
let intact=students.filter(st=>st.shared().includes("class-file.bin") && sha(st.readShared("class-file.bin"))===sha(buf)).length;
check("all 40 files intact (sha)", intact===N, intact+"/40");
const stu=client("127.0.0.7",students[0].ownId,"Student1","pc");
let blocked=await stu.post(teacher.url,"/api/clipboard",{text:"student clip",origin:"pc"});
check("classroom clipboard blocked for students", blocked.status===403);
await tLocal.post(teacher.url,"/api/classroom",{enabled:false,receiveOnly:false});
await tLocal.post(teacher.url,"/api/clipboard",{text:"hello class 40",origin:"pc"});
let got=0;
for(let i=0;i<N;i++){ const c=client("127.0.0."+(10+i),"stu"+i,"Student"+i,"pc");
  const r=await c.get(teacher.url,"/api/clipboard");
  if(r.json?.latest?.text==="hello class 40") got++; }
check("clipboard reaches all 40", got===N, got+"/40");
// simultaneous uploads from 20 students to teacher
const ups=[]; const tu=Date.now();
for(let i=0;i<20;i++){ const c=client("127.0.0."+(60+i),"up"+i,"Uploader"+i,"pc");
  ups.push(c.upload(teacher.url,`up-${i}.bin`,crypto.randomBytes(500000))); }
const res=await Promise.allSettled(ups);
check("20 simultaneous uploads ok", res.every(r=>r.status==="fulfilled"),
  res.filter(r=>r.status==="fulfilled").length+"/20 in "+(Date.now()-tu)+"ms"+
  (res.some(r=>r.status==="rejected")?" errors: "+res.filter(r=>r.status==="rejected").slice(0,3).map(r=>r.reason.message).join(" | "):""));
let info=await tLocal.get(teacher.url,"/api/info");
check("teacher still responsive (no crash)", info.status===200);
const cpu=process.cpuUsage(cpu0);
console.log("total time "+(Date.now()-tStart)+"ms; process CPU user "+Math.round(cpu.user/1000)+"ms sys "+Math.round(cpu.system/1000)+"ms; RSS "+Math.round(process.memoryUsage().rss/1048576)+"MB (all 41 instances in one process)");
await teacher.close(); for(const st of students) await st.close();
process.exit(process.exitCode||0);
