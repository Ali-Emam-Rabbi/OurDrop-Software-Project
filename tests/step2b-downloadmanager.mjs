import fs from "node:fs"; import path from "node:path";
import { startInstance, client, check } from "./helpers.mjs";
const pc=await startInstance(18766);
const A=client("127.0.0.2","phoneA","Ali Phone");
const B=client("127.0.0.3","phoneB","Sadhin Phone");
await A.get(pc.url,"/api/info"); await B.get(pc.url,"/api/info");
const src=path.join(pc.base,"dm.txt"); fs.writeFileSync(src,"dm-bytes");
const local=client("127.0.0.1","pcui","PC","pc");
await local.post(pc.url,"/api/outbox",{items:[{name:"dm.txt",path:src}],targets:["phoneA"]});
// DownloadManager-style: no identity headers, just source IP
const dmA=client("127.0.0.2","",""); const dmB=client("127.0.0.3","","");
// strip headers by using raw req with empty H override is not possible; use fetch-like http directly
import http from "node:http";
const raw=(srcIp)=>new Promise((res,rej)=>{const rq=http.request({hostname:"127.0.0.1",port:18766,path:"/api/download/dm.txt",localAddress:srcIp},rs=>{const ch=[];rs.on("data",c=>ch.push(c));rs.on("end",()=>res({status:rs.statusCode,body:Buffer.concat(ch)}));});rq.on("error",rej);rq.end();});
let rB=await raw("127.0.0.3");
check("DownloadManager non-target blocked", rB.status===404, ""+rB.status);
let rA=await raw("127.0.0.2");
check("DownloadManager target by IP-peer match ok", rA.status===200 && rA.body.toString()==="dm-bytes", ""+rA.status);
await pc.close(); process.exit(process.exitCode||0);
