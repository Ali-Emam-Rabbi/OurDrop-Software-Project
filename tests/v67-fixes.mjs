import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startInstance, client, check } from "./helpers.mjs";
import { safeName, loadSettings, saveSettings } from "../OurDrop-Software-Project-67/ourdrop-app/server/server.mjs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- filename safety ----
check("V67 name literal percent kept", safeName("100% done.txt") === "100% done.txt", safeName("100% done.txt"));
check("V67 name %20 not decoded from JSON", safeName("a%20b.txt") === "a%20b.txt");
check("V67 name URL decode once", safeName("a%2520b.txt", { decode: true }) === "a%20b.txt");
check("V67 reserved CON", safeName("CON.txt") === "CON_.txt", safeName("CON.txt"));
check("V67 reserved nul no ext", safeName("nul") === "nul_");
check("V67 trailing dots stripped", safeName("file.txt...") === "file.txt");
check("V67 illegal chars replaced", safeName('a<b>c:d"e|f?g*.txt') === "a_b_c_d_e_f_g_.txt", safeName('a<b>c:d"e|f?g*.txt'));
const bangla = "বাংলা ফাইল নাম ".repeat(30) + ".txt";
const trunc = safeName(bangla);
check("V67 long Bangla within 255 bytes, ext kept", Buffer.byteLength(trunc, "utf8") <= 255 && trunc.endsWith(".txt"), Buffer.byteLength(trunc, "utf8") + "B");
check("V67 long Bangla no broken surrogate", !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(trunc));

// ---- settings corrupt recovery + atomic ----
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "od67-settings-"));
  saveSettings(dir, { device_id: "keep-me", clipboard_sync: false });
  check("V67 settings saved", loadSettings(dir).device_id === "keep-me");
  fs.writeFileSync(path.join(dir, "ourdrop-settings.json"), "{corrupt!!");
  const recovered = loadSettings(dir);
  check("V67 corrupt settings recover backup", recovered.device_id === "keep-me", JSON.stringify(recovered));
  check("V67 no tmp left after save", !fs.readdirSync(dir).some((f) => f.includes(".tmp-")));
}

// ---- classroom: same-name groups, cancel, clipboard relay/privacy ----
const teacher = await startInstance(19200);
const student = await startInstance(19201);
const late = await startInstance(19202);
const tLocal = client("127.0.0.1", "tui", "TeacherUI", "pc");
const sLocal = client("127.0.0.1", "sui", "StudentUI", "pc");
const info = await tLocal.get(teacher.url, "/api/info");
check("V67 info version 67", info.json.version === 67, "" + info.json.version);

// copy before student joins: late joiner must not read it
await tLocal.post(teacher.url, "/api/clipboard", { text: "before join secret", origin: "pc" });
const code = teacher.getCode();
let r = await sLocal.post(student.url, "/api/connect", { code, ip: "127.0.0.1", port: 19200 });
check("V67 student joined", r.status === 200, "" + r.status);
await tLocal.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: true });
const stuBase = client("127.0.0.1", student.ownId, "Student1", "pc");
// same address the link came from, but no local token: a real
// student PC on the LAN, not the teacher UI.
const stu = { get: (b, p) => stuBase.req(b + p, { headers: { "x-od-local-token": "not-local" } }),
              post: (b, p, o) => stuBase.req(b + p, { method: "POST", headers: { "Content-Type": "application/json", "x-od-local-token": "not-local" }, body: JSON.stringify(o) }) };
const read1 = await stu.get(teacher.url, "/api/clipboard");
check("V67 late joiner cannot read pre-join copy", !read1.json.items.some((x) => x.text === "before join secret"), JSON.stringify(read1.json.items.map((x) => x.text)));
await tLocal.post(teacher.url, "/api/clipboard", { text: "after join copy", origin: "pc" });
await sleep(600);
const sClip = await sLocal.get(student.url, "/api/clipboard");
const relayed = sClip.json.items.find((x) => x.text === "after join copy");
check("V67 teacher copy relayed with stable id", !!relayed);
const tClip = await tLocal.get(teacher.url, "/api/clipboard");
const tItem = tClip.json.items.find((x) => x.text === "after join copy");
check("V67 relay id matches teacher id", relayed && tItem && relayed.id === tItem.id);
// delete relay
await tLocal.post(teacher.url, "/api/clipboard-delete", { id: tItem.id });
await sleep(600);
const sClip2 = await sLocal.get(student.url, "/api/clipboard");
check("V67 clipboard delete relayed to student", !sClip2.json.items.some((x) => x.text === "after join copy"));
// clear relay
await tLocal.post(teacher.url, "/api/clipboard", { text: "clear me copy", origin: "pc" });
await sleep(600);
await tLocal.post(teacher.url, "/api/clipboard-clear", {});
await sleep(600);
const sClip3 = await sLocal.get(student.url, "/api/clipboard");
check("V67 clipboard clear relayed to student", sClip3.json.items.length === 0, "" + sClip3.json.items.length);
// relay spoof into teacher (student claims classroom + relay)
const spoof = await stu.post(teacher.url, "/api/clipboard", { text: "spoof relay", relay: true, originName: "Sir PC", originId: teacher.ownId });
check("V67 relay spoof into teacher blocked", spoof.status === 403, "" + spoof.status);
// two-way: student direct post allowed, origin server-derived
await tLocal.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: false });
const twoWay = await stu.post(teacher.url, "/api/clipboard", { text: "student two way", origin: "pc", originName: "Fake Sir" });
check("V67 two-way student post accepted", twoWay.status === 200, "" + twoWay.status);
check("V67 two-way origin not spoofed", twoWay.json.item?.originName === "Student1", twoWay.json.item?.originName);
await tLocal.post(teacher.url, "/api/classroom", { enabled: true, receiveOnly: true });

// same-name two files in one batch = two groups; zero-size delivered
const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "od67-a-"));
const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "od67-b-"));
fs.writeFileSync(path.join(dirA, "same.txt"), Buffer.alloc(3000, 65));
fs.writeFileSync(path.join(dirB, "same.txt"), Buffer.alloc(5000, 66));
fs.writeFileSync(path.join(dirA, "zero.txt"), Buffer.alloc(0));
const target = { id: student.ownId, name: "Student", ip: "127.0.0.1", port: 19201 };
r = await tLocal.post(teacher.url, "/api/send-to-pc", {
  targets: [target, { id: "ip:127.0.0.1", name: "Dup", ip: "127.0.0.1", port: 19201 }],
  items: [
    { name: "same.txt", path: path.join(dirA, "same.txt") },
    { name: "same.txt", path: path.join(dirB, "same.txt") },
    { name: "zero.txt", path: path.join(dirA, "zero.txt") },
  ],
});
check("V67 send started deduped real+ip target", r.json.started === 3, JSON.stringify(r.json));
await sleep(1500);
const nb = await tLocal.get(teacher.url, "/api/nearby");
const groups = nb.json.deliveryGroups.filter((g) => g.name === "same.txt");
check("V67 same-name files are two groups", groups.length === 2, JSON.stringify(groups.map((g) => [g.key, g.size, g.delivered])));
check("V67 same-name group sizes separate", groups.some((g) => g.size === 3000) && groups.some((g) => g.size === 5000));
check("V67 same-name both delivered", groups.every((g) => g.delivered === 1 && g.total === 1));
const zero = nb.json.deliveryGroups.find((g) => g.name === "zero.txt");
check("V67 zero-size delivered", zero && zero.delivered === 1, JSON.stringify(zero));
const shared = student.shared();
check("V67 student got both same-name contents", shared.filter((n) => n.startsWith("same")).length === 2, shared.join(","));

// cancel queued/running: big file, cancel all, status cancelled not failed
const bigPath = path.join(dirA, "big.bin");
fs.writeFileSync(bigPath, Buffer.alloc(40 * 1024 * 1024, 67));
r = await tLocal.post(teacher.url, "/api/send-to-pc", { targets: [target], items: [{ name: "big.bin", path: bigPath }] });
check("V67 big send started", r.json.started === 1);
const cancelR = await tLocal.post(teacher.url, "/api/delivery-cancel", { all: true });
check("V67 delivery-cancel route ok", cancelR.status === 200 && cancelR.json.cancelled >= 1, JSON.stringify(cancelR.json));
await sleep(1200);
const nb2 = await tLocal.get(teacher.url, "/api/nearby");
const bigGroup = nb2.json.deliveryGroups.find((g) => g.name === "big.bin");
check("V67 cancelled group labelled cancelled", bigGroup && bigGroup.cancelled === 1 && bigGroup.failed === 0, JSON.stringify(bigGroup));

// rx-progress -1 clamp
const phone = client("127.0.0.9", "phone67", "Phone", "phone");
await phone.post(teacher.url, "/api/rx-progress", { items: [{ name: "x.bin", received: -1, total: -1, status: "downloading" }] });
const rxEvt = teacher.events.filter((e) => e.type === "rx-progress").pop();
check("V67 rx -1 clamped to 0", rxEvt && rxEvt.items[0].received === 0 && rxEvt.items[0].total === 0, JSON.stringify(rxEvt?.items));
const rxCancel = await tLocal.post(teacher.url, "/api/rx-cancel", { all: true });
check("V67 rx cancel all ok", rxCancel.status === 200);

// upload percent-name round trip (JSON name not decoded)
const up = await phone.upload(teacher.url, "100% done.txt", Buffer.from("hello"));
check("V67 percent filename saved as-is", up.name === "100% done.txt", up.name);
const dl = await phone.get(teacher.url, "/api/download/" + encodeURIComponent("100% done.txt"));
check("V67 percent filename downloads", dl.status === 200 && dl.body.toString() === "hello", "" + dl.status);

await teacher.close(); await student.close(); await late.close();
console.log("v67-fixes done");
process.exit(process.exitCode || 0);
