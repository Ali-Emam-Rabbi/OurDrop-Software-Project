import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const N=40, P=18900;
const teacher=await startInstance(P);
const students=[];
for(let i=0;i<N;i++) students.push(await startInstance(P+1+i));
const tLocal=client("127.0.0.1","tui","TeacherUI","pc");
const code=teacher.getCode();
let joined=0;
for(const st of students){
  const c=client("127.0.0.1","sui","StudentUI","pc");
  const r=await c.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:P});
  if(r.status===200) joined++;
}
check("H0 40 joined", joined===N, joined+"/"+N);
let near=await tLocal.get(teacher.url,"/api/nearby");
const targets=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}));
const mk=(name,mb)=>{const p=path.join(teacher.base,name);const b=crypto.randomBytes(mb*1024*1024);fs.writeFileSync(p,b);return{p,b};};
async function waitDeliveries(min,timeoutMs=60000){
  const t0=Date.now(); let d=[];
  while(Date.now()-t0<timeoutMs){
    d=(await tLocal.get(teacher.url,"/api/deliveries")).json;
    const done=d.filter(x=>x.status!=="sending").length;
    if(done>=min) break;
    await new Promise(r=>setTimeout(r,250));
  }
  return d;
}
// H1 classroom receive-only: student upload to teacher blocked?
await tLocal.post(teacher.url,"/api/classroom",{enabled:true,receiveOnly:true});
{
  const stu=client("127.0.0.7","studentpc1","Student1","pc");
  let status="?", err="";
  try{ await stu.upload(teacher.url,"student-file.bin",crypto.randomBytes(100000)); status="uploaded"; }
  catch(e){ status="blocked"; err=e.message; }
  check("H1 classroom receive-only blocks student upload", status==="blocked", status+" "+err);
  check("H1b student file not in teacher shared", !teacher.shared().includes("student-file.bin"));
}
await tLocal.post(teacher.url,"/api/classroom",{enabled:false,receiveOnly:false});
// H2 same-name different content from 10 students at once
{
  const bufs=[]; const ups=[];
  for(let i=0;i<10;i++){ const b=crypto.randomBytes(300000); bufs.push(b);
    const c=client("127.0.0."+(30+i),"same"+i,"Same"+i,"pc");
    ups.push(c.upload(teacher.url,"report.pdf",b)); }
  const res=await Promise.allSettled(ups);
  const files=teacher.shared().filter(f=>f.startsWith("report"));
  const hashes=new Set(files.map(f=>sha(teacher.readShared(f))));
  const want=new Set(bufs.map(b=>sha(b)));
  check("H2 same-name x10 all kept distinct", res.every(r=>r.status==="fulfilled") && files.length===10 && [...want].every(h=>hashes.has(h)),
    "files="+files.length+" "+files.join(","));
}
// H3 duplicate target in one send list
{
  const {p}=mk("dup.bin",0.2);
  const t=targets[5];
  const r=await tLocal.post(teacher.url,"/api/send-to-pc",{targets:[t,t,t],items:[{name:"dup.bin",path:p}]});
  const d=await waitDeliveries(3);
  const mine=d.filter(x=>x.name==="dup.bin");
  console.log("H3 dup-target response",r.status,JSON.stringify(r.json),"delivery records:",mine.length,mine.map(x=>x.status).join(","));
  check("H3 duplicate target deduped (1 delivery)", mine.length===1, "records="+mine.length);
}
// H4 offline target mixed with online
{
  const {p}=mk("mix.bin",0.2);
  const dead={id:"deadpc123",name:"Dead PC",ip:"127.0.0.1",port:19999};
  const r=await tLocal.post(teacher.url,"/api/send-to-pc",{targets:[targets[0],dead,targets[1]],items:[{name:"mix.bin",path:p}]});
  await waitDeliveries(6);
  const d=(await tLocal.get(teacher.url,"/api/deliveries")).json.filter(x=>x.name==="mix.bin");
  console.log("H4 mixed send",r.status,JSON.stringify(r.json),d.map(x=>x.targetName+":"+x.status+(x.error?"("+x.error+")":"")).join(" | "));
  check("H4 offline target marked failed, online delivered",
    d.filter(x=>x.status==="delivered").length===2 && d.filter(x=>x.status==="failed").length===1);
}
// H5 delivery tracking visibility: 4 files x 30 targets = 120 records, API slice?
{
  const items=[];
  for(let i=0;i<4;i++){ const {p}=mk("bulk"+i+".bin",0.2); items.push({name:"bulk"+i+".bin",path:p}); }
  const r=await tLocal.post(teacher.url,"/api/send-to-pc",{targets:targets.slice(0,30),items});
  console.log("H5 bulk send",r.status,JSON.stringify(r.json));
  const t0=Date.now(); let d=[];
  while(Date.now()-t0<120000){
    d=(await tLocal.get(teacher.url,"/api/deliveries")).json;
    if(d.filter(x=>x.name.startsWith("bulk")&&x.status==="sending").length===0 && d.some(x=>x.name.startsWith("bulk"))) break;
    await new Promise(r2=>setTimeout(r2,500));
  }
  const bulk=d.filter(x=>x.name.startsWith("bulk"));
  console.log("H5 deliveries API total records:",d.length,"bulk visible:",bulk.length,"delivered:",bulk.filter(x=>x.status==="delivered").length,"failed:",bulk.filter(x=>x.status==="failed").length);
  check("H5 all 120 bulk deliveries visible in API", bulk.length===120, "visible="+bulk.length+"/120");
}
// H6 disconnect mid-send: big file to student 39, kill it during send
{
  const {p}=mk("big.bin",25);
  const victim=students[39];
  const sendP=tLocal.post(teacher.url,"/api/send-to-pc",{targets:[targets[39]],items:[{name:"big.bin",path:p}]});
  await new Promise(r=>setTimeout(r,150));
  victim.server.closeAllConnections?.(); victim.close();
  const r=await sendP;
  let d=[]; const t6=Date.now();
  while(Date.now()-t6<45000){ d=(await tLocal.get(teacher.url,"/api/deliveries")).json;
    const m=d.filter(x=>x.name==="big.bin");
    if(m.length&&m[0].status!=="sending") break;
    await new Promise(r2=>setTimeout(r2,500)); }
  console.log("H6 waited ms",Date.now()-t6);
  const mine=d.filter(x=>x.name==="big.bin");
  console.log("H6 disconnect mid-send",r.status,JSON.stringify(r.json),mine.map(x=>x.status+" sent="+x.sent+"/"+x.size+" err="+x.error).join(" | "));
  check("H6 killed target delivery ends terminal, not stuck sending (loopback may finish 25MB before kill)", mine.length===1 && mine[0].status!=="sending", mine.map(x=>x.status).join(","));
}
// H7 clipboard rapid-fire 40 posts
{
  let ok=0, limited=0;
  for(let i=0;i<40;i++){
    const r=await tLocal.post(teacher.url,"/api/clipboard",{text:"clip "+i,origin:"pc"});
    if(r.status===200) ok++; else limited++;
  }
  const c=client("127.0.0.10","stu0","Student0","pc");
  const latest=(await c.get(teacher.url,"/api/clipboard")).json?.latest?.text;
  console.log("H7 clipboard rapid ok="+ok+" limited="+limited+" latest="+latest);
  check("H7 clipboard latest is last post", latest==="clip 39");
}
// H8 peer table flood: 210 invented ids, then legit peer
{
  let accepted=0;
  for(let i=0;i<210;i++){
    const c=client("127.0.1."+(i%250+1),"flood"+i,"Flood"+i,"phone");
    const r=await c.get(teacher.url,"/api/info");
    if(r.status===200) accepted++;
  }
  const legit=client("127.0.2.5","legitphone1","Legit Phone","phone");
  const r=await legit.get(teacher.url,"/api/peers");
  console.log("H8 flood info ok="+accepted+"/210 legit peers status="+r.status);
  const info=await tLocal.get(teacher.url,"/api/info");
  check("H8 teacher responsive after peer flood", info.status===200);
}
const info=await tLocal.get(teacher.url,"/api/info");
check("H9 teacher still responsive", info.status===200);
console.log("RSS "+Math.round(process.memoryUsage().rss/1048576)+"MB (41 instances, one process)");
await teacher.close(); for(const st of students.slice(0,39)) await st.close().catch(()=>{});
process.exit(process.exitCode||0);
