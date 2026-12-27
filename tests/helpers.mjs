import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
export const sha = b => crypto.createHash("sha256").update(b).digest("hex");
let n=0;
// SEC: local-control tokens by port; loopback test clients act as
// the Electron UI (which holds the token via preload).
export const localTokens = new Map();
export async function startInstance(port, opts={}) {
  const { startServer } = await import("../OurDrop-Software-Project-65/ourdrop-app/server/server.mjs");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `od64-${port}-`));
  const events=[];
  const r = await startServer({ baseDir: base, dataDir: path.join(base,"data"), port, advertise:false, onEvent:e=>events.push(e), ...opts });
  if (r.localToken) localTokens.set(r.port, r.localToken);
  return { ...r, base, events, url:`http://127.0.0.1:${r.port}`,
    shared: () => { const d=path.join(base,"OurDrop Files"); return fs.existsSync(d)?fs.readdirSync(d):[]; },
    readShared: name => fs.readFileSync(path.join(base,"OurDrop Files",name)),
    close: () => new Promise(res=>r.server.close(res)) };
}
export function client(srcIp, id, name, kind="phone") {
  const H={"x-od-id":id,"x-od-device":name,"x-od-kind":kind};
  async function req(url, opts={}) {
    // use localAddress via http for distinct source IPs
    const http = await import("node:http");
    return new Promise((resolve,reject)=>{
      const u=new URL(url);
      if (srcIp === "127.0.0.1" && localTokens.has(Number(u.port)) && !(opts.headers||{})["x-od-local-token"]) {
        opts = { ...opts, headers: { ...(opts.headers||{}), "x-od-local-token": localTokens.get(Number(u.port)) } };
      }
      const rq=http.request({hostname:u.hostname,port:u.port,path:u.pathname+u.search,method:opts.method||"GET",localAddress:srcIp,headers:{...H,...(opts.headers||{})}},rs=>{
        const ch=[];rs.on("data",c=>ch.push(c));rs.on("end",()=>{const body=Buffer.concat(ch);let json=null;try{json=JSON.parse(body)}catch{} resolve({status:rs.statusCode,headers:rs.headers,body,json});});
      }); rq.on("error",reject); if(opts.body) rq.write(opts.body); rq.end();
    });
  }
  return { H, req,
    get:(base,p)=>req(base+p),
    post:(base,p,obj)=>req(base+p,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(obj)}),
    async upload(base,name,buf){
      const init=await this.post(base,"/api/upload/init",{name,size:buf.length});
      if(init.status!==200) throw new Error("init "+init.status+" "+init.body);
      const id=init.json.id; let off=0; const CH=1024*1024;
      while(off<buf.length){ const chunk=buf.subarray(off,off+CH);
        const r=await req(`${base}/api/upload/chunk?id=${id}&offset=${off}`,{method:"POST",body:chunk});
        if(r.status!==200) throw new Error("chunk "+r.status+" "+r.body); off=r.json.received; }
      const fin=await this.post(base,"/api/upload/finalize",{id});
      if(fin.status!==200) throw new Error("finalize "+fin.status+" "+fin.body);
      return fin.json;
    }};
}
export function check(name, cond, extra=""){ console.log((cond?"PASS":"FAIL")+" "+name+(extra?" — "+extra:"")); if(!cond) process.exitCode=1; return cond; }
// QA2-2: link via SPAKE2 proof (no clear code on the wire).
export async function linkAttempt(cl, base, { id, name, port, code, classroom = false, receiveOnly = false }) {
  const { pakeStart } = await import("../OurDrop-Software-Project-65/ourdrop-app/server/server.mjs");
  const attempt = pakeStart(code, id);
  const ch = await cl.post(base, "/api/link-challenge", { id, name, port, X: attempt.X, classroom, receiveOnly });
  if (ch.status !== 200) return ch;
  const fin = attempt.finish(ch.json.Y, ch.json.ownId);
  const r = await cl.post(base, "/api/link-request", { session: ch.json.session, id, confirm: fin.confirm });
  r.serverVerified = fin.verifyServerConfirm(r.json?.serverConfirm);
  return r;
}
