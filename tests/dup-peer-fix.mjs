// v64 dup-peer fix (Ali screenshot 2026-12-27): one phone showed
// twice in the Send-to picker ("Android device" + "OPPO CPH1937",
// same IP). DownloadManager downloads are headerless -> generic
// IP-only peer; native service sends x-od-id -> id peer; never merged.
import fs from "node:fs"; import http from "node:http";
import { startInstance, client, check } from "./helpers.mjs";

function rawReq(srcIp, port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const rq = http.request({ hostname: "127.0.0.1", port, path: p, method: "GET", localAddress: srcIp, headers }, (rs) => {
      const ch = []; rs.on("data", (c) => ch.push(c));
      rs.on("end", () => resolve({ status: rs.statusCode, body: Buffer.concat(ch) }));
    });
    rq.on("error", reject); rq.end();
  });
}

const pc = await startInstance(18871);
const local = client("127.0.0.1", "pcui", "PC", "pc");
const peersAt = async (ip) => (await local.get(pc.url, "/api/peers")).json.filter((p) => p.ip === ip);

// 1. Headerless first (DownloadManager), then the real phone with id.
await rawReq("127.0.0.2", pc.port, "/api/info");
let at = await peersAt("127.0.0.2");
check("DUP1 headerless creates generic peer", at.length === 1 && at[0].name === "Android device" && !at[0].id, JSON.stringify(at));
const oppo = client("127.0.0.2", "oppo1", "OPPO CPH1937");
await oppo.get(pc.url, "/api/info");
at = await peersAt("127.0.0.2");
check("DUP2 id peer merges generic away (one entry)", at.length === 1, JSON.stringify(at));
check("DUP3 surviving entry is the real phone", at[0]?.id === "oppo1" && at[0]?.name === "OPPO CPH1937", JSON.stringify(at));

// 2. Later headerless downloads must not resurrect the phantom.
await rawReq("127.0.0.2", pc.port, "/api/info");
await rawReq("127.0.0.2", pc.port, "/api/files");
at = await peersAt("127.0.0.2");
check("DUP4 headerless after merge stays one entry", at.length === 1 && at[0].id === "oppo1", JSON.stringify(at));

// 3. Id first, headerless after: still one.
const phone2 = client("127.0.0.3", "phone2", "Phone Two");
await phone2.get(pc.url, "/api/info");
await rawReq("127.0.0.3", pc.port, "/api/info");
at = await peersAt("127.0.0.3");
check("DUP5 id-first + headerless stays one entry", at.length === 1 && at[0].id === "phone2", JSON.stringify(at));

// 4. Two REAL phones behind one IP (both carry ids) stay separate,
//    and a headerless request does not merge or add a third.
const px = client("127.0.0.4", "phoneX", "Phone X");
const py = client("127.0.0.4", "phoneY", "Phone Y");
await px.get(pc.url, "/api/info");
await py.get(pc.url, "/api/info");
await rawReq("127.0.0.4", pc.port, "/api/info");
at = await peersAt("127.0.0.4");
check("DUP6 two id phones same IP stay two entries", at.length === 2 && at.some((p) => p.id === "phoneX") && at.some((p) => p.id === "phoneY"), JSON.stringify(at));

// 5. Settings defaults (v65, Ali 2026-12-27): no Start with Windows
//    option; always auto-start in tray/background like v63 (disable
//    via Task Manager Startup apps). Supersedes rebuilt-v64 default OFF.
const main = fs.readFileSync(new URL("../OurDrop-Software-Project-67/ourdrop-app/electron/main.mjs", import.meta.url), "utf8");
check("DUP7 v65 autostart always ON, pref migrated", /start_with_windows !== true\) \{\s*s0\.start_with_windows = true;/.test(main) && main.includes("applyAutostart(true);"));
check("DUP8 tray/background default stays ON", main.includes("s.minimize_to_tray !== false") && main.includes("minimizeToTray: s.minimize_to_tray !== false"));

// 6. Settings name fields (Ali 2026-12-27): Device Name read-only,
//    only Your Display Name editable.
const app = fs.readFileSync(new URL("../OurDrop-Software-Project-67/ourdrop-app/src/App.tsx", import.meta.url), "utf8");
const deviceCard = app.slice(app.indexOf("<h3>Device Name</h3>"), app.indexOf("<h3>Appearance</h3>"));
check("DUP9 Device Name read-only, no save", deviceCard.includes("readOnly") && !deviceCard.includes("NameField") && !deviceCard.includes("onSave"));
check("DUP10 Your Display Name still editable", app.includes("<h3>Your Display Name</h3>") && app.includes("<NameField current={displayName}"));

await pc.close();
console.log("dup-peer-fix done");
