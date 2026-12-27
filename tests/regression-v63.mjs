import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
const pc=await startInstance(18780);
const phone=client("127.0.0.2","ph1","Phone One");
const local=client("127.0.0.1","ui","PC","pc");
// info
let info=await phone.get(pc.url,"/api/info");
check("info ok v65, no leftover build field", info.status===200 && info.json.version===65 && info.json.build===undefined && !!info.json.ownId);
// phone -> PC chunked
const buf=crypto.randomBytes(1500000);
const up=await phone.upload(pc.url,"photo.jpg",buf);
check("phone upload + sha", up.sha256===sha(buf) && sha(pc.readShared("photo.jpg"))===sha(buf));
// PC -> phone legacy offer (no targets)
const src=path.join(pc.base,"doc.pdf"); fs.writeFileSync(src,"pdf-bytes");
let r=await local.post(pc.url,"/api/outbox",{items:[{name:"doc.pdf",path:src}]});
check("legacy offer", r.json.results[0].ok);
let dl=await phone.get(pc.url,"/api/download/doc.pdf");
check("legacy download", dl.status===200 && dl.body.toString()==="pdf-bytes");
let list=await phone.get(pc.url,"/api/files");
check("legacy offer withdrawn after download", !list.json.some(f=>f.name==="doc.pdf"&&f.outbox));
// clipboard pc->phone + delete/clear
await local.post(pc.url,"/api/clipboard",{text:"pc text",origin:"pc"});
let clip=await phone.get(pc.url,"/api/clipboard");
check("clipboard pc->phone", clip.json.latest.text==="pc text");
await phone.post(pc.url,"/api/clipboard",{text:"phone text",origin:"phone"});
clip=await local.get(pc.url,"/api/clipboard");
check("clipboard phone->pc history", clip.json.items.length===2);
await local.post(pc.url,"/api/clipboard-delete",{id:clip.json.latest.id});
clip=await local.get(pc.url,"/api/clipboard");
check("clipboard delete", clip.json.items.length===1);
await local.post(pc.url,"/api/clipboard-clear",{});
clip=await local.get(pc.url,"/api/clipboard");
check("clipboard clear", clip.json.items.length===0);
// clipboard sync off rejects
await local.post(pc.url,"/api/clipboard-sync",{enabled:false});
let off=await phone.post(pc.url,"/api/clipboard",{text:"x",origin:"phone"});
check("clipboard off 403", off.status===403);
await local.post(pc.url,"/api/clipboard-sync",{enabled:true});
// approval gate
await local.post(pc.url,"/api/settings",{require_approval:true});
const stranger=client("127.0.0.9","stranger","Stranger");
let gated=await stranger.post(pc.url,"/api/upload/init",{name:"evil.txt",size:1});
check("approval gate blocks stranger", gated.status===403);
let appr=await local.get(pc.url,"/api/approvals");
check("pending listed", appr.json.pending.some(p=>p.ip==="127.0.0.9"), JSON.stringify(appr.json.pending));
await local.post(pc.url,"/api/approve",{ip:"127.0.0.9"});
let okUp=await stranger.post(pc.url,"/api/upload/init",{name:"ok.txt",size:1});
check("approved can upload", okUp.status===200);
// delete file (QA3: remote delete needs approval — approve the paired phone first)
await local.post(pc.url,"/api/approve",{ip:"127.0.0.2"});
let del=await phone.req(pc.url+"/api/delete?name=photo.jpg",{method:"DELETE"});
check("delete works", del.status===200 && !pc.shared().includes("photo.jpg"));
await local.post(pc.url,"/api/settings",{require_approval:false});
// re-send same file after received (v63 fix preserved): upload same again
await phone.upload(pc.url,"photo.jpg",buf);
const again=await phone.upload(pc.url,"photo.jpg",buf);
check("re-send same file one copy", pc.shared().filter(f=>f.startsWith("photo")).length===1);
await pc.close(); process.exit(process.exitCode||0);
