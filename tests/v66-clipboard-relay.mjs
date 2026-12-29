import { startInstance, client, check } from "./helpers.mjs";
const sleep = ms => new Promise(r=>setTimeout(r,ms));
async function waitClip(inst, text, tries=40){
  const local=client("127.0.0.1","ui","UI","pc");
  for(let i=0;i<tries;i++){ const r=await local.get(inst.url,"/api/clipboard");
    if(r.json?.items?.some(x=>x.text===text)) return r.json.items.find(x=>x.text===text);
    await sleep(150); }
  return null;
}
const teacher=await startInstance(19100);
const students=[await startInstance(19101),await startInstance(19102),await startInstance(19103)];
const tLocal=client("127.0.0.1","tui","TeacherUI","pc");
const code=teacher.getCode();
let joined=0;
for(const st of students){
  const c=client("127.0.0.1","sui","StudentUI","pc");
  const r=await c.post(st.url,"/api/connect",{code,ip:"127.0.0.1",port:19100});
  if(r.status===200) joined++;
}
check("3 students joined", joined===3, joined+"/3");
await tLocal.post(teacher.url,"/api/classroom",{enabled:true,receiveOnly:true});
// teacher name for origin check
await tLocal.post(teacher.url,"/api/device-name",{name:"Sir PC"});
// 1 teacher copy reaches all 3 student clipboard views
await tLocal.post(teacher.url,"/api/clipboard",{text:"sir copy one",origin:"pc"});
let got=0, origins=[];
for(const st of students){ const it=await waitClip(st,"sir copy one"); if(it){got++; origins.push(it.originName);} }
check("teacher copy reaches all 3 students", got===3, got+"/3 origins="+origins.join(","));
check("origin name is teacher", origins.every(o=>o==="Sir PC"), origins.join(","));
// student events include clipboard (UI view update path)
check("student clipboard event emitted", students.every(st=>st.events.some(e=>e.type==="clipboard"&&e.item.text==="sir copy one")));
// 2 receive-only student copy does not go out
const sLocal=client("127.0.0.1","sui","StudentUI","pc");
await sLocal.post(students[0].url,"/api/clipboard",{text:"student secret copy",origin:"pc"});
await sleep(800);
const tClip=await tLocal.get(teacher.url,"/api/clipboard");
check("receive-only student copy not on teacher", !tClip.json.items.some(x=>x.text==="student secret copy"));
const s2Clip=await client("127.0.0.1","ui","UI","pc").get(students[1].url,"/api/clipboard");
check("receive-only student copy not on other student", !s2Clip.json.items.some(x=>x.text==="student secret copy"));
// direct student post to teacher still blocked
const stuBase=client("127.0.0.1",students[0].ownId,"Student1","pc");
const stu={get:(b,p)=>stuBase.req(b+p,{headers:{"x-od-local-token":"not-local"}}),
  post:(b,p,o)=>stuBase.req(b+p,{method:"POST",headers:{"Content-Type":"application/json","x-od-local-token":"not-local"},body:JSON.stringify(o)})};
const blocked=await stu.post(teacher.url,"/api/clipboard",{text:"direct student",origin:"pc"});
check("direct student clipboard post blocked 403", blocked.status===403, ""+blocked.status);
// student can read teacher clipboard (receiving not blocked)
const read=await stu.get(teacher.url,"/api/clipboard");
check("student can read teacher clipboard", read.json?.latest?.text==="sir copy one", JSON.stringify(read.json?.latest?.text));
// 3 phone path still works + relays to students
const phone=client("127.0.0.9","phone1","Sir Phone","phone");
const pr=await phone.post(teacher.url,"/api/clipboard",{text:"phone copy two",origin:"phone"});
check("phone post ok", pr.status===200, ""+pr.status);
let got2=0; for(const st of students){ if(await waitClip(st,"phone copy two")) got2++; }
check("phone copy relays to all 3 students", got2===3, got2+"/3");
const phoneRead=await phone.get(teacher.url,"/api/clipboard");
check("phone reads latest", phoneRead.json?.latest?.text==="phone copy two");
// no relay loop duplicates: each student has exactly one copy of each
for(let i=0;i<3;i++){
  const r=await client("127.0.0.1","ui","UI","pc").get(students[i].url,"/api/clipboard");
  const n=r.json.items.filter(x=>x.text==="sir copy one").length;
  check("no loop duplicate student "+(i+1), n===1, ""+n);
}
// unlinked relay spoof rejected as relay (origin not trusted / blocked in classroom)
const evil=client("127.0.0.20","evil1","Evil","pc");
const er=await evil.post(teacher.url,"/api/clipboard",{text:"evil relay",relay:true,originName:"Sir PC",originId:teacher.ownId});
check("unlinked relay spoof blocked", er.status===403, ""+er.status);
await teacher.close(); for(const st of students) await st.close();
process.exit(process.exitCode||0);
