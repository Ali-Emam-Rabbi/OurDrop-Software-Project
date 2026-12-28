// v66 steps 1-3: main-PC send percentage, teacher clipboard relay
// to linked student PCs (receive-only safe), and only copies made
// after clipboard sync is turned ON are relayed.
// Teacher + 3 students, all on loopback with different ports.
// Helpers follow tests/helpers.mjs, but import THIS project's
// server (helpers.mjs still addresses the v65 folder name).
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import http from "node:http"; import crypto from "node:crypto";
import { startServer } from "../ourdrop-app/server/server.mjs";

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const localTokens = new Map();
async function startInstance(port) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `od66-${port}-`));
  const events = [];
  const r = await startServer({
    baseDir: base, dataDir: path.join(base, "data"), port,
    advertise: false, onEvent: (e) => events.push(e),
  });
  if (r.localToken) localTokens.set(r.port, r.localToken);
  return {
    ...r, base, events, url: `http://127.0.0.1:${r.port}`,
    readShared: (name) => fs.readFileSync(path.join(base, "OurDrop Files", name)),
    close: () => new Promise((res) => r.server.close(res)),
  };
}
function client(id, name, kind = "pc", { token = true } = {}) {
  const H = { "x-od-id": id, "x-od-device": name, "x-od-kind": kind };
  function req(url, opts = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const headers = { ...H, ...(opts.headers || {}) };
      if (token && localTokens.has(Number(u.port)) && !headers["x-od-local-token"]) {
        headers["x-od-local-token"] = localTokens.get(Number(u.port));
      }
      const rq = http.request(
        { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method || "GET", headers },
        (rs) => {
          const ch = [];
          rs.on("data", (c) => ch.push(c));
          rs.on("end", () => {
            const body = Buffer.concat(ch);
            let json = null;
            try { json = JSON.parse(body); } catch {}
            resolve({ status: rs.statusCode, body, json });
          });
        }
      );
      rq.on("error", reject);
      if (opts.body) rq.write(opts.body);
      rq.end();
    });
  }
  return {
    get: (base, p) => req(base + p),
    post: (base, p, obj) =>
      req(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) }),
  };
}
function check(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL") + " " + name + (extra ? " - " + extra : ""));
  if (!cond) process.exitCode = 1;
  return cond;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 8000, step = 150) {
  const t0 = Date.now();
  let v = await fn();
  while (!v && Date.now() - t0 < timeout) { await sleep(step); v = await fn(); }
  return v;
}
const clipTexts = async (inst, cl) => {
  const r = await cl.get(inst.url, "/api/clipboard");
  return (r.json?.items || []).map((i) => i.text);
};

const P = 19110;
const teacher = await startInstance(P);
const students = [await startInstance(P + 1), await startInstance(P + 2), await startInstance(P + 3)];
const tUi = client("teacher-ui", "TeacherUI");
const sUi = students.map((s, i) => client("student-ui-" + (i + 1), "StudentUI" + (i + 1)));

try {
  await tUi.post(teacher.url, "/api/device-name", { name: "TeacherPC" });
  for (let i = 0; i < 3; i++) await sUi[i].post(students[i].url, "/api/device-name", { name: "Student" + (i + 1) });
  // Classroom receive-only on the teacher BEFORE linking, so each
  // student records the teacher as classroom + receiveOnly.
  const cls = await tUi.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: true });
  check("V66 teacher classroom receive-only on", cls.status === 200 && cls.json.receiveOnly === true, JSON.stringify(cls.json));
  const code = teacher.getCode();
  for (let i = 0; i < 3; i++) {
    const conn = await sUi[i].post(students[i].url, "/api/connect", { code, ip: "127.0.0.1", port: P });
    check("V66 student" + (i + 1) + " linked to teacher", conn.status === 200 && conn.json.ok, JSON.stringify(conn.json));
  }
  let near = await tUi.get(teacher.url, "/api/nearby");
  check("V66 teacher sees 3 linked students", near.json.linked.length === 3, "" + near.json.linked.length);
  const sNear = await sUi[0].get(students[0].url, "/api/nearby");
  const teacherRec = sNear.json.linked.find((l) => l.id === teacher.ownId);
  check("V66 student records teacher classroom+receiveOnly",
    !!teacherRec && teacherRec.classroom === true && teacherRec.receiveOnly === true, JSON.stringify(teacherRec));

  // ---- 1. Main PC send percentage ----
  const SIZE = 12 * 1024 * 1024; // 3 chunks per student; small enough for a 512M /tmp
  const buf = crypto.randomBytes(SIZE);
  const src = path.join(teacher.base, "lesson-v66.bin");
  fs.writeFileSync(src, buf);
  const targets = near.json.linked.map((l) => ({ id: l.id, name: l.name, ip: l.ip, port: l.port }));
  const send = await tUi.post(teacher.url, "/api/send-to-pc", { targets, items: [{ name: "lesson-v66.bin", path: src }] });
  check("V66 send started to 3 students", send.status === 200 && send.json.started === 3, JSON.stringify(send.json));
  const samples = [];
  let group = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const nb = await tUi.get(teacher.url, "/api/nearby");
    group = (nb.json.deliveryGroups || []).find((g) => g.name === "lesson-v66.bin");
    if (group) {
      samples.push({ sentBytes: group.sentBytes, totalBytes: group.totalBytes, sending: group.sending, delivered: group.delivered });
      if (group.sending === 0 && group.delivered + group.failed >= 3) break;
    }
    await sleep(20);
  }
  const pcts = samples.filter((s) => s.totalBytes > 0).map((s) => Math.floor((s.sentBytes / s.totalBytes) * 100));
  console.log("V66 progress samples:", samples.length, "percents:", [...new Set(pcts)].join(","));
  check("V66 deliveryGroups totalBytes = size x 3",
    samples.length > 0 && samples.every((s) => s.totalBytes === 0 || s.totalBytes === SIZE * 3),
    JSON.stringify(samples.slice(0, 3)));
  check("V66 progress sample in between 0 and 100 percent",
    samples.some((s) => s.sentBytes > 0 && s.sentBytes < s.totalBytes),
    samples.length + " samples");
  check("V66 sentBytes never goes backwards",
    samples.every((s, i) => i === 0 || s.sentBytes >= samples[i - 1].sentBytes));
  check("V66 final group 3/3 delivered, sentBytes = totalBytes (100%)",
    !!group && group.delivered === 3 && group.sending === 0 && group.sentBytes === SIZE * 3 && group.totalBytes === SIZE * 3,
    JSON.stringify(group));
  let intact = 0;
  for (const st of students) {
    try { if (sha(st.readShared("lesson-v66.bin")) === sha(buf)) intact++; } catch {}
  }
  check("V66 all 3 student copies intact", intact === 3, intact + "/3");

  // ---- 2. Teacher clipboard relay to student PCs ----
  // Student1 local UI socket must also get the clipboard event live.
  const wsTexts = [];
  const ws = new WebSocket(`ws://127.0.0.1:${students[0].port}/ws`);
  await new Promise((resolve, reject) => {
    ws.onopen = () => {
      ws.send(JSON.stringify({ device: "Student1", id: "student-ui-1", kind: "pc", token: students[0].localToken }));
      resolve();
    };
    ws.onerror = reject;
    setTimeout(() => reject(new Error("ws open timeout")), 5000);
  });
  ws.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data);
      if (e.type === "clipboard" && e.item?.text) wsTexts.push(e.item.text);
    } catch {}
  };

  const teacherText = "v66 teacher copy " + Date.now();
  const post1 = await tUi.post(teacher.url, "/api/clipboard", { text: teacherText, origin: "pc" });
  check("V66 teacher clipboard post accepted", post1.status === 200, JSON.stringify(post1.json));
  for (let i = 0; i < 3; i++) {
    const got = await waitFor(async () => (await clipTexts(students[i], sUi[i])).includes(teacherText));
    check("V66 teacher copy reached student" + (i + 1), !!got);
  }
  check("V66 teacher copy reached student1 UI over WS",
    !!(await waitFor(async () => wsTexts.includes(teacherText), 4000)));
  ws.close();
  // Receive-only blocks student sending, not receiving: the student
  // PC itself may read the teacher clipboard.
  const stuRead = client(students[0].ownId, "Student1", "pc", { token: false });
  const read = await stuRead.get(teacher.url, "/api/clipboard");
  check("V66 receive-only student can read teacher clipboard (GET)",
    read.status === 200 && (read.json.items || []).some((i) => i.text === teacherText), "status " + read.status);

  // Student copy must not relay out to teacher or other students.
  const studentText = "v66 student copy " + Date.now();
  const post2 = await sUi[0].post(students[0].url, "/api/clipboard", { text: studentText, origin: "pc" });
  check("V66 student copy stored on own PC", post2.status === 200, JSON.stringify(post2.json));
  await sleep(900);
  check("V66 student copy did not reach teacher", !(await clipTexts(teacher, tUi)).includes(studentText));
  check("V66 student copy did not reach student2", !(await clipTexts(students[1], sUi[1])).includes(studentText));
  check("V66 student copy did not reach student3", !(await clipTexts(students[2], sUi[2])).includes(studentText));
  // Forged relay flag from a student into the teacher: no bypass.
  const forgedText = "v66 forged relay " + Date.now();
  const forged = await stuRead.post(teacher.url, "/api/clipboard",
    { text: forgedText, relay: true, originId: students[0].ownId, originName: "Student1", originKind: "pc" });
  check("V66 student relay into teacher blocked (receive-only)",
    forged.status === 403 && forged.json.error === "classroom_clipboard_off", forged.status + " " + JSON.stringify(forged.json));
  check("V66 forged relay text not on teacher", !(await clipTexts(teacher, tUi)).includes(forgedText));

  // ---- 3. Only copies after sync ON ----
  const off = await tUi.post(teacher.url, "/api/clipboard-sync", { enabled: false });
  check("V66 clipboard sync off", off.status === 200 && off.json.enabled === false, JSON.stringify(off.json));
  const oldText = "v66 old copy while off " + Date.now();
  const postOld = await tUi.post(teacher.url, "/api/clipboard", { text: oldText, origin: "pc" });
  check("V66 server rejects copy while sync off",
    postOld.status === 403 && postOld.json.error === "clipboard_disabled", postOld.status + " " + JSON.stringify(postOld.json));
  const on = await tUi.post(teacher.url, "/api/clipboard-sync", { enabled: true });
  check("V66 clipboard sync back on", on.status === 200 && on.json.enabled === true, JSON.stringify(on.json));
  await sleep(900);
  let oldLeaked = false;
  for (let i = 0; i < 3; i++) if ((await clipTexts(students[i], sUi[i])).includes(oldText)) oldLeaked = true;
  check("V66 old copy not sent after sync turned on", !oldLeaked);
  const newText = "v66 new copy after on " + Date.now();
  const postNew = await tUi.post(teacher.url, "/api/clipboard", { text: newText, origin: "pc" });
  check("V66 new copy after sync on accepted", postNew.status === 200, JSON.stringify(postNew.json));
  for (let i = 0; i < 3; i++) {
    const got = await waitFor(async () => (await clipTexts(students[i], sUi[i])).includes(newText));
    check("V66 new copy reached student" + (i + 1), !!got);
  }

  // ---- Source checks: watcher gate/baseline + UI card ----
  const main = fs.readFileSync(new URL("../ourdrop-app/electron/main.mjs", import.meta.url), "utf8");
  check("V66 watcher gate counts linked PCs", main.includes('evt.type === "linked"'));
  check("V66 watcher baselines on sync off-to-on (old copy never sent)",
    main.includes("clipSyncWasOn") && main.includes("sync was just turned ON"));
  check("V66 watcher tracks silently while sync off",
    /clipboard_sync === false[\s\S]{0,200}clipLastSeen = text/.test(main));
  const server = fs.readFileSync(new URL("../ourdrop-app/server/server.mjs", import.meta.url), "utf8");
  check("V66 relay bypass only for linked classroom teacher",
    server.includes("linkedSender.classroom"));
  check("V66 progress push throttled at 150ms", server.includes("lastPush > 150"));
  const app = fs.readFileSync(new URL("../ourdrop-app/src/App.tsx", import.meta.url), "utf8");
  check("V66 Home live send progress card wired",
    app.includes("SendProgressCards") && app.includes("<SendProgressCards nearby={p.nearby} />"));
  check("V66 mergedDeliveryGroups carries sentBytes max of server/local",
    app.includes("Math.max(sg.sentBytes || 0, l?.sentBytes || 0)"));
  check("V66 Deliveries summary shows percent while sending",
    app.includes("% sent`") && app.includes("deliveryPct(g)"));
  const cardSrc = app.slice(app.indexOf("function SendProgressCards"), app.indexOf("function DeliveryGroupRows"));
  check("V66 send card text has no em dash", !cardSrc.includes("\u2014"));
} finally {
  await teacher.close();
  for (const st of students) await st.close();
  for (const inst of [teacher, ...students]) {
    try { fs.rmSync(inst.base, { recursive: true, force: true }); } catch {}
  }
}
process.exit(process.exitCode || 0);
