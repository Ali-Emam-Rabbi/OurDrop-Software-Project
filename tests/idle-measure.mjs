import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
async function measure(label, serverPath, port){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),"odidle-"));
  const code=`import {startServer} from ${JSON.stringify(serverPath)}; await startServer({baseDir:${JSON.stringify(base)},dataDir:${JSON.stringify(base+"/data")},port:${port},advertise:true}); console.log("ready");`;
  const child=spawn("node",["--input-type=module","-e",code],{stdio:["ignore","pipe","pipe"]});
  await new Promise(r=>child.stdout.on("data",r));
  const stat=()=>{const s=fs.readFileSync(`/proc/${child.pid}/stat`,"utf8").split(" ");return {utime:+s[13],stime:+s[14]};};
  const rss=()=>+fs.readFileSync(`/proc/${child.pid}/status`,"utf8").match(/VmRSS:\s+(\d+)/)[1];
  await new Promise(r=>setTimeout(r,2000));
  const a=stat(); const t0=Date.now();
  await new Promise(r=>setTimeout(r,10000));
  const b=stat(), r2=rss(); const secs=(Date.now()-t0)/1000;
  const cpuTicks=(b.utime+b.stime)-(a.utime+a.stime);
  console.log(`${label}: idle CPU ${(cpuTicks/100/secs*100).toFixed(3)}% over ${secs}s, RSS ${(r2/1024).toFixed(1)} MB`);
  child.kill();
  await new Promise(r=>setTimeout(r,300));
  fs.rmSync(base,{recursive:true,force:true});
}
await measure("v64", "/home/hatch/workspace/projects/ourdrop-v64/OurDrop-Software-Project-64/ourdrop-app/server/server.mjs", 18850);
await measure("v65", "/home/hatch/workspace/projects/ourdrop-v65/OurDrop-Software-Project-65/ourdrop-app/server/server.mjs", 18851);
await measure("v64 again", "/home/hatch/workspace/projects/ourdrop-v64/OurDrop-Software-Project-64/ourdrop-app/server/server.mjs", 18852);
await measure("v65 again", "/home/hatch/workspace/projects/ourdrop-v65/OurDrop-Software-Project-65/ourdrop-app/server/server.mjs", 18853);
