// QA-round-3 tests: round-2 fixes re-probed from new angles + fixes.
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
const rawJson = (ip, port, p, obj, headers = {}) =>
  raw(ip, port, p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(obj) });
let r;

// ranking + grapheme truncation variants
{
  const names = rankInterfaces({
    "wlx001122334455": [{ family: "IPv4", internal: false, address: "192.168.1.50" }],
    "enx001122334466": [{ family: "IPv4", internal: false, address: "192.168.1.51" }],
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.1.52" }],
  }).map((x) => x.name);
  check("QA3 enx* USB Ethernet ranks first", names[0] === "enx001122334466", names.join(","));
  check("QA3 wlx* USB Wi-Fi below wired", names.indexOf("wlx001122334455") > 0, names.join(","));
  const fam = decodeDeviceName(encodeURIComponent("👨‍👩‍👧‍👦".repeat(100)));
  check("QA3 ZWJ emoji truncation keeps whole graphemes",
    [...fam].length % 7 === 0 && !fam.endsWith("‍"), JSON.stringify(fam.slice(-10)));
  const flag = decodeDeviceName(encodeURIComponent("🇧🇩".repeat(100)));
  check("QA3 flag truncation keeps whole flags", [...flag].length % 2 === 0);
}

// classroom: fresh phone-id / ownId claim from student address blocked;
// teacher phone (own address) unaffected
{
  const teacher = await startInstance(19010);
  const tLocal = client("127.0.0.1", "tui", "TeacherUI", "pc");
  await tLocal.post(teacher.url, "/api/settings", { require_approval: true });
  const stu = client("127.0.0.5", "stuQ3", "Student PC", "pc");
  r = await linkAttempt(stu, teacher.url, { id: "stuQ3", name: "Student PC", port: 19011, code: teacher.getCode() });
  check("QA3 student link pending", r.status === 403 && r.serverVerified);
  await tLocal.post(teacher.url, "/api/approve-all", {});
  await tLocal.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: true });
  const fresh = client("127.0.0.5", "freshPhoneId", "Totally A Phone", "phone");
  r = await fresh.post(teacher.url, "/api/upload/init", { name: "sneak.txt", size: 3 });
  check("QA3 fresh phone-id from student IP upload blocked", r.status === 403 && r.json.error === "classroom_receive_only", "" + r.status);
  r = await fresh.post(teacher.url, "/api/clipboard", { text: "sneak", origin: "phone" });
  check("QA3 fresh phone-id clipboard blocked", r.status === 403);
  r = await fresh.post(teacher.url, "/api/clipboard-sync", { enabled: false });
  check("QA3 fresh phone-id clipboard-sync flip blocked", r.status === 403);
  r = await fresh.post(teacher.url, "/api/clipboard-clear", {});
  check("QA3 fresh phone-id clipboard-clear blocked", r.status === 403);
  r = await fresh.req(teacher.url + "/api/files", { method: "DELETE" });
  check("QA3 fresh phone-id delete-all blocked", r.status === 403);
  const ownClaim = client("127.0.0.5", teacher.ownId, "Teacher", "pc");
  r = await ownClaim.post(teacher.url, "/api/upload/init", { name: "sneak2.txt", size: 3 });
  check("QA3 ownId claim from LAN blocked", r.status === 403 && r.json.error === "identity_conflict", "" + r.status);
  const ownClaim2 = client("127.0.0.7", teacher.ownId, "Teacher", "pc");
  await tLocal.post(teacher.url, "/api/approve", { ip: "127.0.0.7" });
  r = await ownClaim2.post(teacher.url, "/api/clipboard", { text: "ownclaim", origin: "pc" });
  check("QA3 ownId claim clipboard blocked", r.status === 403);
  r = await ownClaim2.post(teacher.url, "/api/name", { name: "Hacked", ts: Date.now() + 99999999 });
  check("QA3 ownId claim name change blocked", r.status === 403);
  // teacher phone, own address: still works
  const tPhone = client("127.0.0.6", "teacherPhone", "Teacher Phone");
  await tLocal.post(teacher.url, "/api/approve", { ip: "127.0.0.6" });
  r = await tPhone.post(teacher.url, "/api/upload/init", { name: "phone.txt", size: 3 });
  check("QA3 teacher phone upload unaffected", r.status === 200, "" + r.status);
  r = await tPhone.post(teacher.url, "/api/clipboard", { text: "teacher clip", origin: "phone" });
  check("QA3 teacher phone clipboard unaffected", r.status === 200);
  // unapproved fresh device: name/delete/hash gated
  const driveBy = client("127.0.0.8", "driveBy1", "DriveBy");
  r = await driveBy.post(teacher.url, "/api/name", { name: "Poison", ts: Date.now() + 999999999 });
  check("QA3 unapproved name change blocked", r.status === 403);
  r = await driveBy.req(teacher.url + "/api/delete?name=phone.txt", { method: "DELETE" });
  check("QA3 unapproved delete blocked", r.status === 403);
  r = await driveBy.get(teacher.url, "/api/hash?name=phone.txt");
  check("QA3 unapproved hash blocked", r.status === 403);
  await teacher.close();
}

// clipboard origin cannot be spoofed as this PC
{
  const pc = await startInstance(19020);
  const local = client("127.0.0.1", "ui", "UI", "pc");
  r = await rawJson("127.0.0.8", 19020, "/api/clipboard", { text: "hl-pc", origin: "pc" });
  check("QA3 headerless clipboard accepted as phone", r.status === 200 && r.json.item.origin === "phone" && r.json.item.originId === null,
    JSON.stringify(r.json?.item));
  r = await rawJson("127.0.0.8", 19020, "/api/clipboard", { text: "duphdr", origin: "phone" },
    { "x-od-id": ["victimId", "evilId"], "x-od-kind": "phone" });
  check("QA3 duplicate id header is not an identity", r.status === 200 && r.json.item.originId === null,
    JSON.stringify(r.json?.item));
  // local PC origin still pc (Electron watcher path)
  r = await local.post(pc.url, "/api/clipboard", { text: "real-pc", origin: "pc" });
  check("QA3 local clipboard origin pc preserved", r.status === 200 && r.json.item.origin === "pc");
  await pc.close();
}

// SPAKE2: rotation invalidates pending session; replay/session-binding held;
// session flood cannot evict another PC's session; rate limit held
{
  const pc = await startInstance(19030);
  const local = client("127.0.0.1", "ui", "UI", "pc");
  const cl = client("127.0.0.2", "conn1", "Connector", "pc");
  const code = pc.getCode();
  const att = pakeStart(code, "conn1");
  let ch = await cl.post(pc.url, "/api/link-challenge", { id: "conn1", name: "Connector", port: 19031, X: att.X });
  const fin = att.finish(ch.json.Y, ch.json.ownId);
  await local.post(pc.url, "/api/code-refresh", {});
  r = await cl.post(pc.url, "/api/link-request", { session: ch.json.session, id: "conn1", confirm: fin.confirm });
  check("QA3 rotation invalidates pending link session", r.status === 403, "" + r.status);
  const code2 = pc.getCode();
  r = await linkAttempt(cl, pc.url, { id: "conn1", name: "Connector", port: 19031, code: code2 });
  check("QA3 new code links after rotation", r.status === 200 && r.serverVerified);
  // replay captured X+confirm into a fresh challenge
  const att2 = pakeStart(code2, "conn2");
  const cl2 = client("127.0.0.3", "conn2", "C2", "pc");
  ch = await cl2.post(pc.url, "/api/link-challenge", { id: "conn2", name: "C2", port: 19032, X: att2.X });
  const fin2 = att2.finish(ch.json.Y, ch.json.ownId);
  r = await cl2.post(pc.url, "/api/link-request", { session: ch.json.session, id: "conn2", confirm: fin2.confirm });
  check("QA3 correct link ok", r.status === 200);
  r = await cl2.post(pc.url, "/api/link-request", { session: ch.json.session, id: "conn2", confirm: fin2.confirm });
  check("QA3 session replay rejected (single-use)", r.status === 403);
  const ch2 = await cl2.post(pc.url, "/api/link-challenge", { id: "conn2", name: "C2", port: 19032, X: att2.X });
  r = await cl2.post(pc.url, "/api/link-request", { session: ch2.json.session, id: "conn2", confirm: fin2.confirm });
  check("QA3 captured confirm replay into fresh challenge rejected", r.status === 403);
  // session flood from other addresses cannot evict legit session
  const legit = client("127.0.0.4", "legit1", "Legit", "pc");
  const att3 = pakeStart(code2, "legit1");
  ch = await legit.post(pc.url, "/api/link-challenge", { id: "legit1", name: "Legit", port: 19033, X: att3.X });
  const fin3 = att3.finish(ch.json.Y, ch.json.ownId);
  for (let ipn = 10; ipn < 14; ipn++)
    for (let i = 0; i < 55; i++)
      await rawJson("127.0.0." + ipn, 19030, "/api/link-challenge",
        { id: "f" + ipn + "-" + i, name: "F", port: 1, X: pakeStart("000000", "f" + ipn + "-" + i).X });
  r = await legit.post(pc.url, "/api/link-request", { session: ch.json.session, id: "legit1", confirm: fin3.confirm });
  check("QA3 legit session survives challenge flood", r.status === 200, "" + r.status);
  await pc.close();
}
{
  const pc = await startInstance(19040);
  const code = pc.getCode();
  const bad = client("127.0.0.2", "bad1", "Bad", "pc");
  for (let i = 0; i < 10; i++) await linkAttempt(bad, pc.url, { id: "bad1", name: "Bad", port: 1, code: "000000" });
  r = await linkAttempt(bad, pc.url, { id: "bad1", name: "Bad", port: 1, code });
  check("QA3 rate limit locks after 10 wrong", r.status === 429, "" + r.status);
  const good = client("127.0.0.3", "good1", "Good", "pc");
  r = await linkAttempt(good, pc.url, { id: "good1", name: "Good", port: 1, code });
  check("QA3 other address unaffected by lockout", r.status === 200);
  // events carry no code
  pc.events.length = 0;
  const local = client("127.0.0.1", "ui", "UI", "pc");
  await local.post(pc.url, "/api/code-refresh", {});
  check("QA3 no event carries the code", !JSON.stringify(pc.events).includes(pc.getCode()));
  await pc.close();
}

// targets / chunk / range variants
{
  const pc = await startInstance(19050);
  const local = client("127.0.0.1", "ui", "UI", "pc");
  const A = client("127.0.0.2", "phoneA", "A"); await A.get(pc.url, "/api/info");
  const src = path.join(pc.base, "t.txt"); fs.writeFileSync(src, "hello-target");
  r = await local.post(pc.url, "/api/outbox", { items: [{ name: "t.txt", path: src }], targets: [" phoneA ", "phoneA"] });
  let list = await A.get(pc.url, "/api/files");
  check("QA3 whitespace/duplicate targets normalized", r.status === 200 && list.json.some((f) => f.name === "t.txt" && f.outbox));
  r = await A.req(pc.url + "/api/download/t.txt", { headers: { Range: "bytes=-6" } });
  check("QA3 suffix range serves last bytes", r.status === 206 && r.body.toString() === "target", r.body.toString());
  r = await A.req(pc.url + "/api/download/t.txt", { headers: { Range: "bytes=abc-def" } });
  check("QA3 invalid range rejected 416", r.status === 416, "" + r.status);
  const init = await A.post(pc.url, "/api/upload/init", { name: "off.bin", size: 10 });
  for (const off of ["-5", "abc", "1.5"]) {
    r = await A.req(`${pc.url}/api/upload/chunk?id=${init.json.id}&offset=${off}`, { method: "POST", body: Buffer.alloc(5, 1) });
    check("QA3 chunk offset " + off + " rejected 400", r.status === 400, "" + r.status);
  }
  r = await A.get(pc.url, `/api/upload/status?id=${init.json.id}`);
  check("QA3 session intact after bad offsets", r.json.received === 0);
  r = await A.post(pc.url, "/api/upload/init", { name: "neg.bin", size: -1 });
  check("QA3 negative size rejected", r.status === 400);
  r = await A.post(pc.url, "/api/upload/init", { name: "huge.bin", size: 1e18 });
  check("QA3 unsafe size rejected", r.status === 400);
  await pc.close();
}

// tombstone boundary held
{
  const pc = await startInstance(19060, { peerOpts: { goneMs: 700, unresponsiveMs: 300 }, tombstoneMs: 1600 });
  const phone = client("127.0.0.2", "phoneBnd", "Bnd"); await phone.get(pc.url, "/api/info");
  await sleep(1100);
  const evil = client("127.0.0.9", "phoneBnd", "Bnd");
  r = await evil.post(pc.url, "/api/clipboard", { text: "bnd1", origin: "phone" });
  check("QA3 impersonator within tombstone blocked", r.status === 403);
  await sleep(1400);
  r = await evil.post(pc.url, "/api/clipboard", { text: "bnd2", origin: "phone" });
  check("QA3 id may move after tombstone expiry", r.status === 200, "" + r.status);
  await pc.close();
}
process.exit(process.exitCode || 0);
