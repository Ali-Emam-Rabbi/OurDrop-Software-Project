// QA-round-2 regression tests (v64 fixes QA2-1..QA2-11).
import fs from "node:fs"; import path from "node:path"; import http from "node:http";
import { startInstance, client, check, linkAttempt } from "./helpers.mjs";
import { rankInterfaces, decodeDeviceName, pakeStart } from "../OurDrop-Software-Project-65/ourdrop-app/server/server.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = (srcIp, port, p, { method = "GET", headers = {}, body = null } = {}) => new Promise((res, rej) => {
  const rq = http.request({ hostname: "127.0.0.1", port, path: p, method, localAddress: srcIp, headers }, (rs) => {
    const ch = []; rs.on("data", (c) => ch.push(c)); rs.on("end", () => {
      const b = Buffer.concat(ch); let json = null; try { json = JSON.parse(b); } catch {}
      res({ status: rs.statusCode, body: b, json });
    });
  }); rq.on("error", rej); if (body) rq.write(body); rq.end();
});
const rawJson = (srcIp, port, p, obj) =>
  raw(srcIp, port, p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

// ---- QA2-10 interface ranking + name truncation ----
{
  const r = rankInterfaces({
    "wlp2s0": [{ family: "IPv4", internal: false, address: "192.168.0.60" }],
    "Local Area Connection* 2": [{ family: "IPv4", internal: false, address: "192.168.0.61" }],
    "Local Area Connection": [{ family: "IPv4", internal: false, address: "192.168.0.20" }],
    "enp3s0": [{ family: "IPv4", internal: false, address: "192.168.0.21" }],
  });
  const names = r.map((x) => x.name);
  check("QA2-10 wlp* is Wi-Fi below wired", names.indexOf("wlp2s0") > names.indexOf("enp3s0"), names.join(","));
  check("QA2-10 Local Area Connection* N not Ethernet",
    names.indexOf("Local Area Connection* 2") > names.indexOf("Local Area Connection"), names.join(","));
  const longName = "a".repeat(79) + "📱📱";
  const decoded = decodeDeviceName(encodeURIComponent(longName));
  check("QA2-10 truncation by code points, no split surrogate",
    [...decoded].length === 80 && decoded.endsWith("📱"), JSON.stringify(decoded));
}

// ---- instance A: QA2-1/3/5/6/9 ----
const pc = await startInstance(18920);
const local = client("127.0.0.1", "pcui", "PC", "pc");
const A = client("127.0.0.2", "phoneA", "Ali Phone");
const Bsame = client("127.0.0.2", "phoneB2", "Second Phone");
const B = client("127.0.0.3", "phoneB", "B Phone");
const C = client("127.0.0.4", "phoneC", "C Phone");
await A.get(pc.url, "/api/info"); await Bsame.get(pc.url, "/api/info");
await B.get(pc.url, "/api/info"); await C.get(pc.url, "/api/info");

// QA2-1 code-changed event carries no code
pc.events.length = 0;
await local.post(pc.url, "/api/code-refresh", {});
const codeEvt = pc.events.find((e) => e.type === "code-changed");
check("QA2-1 code-changed event has no code field", !!codeEvt && !("code" in codeEvt), JSON.stringify(codeEvt));
const appSrc = fs.readFileSync(new URL("../OurDrop-Software-Project-65/ourdrop-app/src/App.tsx", import.meta.url), "utf8");
check("QA2-1 UI treats code-changed as refresh only",
  appSrc.includes('e.type === "code-changed") refresh()') && !appSrc.includes("e.code"));

// QA2-3 impersonator cannot hijack upload session or clipboard origin
const init = await A.post(pc.url, "/api/upload/init", { name: "victim.bin", size: 100 });
const evil = client("127.0.0.9", "phoneA", "Ali Phone");
let r = await evil.req(`${pc.url}/api/upload/chunk?id=${init.json.id}&offset=0`, { method: "POST", body: Buffer.alloc(100, 9) });
check("QA2-3 impersonator chunk blocked", r.status === 403, "" + r.status);
r = await evil.get(pc.url, `/api/upload/status?id=${init.json.id}`);
check("QA2-3 impersonator status blocked", r.status === 403);
r = await evil.post(pc.url, "/api/upload/finalize", { id: init.json.id });
check("QA2-3 impersonator finalize blocked", r.status === 403);
r = await evil.req(`${pc.url}/api/upload?id=${init.json.id}`, { method: "DELETE" });
check("QA2-3 impersonator delete-session blocked", r.status === 403);
r = await evil.post(pc.url, "/api/upload/resume", { name: "victim.bin", size: 100 });
check("QA2-3 impersonator resume blocked", r.status === 403);
r = await evil.post(pc.url, "/api/clipboard", { text: "evil-clip", origin: "phone" });
check("QA2-3 impersonator clipboard post blocked", r.status === 403);
let clip = await local.get(pc.url, "/api/clipboard");
check("QA2-3 clipboard origin not spoofed", !clip.json.items.some((i) => i.text === "evil-clip"));
r = await evil.get(pc.url, "/api/clipboard");
check("QA2-3 impersonator clipboard read blocked", r.status === 403);
r = await evil.req(pc.url + "/api/files", { method: "DELETE" });
check("QA2-3 impersonator delete-all blocked", r.status === 403);
r = await evil.post(pc.url, "/api/name", { name: "Evil", ts: Date.now() + 100000 });
check("QA2-3 impersonator name change blocked", r.status === 403);
// owner still completes the upload intact
r = await A.req(`${pc.url}/api/upload/chunk?id=${init.json.id}&offset=0`, { method: "POST", body: Buffer.alloc(100, 1) });
check("QA2-3 owner chunk still ok", r.status === 200 && r.json.received === 100);
r = await A.post(pc.url, "/api/upload/finalize", { id: init.json.id });
check("QA2-3 owner finalize ok", r.status === 200);

// QA2-5 empty/invalid targets rejected; absent = legacy
const src = path.join(pc.base, "qa2.txt"); fs.writeFileSync(src, "qa2-bytes");
for (const [label, targets] of [["empty array", []], ["non-array", "phoneA"], ["non-string entry", [123]], ["blank entry", [""]]]) {
  r = await local.post(pc.url, "/api/outbox", { items: [{ name: "qa2.txt", path: src }], targets });
  check("QA2-5 targets " + label + " rejected 400", r.status === 400, "" + r.status);
}
let list = await C.get(pc.url, "/api/files");
check("QA2-5 rejected targets created no broadcast offer", !list.json.some((f) => f.name === "qa2.txt"));
// targeted offer, A delivers, legacy re-offer must not resurrect/widen
await local.post(pc.url, "/api/outbox", { items: [{ name: "qa2.txt", path: src }], targets: ["phoneA", "phoneB"] });
r = await A.get(pc.url, "/api/download/qa2.txt");
check("QA2-5 target A downloads", r.status === 200);
await local.post(pc.url, "/api/outbox", { items: [{ name: "qa2.txt", path: src }] }); // no targets key
list = await A.get(pc.url, "/api/files");
check("QA2-5 delivered target not resurrected by legacy re-offer", !list.json.some((f) => f.name === "qa2.txt" && f.outbox));
list = await C.get(pc.url, "/api/files");
check("QA2-5 legacy re-offer does not widen to others", !list.json.some((f) => f.name === "qa2.txt" && f.outbox));
list = await B.get(pc.url, "/api/files");
check("QA2-5 undelivered target still sees offer", list.json.some((f) => f.name === "qa2.txt" && f.outbox));
await B.get(pc.url, "/api/download/qa2.txt");

// QA2-6 headerless download marks ONE same-IP target at a time
const src6 = path.join(pc.base, "qa26.txt"); fs.writeFileSync(src6, "same-ip");
await local.post(pc.url, "/api/outbox", { items: [{ name: "qa26.txt", path: src6 }], targets: ["phoneA", "phoneB2"] });
r = await raw("127.0.0.2", 18920, "/api/download/qa26.txt");
check("QA2-6 first headerless download ok", r.status === 200);
await sleep(150);
list = await A.get(pc.url, "/api/files");
check("QA2-6 first target marked delivered", !list.json.some((f) => f.name === "qa26.txt" && f.outbox));
list = await Bsame.get(pc.url, "/api/files");
check("QA2-6 second same-IP target NOT marked by first download",
  list.json.some((f) => f.name === "qa26.txt" && f.outbox));
r = await raw("127.0.0.2", 18920, "/api/download/qa26.txt");
check("QA2-6 second headerless download ok", r.status === 200);
await sleep(150);
list = await local.get(pc.url, "/api/files");
check("QA2-6 offer clears after second download", !list.json.some((f) => f.name === "qa26.txt" && f.outbox));

// QA2-9 server chunk oversize rejected, session intact
const init9 = await A.post(pc.url, "/api/upload/init", { name: "small.bin", size: 10 });
r = await A.req(`${pc.url}/api/upload/chunk?id=${init9.json.id}&offset=0`, { method: "POST", body: Buffer.alloc(20, 5) });
check("QA2-9 oversize chunk rejected 400", r.status === 400 && r.json.error === "too_large", JSON.stringify(r.json));
r = await A.get(pc.url, `/api/upload/status?id=${init9.json.id}`);
check("QA2-9 received capped at pre-chunk size", r.json.received === 0, JSON.stringify(r.json));
r = await A.post(pc.url, "/api/upload/finalize", { id: init9.json.id });
check("QA2-9 finalize incomplete, not delivered", r.status === 400 && !pc.shared().includes("small.bin"));
r = await A.req(`${pc.url}/api/upload/chunk?id=${init9.json.id}&offset=0`, { method: "POST", body: Buffer.alloc(10, 5) });
check("QA2-9 exact-size chunk ok", r.status === 200 && r.json.received === 10);
r = await A.req(`${pc.url}/api/upload/chunk?id=${init9.json.id}&offset=10`, { method: "POST", body: Buffer.alloc(1, 5) });
check("QA2-9 chunk past end rejected", r.status === 400);
r = await A.post(pc.url, "/api/upload/finalize", { id: init9.json.id });
check("QA2-9 finalize at exact size ok", r.status === 200 && pc.shared().includes("small.bin"));
await pc.close();

// QA2-9 sender: received-jump / finalize-size lie = failed, never delivered
{
  const sender = await startInstance(18921);
  const sLocal = client("127.0.0.1", "sui", "SenderUI", "pc");
  const mkFake = (port, chunkReply, finReply) => new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/api/info") res.end(JSON.stringify({ ownId: "fake" + port, ownName: "Fake" }));
        else if (req.url === "/api/upload/init") res.end(JSON.stringify({ id: "abc" }));
        else if (req.url.startsWith("/api/upload/chunk")) res.end(JSON.stringify(chunkReply));
        else if (req.url === "/api/upload/finalize") res.end(JSON.stringify(finReply));
        else res.end(JSON.stringify({ ok: true }));
      });
    });
    srv.listen(port, "127.0.0.1", () => resolve(srv));
  });
  const file = path.join(sender.base, "jump.bin"); fs.writeFileSync(file, Buffer.alloc(5000, 3));
  const fake1 = await mkFake(18922, { received: 999999 }, { ok: true, size: 5000 });
  await sLocal.post(sender.url, "/api/send-to-pc", { targets: [{ id: "fake18922", name: "Fake", ip: "127.0.0.1", port: 18922 }], items: [{ name: "jump.bin", path: file }] });
  let del = null;
  for (let i = 0; i < 25; i++) { await sleep(200); const d = await sLocal.get(sender.url, "/api/deliveries"); del = d.json.find((x) => x.name === "jump.bin"); if (del?.status === "failed") break; }
  check("QA2-9 received-jump = failed delivery", del?.status === "failed" && /invalid upload progress/.test(del.error), JSON.stringify(del));
  fake1.close();
  const fake2 = await mkFake(18923, { received: 5000 }, { ok: true, size: 1 });
  await sLocal.post(sender.url, "/api/send-to-pc", { targets: [{ id: "fake18923", name: "Fake", ip: "127.0.0.1", port: 18923 }], items: [{ name: "jump2.bin", path: file }] });
  del = null;
  for (let i = 0; i < 25; i++) { await sleep(200); const d = await sLocal.get(sender.url, "/api/deliveries"); del = d.json.find((x) => x.name === "jump2.bin"); if (del?.status === "failed") break; }
  check("QA2-9 finalize size lie = failed delivery", del?.status === "failed" && /size mismatch/.test(del.error), JSON.stringify(del));
  fake2.close();
  await sender.close();
}

// ---- QA2-2 rogue candidate captures nothing usable ----
{
  const teacher = await startInstance(18930);
  const student = await startInstance(18931);
  const sLocal = client("127.0.0.1", "sui", "StudentUI", "pc");
  const captured = [];
  const rogue = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      captured.push({ url: req.url, body: b });
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/link-challenge") {
        res.end(JSON.stringify({ session: "rogue-session", Y: pakeStart("000000", "rogueId").X, ownId: "rogueId", ownName: "Rogue" }));
      } else { res.statusCode = 403; res.end(JSON.stringify({ error: "wrong_code" })); }
    });
  });
  await new Promise((res) => rogue.listen(18932, "127.0.0.1", res));
  const code = teacher.getCode();
  student.noteNearby({ id: teacher.ownId, name: "Teacher", ip: "127.0.0.1", port: 18930 });
  await sleep(20);
  student.noteNearby({ id: "rogueId", name: "Rogue", ip: "127.0.0.1", port: 18932 }); // tried first
  r = await sLocal.post(student.url, "/api/connect", { code });
  check("QA2-2 connect skips rogue, reaches real PC", r.status === 200 && r.json.target.id === teacher.ownId, JSON.stringify(r.json));
  check("QA2-2 rogue captured no code field/value",
    captured.length >= 2 && captured.every((c) => !c.body.includes('"code"') && !c.body.includes(`"${code}"`)),
    JSON.stringify(captured.map((c) => c.url)));
  // replay the captured confirmation against the real PC
  const capturedConfirm = JSON.parse(captured.find((c) => c.url === "/api/link-request").body).confirm;
  const replayClient = client("127.0.0.1", student.ownId, "Student", "pc");
  const ch = await replayClient.post(teacher.url, "/api/link-challenge",
    { id: student.ownId, name: "Student", port: 18931, X: pakeStart(code, student.ownId).X });
  r = await replayClient.post(teacher.url, "/api/link-request",
    { session: ch.json.session, id: student.ownId, confirm: capturedConfirm });
  check("QA2-2 captured confirmation cannot replay to real PC", r.status === 403 && r.json.error === "wrong_code");
  // clear-code link attempt is not accepted at all
  r = await replayClient.post(teacher.url, "/api/link-request", { id: student.ownId, name: "S", port: 18931, code });
  check("QA2-2 clear-code link-request rejected", r.status === 403);
  // manual address + code still works via same mechanism
  const student2 = await startInstance(18933);
  const s2Local = client("127.0.0.1", "s2ui", "Student2UI", "pc");
  r = await s2Local.post(student2.url, "/api/connect", { code, ip: "127.0.0.1", port: 18930 });
  check("QA2-2 manual address + code works", r.status === 200 && r.json.target.id === teacher.ownId, JSON.stringify(r.json));
  rogue.close();
  await teacher.close(); await student.close(); await student2.close();
}

// ---- QA2-4 classroom headerless bypass + QA2-8 re-link rewrite ----
{
  const teacher = await startInstance(18940);
  const tLocal = client("127.0.0.1", "tui", "TeacherUI", "pc");
  await tLocal.post(teacher.url, "/api/settings", { require_approval: true });
  const stu = client("127.0.0.5", "stu8", "Original PC", "pc");
  const code = teacher.getCode();
  r = await linkAttempt(stu, teacher.url, { id: "stu8", name: "Original PC", port: 18941, code, receiveOnly: false });
  check("QA2-8 first link pending approval", r.status === 403 && r.json.error === "approval_required" && r.serverVerified);
  r = await linkAttempt(stu, teacher.url, { id: "stu8", name: "Changed PC", port: 18999, code, receiveOnly: true, classroom: true });
  check("QA2-8 re-link while pending still pending", r.status === 403 && r.json.error === "approval_required");
  await tLocal.post(teacher.url, "/api/approve-all", {});
  let near = await tLocal.get(teacher.url, "/api/nearby");
  let rec = near.json.linked.find((d) => d.id === "stu8");
  check("QA2-8 pending fields not rewritten by re-link",
    rec && rec.name === "Original PC" && rec.port === 18941 && !rec.receiveOnly, JSON.stringify(rec));
  r = await linkAttempt(stu, teacher.url, { id: "stu8", name: "Changed PC", port: 18999, code, receiveOnly: true, classroom: true });
  check("QA2-8 same-IP re-link accepted (liveness)", r.status === 200 && r.serverVerified);
  near = await tLocal.get(teacher.url, "/api/nearby");
  rec = near.json.linked.find((d) => d.id === "stu8");
  check("QA2-8 linked record not rewritten by re-link",
    rec && rec.name === "Original PC" && rec.port === 18941 && !rec.receiveOnly && !rec.classroom, JSON.stringify(rec));

  // QA2-4: classroom receive-only, headerless from student IP
  await tLocal.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: true });
  r = await rawJson("127.0.0.5", 18940, "/api/upload/init", { name: "sneak.txt", size: 3 });
  check("QA2-4 headerless upload from student IP blocked", r.status === 403 && r.json.error === "classroom_receive_only", JSON.stringify(r.json));
  r = await rawJson("127.0.0.5", 18940, "/api/clipboard", { text: "sneak", origin: "pc" });
  check("QA2-4 headerless clipboard from student IP blocked", r.status === 403);
  r = await rawJson("127.0.0.5", 18940, "/api/clipboard-sync", { enabled: false });
  check("QA2-4 headerless clipboard-sync flip from student IP blocked", r.status === 403);
  r = await rawJson("127.0.0.5", 18940, "/api/clipboard-clear", {});
  check("QA2-4 headerless clipboard-clear from student IP blocked", r.status === 403);
  // teacher's own phone (own id, different IP) still works
  const tPhone = client("127.0.0.6", "teacherPhone", "Teacher Phone");
  await tLocal.post(teacher.url, "/api/approve", { ip: "127.0.0.6" });
  r = await tPhone.post(teacher.url, "/api/upload/init", { name: "phone.txt", size: 3 });
  check("QA2-4 teacher phone upload unaffected", r.status === 200, "" + r.status);
  r = await tPhone.post(teacher.url, "/api/clipboard", { text: "teacher phone clip", origin: "phone" });
  check("QA2-4 teacher phone clipboard unaffected", r.status === 200, "" + r.status);
  await teacher.close();
}

// ---- QA2-7 tombstone after peer-gone, extended by offer reference ----
{
  const pc7 = await startInstance(18950, { peerOpts: { goneMs: 1200, unresponsiveMs: 500 }, tombstoneMs: 2500 });
  const local7 = client("127.0.0.1", "pcui", "PC", "pc");
  const phone = client("127.0.0.2", "phoneT", "T Phone");
  await phone.get(pc7.url, "/api/info");
  const src7 = path.join(pc7.base, "tomb.txt"); fs.writeFileSync(src7, "tombstone");
  await local7.post(pc7.url, "/api/outbox", { items: [{ name: "tomb.txt", path: src7 }], targets: ["phoneT"] });
  await sleep(2600); // peer-gone sweep (1.2s) has deleted the peer record
  let peers = await local7.get(pc7.url, "/api/peers");
  check("QA2-7 peer record gone after sweep", !peers.json.some((p) => p.id === "phoneT"), JSON.stringify(peers.json));
  const evil7 = client("127.0.0.9", "phoneT", "T Phone");
  let list7 = await evil7.get(pc7.url, "/api/files");
  check("QA2-7 impersonator after peer-gone does not see offer", !list7.json.some((f) => f.name === "tomb.txt"));
  r = await evil7.get(pc7.url, "/api/download/tomb.txt");
  check("QA2-7 impersonator after peer-gone download blocked", r.status === 403, "" + r.status);
  await sleep(2200); // now past tombstoneMs too, but offer still references id
  r = await evil7.post(pc7.url, "/api/clipboard", { text: "tomb-evil", origin: "phone" });
  check("QA2-7 offer reference extends tombstone past expiry", r.status === 403, "" + r.status);
  // remove the offer; after prune sweep the id may move (DHCP change)
  await local7.req(pc7.url + "/api/outbox?name=tomb.txt", { method: "DELETE" });
  await sleep(1300);
  await evil7.get(pc7.url, "/api/info");
  peers = await local7.get(pc7.url, "/api/peers");
  check("QA2-7 id can move after tombstone expiry + no references",
    peers.json.some((p) => p.id === "phoneT" && p.ip === "127.0.0.9"), JSON.stringify(peers.json));
  await pc7.close();
}

// ---- QA2-11 source zip excludes idsig ----
{
  const buildSh = fs.readFileSync(new URL("../build-release.sh", import.meta.url), "utf8");
  check("QA2-11 build script excludes + removes *.idsig",
    buildSh.includes('"*.idsig"') && buildSh.includes("OurDrop.apk.idsig"));
}

process.exit(process.exitCode || 0);
