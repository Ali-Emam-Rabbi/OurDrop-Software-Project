// QA-round regression tests (v64 fixes 1-30, server-testable parts).
import fs from "node:fs"; import path from "node:path"; import http from "node:http"; import { startInstance, client, check, sha, linkAttempt } from "./helpers.mjs";
import { rankInterfaces } from "../OurDrop-Software-Project-65/ourdrop-app/server/server.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rawGet = (srcIp, port, p, headers = {}) => new Promise((res, rej) => {
  const rq = http.request({ hostname: "127.0.0.1", port, path: p, localAddress: srcIp, headers }, (rs) => {
    const ch = []; rs.on("data", (c) => ch.push(c)); rs.on("end", () => res({ status: rs.statusCode, body: Buffer.concat(ch) }));
  }); rq.on("error", rej); rq.end();
});

// ---- QA16 interface ranking ----
{
  const r = rankInterfaces({
    "WLAN": [{ family: "IPv4", internal: false, address: "192.168.0.60" }],
    "Wireless LAN": [{ family: "IPv4", internal: false, address: "192.168.0.61" }],
    "Local Area Connection": [{ family: "IPv4", internal: false, address: "192.168.0.20" }],
    "en0": [{ family: "IPv4", internal: false, address: "192.168.0.21" }],
    "Ethernet": [{ family: "IPv4", internal: false, address: "192.168.0.22" }],
  });
  const names = r.map((x) => x.name);
  check("QA16 WLAN/Wireless LAN below Ethernet/LocalArea/en0",
    names.indexOf("WLAN") > names.indexOf("Ethernet") && names.indexOf("Wireless LAN") > names.indexOf("Local Area Connection") && names.indexOf("en0") < names.indexOf("WLAN"), names.join(","));
}

// ---- instance A: offers/identity/delivery ----
const pc = await startInstance(18900);
const local = client("127.0.0.1", "pcui", "PC", "pc");
const A = client("127.0.0.2", "phoneA", "Ali Phone");
const BsameIp = client("127.0.0.2", "phoneB", "Other Phone"); // same IP as A
const C = client("127.0.0.4", "phoneC", "C Phone");
await A.get(pc.url, "/api/info"); await BsameIp.get(pc.url, "/api/info"); await C.get(pc.url, "/api/info");
const src = path.join(pc.base, "qa.txt"); fs.writeFileSync(src, "qa-bytes-1234");

// QA1 same-IP isolation
await local.post(pc.url, "/api/outbox", { items: [{ name: "qa.txt", path: src }], targets: ["phoneA"] });
let list = await BsameIp.get(pc.url, "/api/files");
check("QA1 same-IP unselected device does not see offer", !list.json.some((f) => f.name === "qa.txt"));
let dl = await BsameIp.get(pc.url, "/api/download/qa.txt");
check("QA1 same-IP unselected download blocked", dl.status === 404, "" + dl.status);
// QA2 impersonation from another IP
const evil = client("127.0.0.9", "phoneA", "Ali Phone");
list = await evil.get(pc.url, "/api/files");
check("QA2 impersonator does not see targeted offer", !list.json.some((f) => f.name === "qa.txt"));
dl = await evil.get(pc.url, "/api/download/qa.txt");
check("QA2 impersonator download blocked", dl.status === 403, "" + dl.status); // QA2-3 guard
// QA3 rx-progress done spoof by non-target
await BsameIp.post(pc.url, "/api/rx-progress", { items: [{ name: "qa.txt", status: "done", received: 13, total: 13 }] });
list = await A.get(pc.url, "/api/files");
check("QA3 rx done spoof does not delete offer", list.json.some((f) => f.name === "qa.txt" && f.outbox));
// QA4 remote withdraw by non-target + delete-all offers
let del = await BsameIp.req(pc.url + "/api/delete?name=qa.txt", { method: "DELETE" });
check("QA4 non-target cannot withdraw offer", del.status === 404);
await BsameIp.req(pc.url + "/api/files", { method: "DELETE" });
list = await A.get(pc.url, "/api/files");
check("QA4 remote delete-all does not clear offers", list.json.some((f) => f.name === "qa.txt" && f.outbox));
// QA5 re-offer merges targets (A kept, B added), then QA6 delivered blocked
await local.post(pc.url, "/api/outbox", { items: [{ name: "qa.txt", path: src }], targets: ["phoneB"] });
list = await A.get(pc.url, "/api/files");
check("QA5 re-offer merges targets, first target kept", list.json.some((f) => f.name === "qa.txt" && f.outbox));
dl = await A.get(pc.url, "/api/download/qa.txt");
check("QA6 first target downloads", dl.status === 200);
list = await A.get(pc.url, "/api/files");
check("QA6 delivered target no longer sees offer", !list.json.some((f) => f.name === "qa.txt" && f.outbox));
dl = await A.get(pc.url, "/api/download/qa.txt");
check("QA6 delivered re-download blocked", dl.status === 404, "" + dl.status);
list = await BsameIp.get(pc.url, "/api/files");
check("QA6 other target still sees offer", list.json.some((f) => f.name === "qa.txt" && f.outbox));
dl = await BsameIp.get(pc.url, "/api/download/qa.txt");
check("QA6 other target downloads, offer clears", dl.status === 200);
list = await local.get(pc.url, "/api/files");
check("QA6 offer gone after all delivered", !list.json.some((f) => f.name === "qa.txt" && f.outbox));

// QA5 DownloadManager headerless delivery clears offer
await local.post(pc.url, "/api/outbox", { items: [{ name: "qa.txt", path: src }], targets: ["phoneC"] });
let raw = await rawGet("127.0.0.4", 18900, "/api/download/qa.txt");
check("QA5 DM headerless download ok", raw.status === 200);
await sleep(150);
list = await local.get(pc.url, "/api/files");
check("QA5 DM delivery clears offer (not stuck)", !list.json.some((f) => f.name === "qa.txt" && f.outbox));

// QA7 range-only completion marks delivery
const big = path.join(pc.base, "range.bin"); fs.writeFileSync(big, Buffer.alloc(1000, 7));
await local.post(pc.url, "/api/outbox", { items: [{ name: "range.bin", path: big }], targets: ["phoneA"] });
let r1 = await rawGet("127.0.0.2", 18900, "/api/download/range.bin", { "x-od-id": "phoneA", Range: "bytes=0-499" });
let r2 = await rawGet("127.0.0.2", 18900, "/api/download/range.bin", { "x-od-id": "phoneA", Range: "bytes=500-999" });
check("QA7 range parts served", r1.status === 206 && r2.status === 206 && r1.body.length === 500 && r2.body.length === 500);
await sleep(150);
list = await local.get(pc.url, "/api/files");
check("QA7 range coverage complete = delivered", !list.json.some((f) => f.name === "range.bin" && f.outbox));

// QA8 caps are errors, not silent truncation
let cap = await local.post(pc.url, "/api/outbox", { items: [{ name: "qa.txt", path: src }], targets: Array.from({ length: 51 }, (_, i) => "t" + i) });
check("QA8 outbox >50 targets rejected (v65 cap)", cap.status === 400, JSON.stringify(cap.json));
cap = await local.post(pc.url, "/api/send-to-pc", { targets: Array.from({ length: 51 }, (_, i) => ({ id: "t" + i })), items: [{ name: "qa.txt", path: src }] });
check("QA8 send-to-pc >50 targets rejected (v65 cap)", cap.status === 400);
cap = await local.post(pc.url, "/api/send-to-pc", { targets: [{ id: "x" }], items: Array.from({ length: 201 }, () => ({ name: "qa.txt", path: src })) });
check("QA8 send-to-pc >200 items rejected", cap.status === 400);

// QA9 changed source refused
const chg = path.join(pc.base, "chg.txt"); fs.writeFileSync(chg, "original");
await local.post(pc.url, "/api/outbox", { items: [{ name: "chg.txt", path: chg }], targets: ["phoneA"] });
fs.writeFileSync(chg, "changed-longer-content");
dl = await A.get(pc.url, "/api/download/chg.txt");
check("QA9 changed source download refused 409", dl.status === 409, "" + dl.status);
await local.req(pc.url + "/api/outbox?name=chg.txt", { method: "DELETE" });

// QA20 Bangla/emoji name round-trip
const banglaName = "আলি 📱";
const BN = client("127.0.0.6", "phoneBN", encodeURIComponent(banglaName));
await BN.get(pc.url, "/api/info");
let peers = await local.get(pc.url, "/api/peers");
check("QA20 Bangla name decoded in peers", peers.json.some((p) => p.id === "phoneBN" && p.name === banglaName), JSON.stringify(peers.json.map((p) => p.name)));
await BN.post(pc.url, "/api/clipboard", { text: "bangla-origin", origin: "phone" });
let clip = await local.get(pc.url, "/api/clipboard");
check("QA20 Bangla clipboard originName", clip.json.latest.originName === banglaName, clip.json.latest.originName);

// QA14 clipboard dedupe across origins
await A.post(pc.url, "/api/clipboard", { text: "same-copy", origin: "phone" });
const dup = await C.post(pc.url, "/api/clipboard", { text: "same-copy", origin: "phone" });
clip = await local.get(pc.url, "/api/clipboard");
check("QA14 same text other origin deduped", dup.json.deduped === true && clip.json.items.filter((i) => i.text === "same-copy").length === 1);

// QA15 upload session ownership
const init = await A.post(pc.url, "/api/upload/init", { name: "own.bin", size: 100 });
let own = await BsameIp.req(`${pc.url}/api/upload/chunk?id=${init.json.id}&offset=0`, { method: "POST", body: Buffer.alloc(10) });
check("QA15 other device chunk blocked (same IP, diff id)", own.status === 403, "" + own.status);
own = await C.get(pc.url, `/api/upload/status?id=${init.json.id}`);
check("QA15 other device status blocked", own.status === 403);
own = await C.req(`${pc.url}/api/upload?id=${init.json.id}`, { method: "DELETE" });
check("QA15 other device delete session blocked", own.status === 403);
own = await A.req(`${pc.url}/api/upload/chunk?id=${init.json.id}&offset=0`, { method: "POST", body: Buffer.alloc(100, 1) });
check("QA15 owner chunk ok", own.status === 200);
await A.post(pc.url, "/api/upload/finalize", { id: init.json.id });
await pc.close();

// ---- instance B: approval / link poisoning / classroom kind / code ----
const teacher = await startInstance(18910, { advertise: true });
const student = await startInstance(18911, { advertise: true });
const other = await startInstance(18912, { advertise: false });
const tLocal = client("127.0.0.1", "tui", "TeacherUI", "pc");
const sLocal = client("127.0.0.1", "sui", "StudentUI", "pc");
await tLocal.post(teacher.url, "/api/settings", { require_approval: true });
// QA13 drive-by not approved by approve-all
const driveby = client("127.0.0.7", "driveby", "DriveBy");
await driveby.get(teacher.url, "/api/info");
await tLocal.post(teacher.url, "/api/approve-all", {});
let gated = await driveby.post(teacher.url, "/api/upload/init", { name: "x.txt", size: 1 });
check("QA13 approve-all does not approve drive-by peer", gated.status === 403, "" + gated.status);
await tLocal.post(teacher.url, "/api/approve-all", {});
gated = await driveby.post(teacher.url, "/api/upload/init", { name: "x.txt", size: 1 });
check("QA13 approve-all approves pending attempter", gated.status === 200);
// QA3 unapproved rx-progress rejected
const stranger = client("127.0.0.8", "stranger2", "Stranger");
let rx = await stranger.post(teacher.url, "/api/rx-progress", { items: [{ name: "a.txt", status: "done" }] });
check("QA3 unapproved rx-progress rejected", rx.status === 403);
// QA11 link poisoning: pending, not linked; overwrite blocked
const code = teacher.getCode();
const linker = client("127.0.0.5", "studentPc1", "Student PC", "pc");
let lr = await linkAttempt(linker, teacher.url, { id: "studentPc1", name: "Student PC", port: 18911, code }); // QA2-2 PAKE, no clear code
check("QA11 link awaiting approval", lr.status === 403 && lr.json.error === "approval_required");
let near = await tLocal.get(teacher.url, "/api/nearby");
check("QA11 unapproved linker not linked, exposed pending",
  !near.json.linked.some((d) => d.id === "studentPc1") && near.json.pending.some((d) => d.id === "studentPc1"), JSON.stringify(near.json.pending));
const attacker = client("127.0.0.10", "studentPc1", "Attacker", "pc");
lr = await linkAttempt(attacker, teacher.url, { id: "studentPc1", name: "Attacker", port: 18999, code });
check("QA11 cannot overwrite pending id from another IP", lr.status === 403 && lr.json.error === "identity_conflict", JSON.stringify(lr.json));
// QA12 kind spoof: pending student PC claiming phone in classroom
await tLocal.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: true });
const spoof = client("127.0.0.5", "studentPc1", "Student PC", "phone");
let up = await spoof.post(teacher.url, "/api/upload/init", { name: "spoof.txt", size: 3 });
check("QA12 kind-spoof upload blocked (server record wins)", up.status === 403 && up.json.error === "classroom_receive_only", JSON.stringify(up.json));
for (const [route, body] of [["/api/clipboard-delete", { id: "x" }], ["/api/clipboard-clear", {}], ["/api/clipboard-sync", { enabled: false }]]) {
  const r = await spoof.post(teacher.url, route, body);
  check("QA12 classroom guard " + route, r.status === 403, "" + r.status);
}
let ca = await spoof.post(teacher.url, "/api/clipboard-all", { enabled: false });
check("QA12 clipboard-all local-only", ca.status === 403);
await tLocal.post(teacher.url, "/api/classroom", { enabled: false, receiveOnly: false });
// approve -> pending promotes to linked
await tLocal.post(teacher.url, "/api/approve-all", {});
near = await tLocal.get(teacher.url, "/api/nearby");
check("QA11 approval promotes pending link", near.json.linked.some((d) => d.id === "studentPc1"), JSON.stringify(near.json.linked));

// QA10 code not broadcast: nearby payload + announce/mDNS source carry no code
const serverSrc = fs.readFileSync(new URL("../OurDrop-Software-Project-65/ourdrop-app/server/server.mjs", import.meta.url), "utf8");
const announceFn = serverSrc.slice(serverSrc.indexOf("function announceMsg()"), serverSrc.indexOf("function broadcastUdp"));
const mdnsFn = serverSrc.slice(serverSrc.indexOf("function mdnsTxt()"), serverSrc.indexOf("function republishMdns"));
check("QA10 announce message has no code", !announceFn.includes("code"));
check("QA10 mDNS TXT has no code", !mdnsFn.includes("code"));
check("QA10 nearby devices carry no code field",
  [...near.json.nearby, ...near.json.linked, ...near.json.pending].every((d) => !("code" in d)));

// QA10 connect-by-code candidate trial. UDP is EPERM-blocked in
// this VM, so discovery candidates are seeded through the
// in-process noteNearby hook (same validation path as UDP/mDNS).
student.noteNearby({ id: teacher.ownId, name: "Teacher", ip: "127.0.0.1", port: 18910 });
await sleep(20);
student.noteNearby({ id: other.ownId, name: "Other", ip: "127.0.0.1", port: 18912 }); // tried first, wrong code
let sNear = await sLocal.get(student.url, "/api/nearby");
check("QA10 discovery seeded candidates without code", sNear.json.nearby.length >= 2 && sNear.json.nearby.every((d) => !("code" in d)), JSON.stringify(sNear.json.nearby));
await tLocal.post(teacher.url, "/api/approve", { ip: "127.0.0.1" }); // SEC: loopback no longer auto-approved; teacher approves student PC (same-machine sim)
let conn = await sLocal.post(student.url, "/api/connect", { code });
check("QA10 connect-by-code tries candidates until accept", conn.status === 200 && conn.json.target.id === teacher.ownId, JSON.stringify(conn.json));

// QA10 wrong-code rate limit
const guesser = client("127.0.0.20", "guesser", "Guesser", "pc");
for (let i = 0; i < 10; i++) await linkAttempt(guesser, teacher.url, { id: "guesser", name: "G", port: 1, code: "000000" === code ? "111111" : "000000" });
lr = await linkAttempt(guesser, teacher.url, { id: "guesser", name: "G", port: 1, code });
check("QA10 wrong-code lockout after 10/min", lr.status === 429, "" + lr.status);

// QA17 missing-file failed delivery record
let send = await tLocal.post(teacher.url, "/api/send-to-pc", { targets: [{ id: student.ownId, name: "Student", ip: "127.0.0.1", port: 18911 }], items: [{ name: "gone.bin", path: path.join(teacher.base, "does-not-exist.bin") }] });
check("QA17 send-to-pc missing file started", send.status === 200);
await sleep(600);
let dels = await tLocal.get(teacher.url, "/api/deliveries");
check("QA17 missing file = failed delivery record", dels.json.some((d) => d.name === "gone.bin" && d.status === "failed" && d.id), JSON.stringify(dels.json[0]));

// QA17 chunk no-progress abort (fake peer always reports received=0)
const fake = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/info") res.end(JSON.stringify({ ownId: "fakePc1", ownName: "Fake" }));
    else if (req.url === "/api/upload/init") res.end(JSON.stringify({ id: "abc" }));
    else if (req.url.startsWith("/api/upload/chunk")) res.end(JSON.stringify({ received: 0 }));
    else res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise((r) => fake.listen(18913, "127.0.0.1", r));
const realFile = path.join(teacher.base, "real.bin"); fs.writeFileSync(realFile, Buffer.alloc(5000, 3));
await tLocal.post(teacher.url, "/api/send-to-pc", { targets: [{ id: "fakePc1", name: "Fake", ip: "127.0.0.1", port: 18913 }], items: [{ name: "real.bin", path: realFile }] });
let noProg = null;
for (let i = 0; i < 25; i++) { await sleep(200); dels = await tLocal.get(teacher.url, "/api/deliveries"); noProg = dels.json.find((d) => d.name === "real.bin"); if (noProg?.status === "failed") break; }
check("QA17 chunk no-progress aborts as failed (no hang)", noProg?.status === "failed" && /no progress/.test(noProg.error), JSON.stringify(noProg));
fake.close();

// QA18 linked expiry after peer death (~3 heartbeats)
near = await tLocal.get(teacher.url, "/api/nearby");
check("QA18 student linked before death", near.json.linked.some((d) => d.id === student.ownId));
await student.close();
let expired = false;
for (let i = 0; i < 30; i++) { await sleep(1000); near = await tLocal.get(teacher.url, "/api/nearby"); if (!near.json.linked.some((d) => d.id === student.ownId)) { expired = true; break; } }
check("QA18 stale linked PC expires from nearby/picker list", expired);
await teacher.close(); await other.close();

// QA21/22/29 UI source-level checks (picker logic is inline React)
const appSrc = fs.readFileSync(new URL("../OurDrop-Software-Project-65/ourdrop-app/src/App.tsx", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../OurDrop-Software-Project-65/ourdrop-app/src/styles.css", import.meta.url), "utf8");
check("QA21 picker intersects selection with current targets", appSrc.includes("sendTargets.some((t) => picker.selected.has(t.id))") && appSrc.includes('showToast("Select a device first")'));
check("QA22 modal scroll rule present", /\.modalCard \{[^}]*max-height: 90dvh; overflow: auto;/.test(css));
check("QA29 v65 Select all + default include receive-only", appSrc.includes(">Select all</button>") && !appSrc.includes("filter((t) => !t.receiveOnly)") && appSrc.includes("new Set(sendTargets.map((t) => t.id))"));
check("QA10 no one-click connect with discovered code in UI", !appSrc.includes("d.code"));

process.exit(process.exitCode || 0);
