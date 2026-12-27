import fs from "node:fs"; import path from "node:path";
import { startInstance, client, check } from "./helpers.mjs";
const t=await startInstance(18770); const c=client("127.0.0.1","ui","UI","pc");
const src=path.join(t.base,"big.bin"); fs.writeFileSync(src,Buffer.alloc(1024,1));
const targets=Array.from({length:50},(_,i)=>({id:"dead"+i,name:"Dead"+i,ip:"10.255.255.1",port:8765}));
const items=Array.from({length:200},(_,i)=>({name:"f"+i+".bin",path:src}));
const r1=await c.post(t.url,"/api/send-to-pc",{targets,items});
check("S7b max batch 10000 started", r1.status===200 && r1.json.started===10000 && r1.json.rejected===0, JSON.stringify(r1.json));
const r2=await c.post(t.url,"/api/send-to-pc",{targets:targets.slice(0,1),items:items.slice(0,1)});
check("S7b overflow rejected honestly 429 started0 rejected1",
  r2.status===429 && r2.json.error==="queue_full" && r2.json.started===0 && r2.json.rejected===1 && /queue is full/i.test(r2.json.message),
  r2.status+" "+JSON.stringify(r2.json));
process.exit(process.exitCode||0);
