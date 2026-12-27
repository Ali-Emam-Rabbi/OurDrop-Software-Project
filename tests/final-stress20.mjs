import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const N=20;
const teacher=await startInstance(18800);
const students=[];
for(let i=0;i<N;i++) students.push(await startInstance(18801+i));
const tLocal=client("127.0.0.1","tui","TeacherUI","pc");
const code=teacher.getCode();
let joined=0;
for(const st of students){
  const c=client("127.0.0.1","sui","StudentUI","pc");
  const r=await c.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:18800});
  if(r.status===200) joined++;
}
check("20 students joined teacher", joined===N, joined+"/"+N);
let near=await tLocal.get(teacher.url,"/api/nearby");
check("teacher linked list = 20", near.json.linked.length===N, ""+near.json.linked.length);
await tLocal.post(teacher.url,"/api/classroom",{enabled:true,receiveOnly:true});
const src=path.join(teacher.base,"class-file.bin"); const buf=crypto.randomBytes(2*1024*1024); fs.writeFileSync(src,buf);
const targets=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}));
const t0=Date.now();
let send=await tLocal.post(teacher.url,"/api/send-to-pc",{targets,items:[{name:"class-file.bin",path:src}]});
check("send-to-all started 20", send.json.started===N);
let delivered=0;
for(let i=0;i<150;i++){ await new Promise(r=>setTimeout(r,200));
  const d=await tLocal.get(teacher.url,"/api/deliveries");
  delivered=d.json.filter(x=>x.status==="delivered").length;
  if(delivered===N) break; }
check("all 20 delivered", delivered===N, delivered+"/20 in "+(Date.now()-t0)+"ms");
let intact=students.filter(st=>st.shared().includes("class-file.bin") && sha(st.readShared("class-file.bin"))===sha(buf)).length;
check("all 20 files intact (sha)", intact===N, intact+"/20");
// clipboard in classroom: student PC blocked; teacher post ok
const stu=client("127.0.0.7",students[0].ownId,"Student1","pc");
let blocked=await stu.post(teacher.url,"/api/clipboard",{text:"student clip",origin:"pc"});
check("classroom clipboard blocked for students", blocked.status===403);
await tLocal.post(teacher.url,"/api/classroom",{enabled:false,receiveOnly:false});
await tLocal.post(teacher.url,"/api/clipboard",{text:"hello class",origin:"pc"});
let got=0;
for(let i=0;i<N;i++){ const c=client("127.0.0."+(10+i),"stu"+i,"Student"+i,"pc");
  const r=await c.get(teacher.url,"/api/clipboard");
  if(r.json?.latest?.text==="hello class") got++; }
check("clipboard reaches all 20", got===N, got+"/20");
// simultaneous uploads from 10 students to teacher
const ups=[];
for(let i=0;i<10;i++){ const c=client("127.0.0."+(30+i),"up"+i,"Uploader"+i,"pc");
  ups.push(c.upload(teacher.url,`up-${i}.bin`,crypto.randomBytes(500000))); }
const res=await Promise.allSettled(ups);
check("10 simultaneous uploads ok", res.every(r=>r.status==="fulfilled"), res.filter(r=>r.status==="fulfilled").length+"/10");
let info=await tLocal.get(teacher.url,"/api/info");
check("teacher still responsive (no crash)", info.status===200);
await teacher.close(); for(const st of students) await st.close();
process.exit(process.exitCode||0);
