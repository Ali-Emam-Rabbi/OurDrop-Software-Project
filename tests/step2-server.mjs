import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const pc = await startInstance(18765);
const A = client("127.0.0.2","phoneA","Ali Phone");
const B = client("127.0.0.3","phoneB","Sadhin Phone");
// same name+size different content simultaneous
const bufA=crypto.randomBytes(300000), bufB=crypto.randomBytes(300000);
// init both, interleave chunks via upload() parallel + resume attempt
const [ra,rb]=await Promise.all([A.upload(pc.url,"video.mp4",bufA), B.upload(pc.url,"video.mp4",bufB)]);
const files=pc.shared().filter(f=>f.startsWith("video"));
check("same-name both saved", files.length===2, files.join(","));
const hashes=files.map(f=>sha(pc.readShared(f))).sort();
check("same-name contents intact", JSON.stringify(hashes)===JSON.stringify([sha(bufA),sha(bufB)].sort()));
// resume isolation: init A partial, B resume must 404
const init=await A.post(pc.url,"/api/upload/init",{name:"resume.bin",size:1000});
await A.req(`${pc.url}/api/upload/chunk?id=${init.json.id}&offset=0`,{method:"POST",body:Buffer.alloc(400,1)});
const resB=await B.post(pc.url,"/api/upload/resume",{name:"resume.bin",size:1000});
check("resume other device blocked", resB.status===404, ""+resB.status);
const resA=await A.post(pc.url,"/api/upload/resume",{name:"resume.bin",size:1000});
check("resume own device ok", resA.status===200 && resA.json.received===400);
// per-target offer: PC offers file to A only
const src=path.join(pc.base,"offer.txt"); fs.writeFileSync(src,"hello-target");
const local=client("127.0.0.1","pcui","PC","pc");
let r=await local.post(pc.url,"/api/outbox",{items:[{name:"offer.txt",path:src}],targets:["phoneA"]});
check("offer created", r.status===200 && r.json.results[0].ok, JSON.stringify(r.json));
let listB=await B.get(pc.url,"/api/files"); let listA=await A.get(pc.url,"/api/files");
check("offer hidden from B", !listB.json.some(f=>f.name==="offer.txt"));
check("offer visible to A", listA.json.some(f=>f.name==="offer.txt"&&f.outbox));
let dlB=await B.get(pc.url,"/api/download/offer.txt");
check("download blocked for B", dlB.status===404);
let dlA=await A.get(pc.url,"/api/download/offer.txt");
check("download ok for A", dlA.status===200 && dlA.body.toString()==="hello-target");
listA=await A.get(pc.url,"/api/files");
check("offer removed after sole target delivered", !listA.json.some(f=>f.name==="offer.txt"&&f.outbox));
// send-to-all offer: both get own copy
r=await local.post(pc.url,"/api/outbox",{items:[{name:"offer.txt",path:src}],targets:["phoneA","phoneB"]});
dlA=await A.get(pc.url,"/api/download/offer.txt");
listB=await B.get(pc.url,"/api/files");
check("send-to-all: still offered to B after A", listB.json.some(f=>f.name==="offer.txt"&&f.outbox));
dlB=await B.get(pc.url,"/api/download/offer.txt");
check("send-to-all: B downloads too", dlB.status===200);
// clipboard origin identity
await A.post(pc.url,"/api/clipboard",{text:"from A",origin:"phone"});
let clip=await B.get(pc.url,"/api/clipboard");
check("clipboard originId/name", clip.json.latest.originId==="phoneA" && clip.json.latest.originName==="Ali Phone", JSON.stringify(clip.json.latest));
check("clipboard allEnabled default", clip.json.allEnabled===true);
// peers kind/name
let peers=await local.get(pc.url,"/api/peers");
check("peers listed with names", peers.json.length>=2 && peers.json.some(p=>p.name==="Ali Phone"), JSON.stringify(peers.json));
await pc.close(); process.exit(process.exitCode||0);
// (appended checks run in separate process below)
