// SEC round: Ali approved items 1 (crashes), 2 (WS clipboard leak
// + readBody memory), 3 (CSRF token, info leak, flood limits).
import fs from "node:fs"; import path from "node:path"; import http from "node:http"; import net from "node:net"; import crypto from "node:crypto";
import { startInstance, client, check } from "./helpers.mjs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rawReq(srcIp, port, p, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const rq = http.request({ hostname: "127.0.0.1", port, path: p, method, localAddress: srcIp, headers }, (rs) => {
      const ch = []; rs.on("data", (c) => ch.push(c));
      rs.on("end", () => { const b = Buffer.concat(ch); let json = null; try { json = JSON.parse(b); } catch {} resolve({ status: rs.statusCode, headers: rs.headers, body: b, json }); });
    });
    rq.on("error", reject); if (body) rq.write(body); rq.end();
  });
}
// Minimal WS client: handshake + collect text frames, send hello.
function wsConnect(srcIp, port, { origin = null, hello = null } = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const sock = net.connect({ host: "127.0.0.1", port, localAddress: srcIp });
    const frames = [];
    let buf = Buffer.alloc(0), handshook = false, status = 0;
    sock.on("connect", () => {
      sock.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${origin ? `Origin: ${origin}\r\n` : ""}\r\n`);
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshook) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx < 0) return;
        status = Number(buf.slice(0, idx).toString().split(" ")[1]) || 0;
        buf = buf.slice(idx + 4); handshook = true;
        if (status === 101 && hello) {
          const payload = Buffer.from(JSON.stringify(hello));
          const mask = crypto.randomBytes(4);
          const head = Buffer.from([0x81, 0x80 | payload.length]);
          const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
          sock.write(Buffer.concat([head, mask, masked]));
        }
        resolve({ sock, frames, status: () => status });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const op = buf[0] & 0x0f;
        if (op === 1) frames.push(buf.slice(off, off + len).toString());
        buf = buf.slice(off + len);
      }
    });
    sock.on("error", (e) => { if (!handshook) resolve({ sock, frames, status: () => 0, error: e }); });
    setTimeout(() => { if (!handshook) resolve({ sock, frames, status: () => status }); }, 2000);
  });
}

const pc = await startInstance(19060);
const local = client("127.0.0.1", "ui", "PC", "pc"); // token via helpers (Electron UI)
const sharedDir = path.join(pc.base, "OurDrop Files");
fs.mkdirSync(path.join(sharedDir, "subdir"), { recursive: true });
fs.writeFileSync(path.join(sharedDir, "empty.txt"), "");
fs.writeFileSync(path.join(sharedDir, "real.txt"), "hello");

// ---- 1a malformed request target crash
await new Promise((resolve) => {
  const s = net.connect(19060, "127.0.0.1", () => s.write("GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n"));
  s.on("data", () => {}); s.on("error", () => {}); s.on("close", resolve); setTimeout(() => { s.destroy(); resolve(); }, 1500);
});
let r = await local.get(pc.url, "/api/info");
check("SEC1a malformed URL does not crash", r.status === 200);

// ---- 1b subfolder download crash + 1c empty file
r = await local.get(pc.url, "/api/download/subdir");
check("SEC1b subfolder download 404, no crash", r.status === 404, "" + r.status);
r = await rawReq("127.0.0.2", 19060, "/api/download/subdir", { headers: { Range: "bytes=0-10" } });
check("SEC1b subfolder range download 404", r.status === 404, "" + r.status);
r = await local.get(pc.url, "/api/download/empty.txt");
check("SEC1c empty file downloads 200 len0", r.status === 200 && r.body.length === 0, "" + r.status);
r = await local.get(pc.url, "/api/download/real.txt");
check("SEC1 normal download still works", r.status === 200 && r.body.toString() === "hello");
r = await rawReq("127.0.0.1", 19060, "/api/delete?name=subdir", { method: "DELETE", headers: { "x-od-local-token": pc.localToken } });
check("SEC1 subfolder delete refused, folder intact", fs.existsSync(path.join(sharedDir, "subdir")));

// ---- approval ON for leak/CSRF tests
await local.post(pc.url, "/api/settings", { require_approval: true });
const stranger = client("127.0.0.9", "stranger", "Stranger");

// ---- 2a WS clipboard leak
const wsBad = await wsConnect("127.0.0.9", 19060, { hello: { device: "Stranger", id: "stranger", kind: "phone" } });
const wsLocalNoToken = await wsConnect("127.0.0.1", 19060, { hello: { device: "EvilSite", id: "evil", kind: "pc" } });
const wsLocal = await wsConnect("127.0.0.1", 19060, { hello: { device: "PC", id: "ui", kind: "pc", token: pc.localToken } });
await sleep(200);
await local.post(pc.url, "/api/clipboard", { text: "SECRET-CLIP-999", origin: "pc" });
await sleep(400);
check("SEC2a unapproved WS gets no clipboard", !wsBad.frames.join("").includes("SECRET-CLIP-999"), wsBad.frames.join("|").slice(0, 120));
check("SEC2a loopback no-token WS gets no clipboard", !wsLocalNoToken.frames.join("").includes("SECRET-CLIP-999"));
check("SEC2a local UI WS still gets clipboard", wsLocal.frames.join("").includes("SECRET-CLIP-999"));
wsBad.sock.destroy(); wsLocalNoToken.sock.destroy(); wsLocal.sock.destroy();

// WS origin check (drive-by website)
const wsEvil = await wsConnect("127.0.0.1", 19060, { origin: "http://evil.example", hello: { device: "E", id: "e1", kind: "pc" } });
check("SEC3 WS foreign Origin rejected", wsEvil.status() !== 101, "" + wsEvil.status());
wsEvil.sock.destroy();

// ---- 2b readBody cap
const big = Buffer.alloc(8 * 1024 * 1024, 65);
r = await rawReq("127.0.0.9", 19060, "/api/link-challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: big });
check("SEC2b 8MB body to link-challenge 413", r.status === 413, "" + r.status);
r = await rawReq("127.0.0.9", 19060, "/api/clipboard", { method: "POST", headers: { "Content-Type": "application/json", "x-od-id": "stranger", "x-od-kind": "phone" }, body: big });
check("SEC2b 8MB clipboard body blocked (403/413)", r.status === 403 || r.status === 413, "" + r.status);
r = await local.get(pc.url, "/api/info");
check("SEC2b server alive after big bodies", r.status === 200);
// legit max clipboard still works (100KB text)
const bigText = "a".repeat(100 * 1024);
r = await local.post(pc.url, "/api/clipboard", { text: bigText, origin: "pc" });
check("SEC2b legit 100KB clipboard still accepted", r.status === 200, "" + r.status + " " + r.body.slice(0, 80));

// ---- 3a CSRF: website-style simple requests from loopback, no token
const csrf = (p, obj) => rawReq("127.0.0.1", 19060, p, { method: "POST", headers: { "Content-Type": "text/plain", Origin: "http://evil.example" }, body: JSON.stringify(obj) });
r = await csrf("/api/settings", { require_approval: false });
check("SEC3a CSRF settings-off blocked", r.status === 403, "" + r.status);
r = await csrf("/api/approve", { ip: "127.0.0.9" });
check("SEC3a CSRF approve blocked", r.status === 403, "" + r.status);
r = await csrf("/api/approve-all", {});
check("SEC3a CSRF approve-all blocked", r.status === 403, "" + r.status);
r = await csrf("/api/send-to-pc", { targets: [{ id: "x", ip: "127.0.0.9", port: 9999 }], items: [{ name: "real.txt", path: path.join(sharedDir, "real.txt") }] });
check("SEC3a CSRF send-to-pc exfil blocked", r.status === 403, "" + r.status);
r = await csrf("/api/outbox", { items: [{ name: "real.txt", path: path.join(sharedDir, "real.txt") }] });
check("SEC3a CSRF outbox blocked", r.status === 403, "" + r.status);
r = await csrf("/api/clipboard", { text: "injected", origin: "pc" });
check("SEC3a CSRF clipboard inject blocked (approval on)", r.status === 403, "" + r.status);
r = await csrf("/api/code-refresh", {});
check("SEC3a CSRF code-refresh blocked", r.status === 403, "" + r.status);
r = await rawReq("127.0.0.1", 19060, "/api/nearby");
check("SEC3a nearby (code) needs token", r.status === 403, "" + r.status);
r = await local.get(pc.url, "/api/nearby");
check("SEC3a local UI nearby still works with token", r.status === 200 && typeof r.json.code === "string");
// approval still on after CSRF attempts
r = await stranger.get(pc.url, "/api/clipboard");
check("SEC3a approval still on after CSRF", r.status === 403, "" + r.status);

// ---- 3b info leak
r = await stranger.get(pc.url, "/api/info");
check("SEC3b info hides folder path from LAN", r.status === 200 && !r.json.folder && !r.json.ips && !r.json.bootId && !r.json.code, JSON.stringify(Object.keys(r.json)));
r = await local.get(pc.url, "/api/info");
check("SEC3b local UI info still has folder/code", !!r.json.folder && !!r.json.code);
r = await stranger.get(pc.url, "/api/files");
check("SEC3b unapproved file list empty", r.status === 200 && Array.isArray(r.json) && r.json.length === 0 && !!r.headers["x-od-boot"]);
r = await stranger.get(pc.url, "/api/peers");
check("SEC3b unapproved peers empty", Array.isArray(r.json) && r.json.length === 0);
await local.post(pc.url, "/api/approve", { ip: "127.0.0.9" });
r = await stranger.get(pc.url, "/api/files");
check("SEC3b approved phone sees files again", r.json.some((f) => f.name === "real.txt"));

// ---- 3c flood limits
// WS connection cap per IP
const socks = [];
for (let i = 0; i < 20; i++) socks.push(await wsConnect("127.0.0.21", 19060, {}));
const accepted = socks.filter((s) => s.status() === 101).length;
check("SEC3c WS per-IP connection cap", accepted <= 16, accepted + "/20 accepted");
socks.forEach((s) => s.sock.destroy());
// WS oversized frame rejected
const wsBig = await wsConnect("127.0.0.22", 19060, {});
if (wsBig.status() === 101) {
  const head = Buffer.alloc(4); head[0] = 0x81; head[1] = 0xfe; head.writeUInt16BE(60000, 2);
  wsBig.sock.write(Buffer.concat([head, crypto.randomBytes(4)]));
  await sleep(300);
}
check("SEC3c WS oversized frame socket dropped", wsBig.sock.destroyed || wsBig.status() !== 101);
wsBig.sock.destroy();
// peer flood cap: many invented ids from distinct IPs stays bounded + server alive
for (let i = 0; i < 80; i++) {
  await rawReq("127.0.1." + (i % 250 + 1), 19060, "/api/info", { headers: { "x-od-id": "flood" + i, "x-od-kind": "phone", "x-od-device": "F" + i } }).catch(() => {});
}
r = await local.get(pc.url, "/api/peers");
check("SEC3c peer flood bounded, server alive", r.status === 200 && r.json.length <= 200, "peers=" + r.json.length);
// upload session cap per IP
const up = client("127.0.0.9", "stranger", "Stranger");
let capped = false;
for (let i = 0; i < 20; i++) {
  const rr = await up.post(pc.url, "/api/upload/init", { name: "f" + i + ".bin", size: 10 });
  if (rr.status === 429) { capped = true; break; }
}
check("SEC3c upload session cap per IP", capped);

pc.server.closeAllConnections?.();
console.log("security-fixes done");
process.exit(process.exitCode || 0);
