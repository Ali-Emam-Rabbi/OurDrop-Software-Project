import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { startInstance, client, check, sha } from "./helpers.mjs";
// QA bug 1: 40 targets x 16 files = 640. Nearby detail is sliced
// to 500, so grouping from detail undercounts. Server
// deliveryGroups must total 640 with failed visible per group.
const N = 39, P = 18900;
const teacher = await startInstance(P); const students = [];
for (let i = 0; i < N; i++) students.push(await startInstance(P + 1 + i));
const c = client("127.0.0.1", "ui", "UI", "pc"); const code = teacher.getCode();
for (const st of students) { const sc = client("127.0.0.1", "sui", "SUI", "pc");
  await sc.post(st.url, "/api/connect", { code, ip: "127.0.0.1", port: P }); }
const near = await c.get(teacher.url, "/api/nearby");
const targets = near.json.linked.map(l => ({ id: l.id, name: l.name, ip: l.ip, port: l.port }));
targets.push({ id: "deadpc640", name: "Dead PC", ip: "127.0.0.1", port: 19995 });
check("QA-H 40 targets (39 live + 1 dead)", targets.length === 40, "" + targets.length);
const items = []; const bufs = [];
for (let i = 0; i < 16; i++) { const n = "lesson-" + i + ".bin"; const p = path.join(teacher.base, n);
  const b = crypto.randomBytes(60000); fs.writeFileSync(p, b); items.push({ name: n, path: p }); bufs.push(b); }
const r = await c.post(teacher.url, "/api/send-to-pc", { targets, items });
check("QA-H 40x16 started 640", r.status === 200 && r.json.started === 640, JSON.stringify(r.json));
async function waitDone(inst, cl, wantGroups, timeout = 180000) {
  const t0 = Date.now(); let nb = null;
  while (Date.now() - t0 < timeout) { nb = await cl.get(inst.url, "/api/nearby");
    const g = nb.json.deliveryGroups || [];
    if (g.length >= wantGroups && g.every(x => x.sending === 0)) return nb;
    await new Promise(r2 => setTimeout(r2, 400)); }
  return nb;
}
let nb = await waitDone(teacher, c, 16);
let g = nb.json.deliveryGroups;
check("QA-H detail slice is 500 (undercount source)", nb.json.deliveries.length === 500, "" + nb.json.deliveries.length);
check("QA-H 16 groups", g.length === 16, "" + g.length);
check("QA-H group totals sum 640", g.reduce((a, x) => a + x.total, 0) === 640, "" + g.reduce((a, x) => a + x.total, 0));
check("QA-H each group 39/40 delivered, 1 failed", g.every(x => x.total === 40 && x.delivered === 39 && x.failed === 1),
  JSON.stringify(g.map(x => [x.total, x.delivered, x.failed])));
let intact = 0; for (const st of students) items.forEach((it, i) => { if (sha(st.readShared(it.name)) === sha(bufs[i])) intact++; });
check("QA-H 624 delivered copies SHA intact", intact === 624, intact + "/624");
// Failed visible on expand for every group, incl. ones whose
// detail fell out of the 500 slice.
let failedVisible = 0, rowsOk = 0;
for (const grp of g) {
  const q = new URLSearchParams({ batchId: grp.batchId, name: grp.name, key: grp.key });
  const rows = await c.get(teacher.url, "/api/delivery-items?" + q);
  if (Array.isArray(rows.json) && rows.json.length === 40) rowsOk++;
  if (Array.isArray(rows.json) && rows.json.some(d => d.status === "failed" && d.path)) failedVisible++;
}
check("QA-H expand rows 40/40 for all 16 groups", rowsOk === 16, rowsOk + "/16");
check("QA-H failed student visible with Re-send path in all 16 groups", failedVisible === 16, failedVisible + "/16");
// UI data path: mergedDeliveryGroups uses server groups.
const app = fs.readFileSync("OurDrop-Software-Project-65/ourdrop-app/src/App.tsx", "utf8");
check("QA-H UI counts from server deliveryGroups", app.includes("mergedDeliveryGroups") && app.includes("nearby.deliveryGroups"));
check("QA-H UI no longer groups history from sliced detail",
  !app.includes("groupDeliveries(nearby.deliveries).slice") && !app.includes("nearby ? groupDeliveries(nearby.deliveries)"));
await teacher.close(); for (const st of students) await st.close();

// QA bug 2: eviction past 10000 records must not shrink totals.
const t2 = await startInstance(18960); const c2 = client("127.0.0.1", "ui", "UI", "pc");
const src = path.join(t2.base, "x.bin"); fs.writeFileSync(src, Buffer.alloc(100, 1));
const dead = Array.from({ length: 50 }, (_, i) => ({ id: "evdead" + i, name: "Dead" + i, ip: "127.0.0.1", port: 19500 + i }));
const many = Array.from({ length: 200 }, (_, i) => ({ name: "ev" + i + ".bin", path: src }));
const r1 = await c2.post(t2.url, "/api/send-to-pc", { targets: dead, items: many });
check("QA-E 50x200 started 10000", r1.status === 200 && r1.json.started === 10000, JSON.stringify(r1.json));
nb = await waitDone(t2, c2, 200, 300000);
g = nb.json.deliveryGroups;
check("QA-E before eviction: 200 groups total 10000 failed 10000",
  g.length === 200 && g.reduce((a, x) => a + x.total, 0) === 10000 && g.reduce((a, x) => a + x.failed, 0) === 10000,
  g.length + " groups total=" + g.reduce((a, x) => a + x.total, 0));
// One more send triggers eviction of finished detail down to 5000.
const r2 = await c2.post(t2.url, "/api/send-to-pc", { targets: dead.slice(0, 1), items: [{ name: "after.bin", path: src }] });
check("QA-E trigger send started 1", r2.json.started === 1, JSON.stringify(r2.json));
nb = await waitDone(t2, c2, 201, 120000);
g = nb.json.deliveryGroups;
const evGroups = g.filter(x => x.batchId === r1.json.batchId);
check("QA-E after eviction: original 200 groups still present", evGroups.length === 200, "" + evGroups.length);
check("QA-E after eviction: total still 10000 (not ~4975)",
  evGroups.reduce((a, x) => a + x.total, 0) === 10000, "" + evGroups.reduce((a, x) => a + x.total, 0));
check("QA-E after eviction: failed still 10000, each group 50/50 failed",
  evGroups.reduce((a, x) => a + x.failed, 0) === 10000 && evGroups.every(x => x.total === 50 && x.failed === 50));
check("QA-E archived count recorded", evGroups.reduce((a, x) => a + (x.archived || 0), 0) >= 5000,
  "" + evGroups.reduce((a, x) => a + (x.archived || 0), 0));
// Failed history survives eviction: oldest group expand shows
// all 50 failed with paths (Re-send possible).
const oldest = evGroups[evGroups.length - 1];
const q = new URLSearchParams({ batchId: oldest.batchId, name: oldest.name, key: oldest.key });
const rows = await c2.get(t2.url, "/api/delivery-items?" + q);
check("QA-E oldest group expand: 50 failed rows preserved",
  Array.isArray(rows.json) && rows.json.length === 50 && rows.json.every(d => d.status === "failed" && d.path),
  Array.isArray(rows.json) ? rows.json.length + " rows" : "not array");
await t2.close();
process.exit(process.exitCode || 0);
