import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const teacher=await startInstance(18770,{advertise:true});
const student=await startInstance(18771,{advertise:true});
const tLocal=client("127.0.0.1","tui","TeacherUI","pc");
const sLocal=client("127.0.0.1","sui","StudentUI","pc");
// wait UDP announce (5s interval, initial on bind)
await new Promise(r=>setTimeout(r,6500));
let near=await sLocal.get(student.url,"/api/nearby");
console.log("nearby on student:",JSON.stringify(near.json.nearby));
if(!near.json.nearby.some(d=>d.id===teacher.ownId)) console.log("NOTE discovery not observable in VM; will flag in notes");
const code=teacher.getCode();
check("code is 6 digit", /^\d{6}$/.test(code), code);
let conn=await sLocal.post(student.url,"/api/connect",{code});
if(conn.status!==200){ console.log("NOTE discovery unavailable in this VM (no LAN broadcast/multicast loopback); using manual-IP+code fallback");
  conn=await sLocal.post(student.url,"/api/connect",{code,ip:"127.0.0.1",port:18770}); }
check("connect by code (+manual ip fallback in VM)", conn.status===200 && conn.json.ok, JSON.stringify(conn.json));
let tNear=await tLocal.get(teacher.url,"/api/nearby");
check("teacher sees linked student", tNear.json.linked.some(d=>d.id===student.ownId), JSON.stringify(tNear.json.linked));
// wrong code
let wrong=await sLocal.post(student.url,"/api/connect",{code:"000000"});
check("wrong code rejected", wrong.status===404);
// teacher sends file directly to student PC
const src=path.join(teacher.base,"lecture.pdf"); const buf=crypto.randomBytes(2500000); fs.writeFileSync(src,buf);
let send=await tLocal.post(teacher.url,"/api/send-to-pc",{targets:[{id:student.ownId}],items:[{name:"lecture.pdf",path:src}]});
check("send-to-pc started", send.status===200);
for(let i=0;i<50;i++){ await new Promise(r=>setTimeout(r,200));
  const d=await tLocal.get(teacher.url,"/api/deliveries");
  if(d.json[0]?.status==="delivered") break; }
let del=await tLocal.get(teacher.url,"/api/deliveries");
check("delivery tracked delivered", del.json[0].status==="delivered", JSON.stringify(del.json[0]));
check("student received intact", student.shared().includes("lecture.pdf") && sha(student.readShared("lecture.pdf"))===sha(buf));
// classroom receive-only: student PC upload to teacher blocked, phone upload ok
await tLocal.post(teacher.url,"/api/classroom",{enabled:true,receiveOnly:true});
const stuPc=client("127.0.0.1",student.ownId,"StudentPC","pc"); // linked address (QA2-3: same id from another IP is impersonation)
let up=await stuPc.post(teacher.url,"/api/upload/init",{name:"x.txt",size:3});
check("receive-only blocks student PC upload", up.status===403 && up.json.error==="classroom_receive_only");
const phone=client("127.0.0.5","teacherPhone","Teacher Phone");
let up2=await phone.post(teacher.url,"/api/upload/init",{name:"y.txt",size:3});
check("phone upload unaffected", up2.status===200);
// clipboard off in class for student PC
let clip=await stuPc.post(teacher.url,"/api/clipboard",{text:"hi",origin:"pc"});
check("classroom clipboard blocked for student PC", clip.status===403);
// chain: student PC offers received file to own phone while linked to teacher
const ownPhone=client("127.0.0.6","studentPhone","Student Phone");
await ownPhone.get(student.url,"/api/info");
const receivedPath=path.join(student.base,"OurDrop Files","lecture.pdf");
// offer from student PC (local) targeted to own phone; note name exists in shared folder -> outbox rejects same-name; use copy elsewhere
const copyPath=path.join(student.base,"lecture-copy.pdf"); fs.copyFileSync(receivedPath,copyPath);
let offer=await sLocal.post(student.url,"/api/outbox",{items:[{name:"lecture-copy.pdf",path:copyPath}],targets:["studentPhone"]});
check("chain offer to own phone", offer.status===200 && offer.json.results[0].ok, JSON.stringify(offer.json));
let dl=await ownPhone.get(student.url,"/api/download/lecture-copy.pdf");
check("chain phone downloads teacher file", dl.status===200 && sha(dl.body)===sha(buf));
await teacher.close(); await student.close(); process.exit(process.exitCode||0);
