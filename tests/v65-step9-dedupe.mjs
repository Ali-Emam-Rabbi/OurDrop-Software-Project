import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check } from "./helpers.mjs";
const teacher=await startInstance(18830); const student=await startInstance(18831);
const c=client("127.0.0.1","ui","UI","pc");
const sc=client("127.0.0.1","sui","SUI","pc");
await sc.post(student.url,"/api/connect",{code:teacher.getCode(),ip:"127.0.0.1",port:18830});
const near=await c.get(teacher.url,"/api/nearby");
const t=near.json.linked.map(l=>({id:l.id,name:l.name,ip:l.ip,port:l.port}))[0];
const src=path.join(teacher.base,"dup.bin"); fs.writeFileSync(src,crypto.randomBytes(50000));
const r=await c.post(teacher.url,"/api/send-to-pc",{targets:[t,t,t],items:[{name:"dup.bin",path:src}]});
check("S9 duplicate target x3 started=1", r.status===200 && r.json.started===1, JSON.stringify(r.json));
await new Promise(r2=>setTimeout(r2,1500));
const d=(await c.get(teacher.url,"/api/deliveries")).json.filter(x=>x.name==="dup.bin");
check("S9 exactly 1 delivery record, delivered", d.length===1 && d[0].status==="delivered", JSON.stringify(d.map(x=>x.status)));
check("S9 exactly 1 copy on student", student.shared().filter(f=>f.startsWith("dup")).length===1, student.shared().join(","));
// 60 copies of same target = 1 unique, under cap
const r2=await c.post(teacher.url,"/api/send-to-pc",{targets:Array(60).fill(t),items:[{name:"dup.bin",path:src}]});
check("S9 60 duplicates deduped under cap, started=1", r2.status===200 && r2.json.started===1, r2.status+" "+JSON.stringify(r2.json));
await teacher.close(); await student.close(); process.exit(process.exitCode||0);
