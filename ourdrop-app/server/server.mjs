// OurDrop Node server — HTTP API + chunked resumable uploads + WebSocket
// events + optional pairing approval + mDNS advertisement.
// Plain Node.js (bonjour-service is the only dependency, used for mDNS).
import http from "node:http";
import dgram from "node:dgram";
const requireDgram = () => dgram;
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { attachWebSocket } from "./ws.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, "..", "dist");
const PUBLIC = path.join(__dirname, "..", "public");
export const APP_NAME = "OurDrop";
export const DEFAULT_PORT = 8765;

// ---------- settings ----------
export function settingsPath(baseDir) {
  return path.join(baseDir, "ourdrop-settings.json");
}
export function loadSettings(baseDir) {
  const file = settingsPath(baseDir);
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (j && typeof j === "object" && !Array.isArray(j)) return j;
    throw new Error("settings is not an object");
  } catch (e) {
    // v67: a corrupt settings file must not silently reset the
    // device identity and every preference. Keep the corrupt copy
    // for support and recover the last good backup when present.
    try {
      if (fs.existsSync(file)) {
        const bak = JSON.parse(fs.readFileSync(file + ".bak", "utf8"));
        if (bak && typeof bak === "object" && !Array.isArray(bak)) return bak;
      }
    } catch {}
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 0) {
        const keep = file + ".corrupt";
        if (!fs.existsSync(keep)) fs.copyFileSync(file, keep);
      }
    } catch {}
    return {};
  }
}
export function saveSettings(baseDir, s) {
  try {
    const file = settingsPath(baseDir);
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
    fs.renameSync(tmp, file); // v67: atomic, a crash never halves it
    try { fs.copyFileSync(file, file + ".bak"); } catch {}
  } catch {}
}

// v64: rank real LAN interfaces. A PC with Ethernet cable + Wi-Fi
// (plus VMware/Hyper-V/VPN virtual adapters) must advertise the
// cable address phones can actually reach — the old "first IPv4
// wins" picked Wi-Fi/virtual/APIPA addresses, so the QR/address
// were wrong and the phone showed "not connected" while transfers
// worked. Ethernet first, then Wi-Fi, virtual/APIPA excluded.
const VIRTUAL_IFACE = /vmware|virtualbox|hyper-v|vethernet|docker|wsl|tap|tun|vpn|loopback|bluetooth|tailscale|zerotier|hamachi/i;
export function rankInterfaces(nets) {
  const out = [];
  for (const name of Object.keys(nets || {})) {
    for (const net of nets[name] || []) {
      if (net.family !== "IPv4" || net.internal) continue;
      const ip = net.address;
      if (ip.startsWith("169.254.")) continue; // APIPA: no real network
      if (VIRTUAL_IFACE.test(name)) continue;
      let score = 50;
      // QA16: Wi-Fi patterns FIRST — "WLAN"/"Wireless LAN" contain
      // "lan" and used to score as Ethernet. Bare "LAN" only counts
      // as a whole word; "Local Area Connection" and macOS en0-style
      // names are Ethernet-ish.
      // QA2-10: Linux wlp*/wlo* are Wi-Fi; Windows "Local Area
      // Connection* N" is Wi-Fi Direct, not Ethernet.
      if (/wi-?fi|wlan|wireless|airport|^wl[opx]|local area connection\*/i.test(name)) score = 80; // QA3: wlx* = USB Wi-Fi
      else if (/ethernet|eth\d|enp|eno|ens|^enx|local area connection|^en\d|(^|[^a-z])lan([^a-z]|$)/i.test(name)) score = 100; // QA3: enx* = USB Ethernet
      if (/^192\.168\./.test(ip)) score += 5;
      else if (/^10\./.test(ip)) score += 4;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 3;
      out.push({ name, ip, score, netmask: net.netmask || null });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
export function lanIps() {
  return rankInterfaces(os.networkInterfaces()).map((i) => i.ip);
}
export function lanIp() {
  return lanIps()[0] || "127.0.0.1";
}
// QA20: device names travel percent-encoded in x-od-device (Bangla /
// emoji names are not legal raw header values). Decode where read;
// plain ASCII names from older clients pass through unchanged.
// QA2-10: truncate by code points — slice() can split a surrogate
// pair (emoji) and leave a lone half-character in the name.
export function truncateCodePoints(v, max) {
  const str = String(v);
  // QA3: truncate by grapheme cluster where possible — code-point
  // slicing still splits ZWJ emoji / flags / combining sequences.
  try {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const parts = [...seg.segment(str)].map((x) => x.segment);
    return parts.length > max ? parts.slice(0, max).join("") : str;
  } catch {
    const chars = [...str];
    return chars.length > max ? chars.slice(0, max).join("") : str;
  }
}
export function decodeDeviceName(v) {
  if (!v || typeof v !== "string") return null;
  let out = v;
  if (out.includes("%")) { try { out = decodeURIComponent(out); } catch {} }
  out = truncateCodePoints(out.trim(), 80);
  return out || null;
}


// ---- QA2-2: link-code proof (SPAKE2 PAKE, P-256) ----
// The typed 6-digit code is NEVER sent to a candidate PC, in clear
// or as a plain HMAC (a captured HMAC of a 6-digit code is offline
// brute-forceable in seconds). SPAKE2: connector sends
// X = x*G + w*M, candidate replies Y = y*G + w*N (w from the code),
// both derive K = x*y*G and exchange HMAC confirmations. A rogue
// candidate that does not know the code gets exactly ONE online
// guess per attempt: its confirmation check cannot be replayed
// against other guesses, and nothing captured can be brute-forced
// offline or replayed to the real PC (fresh x/y every attempt).
// M/N are hash-derived points (unknown discrete log vs G).
const EC = (() => {
  const p = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
  const b = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  const G = {
    x: 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
    y: 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n,
  };
  const mod = (a) => ((a % p) + p) % p;
  const inv = (a) => {
    let [r0, r1, s0, s1] = [mod(a), p, 1n, 0n];
    while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
    return mod(s0);
  };
  const pow = (a, e) => { let r = 1n; a = mod(a); while (e) { if (e & 1n) r = mod(r * a); a = mod(a * a); e >>= 1n; } return r; };
  // Jacobian coordinates (X, Y, Z) ~ affine (X/Z^2, Y/Z^3); Z=0 is
  // infinity. Avoids a modular inverse per point operation.
  const INF = { X: 0n, Y: 1n, Z: 0n };
  const toJac = (pt) => (pt ? { X: pt.x, Y: pt.y, Z: 1n } : INF);
  const toAffine = (P) => {
    if (!P || P.Z === 0n) return null;
    const zi = inv(P.Z), zi2 = mod(zi * zi);
    return { x: mod(P.X * zi2), y: mod(P.Y * zi2 * zi) };
  };
  function dbl(P) {
    if (!P || P.Z === 0n || P.Y === 0n) return INF;
    const YY = mod(P.Y * P.Y), S = mod(4n * P.X * YY), ZZ = mod(P.Z * P.Z);
    const M = mod(3n * (P.X - ZZ) * (P.X + ZZ)); // a = -3
    const X = mod(M * M - 2n * S);
    return { X, Y: mod(M * (S - X) - 8n * YY * YY), Z: mod(2n * P.Y * P.Z) };
  }
  function add(P, Q) {
    if (!P || P.Z === 0n) return Q || INF;
    if (!Q || Q.Z === 0n) return P;
    const Z1Z1 = mod(P.Z * P.Z), Z2Z2 = mod(Q.Z * Q.Z);
    const U1 = mod(P.X * Z2Z2), U2 = mod(Q.X * Z1Z1);
    const S1 = mod(P.Y * Q.Z * Z2Z2), S2 = mod(Q.Y * P.Z * Z1Z1);
    if (U1 === U2) return S1 === S2 ? dbl(P) : INF;
    const H = mod(U2 - U1), r = mod(2n * (S2 - S1));
    const I = mod(4n * H * H), J = mod(H * I), V = mod(U1 * I);
    const X = mod(r * r - J - 2n * V);
    return {
      X,
      Y: mod(r * (V - X) - 2n * S1 * J),
      Z: mod(mod((P.Z + Q.Z) * (P.Z + Q.Z) - Z1Z1 - Z2Z2) * H),
    };
  }
  function mul(k, pt) {
    let kk = ((k % n) + n) % n, R = INF, A = toJac(pt);
    while (kk) { if (kk & 1n) R = add(R, A); A = dbl(A); kk >>= 1n; }
    return toAffine(R);
  }
  const neg = (pt) => (pt ? { x: pt.x, y: mod(-pt.y) } : null);
  const addA = (a, b2) => toAffine(add(toJac(a), toJac(b2)));
  const onCurve = (pt) => !!pt && pt.x >= 0n && pt.x < p && pt.y >= 0n && pt.y < p &&
    mod(pt.y * pt.y) === mod(pt.x * pt.x * pt.x - 3n * pt.x + b);
  function hashPoint(label) {
    for (let c = 0; ; c++) {
      const h = crypto.createHash("sha256").update(`OurDrop-SPAKE2-${label}-${c}`).digest();
      const x = BigInt("0x" + h.toString("hex")) % p;
      const rhs = mod(x * x * x - 3n * x + b);
      const y = pow(rhs, (p + 1n) / 4n); // p % 4 == 3
      if (mod(y * y) === rhs) return { x, y: y % 2n === 0n ? y : p - y };
    }
  }
  return { p, n, G, M: hashPoint("M"), N: hashPoint("N"), mul, neg, addA, onCurve };
})();
const ecEncode = (pt) => "04" + pt.x.toString(16).padStart(64, "0") + pt.y.toString(16).padStart(64, "0");
function ecDecode(hex) {
  if (typeof hex !== "string" || !/^04[0-9a-f]{128}$/i.test(hex)) return null;
  const pt = { x: BigInt("0x" + hex.slice(2, 66)), y: BigInt("0x" + hex.slice(66, 130)) };
  return EC.onCurve(pt) ? pt : null;
}
const codeScalar = (code) =>
  (BigInt("0x" + crypto.createHash("sha256").update("OurDrop link code v64\0" + String(code).trim()).digest("hex")) % (EC.n - 1n)) + 1n;
const randomScalar = () => (BigInt("0x" + crypto.randomBytes(32).toString("hex")) % (EC.n - 1n)) + 1n;
function pakeConfirmations(K, Xhex, Yhex, connectorId, serverId) {
  const transcript = `OurDrop-SPAKE2-v64|${Xhex}|${Yhex}|${connectorId}|${serverId}`;
  const key = crypto.createHash("sha256").update(transcript + "|" + K.x.toString(16).padStart(64, "0")).digest();
  const mac = (role) => crypto.createHmac("sha256", key).update(role + "|" + transcript).digest("hex");
  return { connector: mac("connector"), server: mac("server") };
}
const macEqual = (a, b2) => {
  if (typeof a !== "string" || typeof b2 !== "string" || a.length !== b2.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b2)); } catch { return false; }
};
/** Connector side: start one link attempt with the typed code.
 *  finish(Y, serverId) -> {confirm, verifyServerConfirm(c)} | null */
export function pakeStart(code, connectorId) {
  const w = codeScalar(code), x = randomScalar();
  const X = EC.addA(EC.mul(x, EC.G), EC.mul(w, EC.M));
  const Xhex = ecEncode(X);
  return {
    X: Xhex,
    finish(Yhex, serverId) {
      const Y = ecDecode(Yhex);
      if (!Y) return null;
      const K = EC.mul(x, EC.addA(Y, EC.neg(EC.mul(w, EC.N))));
      if (!K) return null;
      const conf = pakeConfirmations(K, Xhex, Yhex.toLowerCase(), connectorId, serverId);
      return { confirm: conf.connector, verifyServerConfirm: (c) => macEqual(c, conf.server) };
    },
  };
}
/** Candidate side: answer a link attempt with our own code.
 *  Returns {Y, expectedConfirm, serverConfirm} | null (bad X). */
function pakeRespond(code, Xhex, connectorId, serverId) {
  const X = ecDecode(Xhex);
  if (!X) return null;
  const w = codeScalar(code), y = randomScalar();
  const Y = EC.addA(EC.mul(y, EC.G), EC.mul(w, EC.N));
  const Yhex = ecEncode(Y);
  const K = EC.mul(y, EC.addA(X, EC.neg(EC.mul(w, EC.M))));
  if (!K) return null;
  const conf = pakeConfirmations(K, Xhex.toLowerCase(), Yhex, connectorId, serverId);
  return { Y: Yhex, expectedConfirm: conf.connector, serverConfirm: conf.server };
}

// v67: filename safety. Percent-decoding only when the caller got
// the name from a URL path (JSON/query names are already decoded,
// decoding them again mangles a real "100%20done.txt"). A literal
// "%" must never throw. Windows reserved names, illegal characters
// and trailing dots/spaces are neutralised, and long names (Bangla
// included) are truncated by grapheme within the 255-byte limit,
// keeping the extension.
export function safeName(raw, opts = {}) {
  let n = String(raw || "file");
  if (opts.decode) { try { n = decodeURIComponent(n); } catch {} }
  n = n.replace(/\\/g, "/").split("/").pop().trim();
  n = n.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").replace(/^\.+/, "").trim();
  if (!n || n === "." || n === "..") n = "file";
  const dot = n.lastIndexOf(".");
  const stem = dot > 0 ? n.slice(0, dot) : n;
  const ext = dot > 0 ? n.slice(dot) : "";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) n = stem + "_" + ext;
  const byteLen = (v) => Buffer.byteLength(v, "utf8");
  if (byteLen(n) > 255) {
    const keepExt = byteLen(ext) <= 32 ? ext : "";
    let base = keepExt ? n.slice(0, n.length - ext.length) : n;
    const seg = (() => { try { return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(base)].map((x) => x.segment); } catch { return [...base]; } })();
    base = "";
    for (const g of seg) {
      if (byteLen(base + g + keepExt) > 255) break;
      base += g;
    }
    n = (base.replace(/[. ]+$/, "") || "file") + keepExt;
  }
  return n;
}
function dedupe(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 10000; i++) {
    const suffix = ` (${i})`;
    let b = base;
    while (Buffer.byteLength(b + suffix + ext, "utf8") > 255 && b.length) b = [...b].slice(0, -1).join("");
    p = path.join(dir, b + suffix + ext);
    if (!fs.existsSync(p)) return p;
  }
  return p;
}
// v67: finalizes run one at a time. Ten students sending the same
// name at once used to race the identical check, dedupe and rename,
// and one file could overwrite another.
let finalizeChain = Promise.resolve();
function withFinalizeLock(fn) {
  const run = finalizeChain.then(fn, fn);
  finalizeChain = run.catch(() => {});
  return run;
}
function sha256File(fp) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(fp);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
    s.on("error", reject);
  });
}
/** Move a file, transparently copying across volumes (a plain rename
 *  throws EXDEV when source and destination live on different drives
 *  — e.g. app data on C: and the storage folder on D:). */
async function moveFile(src, dest) {
  try {
    await fs.promises.rename(src, dest);
  } catch (e) {
    if (!e || e.code !== "EXDEV") throw e;
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(src);
      const ws = fs.createWriteStream(dest);
      rs.on("error", reject);
      ws.on("error", reject);
      ws.on("finish", resolve);
      rs.pipe(ws);
    });
    await fs.promises.unlink(src).catch(() => {});
  }
}
function moveFileSync(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (!e || e.code !== "EXDEV") throw e;
    fs.copyFileSync(src, dest);
    fs.unlinkSync(src);
  }
}
/** The user-facing message when a save into the storage folder
 *  fails. Permission errors on Windows usually mean Controlled
 *  Folder Access is blocking this (unsigned) app from a protected
 *  folder such as Pictures or Documents — say exactly what the user
 *  can do about it; the app itself cannot and must not bypass it. */
export const CFA_MESSAGE =
  "Windows blocked OurDrop from saving into this folder (Controlled Folder Access). " +
  "Allow OurDrop in Windows Security → Virus & threat protection → Ransomware protection → " +
  "“Allow an app through Controlled folder access”, or choose a different storage folder in Settings.";
export function saveError(res, sendJson, e) {
  const code = (e && e.code) || "";
  if (code === "EACCES" || code === "EPERM") {
    return sendJson(res, { error: CFA_MESSAGE, code }, 500);
  }
  return sendJson(res, { error: "Could not save the file (" + (code || "unknown error") + ").", code }, 500);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".apk": "application/vnd.android.package-archive",
  ".zip": "application/zip",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".txt": "text/plain; charset=utf-8",
};

export function startServer({
  baseDir,
  dataDir = null,
  port = DEFAULT_PORT,
  onEvent = () => {},
  advertise = true,
  peerOpts = {},
  includeLocalPeers = false,
  rxStaleMs = 10000,
  rxTerminalMs = 600000,
  rxDropMs = 1800000,
  sessionTtlMs = 24 * 3600 * 1000,
  tombstoneMs = 60000,
  localToken = null,
}) {
  // SEC: per-boot secret for PC-local control. Loopback alone is
  // not trust — any website Ali visits can POST to 127.0.0.1.
  // Only the Electron UI (via preload) and main process get this.
  const localTokenValue = localToken || crypto.randomBytes(32).toString("hex");
  const tokenOk = (t) => {
    if (typeof t !== "string" || t.length !== localTokenValue.length) return false;
    try { return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(localTokenValue)); } catch { return false; }
  };
  // SEC flood: generic per-IP rate buckets (pruned in sweep).
  const rateBuckets = new Map();
  const rateOk = (key, limit, windowMs = 60000) => {
    const now = Date.now();
    let rec = rateBuckets.get(key);
    if (!rec || now - rec.windowStart >= windowMs) { rec = { count: 0, windowStart: now }; rateBuckets.set(key, rec); }
    return ++rec.count <= limit;
  };
  const UNRESPONSIVE_MS = peerOpts.unresponsiveMs ?? 6000;
  const GONE_MS = peerOpts.goneMs ?? 20000;
  // v48: a fresh identity for this server process. The phone compares
  // it across polls; a change means the PC app restarted, so any
  // download state tied to the old process (offers are in-memory) is
  // hopeless and gets purged instead of freezing on screen.
  const bootId = crypto.randomBytes(6).toString("hex");

  // ---- diagnostics log (for support, not shown in the UI) ----
  const logPath = path.join(baseDir, "ourdrop.log");
  const dlog = (line) => {
    try {
      fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`);
      if (fs.statSync(logPath).size > 1000000) {
        fs.renameSync(logPath, logPath + ".old");
      }
    } catch {}
  };

  // ---- stable peer sessions ----
  // A device is ONE session, keyed by its persistent device id when it
  // sends one (falling back to IP). HTTP requests, WS hellos and WS
  // ping/pong activity all refresh lastSeen. A silent device first
  // becomes "unresponsive" (no notification), and only after the full
  // grace period is it declared gone — brief network stalls and phone
  // power-saving no longer cause disconnect/reconnect flapping.
  const peerByKey = new Map();
  const peerByIp = new Map(); // ip -> Set<key> (several devices may share one IP)
  const peerById = new Map();
  const GENERIC_NAMES = new Set(["Android device", "Unknown device", "Android phone", "PC", ""]);
  const isLocalIp = (ip) => ip === "127.0.0.1" || ip === "::1";
  const peersAtIp = (ip) => [...(peerByIp.get(ip) || [])].map((k) => peerByKey.get(k)).filter(Boolean);
  const peerIpAdd = (ip, key) => { let set = peerByIp.get(ip); if (!set) { set = new Set(); peerByIp.set(ip, set); } set.add(key); };
  const peerIpRemove = (ip, key) => { const set = peerByIp.get(ip); if (set) { set.delete(key); if (!set.size) peerByIp.delete(ip); } };
  const validId = (id) => (typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) ? id : null); // QA3: ids are UUID/alnum; a joined duplicate header is not an id
  // QA2: an id is bound to the IP that first registered it. The same
  // id arriving from a different IP while the real peer is fresh is
  // impersonation; an IP change is allowed only once the old peer
  // has been silent >60s (DHCP move / network switch).
  // QA2-7: the binding is a tombstone kept separately from the peer
  // record — the 20s peer-gone sweep used to delete it, so an
  // impersonator could take over the id ~20s after the real device
  // went quiet. The tombstone lasts tombstoneMs (60s) after last
  // contact, and longer while an offer/upload still references the
  // id (those are exactly what an impersonator would hijack).
  const idBinding = new Map(); // id -> {ip, lastSeen}
  const idReferenced = (id) =>
    (typeof outbox !== "undefined" && [...outbox.values()].some((o) => o.targets && o.targets.includes(id))) ||
    (typeof uploads !== "undefined" && [...uploads.values()].some((up) => up.origin === id)) ||
    (typeof linked !== "undefined" && linked.has(id)) ||
    (typeof pendingLinksIn !== "undefined" && pendingLinksIn.has(id));
  function isImpersonator(ip, id) {
    if (!id) return false;
    // QA3: claiming THIS PC's own id from the LAN is impersonation
    // (ownId is public via /api/info + discovery). The real owner
    // only ever presents it from loopback (Electron watcher / UI).
    if (typeof ownId !== "undefined" && id === ownId && !isLocalIp(ip)) return true;
    const now = Date.now();
    const key = peerById.get(id);
    const entry = key ? peerByKey.get(key) : null;
    if (entry && entry.ip !== ip && now - entry.lastSeen <= tombstoneMs) return true;
    const lk = typeof linked !== "undefined" ? linked.get(id) : null;
    if (lk && lk.ip !== ip && now - lk.lastSeen <= tombstoneMs && !lk.stale) return true;
    const bind = idBinding.get(id);
    if (bind && bind.ip !== ip && (now - bind.lastSeen <= tombstoneMs || idReferenced(id))) return true;
    return false;
  }

  function notePeer(ip, opts = {}) {
    if (!ip) return null;
    if (isLocalIp(ip) && !includeLocalPeers) return null;
    const id = validId(opts.id);
    const name = decodeDeviceName(opts.name);
    const kind = opts.kind === "pc" || opts.kind === "phone" ? opts.kind : null;
    const now = Date.now();
    let entry = null;
    if (id && isImpersonator(ip, id)) return null; // QA2/QA2-7
    if (id && peerById.has(id)) {
      entry = peerByKey.get(peerById.get(id));
    }
    // QA1: key peers BY ID when an id is present — a second device
    // behind the same IP (hotspot/NAT/shared PC) is its own peer,
    // never merged into the first device at that address. Only a
    // headerless request (DownloadManager) refreshes an IP peer.
    // v64 dup-fix: a headerless request belongs to the id-keyed
    // device at that IP when one exists — refreshing the generic
    // IP entry instead kept a phantom second "Android device"
    // alive next to the real phone in the send picker.
    if (!entry && !id) entry = peersAtIp(ip).find((e) => e.ids.size) || peersAtIp(ip)[0] || null;
    if (!entry) {
      // SEC flood: cap peer table + new-peer creation rate per IP
      // (fresh invented ids must not grow memory / toast-spam).
      if (peerByKey.size >= 200) return null;
      if (!isLocalIp(ip) && !rateOk("peer:" + ip, 60)) return null;
      const key = id || ip;
      entry = {
        key,
        ids: new Set(id ? [id] : []),
        name: name || "Android device",
        kind: kind || "phone",
        ip,
        firstSeen: now,
        lastSeen: now,
        state: "active",
        goneAt: 0,
      };
      peerByKey.set(key, entry);
      dlog(`peer-joined key=${key} name=${entry.name} ip=${ip} via=${opts.via || "http"}`);
      emit({ type: "peer-joined", key, id, ip, name: entry.name });
    }
    if (id) {
      entry.ids.add(id);
      peerById.set(id, entry.key);
      idBinding.set(id, { ip, lastSeen: now }); // QA2-7 tombstone
      // v64 dup-fix: the phone's DownloadManager downloads are
      // headerless, so before/without the native service's id
      // headers the server created a generic IP-only peer
      // ("Android device") for the SAME phone, and the two never
      // merged — the picker showed one phone twice. An id-less
      // entry cannot be addressed as its own device, so once the
      // real id-keyed peer is here, fold the generic entry away.
      // Two real devices at one IP both carry ids: untouched.
      let merged = false;
      for (const other of peersAtIp(ip)) {
        if (other !== entry && !other.ids.size) {
          peerByKey.delete(other.key);
          peerIpRemove(other.ip, other.key);
          dlog(`peer-merged key=${other.key} into=${entry.key} ip=${ip}`);
          merged = true;
        }
      }
      // Silent refresh (no join/left toast): the UI re-reads the
      // peer list and the phantom entry disappears.
      if (merged) emit({ type: "peer-active", key: entry.key, ip, name: entry.name });
    }
    if (entry.ip !== ip) {
      peerIpRemove(entry.ip, entry.key);
      entry.ip = ip;
    }
    peerIpAdd(ip, entry.key);
    if (name && (GENERIC_NAMES.has(entry.name) || !GENERIC_NAMES.has(name))) {
      entry.name = name;
    }
    // QA12: kind is sticky — a device registered as a PC cannot
    // downgrade itself to "phone" with a later header.
    if (kind && entry.kind !== "pc") entry.kind = kind;
    entry.lastSeen = now;
    if (entry.state === "unresponsive") {
      entry.state = "active";
      dlog(`peer-active key=${entry.key} name=${entry.name} ip=${ip}`);
      emit({ type: "peer-active", key: entry.key, ip, name: entry.name });
    }
    return entry;
  }

  // A PC-initiated send is only allowed while a real receiver session
  // is active. The phone's own uploads are never gated (it IS the peer).
  const hasActiveReceiver = () =>
    [...peerByKey.values()].some(
      (e) => e.state === "active" && (includeLocalPeers || !isLocalIp(e.ip)) && isApproved(e.ip)
    ) || [...linked.values()].some((l) => !l.stale && Date.now() - l.lastSeen < 20000);
  // ---- phone receive-progress lifecycle (v48) ----
  // Reports carry a per-item status and are timestamped here. An item
  // whose reports stop (PC closed mid-download, Wi-Fi drop) flips to
  // "interrupted" after rxStaleMs instead of posing as a live download
  // forever; terminal reports (failed/cancelled) linger only for a
  // grace period; "done" clears at once and completes the delivery.
  const rxByIp = new Map(); // deviceKey(id||ip) -> {ip,id,name,items:Map}
  const rxSig = new Map();
  const rxCancels = new Map(); // deviceKey -> Set(name)
  const rxSnapshot = (key) => {
    const rec = rxByIp.get(key);
    if (!rec) return [];
    const now = Date.now();
    return [...rec.items.values()].map((e) => ({
      name: e.name,
      received: e.received,
      total: e.total,
      status:
        e.status === "downloading" || e.status === "paused"
          ? now - e.at > rxStaleMs
            ? "interrupted"
            : e.status
          : e.status,
    }));
  };
  const rxBroadcast = (key) => {
    const rec = rxByIp.get(key);
    const items = rxSnapshot(key);
    rxSig.set(key, JSON.stringify(items));
    emit({ type: "rx-progress", ip: rec?.ip || key, id: rec?.id || null, name: rec?.name || null, items });
  };

  const uploads = new Map(); // id -> { name, size, partPath, ip, origin, updatedAt }
  const hashCache = new Map(); // SEC flood: name|size|mtime -> sha256

  // ---- incoming batch tracking (phone -> PC) ----
  // Powers the PC UI's single consolidated "Receiving X of Y files"
  // progress. A batch stays open while uploads are active and for a
  // few seconds after the last one finishes, so a multi-file send is
  // reported as ONE batch, never as per-file popups.
  let incomingBatch = null;
  let incomingTimer = null;
  let lastIncomingSent = 0;
  function incomingSnapshot() {
    if (!incomingBatch) return null;
    let activeBytes = 0;
    let currentName = "";
    for (const a of incomingBatch.active.values()) {
      activeBytes += a.received;
      currentName = a.name;
    }
    const devices = {};
    for (const a of incomingBatch.active.values()) {
      const d = a.device || { id: "unknown", name: "Device" };
      devices[d.id] = devices[d.id] || { id: d.id, name: d.name, kind: d.kind || "phone", active: 0, bytesReceived: 0, currentName: a.name };
      devices[d.id].active++; devices[d.id].bytesReceived += a.received; devices[d.id].currentName = a.name;
    }
    return {
      type: "incoming",
      devices: Object.values(devices),
      total: incomingBatch.total,
      completed: incomingBatch.completed,
      active: incomingBatch.active.size,
      currentName,
      bytesTotal: incomingBatch.bytesTotal,
      bytesReceived: incomingBatch.bytesDone + activeBytes,
    };
  }
  function sendIncoming(force = false) {
    const now = Date.now();
    if (!force && now - lastIncomingSent < 400) return;
    lastIncomingSent = now;
    const snap = incomingSnapshot();
    if (snap) emit(snap);
  }
  function maybeEndBatch() {
    if (!incomingBatch || incomingBatch.active.size > 0) return;
    if (incomingTimer) clearTimeout(incomingTimer);
    incomingTimer = setTimeout(() => {
      incomingTimer = null;
      if (incomingBatch && incomingBatch.active.size === 0) {
        if (incomingBatch.completed > 0) {
          emit({ type: "incoming-done", count: incomingBatch.completed, bytes: incomingBatch.bytesDone });
        }
        incomingBatch = null;
      }
    }, 4000);
  }
  function batchAdd(id, name, size, device = null) {
    if (!incomingBatch) {
      incomingBatch = { total: 0, completed: 0, bytesTotal: 0, bytesDone: 0, active: new Map() };
    }
    if (incomingTimer) {
      clearTimeout(incomingTimer);
      incomingTimer = null;
    }
    incomingBatch.total++;
    incomingBatch.bytesTotal += size;
    incomingBatch.active.set(id, { name, size, received: 0, device });
    sendIncoming(true);
  }
  function batchProgress(id, received) {
    const a = incomingBatch?.active.get(id);
    if (a) {
      a.received = Math.min(received, a.size || received); // QA2-9 cap
      sendIncoming();
    }
  }
  function batchComplete(id, size) {
    if (!incomingBatch) return;
    incomingBatch.active.delete(id);
    incomingBatch.completed++;
    incomingBatch.bytesDone += size;
    sendIncoming(true);
    maybeEndBatch();
  }
  function batchRemove(id) {
    if (!incomingBatch) return;
    const a = incomingBatch.active.get(id);
    if (a) {
      incomingBatch.active.delete(id);
      incomingBatch.total--;
      incomingBatch.bytesTotal -= a.size;
      sendIncoming(true);
    }
    maybeEndBatch();
  }

  let ws = null;
  let bonjour = null;
  let mdnsService = null;
  let lastLanIp = lanIp();

  // SEC: WS events are filtered per socket. Clipboard text,
  // delivery records (local paths) and approval prompts must
  // never reach unapproved / classroom-blocked / impersonator /
  // drive-by-website sockets. Local-trusted UI gets everything.
  const WS_BENIGN = new Set(["files-changed", "name-changed", "device-name", "classroom", "code-changed", "clipboard-all"]);
  const wsCanReceive = (socket, evt) => {
    if (socket._odLocalTrusted) return true;
    const ip = socket._odIp || "";
    if (evt.type === "peer-approved" && evt.ip === ip) return true;
    if (WS_BENIGN.has(evt.type)) return true;
    if (isLocalIp(ip)) return false; // loopback without token = website
    if (socket._odId && isImpersonator(ip, socket._odId)) return false;
    if (!isApproved(ip)) return false;
    if (evt.type === "delivery" || evt.type === "approval-needed") return false;
    // v66: receive-only blocks student SENDING clipboard, never
    // receiving the teacher item. A receive-only student socket
    // gets clipboard events only, not peer/received/rx/link events
    // about other devices.
    if (classroomOn() && classroomPcBlocked(socket._odId, socket._odKind, ip)) {
      return evt.type === "clipboard" || evt.type === "clipboard-settings" ||
        evt.type === "clipboard-delete" || evt.type === "clipboard-clear";
    }
    return true;
  };
  const emit = (evt) => {
    try {
      onEvent(evt);
    } catch {}
    if (ws) ws.broadcast(evt, wsCanReceive);
  };

  const getSharedDir = () => {
    const s = loadSettings(baseDir);
    return s.shared_dir || path.join(baseDir, "OurDrop Files");
  };
  // Stable identity of the CURRENT storage folder, sent to the phone
  // with every /api/files response (x-od-folder header). Changing the
  // storage location changes this id, which tells the phone: "the
  // files you are about to see were already in that folder — they are
  // NOT new sends" (it baselines them instead of auto-downloading).
  const folderId = () =>
    crypto.createHash("sha256").update(path.resolve(getSharedDir())).digest("hex").slice(0, 16);
  // Windows Controlled Folder Access protects these profile folders
  // for untrusted apps: receiving into one can be blocked until the
  // user allows OurDrop in Windows Security. Surfaced via /api/info
  // so Settings can warn before a transfer fails.
  const isProtectedFolder = (dir) => {
    try {
      const home = os.homedir().toLowerCase();
      const resolved = path.resolve(dir).toLowerCase();
      return ["pictures", "documents", "videos", "music", "desktop"].some((n) => {
        const base = path.join(home, n);
        return resolved === base || resolved.startsWith(base + path.sep);
      });
    } catch {
      return false;
    }
  };
  // The shared folder is created LAZILY, only when a file is actually
  // RECEIVED into it — never at startup and never for outgoing sends,
  // so sending PC -> phone leaves no folder and no copy behind.
  const ensureSharedDir = () => {
    const dir = getSharedDir();
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  // Internal app data (upload partials, deleted-file trash, origin
  // maps) lives in the application's own data directory — NEVER in
  // the user's storage folder, which holds ONLY files the user
  // actually received. Electron passes its userData path; standalone
  // runs use a folder beside the app.
  const appDataDir = () => {
    const d = dataDir || path.join(baseDir, ".ourdrop-data");
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const trashDir = () => {
    const d = path.join(appDataDir(), "trash");
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const uploadsDir = () => {
    const d = path.join(appDataDir(), "uploads");
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  // One-time migration: older versions kept .uploads/.trash inside
  // the storage folder. Move their contents into the app data
  // directory (per storage folder, once) and remove the emptied
  // legacy folders, so user folders hold only user files again.
  const migratedFolders = new Set();
  const migrateLegacy = () => {
    try {
      const shared = getSharedDir();
      const key = path.resolve(shared);
      if (migratedFolders.has(key)) return;
      migratedFolders.add(key);
      for (const [name, dest] of [
        [".uploads", uploadsDir()],
        [".trash", trashDir()],
      ]) {
        const legacy = path.join(shared, name);
        if (!fs.existsSync(legacy)) continue;
        for (const n of fs.readdirSync(legacy)) {
          try {
            moveFileSync(path.join(legacy, n), path.join(dest, n));
          } catch {}
        }
        try {
          fs.rmdirSync(legacy);
        } catch {}
      }
    } catch {}
  };
  migrateLegacy();
  // ----- resumable upload sessions, persisted across restarts (v48) --
  // The .part file is the ground truth for bytes received; this index
  // carries only the metadata (name/size/owner) needed to revive a
  // session after the server restarts, so an interrupted phone -> PC
  // upload resumes from its real offset instead of dying on a
  // forgotten session id. Sessions idle past sessionTtlMs are expired
  // by the sweep (partial file deleted) so stale state can never
  // squat on disk or shadow a future upload of the same name.
  const sessionsPath = () => path.join(uploadsDir(), "sessions.json");
  const saveSessions = () => {
    try {
      const obj = {};
      for (const [id, up] of uploads) {
        obj[id] = { name: up.name, size: up.size, ip: up.ip, origin: up.origin, updatedAt: up.updatedAt || 0 };
      }
      fs.writeFileSync(sessionsPath(), JSON.stringify(obj));
    } catch {}
  };
  const loadSessions = () => {
    try {
      const obj = JSON.parse(fs.readFileSync(sessionsPath(), "utf8"));
      for (const [id, s] of Object.entries(obj || {})) {
        if (!/^[0-9a-f]{16}$/.test(id)) continue;
        const partPath = path.join(uploadsDir(), id + ".part");
        if (!fs.existsSync(partPath)) continue;
        uploads.set(id, {
          name: s.name,
          size: s.size,
          partPath,
          ip: s.ip,
          origin: s.origin,
          updatedAt: s.updatedAt || 0,
        });
      }
    } catch {}
  };
  loadSessions();
  // ----- file origins -------------------------------------------------
  // Which device uploaded each file in the CURRENT storage folder.
  // One map per folder (keyed by the folder id), stored in the app
  // data directory — never inside the folder itself. A sender must
  // never auto-receive its own uploads back — the phone's
  // auto-receive compares the origin against its own device id and
  // skips matches.
  const originsPath = () => {
    const p = path.join(appDataDir(), "origins-" + folderId() + ".json");
    try {
      const legacy = path.join(getSharedDir(), ".ourdrop-origins.json");
      if (fs.existsSync(legacy)) {
        if (!fs.existsSync(p)) moveFileSync(legacy, p);
        else fs.unlinkSync(legacy);
      }
    } catch {}
    return p;
  };
  const loadOrigins = () => {
    try {
      return JSON.parse(fs.readFileSync(originsPath(), "utf8")) || {};
    } catch {
      return {};
    }
  };
  const saveOrigins = (map) => {
    try {
      fs.writeFileSync(originsPath(), JSON.stringify(map));
    } catch {}
  };
  const recordOrigin = (name, originId) => {
    if (!name || !originId) return;
    const map = loadOrigins();
    map[name] = originId;
    saveOrigins(map);
  };
  const forgetOrigin = (name) => {
    const map = loadOrigins();
    if (name in map) {
      delete map[name];
      saveOrigins(map);
    }
  };

  // ----- outbox: PC -> phone offers WITHOUT copying -------------------
  // Sending from this PC registers the ORIGINAL file path; the phone
  // downloads the file straight from its real location. Nothing is
  // copied into the shared folder for outgoing files — that folder
  // only ever holds files this PC has RECEIVED.
  const outbox = new Map(); // name -> { path, size, mtime, origin }

  // Identity ids a requester can claim for an offer: its own id, or
  // (headerless DownloadManager only, QA1/5) the target ids of peers
  // registered at its IP.
  const requesterTargetIds = (o, requester) => {
    if (!o.targets || !requester) return [];
    if (requester.id) return o.targets.includes(requester.id) ? [requester.id] : [];
    // Headerless (DownloadManager): peers registered at this IP.
    // QA2-6: resolve to ONE target — the first undelivered one in
    // target order — so one headerless download cannot mark every
    // same-IP target delivered; the next download marks the next.
    const atIp = new Set();
    for (const peer of peersAtIp(requester.ip)) for (const id of peer.ids) atIp.add(id);
    const ids = o.targets.filter((t) => atIp.has(t));
    if (!ids.length) return [];
    const delivered = o.deliveredTo || new Set();
    const undelivered = ids.filter((id) => !delivered.has(id));
    return undelivered.length ? [undelivered[0]] : [ids[0]];
  };
  const isOfferTarget = (o, requester) => {
    if (!requester || requester.impersonator) return false;
    if (!o.targets || !o.targets.length) return true;
    return requesterTargetIds(o, requester).length > 0 || o.targets.includes(requester.ip);
  };
  const offerVisibleTo = (o, requester) => {
    if (!requester) return true; // PC-local UI sees all its offers
    if (requester.impersonator) return false; // QA2
    // QA2-5: delivered check BEFORE the legacy (no-targets) return —
    // a delivered device must not see the offer resurrect if the
    // offer ever loses its target list.
    const delivered = o.deliveredTo || new Set();
    if (requester.id && delivered.has(requester.id)) return false;
    if (!o.targets || !o.targets.length) {
      // Legacy offer: everyone except a device already delivered to.
      if (!requester.id && delivered.has(requester.ip)) return false;
      return true;
    }
    if (!isOfferTarget(o, requester)) return false;
    // QA6: a target that already received its copy no longer sees
    // or re-downloads the offer in a send-to-all.
    const ids = requesterTargetIds(o, requester);
    if (ids.length && ids.every((id) => delivered.has(id))) return false;
    if (!ids.length && delivered.has(requester.ip)) return false;
    return true;
  };
  // Mark delivery for whoever actually downloaded (QA5: headerless
  // downloads resolve to the peer ids at that IP, not the raw IP,
  // so the offer clears instead of sticking/duplicating).
  const markOfferDelivered = (name, offer, requester) => {
    if (outbox.get(name) !== offer) return;
    const who = requester?.id || requester?.ip || "unknown";
    if (offer.targets && offer.targets.length) {
      offer.deliveredTo = offer.deliveredTo || new Set();
      for (const id of requesterTargetIds(offer, requester)) offer.deliveredTo.add(id);
      if (offer.targets.includes(requester?.ip)) offer.deliveredTo.add(requester.ip);
      const remaining = offer.targets.filter((t) => !offer.deliveredTo.has(t));
      emit({ type: "outbox-delivered", name, to: who, remaining: remaining.length });
      if (!remaining.length) outbox.delete(name);
    } else {
      outbox.delete(name);
      emit({ type: "outbox-delivered", name, to: who, remaining: 0 });
    }
    emit({ type: "files-changed" });
  };
  // QA7: byte-range coverage per target — a download completed via
  // several Range requests counts as delivered once the union of
  // ranges covers the whole file.
  const noteOfferRange = (name, offer, requester, start, end) => {
    if (end < start || offer.size <= 0) return;
    offer.coverage = offer.coverage || new Map();
    const ids = requesterTargetIds(offer, requester);
    const key = ids.length ? ids.slice().sort().join(",") : (requester?.id || requester?.ip || "unknown");
    const ranges = offer.coverage.get(key) || [];
    ranges.push([start, end]);
    ranges.sort((a, b) => a[0] - b[0]);
    let covered = 0, curS = -1, curE = -2;
    for (const [a, b] of ranges) {
      if (a > curE + 1) { if (curE >= curS) covered += curE - curS + 1; curS = a; curE = b; }
      else if (b > curE) curE = b;
    }
    if (curE >= curS) covered += curE - curS + 1;
    offer.coverage.set(key, ranges.slice(-64));
    if (covered >= offer.size) markOfferDelivered(name, offer, requester);
  };
  const listFiles = (requester = null) => {
    migrateLegacy(); // a storage-folder switch may reveal legacy internal dirs
    const origins = loadOrigins();
    const dir = getSharedDir();
    const shared = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
      .filter((n) => !n.startsWith("."))
      .map((n) => {
        const p = path.join(dir, n);
        try {
          const st = fs.statSync(p);
          if (!st.isFile()) return null;
          return { name: n, size: st.size, mtime: Math.floor(st.mtimeMs / 1000), origin: origins[n] || null, outbox: false };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const sharedNames = new Set(shared.map((f) => f.name));
    const offered = [...outbox.entries()]
      .filter(([n, o]) => !sharedNames.has(n) && offerVisibleTo(o, requester))
      .map(([n, o]) => ({ name: n, size: o.size, mtime: o.mtime, origin: o.origin, outbox: true, offeredAt: o.offeredAt || 0, targets: o.targets || null, deliveredTo: o.deliveredTo ? [...o.deliveredTo] : [] }));
    return [...shared, ...offered].sort((a, b) => b.mtime - a.mtime);
  };

  // ---------- pairing approval ----------
  const requireApproval = () => loadSettings(baseDir).require_approval === true;
  const approvedIps = () => loadSettings(baseDir).approved_ips || [];
  const isApproved = (ip) =>
    ip === "127.0.0.1" || ip === "::1" || !requireApproval() || approvedIps().includes(ip);
  // QA13: only devices that actually attempted a gated action are
  // pending approval — a drive-by peer that merely appeared is not.
  const pendingApprovals = new Map(); // ip -> {ip,name,at}
  const noteApprovalNeeded = (ip) => {
    if (ip && ip !== "127.0.0.1" && requireApproval() && !approvedIps().includes(ip)) {
      const existing = pendingApprovals.get(ip);
      if (!existing && pendingApprovals.size >= 100) return; // SEC flood cap
      const name = peersAtIp(ip)[0]?.name || existing?.name || "Unknown device";
      const now = Date.now();
      pendingApprovals.set(ip, { ip, name, at: now, lastEmit: existing?.lastEmit || 0 });
      // SEC flood: toast/emit at most once a minute per IP.
      if (now - (existing?.lastEmit || 0) > 60000) {
        pendingApprovals.get(ip).lastEmit = now;
        emit({ type: "approval-needed", ip, name });
      }
    }
  };
  const promotePendingLinks = () => {
    for (const [id, rec] of [...pendingLinksIn]) {
      if (isApproved(rec.ip)) {
        pendingLinksIn.delete(id);
        linked.set(id, { ...rec, joinedAt: rec.joinedAt || Date.now(), lastSeen: Date.now(), stale: false, misses: 0 });
        emit({ type: "linked", id, name: rec.name, ip: rec.ip });
      }
    }
  };

  // ---------- clipboard sync (v62) ----------
  // The server is the single store for clipboard text shared between
  // the paired PC and phone: the last 20 items, newest first,
  // persisted in the app data dir (never the shared folder, which
  // holds only files). Each item carries its origin ("pc" | "phone")
  // so both ends can apply their echo rules. The shared on/off switch
  // lives in the settings json (clipboard_sync, default ON), next to
  // the other settings; either paired device may flip it through
  // /api/clipboard-sync, following the /api/name precedent.
  const CLIP_MAX_ITEMS = 20;
  const CLIP_MAX_BYTES = 100 * 1024;
  const clipPath = () => path.join(appDataDir(), "clipboard.json");
  let clipItems = [];
  try {
    const j = JSON.parse(fs.readFileSync(clipPath(), "utf8"));
    if (Array.isArray(j)) {
      clipItems = j
        .filter((it) => it && typeof it.text === "string" && typeof it.id === "string")
        .slice(0, CLIP_MAX_ITEMS);
    }
  } catch {}
  const saveClipboard = () => {
    try {
      fs.writeFileSync(clipPath(), JSON.stringify(clipItems));
    } catch {}
  };
  const clipboardSyncOn = () => loadSettings(baseDir).clipboard_sync !== false;

  // ================= v64: multi-device =================
  // Own identity: stable id + editable name (default hostname, so
  // two PCs never look identical). Short connect code: 6 digits,
  // regenerated on every start, every 15 minutes, and on demand.
  // QA10: the code is NEVER broadcast (UDP/mDNS/nearby carry no
  // code — a broadcast code authenticates nothing). Connecting by
  // code tries the typed code against each nearby PC until one
  // accepts; wrong-code attempts are rate-limited per IP.
  const ownId = (() => {
    const st = loadSettings(baseDir);
    if (!st.device_id) { st.device_id = crypto.randomUUID(); saveSettings(baseDir, st); }
    return st.device_id;
  })();
  const ownName = () => loadSettings(baseDir).device_name || os.hostname();
  let connectCode = String(crypto.randomInt(100000, 1000000));
  let codeRotatedAt = Date.now();
  const rotateCode = () => { connectCode = String(crypto.randomInt(100000, 1000000)); codeRotatedAt = Date.now(); emit({ type: "code-changed" }); return connectCode; }; // QA2-1: code never broadcast (WS unauthenticated); UI only refreshes
  const clipboardAllOn = () => loadSettings(baseDir).clipboard_all !== false;
  const classroomOn = () => loadSettings(baseDir).classroom_mode === true;
  const receiveOnlyOn = () => classroomOn() && loadSettings(baseDir).classroom_receive_only === true;
  const nearby = new Map(); // id -> {id,name,ip,port,kind,classroom,receiveOnly,lastSeen} (no code, QA10)
  const linked = new Map(); // id -> {id,name,ip,port,classroom,receiveOnly,lastSeen,stale,misses}
  const pendingLinksIn = new Map(); // QA11: link asked, awaiting approval here
  const pendingLinksOut = new Map(); // QA11: we asked, awaiting approval there (code kept server-side only)
  const deliveries = new Map(); // deliveryId -> {...} (QA17 unique ids)
  // QA fix: summaries of evicted finished deliveries, keyed like
  // deliveryGroups(), so eviction never shrinks a group total or
  // loses its failed students (kept for expand / Re-send).
  const deliveryArchive = new Map();
  const linkFailures = new Map(); // ip -> {count,windowStart,lockedUntil} (QA10)
  const linkSessions = new Map(); // QA2-2 PAKE session -> {...} single-use, 30s
  const linkChallenges = new Map(); // ip -> {count,windowStart} challenge rate cap
  const ownHeaders = () => ({ "x-od-id": ownId, "x-od-device": encodeURIComponent(ownName()), "x-od-kind": "pc", "Content-Type": "application/json" });
  const validIp = (ip) => typeof ip === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split(".").every((o) => Number(o) <= 255);
  const validPort = (port) => { const n = Number(port); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : DEFAULT_PORT; };
  function noteNearby(d) {
    // QA19: discovery input is unvalidated network data — coerce
    // types/lengths and cap the map.
    if (!d || !validId(d.id) || d.id === ownId || !validIp(d.ip)) return;
    nearby.delete(d.id);
    nearby.set(d.id, {
      id: d.id,
      name: decodeDeviceName(typeof d.name === "string" ? d.name : "") || "PC",
      ip: d.ip, port: validPort(d.port), kind: "pc",
      classroom: d.classroom === true || d.classroom === "1",
      receiveOnly: d.receiveOnly === true || d.receiveOnly === "1",
      lastSeen: Date.now(),
    });
    while (nearby.size > 100) nearby.delete(nearby.keys().next().value);
    // SEC flood: one host may not evict the classroom from the
    // picker with invented ids — max 4 nearby entries per IP.
    const sameIp = [...nearby.entries()].filter(([, v]) => v.ip === d.ip);
    while (sameIp.length > 4) nearby.delete(sameIp.shift()[0]);
  }
  // QA12: kind comes from the server's own record (linked/pending
  // PC, or a peer registered as PC); the header is only a hint for
  // a device the server has never seen.
  function effectiveKind(id, headerKind) {
    if (id && (linked.has(id) || pendingLinksIn.has(id))) return "pc";
    if (id && peerById.has(id)) return peerByKey.get(peerById.get(id))?.kind || "phone";
    return headerKind === "pc" ? "pc" : "phone";
  }
  function classroomPcBlocked(id, headerKind, ip) {
    if (id === ownId) return false;
    // QA2-4: headerless request from a known student-PC address is
    // that PC dropping its id header, not a phone — block it. A
    // phone WITH its id header (teacher's own phone, different IP)
    // is unaffected; the student's own phone chain talks to the
    // student's PC, never to the teacher, so it is unaffected too.
    if (ip && !isLocalIp(ip)) {
      // QA3: ANY id from a known student-PC address is that PC —
      // a fresh invented "phone" id from the same address must not
      // bypass receive-only. (A phone sharing that exact address
      // via NAT is indistinguishable and is blocked too; the
      // student's own-phone chain talks to their own PC, and the
      // teacher's phone has its own address, so both still work.)
      for (const rec of [...linked.values(), ...pendingLinksIn.values(), ...pendingLinksOut.values()]) if (rec.ip === ip) return true;
      if (peersAtIp(ip).some((peer) => peer.kind === "pc")) return true;
      if (!id) return false;
    }
    if (effectiveKind(id, headerKind) !== "pc") return false;
    // Own local UI (unknown id on loopback) is not a student PC; a
    // linked PC claiming from loopback still is.
    if (isLocalIp(ip) && !(id && (linked.has(id) || pendingLinksIn.has(id)))) return false;
    return true;
  }
  function httpJson(method, ip, port, pathName, body, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      let done = false;
      const finish = (v) => { if (!done) { done = true; clearTimeout(deadline); resolve(v); } };
      const req = http.request({ hostname: ip, port, path: pathName, method, headers: { ...ownHeaders(), ...(data ? { "Content-Length": data.length } : {}) }, timeout: timeoutMs }, (rs) => {
        const ch = []; let chBytes = 0;
        rs.on("data", (c) => { chBytes += c.length; if (chBytes > 1048576) { req.destroy(); finish({ status: 0, json: null }); return; } ch.push(c); }); // SEC: peer response cap
        rs.on("end", () => { let j = null; try { j = JSON.parse(Buffer.concat(ch)); } catch {} finish({ status: rs.statusCode, json: j }); });
        // QA17: peer dying mid-response must not hang the send.
        rs.on("error", () => finish({ status: 0, json: null }));
        rs.on("aborted", () => finish({ status: 0, json: null }));
      });
      const deadline = setTimeout(() => { try { req.destroy(); } catch {} finish({ status: 0, json: null }); }, timeoutMs + 2000);
      req.on("timeout", () => { req.destroy(); finish({ status: 0, json: null }); });
      req.on("error", () => finish({ status: 0, json: null }));
      if (data) req.write(data);
      req.end();
    });
  }

  // v66 clipboard relay: a copy on this PC (or its paired phone)
  // must reach linked student PCs, not only this server store.
  // Server-to-server POST to each linked PC; the relay flag stops
  // onward relay loops, origin fields are carried so the student
  // Clipboard view shows who copied. Windows clipboard is never
  // touched here; the item only lands in the Clipboard view and
  // the Copy button takes it (existing rule).
  // QA v66: a PC in classroom mode is the teacher, never a
  // receive-only student, even if a linked student PC turned
  // classroom + receive-only on for itself. Without the own-mode
  // check that one student poisoned the teacher relay to all.
  const isReceiveOnlyStudent = () =>
    !classroomOn() && [...linked.values()].some((l) => l.classroom && l.receiveOnly);
  // v67: relay jobs retry with backoff instead of one fire-and-
  // forget shot (a student PC busy/offline for a few seconds used
  // to miss the copy forever). The item id is stable across the
  // relay, so a retry that lands twice dedupes on the student, and
  // delete/clear can name the same item there.
  const relayJobs = new Map(); // jobKey -> {targetId, body, tries, timer}
  function relayPost(targetId, body, jobKey) {
    if (relayJobs.has(jobKey)) return;
    const job = { targetId, body, tries: 0, timer: null };
    relayJobs.set(jobKey, job);
    const attempt = async () => {
      const t = linked.get(targetId);
      const syncBlocked = !clipboardSyncOn() && !body.allowSyncOff;
      if (!t || t.stale || !clipboardAllOn() || syncBlocked || isReceiveOnlyStudent()) {
        // Keep the job while the student is merely stale; drop it
        // when sync/all is off or the student is gone for good.
        if (!t || !clipboardAllOn() || syncBlocked || isReceiveOnlyStudent() || ++job.tries > 12) {
          relayJobs.delete(jobKey); return;
        }
        job.timer = setTimeout(attempt, 5000); job.timer.unref?.(); return;
      }
      const r = await httpJson("POST", t.ip, t.port, body.path, body.payload, 4000).catch(() => ({ status: 0 }));
      if (r.status === 200 || r.status === 404) { relayJobs.delete(jobKey); return; }
      if (++job.tries > 12) { relayJobs.delete(jobKey); return; }
      job.timer = setTimeout(attempt, Math.min(30000, 2000 * job.tries)); job.timer.unref?.();
    };
    attempt();
  }
  function relayClipboard(item, onlyId = null) {
    if (!item || !clipboardAllOn() || !clipboardSyncOn()) return;
    if (isReceiveOnlyStudent()) return; // student copy does not go out
    const targets = [...linked.values()]
      .filter((l) => l.id !== ownId && (!onlyId || l.id === onlyId))
      .slice(0, 50);
    for (const t of targets) {
      relayPost(t.id, { path: "/api/clipboard", payload: {
        text: item.text, relay: true, clipId: item.id,
        originId: item.originId || ownId,
        originName: item.originName || ownName(),
        originKind: item.originKind || "pc",
      } }, "clip|" + item.id + "|" + t.id);
    }
  }
  function relayClipboardDelete(id) {
    if (!clipboardAllOn() || isReceiveOnlyStudent()) return;
    for (const t of [...linked.values()].filter((l) => l.id !== ownId).slice(0, 50)) {
      relayPost(t.id, { path: "/api/clipboard-delete", allowSyncOff: true, payload: { id, relay: true } }, "clipdel|" + id + "|" + t.id);
    }
  }
  function relayClipboardClear() {
    if (!clipboardAllOn() || isReceiveOnlyStudent()) return;
    for (const t of [...linked.values()].filter((l) => l.id !== ownId).slice(0, 50)) {
      relayPost(t.id, { path: "/api/clipboard-clear", allowSyncOff: true, payload: { relay: true } }, "clipclear|" + Date.now() + "|" + t.id);
    }
  }
  // QA2-2: one link attempt against a candidate PC. The typed code
  // never leaves this PC — only a SPAKE2 proof of it does, fresh
  // per candidate, so a rogue nearby PC captures nothing reusable
  // or offline-brute-forceable. The candidate must also prove it
  // knows the code (serverConfirm) before we trust its answer.
  async function attemptLink(target, code) {
    const attempt = pakeStart(code, ownId);
    const ch = await httpJson("POST", target.ip, target.port, "/api/link-challenge",
      { id: ownId, name: ownName(), port: server.address()?.port || port, X: attempt.X, classroom: classroomOn(), receiveOnly: receiveOnlyOn() }, 4000);
    if (ch.status !== 200 || !ch.json?.session || !ch.json?.Y || !ch.json?.ownId) return { status: ch.status, json: ch.json };
    if (target.id && !String(target.id).startsWith("ip:") && ch.json.ownId !== target.id) return { status: 0, json: null };
    const fin = attempt.finish(ch.json.Y, ch.json.ownId);
    if (!fin) return { status: 0, json: null };
    const r = await httpJson("POST", target.ip, target.port, "/api/link-request",
      { session: ch.json.session, id: ownId, confirm: fin.confirm }, 4000);
    if ((r.status === 200 || r.json?.error === "approval_required") && !fin.verifyServerConfirm(r.json?.serverConfirm)) {
      return { status: 0, json: null }; // candidate did not prove the code
    }
    return r;
  }
  // Direct PC->PC send: chunked upload to the target's own server
  // (same protocol phones use), progress + delivery tracked per
  // target so classroom send-to-all shows who received.
  // QA17: max 4 parallel sends; the rest queue (classroom 20 still
  // all deliver, without 20 simultaneous sockets/read buffers).
  let sendActive = 0;
  const sendQueue = [];
  // v65: queue holds a full classroom batch with room to spare
  // (50 targets x 200 files = 10000 jobs is the largest single
  // request the caps allow). Jobs are small closures + records;
  // only 4 run at once, so memory/CPU stay bounded. Overflow is
  // rejected honestly below, never silently dropped.
  const MAX_SEND_QUEUE = 10000;
  function pumpSendQueue() {
    while (sendActive < 4 && sendQueue.length) {
      const job = sendQueue.shift();
      sendActive++;
      job().finally(() => { sendActive--; pumpSendQueue(); });
    }
  }
  // v67: one group per FILE in a batch. Two different files with
  // the same name in one send used to merge into one group, so the
  // percent mixed both files and Re-send resent the first path.
  const deliveryKey = (d) => d.batchId ? d.batchId + "|" + (d.fileId || d.name) : d.id;
  function sendFileToPc(target, filePath, name, batch = null) {
    if (sendQueue.length + sendActive >= MAX_SEND_QUEUE) return Promise.resolve({ ok: false, error: "queue_full" }); // v65 honest reject, caller counts it
    // v65: batchId+batchTotal group one file sent to many devices
    // into ONE history entry (2 files x 40 students = 2 entries).
    const rec = { id: crypto.randomUUID(), batchId: batch?.id || null, fileId: batch?.fileId || null, batchTotal: batch?.total || 1, targetId: target.id, targetName: target.name, name, path: filePath, size: 0, sent: 0, status: "sending", started: false, cancelled: false, at: Date.now(), error: "" };
    deliveries.set(rec.id, rec);
    // Evict oldest finished records past 5000, in one pass and only
    // once well past the cap, so a 10000-job batch stays O(n).
    if (deliveries.size > 6000) {
      for (const d of deliveries.values()) {
        if (deliveries.size <= 5000) break;
        if (d.status !== "sending") { archiveDelivery(d); deliveries.delete(d.id); }
      }
    }
    const push = () => emit({ type: "delivery", delivery: { ...rec } });
    push();
    return new Promise((resolve) => {
      sendQueue.push(async () => {
        if (rec.cancelled) { rec.status = "cancelled"; rec.at = Date.now(); push(); resolve(rec); return; }
        resolve(await runSendToPc(target, filePath, name, rec, push));
      });
      pumpSendQueue();
    });
  }
  // QA fix: fold one evicted finished record into the archive.
  // Failed records are kept whole (a group has at most 50 targets,
  // so this stays bounded); delivered ones only as counts.
  function archiveDelivery(d) {
    const key = deliveryKey(d);
    let g = deliveryArchive.get(key);
    if (!g) {
      g = { key, batchId: d.batchId || null, fileId: d.fileId || null, name: d.name, path: d.path, size: d.size, total: 0, delivered: 0, failed: 0, cancelled: 0, sending: 0, at: d.at, archived: 0, failedItems: [], sentBytes: 0, totalBytes: 0 };
      deliveryArchive.set(key, g);
    }
    g.total++; g.archived++;
    // v66: byte totals survive eviction too, so the send
    // percentage never drops when detail records are archived.
    g.totalBytes += d.size || 0;
    g.sentBytes += d.status === "delivered" ? (d.size || 0) : Math.min(d.sent || 0, d.size || d.sent || 0);
    if (d.status === "delivered") g.delivered++;
    else if (d.status === "failed") { g.failed++; if (g.failedItems.length < 50) g.failedItems.push({ ...d }); }
    else if (d.status === "cancelled") g.cancelled++;
    else g.sending++;
    if (d.size > g.size) g.size = d.size;
    if (d.at > g.at) g.at = d.at;
    if (!g.path && d.path) g.path = d.path;
    deliveryArchive.delete(key); deliveryArchive.set(key, g); // newest last
    while (deliveryArchive.size > 1000) deliveryArchive.delete(deliveryArchive.keys().next().value);
  }
  // v65: per-file/batch delivery summary over ALL records (live +
  // archived), so totals stay correct past the detail slice and
  // past eviction. Summaries only here; per-student rows for one
  // group come from /api/delivery-items on expand, so the nearby
  // poll stays light even with thousands of failures.
  function deliveryGroups() {
    const groups = new Map();
    for (const a of deliveryArchive.values()) {
      groups.set(a.key, { key: a.key, batchId: a.batchId, fileId: a.fileId || null, name: a.name, path: a.path, size: a.size, total: a.total, delivered: a.delivered, failed: a.failed, cancelled: a.cancelled || 0, sending: a.sending, at: a.at, archived: a.archived, sentBytes: a.sentBytes || 0, totalBytes: a.totalBytes || 0 });
    }
    for (const d of deliveries.values()) {
      const key = deliveryKey(d);
      let g = groups.get(key);
      if (!g) {
        g = { key, batchId: d.batchId || null, fileId: d.fileId || null, name: d.name, path: d.path, size: d.size, total: 0, delivered: 0, failed: 0, cancelled: 0, sending: 0, at: d.at, archived: 0, sentBytes: 0, totalBytes: 0 };
        groups.set(key, g);
      }
      g.total++;
      // v66: live byte totals for the main-PC send percentage.
      // Queued records have size 0 until their send starts; the
      // size x total floor below fills their share in once any
      // record in the group knows the file size.
      g.totalBytes += d.size || 0;
      g.sentBytes += d.status === "delivered" ? (d.size || 0) : Math.min(d.sent || 0, d.size || d.sent || 0);
      if (d.status === "delivered") g.delivered++;
      else if (d.status === "failed") g.failed++;
      else if (d.status === "cancelled") g.cancelled++;
      else g.sending++;
      if (d.size > g.size) g.size = d.size;
      if (d.at > g.at) g.at = d.at;
      if (!g.path && d.path) g.path = d.path;
    }
    for (const g of groups.values()) {
      g.totalBytes = Math.max(g.totalBytes, (g.size || 0) * g.total);
      if (g.totalBytes > 0) g.sentBytes = Math.min(g.sentBytes, g.totalBytes);
    }
    return [...groups.values()].sort((a, b) => b.at - a.at);
  }
  // Per-student rows for ONE group: live records plus archived
  // failed records, so every failed student stays visible with
  // Re-send even after detail eviction.
  function deliveryItems(batchId, name, key) {
    const match = (d) => key ? deliveryKey(d) === key
      : d.batchId === batchId && d.name === name;
    const byId = new Map();
    const archKey = key || (batchId ? batchId + "|" + name : null);
    const arch = archKey ? deliveryArchive.get(archKey) : null;
    if (arch) for (const d of arch.failedItems) byId.set(d.id, { ...d });
    for (const d of deliveries.values()) if (match(d)) byId.set(d.id, { ...d });
    return [...byId.values()].sort((a, b) => a.at - b.at).slice(0, 1000);
  }
  async function runSendToPc(target, filePath, name, rec, push) {
    rec.started = true;
    try {
      if (rec.cancelled) throw new Error("cancelled");
      // QA17: stat inside try — a missing file is a visible failed
      // delivery, not a silent throw leaving a stale record.
      const st = fs.statSync(filePath);
      if (!st.isFile()) throw new Error("not a file");
      rec.size = st.size; push(); // v66: UI percentage gets the total at once
      // QA17: verify the target is still the PC we mean (DHCP reuse
      // could put a different PC at this address).
      if (target.id && !String(target.id).startsWith("ip:")) {
        const info = await httpJson("GET", target.ip, target.port, "/api/info", null, 5000);
        if (info.status !== 200 || !info.json?.ownId) throw new Error("device not connected");
        if (info.json.ownId !== target.id) throw new Error("a different PC is at that address now");
        if (info.json.ownName) rec.targetName = info.json.ownName;
      }
      if (rec.cancelled) throw new Error("cancelled");
      const init = await httpJson("POST", target.ip, target.port, "/api/upload/init", { name, size: st.size });
      if (init.status !== 200 || !init.json?.id) throw new Error(init.json?.error || ("connect failed (" + init.status + ")"));
      const id = init.json.id;
      const fd = fs.openSync(filePath, "r");
      const CH = 4 * 1024 * 1024; const buf = Buffer.alloc(CH);
      let off = 0, lastPush = 0;
      const maxIter = Math.ceil(st.size / CH) + 100;
      try {
        for (let iter = 0; off < st.size; iter++) {
          if (rec.cancelled) throw new Error("cancelled");
          // QA17: never loop forever on no progress.
          if (iter > maxIter) throw new Error("upload made no progress");
          const n = fs.readSync(fd, buf, 0, Math.min(CH, st.size - off), off);
          if (n <= 0) throw new Error("file changed while sending");
          const chunk = buf.subarray(0, n);
          const r = await new Promise((resolve) => {
            let done = false;
            const finish = (v) => { if (!done) { done = true; clearTimeout(deadline); resolve(v); } };
            const req = http.request({ hostname: target.ip, port: target.port, path: `/api/upload/chunk?id=${id}&offset=${off}`, method: "POST", headers: { ...ownHeaders(), "Content-Length": chunk.length }, timeout: 30000 }, (rs) => {
              const ch = []; let chBytes = 0;
        rs.on("data", (c) => { chBytes += c.length; if (chBytes > 1048576) { req.destroy(); finish({ status: 0, json: null }); return; } ch.push(c); }); // SEC: peer response cap
              rs.on("end", () => { let j = null; try { j = JSON.parse(Buffer.concat(ch)); } catch {} finish({ status: rs.statusCode, json: j }); });
              rs.on("error", () => finish({ status: 0, json: null }));
              rs.on("aborted", () => finish({ status: 0, json: null }));
            });
            const deadline = setTimeout(() => { try { req.destroy(); } catch {} finish({ status: 0, json: null }); }, 35000);
            req.on("timeout", () => { req.destroy(); finish({ status: 0, json: null }); });
            req.on("error", () => finish({ status: 0, json: null }));
            rec._abort = () => { try { req.destroy(); } catch {} finish({ status: 0, json: null }); };
            req.write(chunk); req.end();
          });
          if (r.status !== 200) throw new Error(r.json?.error || ("chunk failed (" + r.status + ")"));
          // QA2-9: received must advance by at most the chunk just
          // sent and never past the file size — a jump means the
          // peer is lying/broken; fail, never mark delivered.
          const recv = Number(r.json?.received);
          if (!(recv > off)) throw new Error("upload made no progress");
          if (recv > off + n || recv > st.size) throw new Error("invalid upload progress");
          off = recv; rec.sent = Math.min(off, st.size);
          if (Date.now() - lastPush > 150) { lastPush = Date.now(); push(); } // v66: smoother main-PC percentage
        }
      } finally { fs.closeSync(fd); }
      // Finalize hashes/moves the file: scale its timeout with size.
      const finTimeout = Math.min(600000, 60000 + Math.ceil(st.size / 1048576) * 2000);
      if (rec.cancelled) throw new Error("cancelled");
      const fin = await httpJson("POST", target.ip, target.port, "/api/upload/finalize", { id }, finTimeout);
      if (rec.cancelled) throw new Error("cancelled");
      if (fin.status !== 200) throw new Error(fin.json?.error || "finalize failed");
      // QA2-9: delivered only when finalize confirms the full size.
      if (Number(fin.json?.size) !== st.size) throw new Error("finalize size mismatch");
      rec.sent = st.size; rec.status = "delivered"; rec.at = Date.now(); push();
      return rec;
    } catch (e) {
      if (rec.cancelled || String(e.message || e) === "cancelled") {
        rec.status = "cancelled"; rec.error = "Cancelled";
      } else {
        rec.status = "failed"; rec.error = String(e.message || e);
      }
      rec.at = Date.now(); push();
      return rec;
    } finally { delete rec._abort; }
  }
  // Lightweight discovery announce (UDP broadcast, 5s) + mDNS TXT.
  // No connect code in either (QA10).
  let udpSock = null;
  function announceMsg() {
    return Buffer.from(JSON.stringify({ app: "OurDrop", id: ownId, name: ownName(), port: server.address()?.port || port, version: 67, classroom: classroomOn(), receiveOnly: receiveOnlyOn() }));
  }
  function broadcastUdp(msg) {
    if (!udpSock) return;
    // QA19: announce only on ranked LAN interfaces (Ethernet/Wi-Fi),
    // never VPN/virtual/APIPA subnet broadcasts.
    for (const iface of rankInterfaces(os.networkInterfaces())) {
      if (!iface.netmask) continue;
      const ip = iface.ip.split(".").map(Number), mask = iface.netmask.split(".").map(Number);
      const bcast = ip.map((o, i) => (o & mask[i]) | (~mask[i] & 255)).join(".");
      try { udpSock.send(msg, 8766, bcast); } catch {}
    }
  }
  function announceNow() {
    if (!udpSock) return;
    try { broadcastUdp(announceMsg()); } catch {}
  }
  function mdnsTxt() {
    return { device: ownName(), app: "OurDrop", id: ownId, version: "67", classroom: classroomOn() ? "1" : "0", receiveOnly: receiveOnlyOn() ? "1" : "0" };
  }
  function republishMdns() {
    // QA10: rename/classroom change must reach discovery (name and
    // receive-only label live in the TXT record).
    if (!bonjour || !mdnsService) return;
    try {
      mdnsService.stop(() => {
        try {
          mdnsService = bonjour.publish({
            name: `OurDrop-${ownId.slice(0, 8)}`,
            type: "ourdrop",
            port: server.address().port,
            txt: mdnsTxt(),
          });
        } catch (e) { dlog(`mdns-republish-failed ${e.message || e}`); }
      });
    } catch {}
  }
  function startDiscovery() {
    if (!advertise) return;
    try {
      const dgram = requireDgram();
      udpSock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      udpSock.on("message", (m, rinfo) => {
        try {
          if (m.length > 4096) return;
          const d = JSON.parse(m.toString());
          if (d.app !== "OurDrop" || d.id === ownId) return;
          if (d.query) { if (rateOk("udpq:" + rinfo.address, 30, 10000)) { try { udpSock.send(announceMsg(), rinfo.port, rinfo.address); } catch {} } return; } // SEC flood
          noteNearby({ ...d, ip: rinfo.address });
        } catch {}
      });
      udpSock.on("error", (e) => dlog(`udp-discovery-error ${e.message || e}`));
      udpSock.bind(8766, () => { try { udpSock.setBroadcast(true); } catch {} announceNow(); });
    } catch (e) { dlog(`udp-discovery-failed ${e.message || e}`); }
    try {
      bonjour?.find({ type: "ourdrop" }, (svc) => {
        const txt = svc.txt || {};
        const ip = (svc.addresses || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
        if (txt.id && ip) noteNearby({ id: txt.id, name: txt.device, ip, port: svc.port, classroom: txt.classroom, receiveOnly: txt.receiveOnly });
      });
    } catch (e) { dlog(`mdns-find-failed ${e.message || e}`); }
  }

  const sendJson = (res, obj, code = 200) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { "Content-Type": "application/json", "Content-Length": body.length });
    res.end(body);
  };
  const sendFile = (res, filePath) => {
    try {
      const body = fs.readFileSync(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Content-Length": body.length,
      });
      res.end(body);
    } catch {
      sendJson(res, { error: "not found" }, 404);
    }
  };
  // SEC: bounded body read. Overflow bytes are drained and
  // discarded (memory stays bounded), then rejected as 413.
  const readBody = (req, maxBytes = 16384) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let over = Number(req.headers["content-length"]) > maxBytes;
      req.on("data", (c) => {
        total += c.length;
        if (total > maxBytes) over = true;
        if (!over) chunks.push(c);
      });
      req.on("end", () => {
        if (over) { const e = new Error("too_large"); e.code = "OD_TOO_LARGE"; reject(e); }
        else resolve(Buffer.concat(chunks));
      });
      req.on("error", reject);
      req.on("aborted", () => reject(new Error("aborted")));
    });

  const server = http.createServer(async (req, res) => {
    const ip = (req.socket.remoteAddress || "").replace("::ffff:", "");
    // SEC crash: malformed absolute-form request target threw
    // before the try below and killed the whole app process.
    let u;
    try { u = new URL(req.url, "http://x"); }
    catch { res.writeHead(400, { "Content-Type": "application/json" }); return res.end('{"error":"bad request"}'); }
    const p = u.pathname;
    const isLocalRaw = ip === "127.0.0.1" || ip === "::1";
    // SEC CSRF: local control needs loopback AND the per-boot
    // token only the Electron UI/main possess. A website in the
    // browser has loopback but never the token.
    const isLocal = isLocalRaw && tokenOk(req.headers["x-od-local-token"]);
    // Approval for THIS request: loopback-without-token counts as
    // a remote device (approval on => blocked; off => open LAN
    // behaviour exactly as before).
    const approvedReq = isLocal || !requireApproval() || approvedIps().includes(ip);
    const reqId = validId(req.headers["x-od-id"]);
    const reqName = decodeDeviceName(req.headers["x-od-device"]);
    const reqKind = req.headers["x-od-kind"] === "pc" ? "pc" : req.headers["x-od-kind"] === "phone" ? "phone" : null;
    const impersonator = isImpersonator(ip, reqId);
    const requester = { id: reqId, ip, impersonator };
    if (ip && p.startsWith("/api/") && !impersonator) {
      notePeer(ip, { id: reqId, name: reqName, kind: reqKind, via: "http" });
    }

    try {
      // QA2-3: an impersonator (known id from a different IP) gets
      // nothing sensitive: no upload sessions, clipboard read/post/
      // origin, downloads, deletes, name changes or link attempts.
      if (impersonator && (p.startsWith("/api/clipboard") || p.startsWith("/api/upload") ||
          p.startsWith("/api/download/") || p === "/api/rx-progress" || p === "/api/name" ||
          p === "/api/delete" || p === "/api/hash" || p === "/api/link-challenge" ||
          p === "/api/link-request" || (p === "/api/files" && req.method === "DELETE"))) {
        return sendJson(res, { error: "identity_conflict" }, 403);
      }
      if (p === "/api/info") {
        const s = loadSettings(baseDir);
        return sendJson(res, {
          app: APP_NAME,
          device: os.hostname(),
          // SEC info-leak: network topology + absolute folder path
          // (leaks Windows username) only for the local UI.
          ip: isLocal ? lanIp() : undefined,
          folder: isLocal ? getSharedDir() : undefined,
          port: server.address().port,
          approvalRequired: requireApproval(),
          youApproved: approvedReq,
          // The SHARED display name (one name for the paired PC +
          // phone, stored on the PC). `device` above stays the real
          // Windows hostname — the two are kept separate on purpose.
          displayName: s.display_name || "",
          nameTs: Number(s.display_name_ts) || 0,
          protectedFolder: isLocal ? isProtectedFolder(getSharedDir()) : undefined,
          bootId: isLocal ? bootId : undefined,
          // v62: clipboard sync switch (shared setting, default ON).
          clipboardSync: clipboardSyncOn(),
          // v65 multi-device (leftover build field cleaned)
          version: 67,
          ownId,
          ownName: ownName(),
          ips: isLocal ? lanIps() : undefined,
          clipboardAll: clipboardAllOn(),
          classroom: classroomOn(),
          receiveOnly: receiveOnlyOn(),
          code: isLocal ? connectCode : undefined,
        });
      }
      // Shared display-name sync: either paired device may set the
      // name; the server accepts only the LATEST update (timestamp
      // rule — on a tie the later arrival wins), persists it, and
      // broadcasts it so both UIs update immediately.
      if (p === "/api/name" && req.method === "POST") {
        // QA3: remote name changes need pairing approval, and the
        // timestamp is clamped — a far-future ts must not lock the
        // shared name against every later legitimate update.
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const nm = truncateCodePoints(String(j.name || "").trim(), 40);
        const ts = Math.min(Number(j.ts) || 0, Date.now() + 60000);
        const s = loadSettings(baseDir);
        const curTs = Math.min(Number(s.display_name_ts) || 0, Date.now() + 60000);
        if (nm && ts >= curTs) {
          s.display_name = nm;
          s.display_name_ts = ts;
          saveSettings(baseDir, s);
          emit({ type: "name-changed", name: nm, ts });
          return sendJson(res, { ok: true, name: nm, ts });
        }
        // Stale or empty update: reject and hand back the current
        // winner so the caller converges to it.
        return sendJson(res, { ok: false, name: s.display_name || "", ts: curTs });
      }
      // ----- clipboard sync (v62) -----
      // Same pairing-approval gate as uploads: an unapproved device
      // can neither read nor post clipboard text.
      if (p === "/api/clipboard" && req.method === "GET") {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        // v66: receive-only student PCs may READ the teacher
        // clipboard (receiving); posting stays blocked below.
        // v67 privacy: a linked student PC only ever sees items
        // copied after it joined, and nothing while sync or
        // clipboard-to-all is off. History from before it joined
        // (including copies from a sync-off period) is not readable
        // by a late joiner. The paired phone keeps the full list.
        let items = clipItems;
        const linkedReq = reqId ? linked.get(reqId) : null;
        if (linkedReq && effectiveKind(reqId, reqKind) === "pc" && !isLocal) {
          if (!clipboardSyncOn() || !clipboardAllOn()) items = [];
          else if (linkedReq.joinedAt) items = clipItems.filter((it) => (it.ts || 0) >= linkedReq.joinedAt);
        }
        return sendJson(res, {
          enabled: clipboardSyncOn(),
          allEnabled: clipboardAllOn(),
          latest: items[0] || null,
          items,
        });
      }
      if (p === "/api/clipboard" && req.method === "POST") {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        // Sync OFF rejects new items outright (403 clipboard_disabled)
        // — senders treat it as "do not retry until re-enabled".
        if (!clipboardSyncOn()) return sendJson(res, { error: "clipboard_disabled" }, 403);
        const j = JSON.parse((await readBody(req, 768 * 1024)).toString() || "{}");
        // v66 relay: a linked teacher PC forwarding its copy is
        // receiving, not student sending, so receive-only does
        // not block it. The bypass is ONLY for a linked sender
        // that is the classroom teacher (its linked record has
        // classroom true) AND only into a PC that is not itself
        // the receive-only teacher. QA v66: the classroom flag is
        // self-declared by the sender PC, so a student turning
        // classroom mode on for itself must not earn the bypass
        // into the teacher or trusted origin fields there.
        const linkedSender = reqId ? linked.get(reqId) : null;
        // v67: a relay is only trusted INTO a student PC (this PC
        // is not itself the classroom teacher). A student turning
        // classroom mode on for itself can no longer spoof relay
        // origin fields into the teacher. Two-way class: a linked
        // student PC may post its OWN copy directly (server-derived
        // origin below) and it relays on to the other students;
        // receive-only still blocks student sending entirely.
        const isRelay = j.relay === true && !classroomOn() && !receiveOnlyOn() && !!linkedSender;
        const twoWayStudent = classroomOn() && !receiveOnlyOn() && !!linkedSender && j.relay !== true;
        if (classroomOn() && classroomPcBlocked(reqId, reqKind, ip) && !isRelay && !twoWayStudent) return sendJson(res, { error: "classroom_clipboard_off" }, 403);
        if (!isLocal && !rateOk("clip:" + ip, 120)) return sendJson(res, { error: "too_many_requests" }, 429); // SEC flood
        const text = typeof j.text === "string" ? j.text : "";
        // QA3: origin is derived server-side, never trusted from
        // the body — a headerless/remote caller must not post as
        // this PC (originId/originName spoof). Local = this PC.
        const originKind = isRelay && (j.originKind === "phone" || j.originKind === "pc") ? j.originKind : effectiveKind(reqId, reqKind);
        const origin = isLocal || originKind === "pc" ? "pc" : "phone";
        if (!text.trim()) return sendJson(res, { error: "empty" }, 400);
        if (Buffer.byteLength(text, "utf8") > CLIP_MAX_BYTES) {
          return sendJson(res, { error: "too_large" }, 413);
        }
        // Same text from the same origin as the current latest item
        // is a duplicate (e.g. both ends noticing one copy): accept
        // it without storing or broadcasting a second copy.
        const originId = isRelay && validId(j.originId) ? j.originId : reqId || (isLocal ? ownId : null);
        const latest = clipItems[0];
        // QA14: same text within a short window is one copy event
        // no matter which device reports it (echo across phones).
        if (latest && latest.text === text && Date.now() - (latest.ts || 0) < 15000) {
          return sendJson(res, { ok: true, item: latest, deduped: true });
        }
        const relayName = isRelay && typeof j.originName === "string" ? truncateCodePoints(j.originName.trim(), 40) : "";
        // v67: stable id across relay + dedupe a retried relay.
        const clipId = isRelay && typeof j.clipId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(j.clipId) ? j.clipId : null;
        if (clipId) {
          const dup = clipItems.find((it) => it.id === clipId);
          if (dup) return sendJson(res, { ok: true, item: dup, deduped: true });
        }
        const item = { id: clipId || crypto.randomUUID(), text, origin, originId, originName: relayName || (isLocal ? ownName() : reqName || "Phone"), originKind, ts: Date.now() };
        clipItems = [item, ...clipItems].slice(0, CLIP_MAX_ITEMS);
        saveClipboard();
        emit({ type: "clipboard", item });
        if (!isRelay) relayClipboard(item); // v66: sir copies, students receive
        return sendJson(res, { ok: true, item });
      }
      // The clipboard-sync switch is a SHARED setting like the
      // display name: either paired device may flip it (the phone's
      // Settings needs it too), it persists in the settings json,
      // and the change is broadcast so both UIs — and the PC's
      // clipboard watcher — react at once.
      if (p === "/api/clipboard-sync" && req.method === "POST") {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        if (classroomOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_clipboard_off" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const s = loadSettings(baseDir);
        s.clipboard_sync = j.enabled !== false;
        saveSettings(baseDir, s);
        emit({ type: "clipboard-settings", enabled: s.clipboard_sync });
        return sendJson(res, { ok: true, enabled: s.clipboard_sync });
      }
      // ----- clipboard history management (v63) -----
      // Delete ONE history item by id, or clear the whole list.
      // Same pairing-approval gate as the other clipboard routes.
      // This touches ONLY the shared history list — neither device's
      // system clipboard is read or written here. "Latest" is always
      // clipItems[0], so deleting the latest promotes the next item
      // and the dedupe/echo rules follow from what remains: a
      // deleted text is no longer treated as present anywhere.
      if (p === "/api/clipboard-delete" && req.method === "POST") {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const linkedSender = reqId ? linked.get(reqId) : null;
        const isRelayDel = j.relay === true && !classroomOn() && !!linkedSender;
        if (classroomOn() && classroomPcBlocked(reqId, reqKind, ip) && !isRelayDel) return sendJson(res, { error: "classroom_clipboard_off" }, 403);
        const id = typeof j.id === "string" ? j.id : "";
        const idx = clipItems.findIndex((it) => it.id === id);
        if (idx < 0) return sendJson(res, { error: "not_found" }, 404);
        clipItems.splice(idx, 1);
        saveClipboard();
        emit({ type: "clipboard-delete", id });
        if (!isRelayDel) relayClipboardDelete(id); // v67: delete reaches students too
        return sendJson(res, { ok: true, id });
      }
      if (p === "/api/clipboard-clear" && req.method === "POST") {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const linkedSender = reqId ? linked.get(reqId) : null;
        const isRelayClear = j.relay === true && !classroomOn() && !!linkedSender;
        if (classroomOn() && classroomPcBlocked(reqId, reqKind, ip) && !isRelayClear) return sendJson(res, { error: "classroom_clipboard_off" }, 403);
        clipItems = [];
        saveClipboard();
        emit({ type: "clipboard-clear" });
        if (!isRelayClear) relayClipboardClear(); // v67
        return sendJson(res, { ok: true });
      }
      // ----- v64 multi-device routes -----
      if (p === "/api/nearby" && req.method === "GET") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const now = Date.now();
        return sendJson(res, {
          ownId, ownName: ownName(), code: connectCode,
          classroom: classroomOn(), receiveOnly: receiveOnlyOn(), clipboardAll: clipboardAllOn(),
          nearby: [...nearby.values()].filter((d) => now - d.lastSeen < 30000),
          linked: [...linked.values()].filter((l) => !l.stale && now - l.lastSeen < 20000),
          pending: [
            ...[...pendingLinksIn.values()].map((d) => ({ id: d.id, name: d.name, ip: d.ip, port: d.port, direction: "in" })),
            ...[...pendingLinksOut.values()].map((d) => ({ id: d.id, name: d.name, ip: d.ip, port: d.port, direction: "out" })),
          ],
          deliveries: [...deliveries.values()].sort((a, b) => b.at - a.at).slice(0, 500),
          deliveryGroups: deliveryGroups().slice(0, 1000),
        });
      }
      if (p === "/api/discover" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        announceNow();
        try { broadcastUdp(Buffer.from(JSON.stringify({ app: "OurDrop", query: true, id: ownId }))); } catch {}
        return sendJson(res, { ok: true });
      }
      if (p === "/api/code-refresh" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        return sendJson(res, { ok: true, code: rotateCode() });
      }
      if (p === "/api/device-name" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const nm = truncateCodePoints(String(j.name || "").trim(), 40);
        const st = loadSettings(baseDir);
        if (nm) st.device_name = nm; else delete st.device_name;
        saveSettings(baseDir, st);
        announceNow();
        republishMdns();
        emit({ type: "device-name", name: ownName() });
        return sendJson(res, { ok: true, name: ownName() });
      }
      if (p === "/api/classroom" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const st = loadSettings(baseDir);
        if (typeof j.enabled === "boolean") st.classroom_mode = j.enabled;
        if (typeof j.receiveOnly === "boolean") st.classroom_receive_only = j.receiveOnly;
        saveSettings(baseDir, st);
        announceNow();
        republishMdns();
        emit({ type: "classroom", enabled: classroomOn(), receiveOnly: receiveOnlyOn() });
        return sendJson(res, { ok: true, enabled: classroomOn(), receiveOnly: receiveOnlyOn() });
      }
      if (p === "/api/clipboard-all" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const st = loadSettings(baseDir);
        st.clipboard_all = j.enabled !== false;
        saveSettings(baseDir, st);
        emit({ type: "clipboard-all", enabled: st.clipboard_all });
        return sendJson(res, { ok: true, enabled: st.clipboard_all });
      }
      if (p === "/api/approve-all" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const st = loadSettings(baseDir);
        // QA13: only IPs in the pending-approval set.
        const ips = [...pendingApprovals.keys()];
        st.approved_ips = [...new Set([...(st.approved_ips || []), ...ips])];
        saveSettings(baseDir, st);
        for (const ip2 of ips) { pendingApprovals.delete(ip2); emit({ type: "peer-approved", ip: ip2 }); }
        promotePendingLinks();
        return sendJson(res, { ok: true, approved: ips.length });
      }
      // Another PC asks to link with our short code. QA2-2: the
      // code itself is never sent — SPAKE2 proof only (see
      // pakeStart). Challenge issues a single-use 30s session;
      // link-request must present the matching confirmation.
      // Approval gate still applies: code finds us, pairing
      // approval lets them in. QA10 rate limit + QA11
      // pending-until-approved.
      if (p === "/api/link-challenge" && req.method === "POST") {
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const fail = linkFailures.get(ip);
        if (fail && fail.lockedUntil > Date.now()) return sendJson(res, { error: "too_many_attempts" }, 429);
        const now = Date.now();
        const chRec = linkChallenges.get(ip);
        const chWindow = chRec && now - chRec.windowStart < 60000 ? chRec : { count: 0, windowStart: now };
        if (++chWindow.count > 60) return sendJson(res, { error: "too_many_attempts" }, 429);
        linkChallenges.set(ip, chWindow);
        const id = validId(j.id);
        if (!id) return sendJson(res, { error: "bad_challenge" }, 400);
        const proof = pakeRespond(connectCode, j.X, id, ownId);
        if (!proof) return sendJson(res, { error: "bad_challenge" }, 400);
        for (const [sid, sess] of [...linkSessions]) if (sess.expires < now) linkSessions.delete(sid);
        // QA3: cap sessions per address (evict only that address's
        // oldest) — a flood must not evict a legitimate pending
        // session from another PC. Global cap rejects, never evicts.
        const ownSessions = [...linkSessions.entries()].filter(([, sess]) => sess.ip === ip);
        while (ownSessions.length >= 20) linkSessions.delete(ownSessions.shift()[0]);
        if (linkSessions.size >= 400) return sendJson(res, { error: "too_many_attempts" }, 429);
        const session = crypto.randomBytes(16).toString("hex");
        linkSessions.set(session, {
          id, ip,
          name: decodeDeviceName(typeof j.name === "string" ? j.name : "") || "PC",
          port: validPort(j.port),
          classroom: j.classroom === true, receiveOnly: j.receiveOnly === true,
          expectedConfirm: proof.expectedConfirm, serverConfirm: proof.serverConfirm, codeAtChallenge: connectCode, // QA3: rotation invalidates pending sessions
          expires: now + 30000,
        });
        return sendJson(res, { session, Y: proof.Y, ownId, ownName: ownName(), classroom: classroomOn(), receiveOnly: receiveOnlyOn() });
      }
      if (p === "/api/link-request" && req.method === "POST") {
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const fail = linkFailures.get(ip);
        if (fail && fail.lockedUntil > Date.now()) return sendJson(res, { error: "too_many_attempts" }, 429);
        const sess = typeof j.session === "string" ? linkSessions.get(j.session) : null;
        if (sess) linkSessions.delete(j.session); // single-use
        const id = validId(j.id);
        if (!sess || sess.expires < Date.now() || sess.ip !== ip || !id || sess.id !== id ||
            sess.codeAtChallenge !== connectCode || // QA3: code rotated since challenge
            !macEqual(j.confirm, sess.expectedConfirm)) {
          const now = Date.now();
          const rec = fail && now - fail.windowStart < 60000 ? fail : { count: 0, windowStart: now, lockedUntil: 0 };
          rec.count++;
          if (rec.count >= 10) rec.lockedUntil = now + 60000;
          linkFailures.set(ip, rec);
          return sendJson(res, { error: "wrong_code" }, 403);
        }
        linkFailures.delete(ip);
        const { name, port: linkPort } = sess;
        const existing = linked.get(id) || pendingLinksIn.get(id);
        if (existing && existing.ip !== ip) return sendJson(res, { error: "identity_conflict", serverConfirm: sess.serverConfirm }, 403);
        notePeer(ip, { id, name, kind: "pc", via: "link" });
        if (!approvedReq) {
          // QA2-8: a re-link must not rewrite an existing record's
          // name/port/receiveOnly — keep the original fields.
          if (!existing) {
            pendingLinksIn.set(id, { id, name, ip, port: linkPort, classroom: sess.classroom, receiveOnly: sess.receiveOnly, lastSeen: Date.now() });
          }
          noteApprovalNeeded(ip);
          emit({ type: "link-pending", id, name: existing?.name || name, ip });
          return sendJson(res, { error: "approval_required", ownId, ownName: ownName(), classroom: classroomOn(), receiveOnly: receiveOnlyOn(), serverConfirm: sess.serverConfirm }, 403);
        }
        if (linked.has(id)) {
          // QA2-8: same-IP re-link refreshes liveness only; the
          // stored name/port/classroom/receiveOnly stay as first
          // linked (heartbeat still updates name/labels from the
          // verified peer's /api/info).
          const rec = linked.get(id);
          rec.lastSeen = Date.now(); rec.stale = false; rec.misses = 0;
        } else if (pendingLinksIn.has(id)) {
          const rec = pendingLinksIn.get(id); // QA2-8: original fields
          pendingLinksIn.delete(id);
          linked.set(id, { ...rec, joinedAt: rec.joinedAt || Date.now(), lastSeen: Date.now(), stale: false, misses: 0 });
        } else {
          linked.set(id, { id, name, ip, port: linkPort, classroom: sess.classroom, receiveOnly: sess.receiveOnly, joinedAt: Date.now(), lastSeen: Date.now(), stale: false, misses: 0 });
        }
        emit({ type: "linked", id, name: linked.get(id).name, ip });
        return sendJson(res, { ok: true, ownId, ownName: ownName(), classroom: classroomOn(), receiveOnly: receiveOnlyOn(), serverConfirm: sess.serverConfirm });
      }
      // Connect to another PC by short code (or manual ip fallback).
      // QA10: the code is not in discovery, so a typed code is tried
      // against each nearby PC candidate until one accepts it
      // (approval_required also proves we found the right PC).
      if (p === "/api/connect" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const code = String(j.code || "").trim();
        if (!code) return sendJson(res, { error: "no_code" }, 400);
        let candidates;
        if (j.ip) {
          if (!validIp(j.ip)) return sendJson(res, { error: "bad_address" }, 400);
          candidates = [{ id: validId(j.id) || ("ip:" + j.ip), name: decodeDeviceName(j.name) || j.ip, ip: j.ip, port: validPort(j.port) }];
        } else {
          const now = Date.now();
          candidates = [...nearby.values()].filter((d) => now - d.lastSeen < 30000).sort((a, b) => b.lastSeen - a.lastSeen);
        }
        for (const cand of candidates) {
          const target = { ...cand };
          const r = await attemptLink(target, code); // QA2-2: proof, never the code
          if (r.status === 200 && r.json?.ownId) {
            target.id = r.json.ownId; target.name = r.json.ownName || target.name;
            pendingLinksOut.delete(target.id);
            linked.set(target.id, { id: target.id, name: target.name, ip: target.ip, port: target.port, classroom: r.json.classroom === true, receiveOnly: r.json.receiveOnly === true, joinedAt: (linked.get(target.id)?.joinedAt) || Date.now(), lastSeen: Date.now(), stale: false, misses: 0 });
            emit({ type: "linked", id: target.id, name: target.name, ip: target.ip });
            return sendJson(res, { ok: true, target: { id: target.id, name: target.name, ip: target.ip, port: target.port } });
          }
          if (r.status === 403 && r.json?.error === "approval_required" && r.json?.ownId) {
            target.id = r.json.ownId; target.name = r.json.ownName || target.name;
            // QA11: pending, not linked — excluded from picker and
            // hasReceiver until approval promotes it (heartbeat retry).
            pendingLinksOut.set(target.id, { id: target.id, name: target.name, ip: target.ip, port: target.port, code, classroom: r.json.classroom === true, receiveOnly: r.json.receiveOnly === true, lastSeen: Date.now() });
            emit({ type: "link-pending", id: target.id, name: target.name, ip: target.ip });
            return sendJson(res, { ok: false, error: "approval_required", message: "Waiting for approval on " + target.name, target: { id: target.id, name: target.name, ip: target.ip, port: target.port } }, 403);
          }
          // wrong_code / unreachable: try the next candidate.
        }
        return sendJson(res, { error: "not_found", message: "No PC found with that code. Check both PCs are on the same network." }, 404);
      }
      if (p === "/api/send-to-pc" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req, 1048576)).toString() || "{}");
        // v65: dedupe duplicate targets server-side (same device id,
        // or same ip:port when no id) so one student never gets the
        // same file twice from one send.
        const seenTargets = new Set();
        const rawTargets = (Array.isArray(j.targets) ? j.targets : []).filter((t) => t && typeof t === "object");
        // v67: the same PC as a real id AND as an ip: id is one
        // device; the real id wins, the ip: copy is dropped.
        const realAddrs = new Set(rawTargets.filter((t) => t.id && !String(t.id).startsWith("ip:")).map((t) => (t.ip || "") + ":" + validPort(t.port)));
        const targets = rawTargets.filter((t) => {
          if (t.id && String(t.id).startsWith("ip:") && realAddrs.has((t.ip || "") + ":" + validPort(t.port))) return false;
          const key = t && t.id ? "id:" + t.id : "addr:" + (t?.ip || "") + ":" + validPort(t?.port);
          if (seenTargets.has(key)) return false;
          seenTargets.add(key);
          return true;
        });
        // QA8: never silently drop targets/items past a cap.
        if (targets.length > 50) return sendJson(res, { error: "too_many_targets", message: "Too many devices selected (max 50)." }, 400); // v65: 40-PC classroom in one send
        if (Array.isArray(j.items) && j.items.length > 200) return sendJson(res, { error: "too_many_files", message: "Too many files selected (max 200)." }, 400);
        const items = Array.isArray(j.items) ? j.items : [];
        if (!targets.length || !items.length) return sendJson(res, { error: "no target or file" }, 400);
        // v65 queue honesty: if this whole batch does not fit, reject
        // it whole with the real counts. Nothing is silently dropped
        // and "started" never claims jobs that were not queued.
        const jobs = targets.length * items.length;
        const room = MAX_SEND_QUEUE - sendQueue.length - sendActive;
        if (jobs > room) {
          return sendJson(res, {
            ok: false, error: "queue_full", started: 0, rejected: jobs,
            message: `Send queue is full (${sendQueue.length + sendActive} waiting). Wait for current sends to finish, then try again.`,
          }, 429);
        }
        const batchId = crypto.randomUUID();
        let started = 0;
        for (const t of targets) {
          const target = linked.get(t.id) || nearby.get(t.id) || t;
          items.forEach((it, idx) => {
            // v67: unique file id per item occurrence, so two
            // same-name files in one batch stay separate groups.
            sendFileToPc({ id: target.id, name: target.name || "PC", ip: target.ip, port: validPort(target.port) }, String(it.path || ""), safeName(it.name), { id: batchId, total: targets.length, fileId: "f" + idx }).catch(() => {});
            started++;
          });
        }
        return sendJson(res, { ok: true, started, rejected: jobs - started, batchId });
      }
      if (p === "/api/delivery-items" && req.method === "GET") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const q = new URL(req.url, "http://x").searchParams;
        return sendJson(res, deliveryItems(q.get("batchId") || null, q.get("name") || "", q.get("key") || null));
      }
      if (p === "/api/deliveries" && req.method === "GET") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        return sendJson(res, [...deliveries.values()].sort((a, b) => b.at - a.at).slice(0, 1000)); // v65: was 100, hid failures at 40 scale
      }
      // v67: cancel PC/classroom sends. One delivery, one group
      // (key), or every sending delivery (all). Queued jobs never
      // start; a running chunk request is aborted at once.
      if (p === "/api/delivery-cancel" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        let cancelled = 0;
        for (const d of deliveries.values()) {
          if (d.status !== "sending") continue;
          const hit = j.all === true || (j.id && d.id === j.id) || (j.key && deliveryKey(d) === j.key);
          if (!hit) continue;
          d.cancelled = true;
          if (!d.started) { d.status = "cancelled"; d.error = "Cancelled"; d.at = Date.now(); emit({ type: "delivery", delivery: { ...d } }); }
          try { d._abort?.(); } catch {}
          cancelled++;
        }
        return sendJson(res, { ok: true, cancelled });
      }
      if (p === "/api/rx-progress" && req.method === "POST") {
        // QA3: approved devices only; a "done" report only completes
        // a delivery for a requester the offer is actually for, from
        // the IP that id registered from.
        if (!approvedReq) { noteApprovalNeeded(ip); return sendJson(res, { error: "approval_required" }, 403); }
        if (!isLocal && !rateOk("rx:" + ip, 300)) return sendJson(res, { error: "too_many_requests" }, 429); // SEC flood
        const j = JSON.parse((await readBody(req, 65536)).toString() || "{}");
        const items = Array.isArray(j.items) ? j.items.slice(0, 20) : [];
        const key = reqId || ip;
        let rec = rxByIp.get(key);
        if (!rec) { rec = { ip, id: reqId, name: reqName, items: new Map() }; rxByIp.set(key, rec); }
        rec.ip = ip; if (reqName) rec.name = reqName;
        const m = rec.items;
        const now = Date.now();
        for (const it of items) {
          if (!it || !it.name) continue;
          const name = safeName(it.name);
          const status = String(it.status || "downloading");
          if (status === "done") {
            m.delete(name);
            if (outbox.has(name)) {
              const offer = outbox.get(name);
              const idIpOk = !reqId || peersAtIp(ip).some((peer) => peer.ids.has(reqId)) || isLocal;
              if (!impersonator && idIpOk && isOfferTarget(offer, requester)) {
                markOfferDelivered(name, offer, requester);
              }
            }
            continue;
          }
          if (status === "cancelled") {
            m.delete(name);
            for (const canc of [rxCancels.get(key), rxCancels.get(ip)]) if (canc) canc.delete(name);
            continue;
          }
          m.set(name, {
            name,
            // v67: DownloadManager reports -1 for unknown bytes;
            // clamp so the card never shows "-1 B".
            received: Math.max(0, Math.min(Math.max(0, Number(it.received) || 0), Math.max(0, Number(it.total) || 0) || Math.max(0, Number(it.received) || 0))),
            total: Math.max(0, Number(it.total) || 0),
            status: ["downloading", "paused", "failed"].includes(status) ? status : "downloading",
            at: now,
          });
        }
        rxBroadcast(key);
        return sendJson(res, { ok: true });
      }
      // The PC user cancels a phone-side download from the transfer
      // card: flag it for the phone (delivered on its next /api/files
      // poll via the x-od-cancel header), stop offering the file, and
      // show the card as cancelled right away.
      if (p === "/api/rx-cancel" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const name = safeName(j.name);
        // v67: Cancel all on the Receive card.
        const names = j.all === true
          ? [...new Set([...rxByIp.values()].flatMap((rec) => [...rec.items.keys()]))]
          : [name];
        for (const cancelName of names) {
        for (const [rkey, rec] of rxByIp) {
          const m = rec.items;
          if (m.has(cancelName)) {
            let canc = rxCancels.get(rkey);
            if (!canc) {
              canc = new Set();
              rxCancels.set(rkey, canc);
            }
            canc.add(cancelName);
            const e = m.get(cancelName);
            m.set(cancelName, { ...e, status: "cancelled", at: Date.now() });
            rxBroadcast(rkey);
          }
        }
        if (outbox.delete(cancelName)) emit({ type: "files-changed" });
        }
        return sendJson(res, { ok: true, cancelled: names.length });
      }
      if (p === "/api/peers") {
        // SEC info-leak: device list only for approved/local UI.
        if (!approvedReq) { noteApprovalNeeded(ip); return sendJson(res, []); }
        const now = Date.now();
        const list = [...peerByKey.values()]
          .filter((e) => includeLocalPeers || !isLocalIp(e.ip))
          .map((e) => ({
            ip: e.ip,
            id: [...e.ids][0] || null,
            key: e.key,
            kind: e.kind || "phone",
            name: e.name || "Android device",
            state: e.state,
            ago: Math.round((now - e.lastSeen) / 1000),
            approved: isApproved(e.ip),
            classroom: [...e.ids].some((id) => linked.get(id)?.classroom),
            receiveOnly: [...e.ids].some((id) => linked.get(id)?.receiveOnly),
          }));
        return sendJson(res, list);
      }
      if (p === "/api/files" && req.method === "GET") {
        res.setHeader("x-od-folder", folderId());
        res.setHeader("x-od-boot", bootId);
        const canc = new Set([...(rxCancels.get(reqId) || []), ...(rxCancels.get(ip) || [])]);
        if (canc.size) {
          res.setHeader("x-od-cancel", [...canc].map((n) => encodeURIComponent(n)).join(","));
        }
        // SEC info-leak: unapproved devices see no file list
        // (headers above still carry folder/boot/cancel semantics).
        if (!approvedReq) { noteApprovalNeeded(ip); return sendJson(res, []); }
        return sendJson(res, listFiles(isLocal ? null : requester));
      }
      if (p === "/api/hash") {
        if (!approvedReq) { noteApprovalNeeded(ip); return sendJson(res, { error: "approval_required" }, 403); } // QA3
        const name = safeName(u.searchParams.get("name"));
        const fp = path.join(getSharedDir(), name);
        if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) return sendJson(res, { error: "not found" }, 404);
        // SEC flood: cache hashes by name+size+mtime.
        const hst = fs.statSync(fp);
        const hkey = name + "|" + hst.size + "|" + Math.floor(hst.mtimeMs);
        let sha = hashCache.get(hkey);
        if (!sha) {
          sha = await sha256File(fp);
          if (hashCache.size >= 100) hashCache.delete(hashCache.keys().next().value);
          hashCache.set(hkey, sha);
        }
        return sendJson(res, { name, sha256: sha });
      }

      // ----- pairing approval management (PC-local only) -----
      if (p === "/api/approvals" && req.method === "GET") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const now = Date.now();
        for (const [pip, rec] of [...pendingApprovals]) {
          if (approvedIps().includes(pip) || now - rec.at > 600000) pendingApprovals.delete(pip);
        }
        const pending = [...pendingApprovals.values()].map((e) => ({ ip: e.ip, name: e.name || "Unknown device" }));
        return sendJson(res, { required: requireApproval(), pending, approved: approvedIps() });
      }
      if (p === "/api/approve" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const s = loadSettings(baseDir);
        s.approved_ips = [...new Set([...(s.approved_ips || []), j.ip])];
        saveSettings(baseDir, s);
        pendingApprovals.delete(j.ip);
        emit({ type: "peer-approved", ip: j.ip });
        promotePendingLinks();
        return sendJson(res, { ok: true });
      }
      if (p === "/api/settings" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const s = loadSettings(baseDir);
        if (typeof j.require_approval === "boolean") s.require_approval = j.require_approval;
        saveSettings(baseDir, s);
        return sendJson(res, { ok: true });
      }

      // ----- outbox: offer local files for the phone to download -----
      // Registration only (localhost): the file stays exactly where it
      // is; /api/download streams it from its original path. Same
      // receiver gate as uploads — offering IS sending.
      if (p === "/api/outbox" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const j = JSON.parse((await readBody(req, 1048576)).toString() || "{}");
        // v65: duplicate target ids count once toward the cap
        // (the offer itself already dedupes via Set below).
        if (Array.isArray(j.targets) && new Set(j.targets.map((t) => String(t).trim())).size > 50) return sendJson(res, { error: "too_many_targets", message: "Too many devices selected (max 50)." }, 400); // v65: 40-PC classroom in one send
        if (Array.isArray(j.items) && j.items.length > 200) return sendJson(res, { error: "too_many_files", message: "Too many files selected (max 200)." }, 400);
        if (outbox.size >= 500) return sendJson(res, { error: "too_many_offers" }, 429); // SEC flood
        // QA2-5: absent targets = legacy broadcast offer; present
        // but empty/non-array/invalid is a caller bug — reject it
        // instead of silently widening to a broadcast.
        let targets = null;
        if ("targets" in j) {
          if (!Array.isArray(j.targets) || !j.targets.length ||
              j.targets.some((t) => typeof t !== "string" || !t.trim())) {
            return sendJson(res, { error: "bad_targets", message: "Select a device first." }, 400);
          }
          targets = [...new Set(j.targets.map((t) => t.trim()))]; // QA3: whitespace target never matched any device
          // v67: same device as real id + raw IP counts once.
          targets = targets.filter((t) => {
            if (!validIp(t)) return true;
            return !targets.some((o) => o !== t && peersAtIp(t).some((peer) => peer.ids.has(o)));
          });
        }
        if (!hasActiveReceiver()) {
          return sendJson(res, { error: "Connect your mobile device first." }, 409);
        }
        const items = Array.isArray(j.items) ? j.items : [];
        const results = [];
        for (const it of items) {
          const name = safeName(it && it.name);
          try {
            const srcPath = String((it && it.path) || "");
            const st = fs.statSync(srcPath);
            if (!st.isFile()) throw new Error("not a file");
            if (fs.existsSync(path.join(getSharedDir(), name))) {
              throw new Error("A file with this name is already in the shared folder");
            }
            const existing = outbox.get(name);
            if (existing && existing.path !== srcPath) {
              throw new Error("A different file with this name is already being sent");
            }
            // QA5: re-offering the same file merges targets instead
            // of replacing them (earlier targets keep their copy);
            // re-offered targets get a fresh chance to download.
            // QA2-5: a legacy (targetless) re-offer must not widen
            // or resurrect an existing targeted offer.
            const mergedTargets = targets && existing?.targets ? [...new Set([...existing.targets, ...targets])] : (targets || existing?.targets || null);
            const keptDelivered = new Set([...(existing?.deliveredTo || [])].filter((t) => !(targets || []).includes(t)));
            outbox.set(name, {
              path: srcPath,
              size: st.size,
              mtime: Math.floor(st.mtimeMs / 1000),
              mtimeMs: Math.floor(st.mtimeMs),
              origin: reqId || null,
              // v48: every (re-)registration is a NEW offer. The phone
              // keys its "already handled" marks to this stamp, so
              // pressing Send again after an interruption genuinely
              // retries — the file's own mtime no longer vetoes it.
              offeredAt: Date.now(),
              // v64 per-target offer: only selected devices see/get
              // it; removed only when every target delivered.
              targets: mergedTargets,
              deliveredTo: keptDelivered,
              coverage: new Map(),
            });
            results.push({ name, ok: true, size: st.size });
          } catch (e) {
            results.push({ name, ok: false, error: String((e && e.message) || e) });
          }
        }
        if (results.some((r) => r.ok)) emit({ type: "files-changed" });
        return sendJson(res, { results });
      }
      if (p === "/api/outbox" && req.method === "DELETE") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        const name = safeName(u.searchParams.get("name"));
        const had = outbox.delete(name);
        if (had) emit({ type: "files-changed" });
        return sendJson(res, { ok: true, removed: had });
      }

      // ----- classic raw upload (kept for compatibility) -----
      if (p === "/api/upload" && req.method === "POST") {
        if (receiveOnlyOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_receive_only" }, 403);
        // v64: a remote PC uploading PC->PC is a real sender, never
        // gated by the phone-receiver rule (even on loopback in tests).
        const remotePc = effectiveKind(reqId, reqKind) === "pc" && reqId && reqId !== ownId;
        if (isLocalIp(ip) && !remotePc && !hasActiveReceiver()) {
          return sendJson(res, { error: "Connect your mobile device first." }, 409);
        }
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const name = safeName(u.searchParams.get("name"));
        ensureSharedDir();
        const dest = dedupe(getSharedDir(), name);
        try { fs.closeSync(fs.openSync(dest, "wx")); } catch {}
        const out = fs.createWriteStream(dest);
        const legacyOrigin = reqId || null;
        const legacyId = "legacy-" + crypto.randomBytes(6).toString("hex");
        batchAdd(legacyId, name, Number(req.headers["content-length"]) || 0, { id: reqId || ip, name: reqName || "Device", kind: effectiveKind(reqId, reqKind) });
        let size = 0;
        req.on("data", (c) => {
          size += c.length;
          batchProgress(legacyId, size);
        });
        req.pipe(out);
        out.on("finish", async () => {
          const sha256 = await sha256File(dest).catch(() => null);
          recordOrigin(path.basename(dest), legacyOrigin);
          emit({ type: "received", name: path.basename(dest), size, ip, sha256 });
          emit({ type: "files-changed" });
          batchComplete(legacyId, size);
          sendJson(res, { ok: true, name: path.basename(dest), size, sha256 });
        });
        out.on("error", (e) => {
          batchRemove(legacyId);
          saveError(res, sendJson, e);
        });
        return;
      }

      // ----- chunked resumable uploads -----
      // Resume lookup (v48): a sender whose session id was lost (its
      // app restarted, or this server did and it kept the id but we
      // answer status by id too) finds its surviving session by file
      // identity and continues from the .part file's real size.
      if (p === "/api/upload/resume" && req.method === "POST") {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const nm = safeName(j.name);
        const sz = Number(j.size) || 0;
        // v64 fix: resume must match the SAME device. Name+size alone
        // let two devices sending same-name+same-size different files
        // join one session and corrupt each other.
        for (const [id, up] of uploads) {
          // QA15: a session with an origin id resumes only for that
          // id; a headerless session only from its own IP headerless.
          const sameDevice = !impersonator && (up.origin ? up.origin === reqId && (up.ip === ip || idBinding.get(reqId)?.ip === ip) : (!reqId && up.ip === ip)); // QA2-3
          if (up.name === nm && up.size === sz && sameDevice) {
            const received = fs.existsSync(up.partPath) ? fs.statSync(up.partPath).size : 0;
            return sendJson(res, { id, received, size: up.size });
          }
        }
        return sendJson(res, { error: "no session" }, 404);
      }
      if (p === "/api/upload/init" && req.method === "POST") {
        if (receiveOnlyOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_receive_only" }, 403);
        // v64: a remote PC uploading PC->PC is a real sender, never
        // gated by the phone-receiver rule (even on loopback in tests).
        const remotePc = effectiveKind(reqId, reqKind) === "pc" && reqId && reqId !== ownId;
        if (isLocalIp(ip) && !remotePc && !hasActiveReceiver()) {
          return sendJson(res, { error: "Connect your mobile device first." }, 409);
        }
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        // QA3: declared size must be a sane non-negative integer.
        if (!Number.isSafeInteger(Number(j.size)) || Number(j.size) < 0) {
          return sendJson(res, { error: "bad_size" }, 400);
        }
        // SEC flood: cap concurrent upload sessions.
        const mySessions = [...uploads.values()].filter((up) => up.ip === ip).length;
        if (uploads.size >= 64 || mySessions >= 16) return sendJson(res, { error: "too_many_uploads" }, 429);
        const id = crypto.randomBytes(8).toString("hex");
        const partPath = path.join(uploadsDir(), id + ".part");
        try {
          fs.writeFileSync(partPath, "");
        } catch (e) {
          return saveError(res, sendJson, e);
        }
        uploads.set(id, { name: safeName(j.name), size: Number(j.size) || 0, partPath, ip, origin: reqId || null, updatedAt: Date.now() });
        saveSessions();
        batchAdd(id, safeName(j.name), Number(j.size) || 0, { id: reqId || ip, name: reqName || "Device", kind: effectiveKind(reqId, reqKind) });
        return sendJson(res, { id, received: 0 });
      }
      // QA2-3: owner id AND not an impersonator AND from the IP the
      // session started on (or the id's currently bound IP after a
      // legitimate, tombstone-expired address change).
      const ownsUpload = (up) => !!up && !impersonator && (up.origin
        ? up.origin === reqId && (up.ip === ip || idBinding.get(reqId)?.ip === ip)
        : (!reqId && up.ip === ip));
      if (p === "/api/upload/status" && req.method === "GET") {
        const up = uploads.get(u.searchParams.get("id"));
        if (!up) return sendJson(res, { error: "unknown upload" }, 404);
        if (!ownsUpload(up)) return sendJson(res, { error: "not_owner" }, 403);
        const received = fs.existsSync(up.partPath) ? fs.statSync(up.partPath).size : 0;
        return sendJson(res, { id: u.searchParams.get("id"), received, size: up.size });
      }
      if (p === "/api/upload/chunk" && req.method === "POST") {
        const id = u.searchParams.get("id");
        const up = uploads.get(id);
        if (!up) return sendJson(res, { error: "unknown upload" }, 404);
        if (!ownsUpload(up)) return sendJson(res, { error: "not_owner" }, 403);
        if (receiveOnlyOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_receive_only" }, 403);
        const offset = Number(u.searchParams.get("offset") || 0);
        // QA3: negative/NaN/fractional offset used to 500 in
        // createWriteStream — reject cleanly, session untouched.
        if (!Number.isSafeInteger(offset) || offset < 0) {
          req.resume();
          return sendJson(res, { error: "bad_offset" }, 400);
        }
        let partSize = 0;
        try {
          partSize = fs.statSync(up.partPath).size;
        } catch {}
        if (offset > partSize) {
          // A gap would silently corrupt the file: refuse and tell
          // the sender where the server actually is, so it resumes
          // from the true offset instead of failing the upload.
          return sendJson(res, { error: "offset-mismatch", received: partSize }, 409);
        }
        // QA2-9: a chunk may never push received past the declared
        // file size. Reject before writing when the length is
        // declared; the stream counter below catches the rest.
        const declaredLen = Number(req.headers["content-length"]);
        if (offset > up.size || (Number.isFinite(declaredLen) && declaredLen >= 0 && offset + declaredLen > up.size)) {
          req.resume();
          return sendJson(res, { error: "too_large", received: partSize, size: up.size }, 400);
        }
        // Stream the chunk straight to its position on disk — the
        // whole chunk is never buffered in memory (v48), and the
        // write side applies natural backpressure to the socket.
        const ws = fs.createWriteStream(up.partPath, { flags: "r+", start: offset });
        let streamed = 0, oversize = false;
        try {
          await new Promise((resolve, reject) => {
            let settled = false;
            const ok = () => {
              if (!settled) {
                settled = true;
                resolve();
              }
            };
            const bad = (e) => {
              if (!settled) {
                settled = true;
                try {
                  ws.destroy();
                } catch {}
                reject(e);
              }
            };
            ws.on("error", bad);
            ws.on("finish", ok);
            req.on("error", bad);
            res.on("close", () => bad(new Error("client gone")));
            // QA2-9: count streamed bytes; past the declared size,
            // stop writing (drain + discard, hard-stop a flood).
            req.on("data", (c) => {
              streamed += c.length;
              if (!oversize && offset + streamed > up.size) {
                oversize = true;
                req.unpipe(ws);
                ws.destroy();
                req.resume(); // unpipe pauses a chunked request; keep draining to "end"
              }
              if (oversize && streamed > (up.size - offset) + 16 * 1024 * 1024) req.destroy();
            });
            req.on("end", () => { if (oversize) ok(); });
            ws.on("close", () => { if (oversize) ok(); });
            req.pipe(ws);
          });
        } catch (e) {
          if (res.destroyed) return;
          return saveError(res, sendJson, e);
        }
        if (oversize) {
          // Roll the partial file back to its pre-chunk size.
          try { fs.truncateSync(up.partPath, partSize); } catch {}
          return sendJson(res, { error: "too_large", received: partSize, size: up.size }, 400);
        }
        let received = 0;
        try {
          received = fs.statSync(up.partPath).size;
        } catch {}
        up.updatedAt = Date.now();
        up.ip = ip;
        batchProgress(id, received);
        return sendJson(res, { received: Math.min(received, up.size) }); // QA2-9
      }
      if (p === "/api/upload/finalize" && req.method === "POST") {
        const j = JSON.parse((await readBody(req)).toString() || "{}");
        const up = uploads.get(j.id);
        if (!up) return sendJson(res, { error: "unknown upload" }, 404);
        if (!ownsUpload(up)) return sendJson(res, { error: "not_owner" }, 403);
        if (receiveOnlyOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_receive_only" }, 403);
        // Every failure below is ANSWERED, never thrown: an unanswered
        // finalize leaves the sender spinning and the session stuck.
        // On a save failure the session and its partial file are kept,
        // so the user can fix the problem (e.g. allow the app in
        // Windows Security) and simply retry.
        let received;
        try {
          received = fs.statSync(up.partPath).size;
        } catch (e) {
          return saveError(res, sendJson, e);
        }
        if (received !== up.size) {
          return sendJson(res, { error: "incomplete", received, size: up.size }, 400);
        }
        return withFinalizeLock(async () => {
        try {
          ensureSharedDir();
          // v49: a re-send of the SAME file (its earlier copy already
          // completed here — e.g. the first finalize's response was
          // lost to an interruption and the sender sent it again) must
          // end as exactly ONE file with the original name, never a
          // "name (1)" twin. Identity is strict: same name AND same
          // size AND same SHA-256. A genuinely different file that
          // merely shares the name still dedupes below, untouched.
          const partSha = await sha256File(up.partPath).catch(() => null);
          const samePath = path.join(getSharedDir(), up.name);
          let identical = false;
          if (partSha && fs.existsSync(samePath) && fs.statSync(samePath).isFile() && fs.statSync(samePath).size === up.size) {
            identical = (await sha256File(samePath).catch(() => null)) === partSha;
          }
          let dest;
          if (identical) {
            dest = samePath;
            try {
              fs.unlinkSync(up.partPath); // supersede: the copy here IS this file
            } catch {}
          } else {
            dest = dedupe(getSharedDir(), up.name);
            await moveFile(up.partPath, dest); // rename, or copy across volumes
          }
          uploads.delete(j.id);
          saveSessions();
          const sha256 = partSha || (await sha256File(dest).catch(() => null));
          const finalName = path.basename(dest);
          recordOrigin(finalName, up.origin);
          emit({ type: "received", name: finalName, size: up.size, ip: up.ip, sha256 });
          emit({ type: "files-changed" });
          batchComplete(j.id, up.size);
          return sendJson(res, { ok: true, name: finalName, size: up.size, sha256 });
        } catch (e) {
          return saveError(res, sendJson, e);
        }
        });
      }
      if (p === "/api/upload" && req.method === "DELETE") {
        const up = uploads.get(u.searchParams.get("id"));
        if (up && !ownsUpload(up)) return sendJson(res, { error: "not_owner" }, 403);
        if (up) {
          try {
            fs.unlinkSync(up.partPath);
          } catch {}
          uploads.delete(u.searchParams.get("id"));
          saveSessions();
          batchRemove(u.searchParams.get("id"));
        }
        return sendJson(res, { ok: true });
      }

      // v67: cancel every incoming upload session from the local
      // Receive card (partials removed, batch card released).
      if (p === "/api/upload-cancel-all" && req.method === "POST") {
        if (!isLocal) return sendJson(res, { error: "local only" }, 403);
        let cancelled = 0;
        for (const [id, up] of [...uploads]) {
          try { fs.unlinkSync(up.partPath); } catch {}
          uploads.delete(id);
          batchRemove(id);
          cancelled++;
        }
        if (cancelled) saveSessions();
        return sendJson(res, { ok: true, cancelled });
      }
      if (p === "/api/delete" && req.method === "DELETE") {
        // QA3: remote deletes need pairing approval (and obey
        // classroom receive-only) — previously any LAN device
        // could delete shared files while approval was on.
        if (!approvedReq) { noteApprovalNeeded(ip); return sendJson(res, { error: "approval_required" }, 403); }
        if (receiveOnlyOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_receive_only" }, 403);
        const name = safeName(u.searchParams.get("name"));
        const src = path.join(getSharedDir(), name);
        // SEC: never trash a subfolder through the file-delete route.
        if (fs.existsSync(src) && fs.statSync(src).isFile()) {
          try {
            moveFileSync(src, dedupe(trashDir(), name));
          } catch (e) {
            return saveError(res, sendJson, e);
          }
          forgetOrigin(name);
          emit({ type: "files-changed" });
          return sendJson(res, { ok: true });
        }
        // An outgoing offer is withdrawn — the original file is NEVER
        // touched; it simply stops being offered for download.
        // QA4: remotely, only a target of the offer may withdraw it.
        const offerToWithdraw = outbox.get(name);
        if (offerToWithdraw && !isLocal && !isOfferTarget(offerToWithdraw, requester)) {
          return sendJson(res, { error: "not found" }, 404);
        }
        if (outbox.delete(name)) {
          emit({ type: "files-changed" });
          return sendJson(res, { ok: true, unoffered: true });
        }
        return sendJson(res, { error: "not found" }, 404);
      }
      if (p === "/api/files" && req.method === "DELETE") {
        if (!approvedReq) { noteApprovalNeeded(ip); return sendJson(res, { error: "approval_required" }, 403); } // QA3
        if (receiveOnlyOn() && classroomPcBlocked(reqId, reqKind, ip)) return sendJson(res, { error: "classroom_receive_only" }, 403); // QA3
        // Delete All: move every shared file to .trash (same recoverable
        // semantics as single delete). Only top-level files inside the
        // shared folder are touched — never directories, never anything
        // outside it, and in-progress .part uploads live in .uploads.
        let deleted = 0;
        let failed = 0;
        if (fs.existsSync(getSharedDir())) {
          for (const n of fs.readdirSync(getSharedDir())) {
            if (n.startsWith(".")) continue; // internal state (.ourdrop-origins.json) is never user data
            const fp = path.join(getSharedDir(), n);
            try {
              if (!fs.statSync(fp).isFile()) continue;
              moveFileSync(fp, dedupe(trashDir(), n));
              deleted++;
            } catch {
              failed++;
            }
          }
        }
        if (deleted) saveOrigins({});
        // A remote caller's Files list also contains outgoing offers;
        // clearing it there withdraws the offers (originals untouched).
        // The PC's own Delete All never withdraws its outgoing offers.
        // QA4: clearing offers is local-only — a remote Delete All
        // must not withdraw offers meant for other devices. (The
        // PC's own Delete All also leaves its offers alone, as v63.)
        let unoffered = 0;
        if (deleted || unoffered) emit({ type: "files-changed" });
        dlog(`delete-all deleted=${deleted} failed=${failed} unoffered=${unoffered} by=${ip}`);
        return sendJson(res, { ok: true, deleted, failed, unoffered });
      }
      if (p.startsWith("/api/download/")) {
        if (!approvedReq) {
          noteApprovalNeeded(ip);
          return sendJson(res, { error: "approval_required" }, 403);
        }
        const name = safeName(p.slice("/api/download/".length), { decode: true });
        let fp = path.join(getSharedDir(), name);
        const offer = outbox.get(name);
        if (offer && !fs.existsSync(fp) && !offerVisibleTo(offer, requester)) {
          return sendJson(res, { error: "not found" }, 404);
        }
        if (!fs.existsSync(fp)) {
          // Outgoing offer: stream from the file's original location.
          if (offer && fs.existsSync(offer.path)) {
            // QA9: if the source changed since it was offered, refuse
            // rather than stream different bytes than promised.
            const ost = fs.statSync(offer.path);
            if (ost.size !== offer.size || (offer.mtimeMs && Math.floor(ost.mtimeMs) !== offer.mtimeMs)) {
              return sendJson(res, { error: "file_changed", message: "This file changed on the PC since it was sent. Send it again." }, 409);
            }
            fp = offer.path;
          } else return sendJson(res, { error: "not found" }, 404);
        }
        const fst = fs.statSync(fp);
        // SEC crash: downloading a subfolder crashed the app
        // (EISDIR on an unhandled stream error).
        if (!fst.isFile()) return sendJson(res, { error: "not found" }, 404);
        const size = fst.size;
        // A stable validator for THIS version of the file: a resumable
        // downloader (Android DownloadManager) can tell the file did
        // not change under it, and an If-Range that no longer matches
        // gets a fresh full download instead of corrupt spliced bytes.
        const etag = `"${size}-${Math.floor(fst.mtimeMs)}"`;
        let start = 0,
          end = size - 1,
          code = 200;
        const range = req.headers.range;
        const ifRange = req.headers["if-range"];
        if (range && range.startsWith("bytes=") && (!ifRange || ifRange === etag)) {
          const [s, e] = range.slice(6).split("-", 2);
          // QA3: suffix range (bytes=-N = LAST N bytes) used to
          // serve the FIRST N+1; non-numeric bounds are invalid.
          if ((s && !/^\d+$/.test(s)) || (e && !/^\d+$/.test(e)) || (!s && !e)) {
            res.writeHead(416, { "Content-Range": `bytes */${size}` });
            return res.end();
          }
          if (!s) { start = Math.max(0, size - parseInt(e)); end = size - 1; }
          else { start = parseInt(s); end = e ? Math.min(parseInt(e), size - 1) : size - 1; }
          if (!(start >= 0) || start > end || start >= size) {
            res.writeHead(416, { "Content-Range": `bytes */${size}` });
            return res.end();
          }
          code = 206;
        }
        const headers = {
          "Content-Type": MIME[path.extname(name).toLowerCase()] || "application/octet-stream",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          ETag: etag,
          "Last-Modified": fst.mtime.toUTCString(),
        };
        if (code === 206) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
        res.writeHead(code, headers);
        // SEC crash: 0-byte file — end=-1 made createReadStream
        // throw after headers, and the catch crashed the app.
        if (size === 0) return res.end();
        // 1 MB read chunks (up from the 64 KB default): far fewer
        // syscalls on large files; pipe() still applies backpressure.
        const stream = fs.createReadStream(fp, { start, end, highWaterMark: 1024 * 1024 });
        if (offer && fp === offer.path) {
          // QA5/7: count the bytes actually sent (full or Range);
          // delivery marks when coverage of the file is complete.
          let gotBytes = 0;
          stream.on("data", (c) => (gotBytes += c.length));
          res.on("finish", () => {
            if (gotBytes > 0 && outbox.get(name) === offer) {
              noteOfferRange(name, offer, requester, start, start + gotBytes - 1);
            }
          });
        }
        stream.on("error", () => { try { res.destroy(); } catch {} }); // SEC crash guard
        stream.pipe(res);
        return;
      }
      if (p === "/dev-photo.jpg") return sendFile(res, path.join(PUBLIC, "dev-photo.jpg"));
      if (p === "/dev-photo-2.jpg") return sendFile(res, path.join(PUBLIC, "dev-photo-2.jpg"));
      if (p === "/manifest.webmanifest" || p === "/manifest.json") {
        res.writeHead(200, { "Content-Type": "application/manifest+json" });
        return res.end(
          JSON.stringify({
            name: "OurDrop",
            short_name: "OurDrop",
            start_url: "/",
            display: "standalone",
            background_color: "#0B1526",
            theme_color: "#2F7BFF",
            icons: [
              { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
              { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
            ],
          })
        );
      }
      const rel = p === "/" ? "index.html" : p.slice(1);
      const fp = path.join(DIST, rel);
      if (fp.startsWith(DIST) && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        return sendFile(res, fp);
      }
      if (p === "/icon-192.png" || p === "/icon-512.png") {
        return sendFile(res, path.join(PUBLIC, p.slice(1)));
      }
      return sendFile(res, path.join(DIST, "index.html"));
    } catch (e) {
      if (res.headersSent) { try { res.destroy(); } catch {} return; }
      if (e && e.code === "OD_TOO_LARGE") return sendJson(res, { error: "too_large" }, 413);
      return sendJson(res, { error: String(e && e.message || e) }, 500);
    }
  });

  // SEC flood: bound sockets + slow-header holding. Uploads keep
  // the generous default request timeout (large files, slow Wi-Fi).
  server.maxConnections = 256;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;

  // Peer state machine: active -> unresponsive (grace) -> gone.
  let sweepTick = 0;
  const sweep = setInterval(() => {
    const now = Date.now();
    sweepTick++;
    if (sweepTick % 5 === 0) {
      announceNow();
      for (const [id, d] of nearby) if (now - d.lastSeen > 30000) nearby.delete(id);
      // QA18: heartbeat verifies identity (ownId), refreshes the
      // receive-only label, and expires after ~3 missed beats.
      for (const t of linked.values()) {
        httpJson("GET", t.ip, t.port, "/api/info", null, 3000).then((r) => {
          if (r.status === 200 && r.json?.ownId === t.id) {
            const wasStale = t.stale;
            t.lastSeen = Date.now(); t.misses = 0; t.stale = false;
            if (r.json.ownName) t.name = r.json.ownName;
            t.classroom = r.json.classroom === true;
            t.receiveOnly = r.json.receiveOnly === true;
            // QA v66: clipboard watcher gate follows linked PCs;
            // tell it when one comes back (see linked-stale).
            if (wasStale) emit({ type: "linked", id: t.id, name: t.name, ip: t.ip });
          } else {
            t.misses = (t.misses || 0) + 1;
            if ((t.misses >= 3 || Date.now() - t.lastSeen > 15000) && !t.stale) {
              t.stale = true;
              emit({ type: "linked-stale", id: t.id, name: t.name, ip: t.ip });
            }
          }
        }).catch(() => {});
      }
      // QA11: pending outbound links retry until approval lands.
      for (const rec of [...pendingLinksOut.values()]) {
        attemptLink(rec, rec.code).then((r) => { // QA2-2
          if (r.status === 200 && r.json?.ownId === rec.id) {
            pendingLinksOut.delete(rec.id);
            linked.set(rec.id, { id: rec.id, name: r.json.ownName || rec.name, ip: rec.ip, port: rec.port, classroom: r.json.classroom === true, receiveOnly: r.json.receiveOnly === true, joinedAt: Date.now(), lastSeen: Date.now(), stale: false, misses: 0 });
            emit({ type: "linked", id: rec.id, name: rec.name, ip: rec.ip });
          } else if (r.json?.error === "wrong_code") {
            pendingLinksOut.delete(rec.id); // code rotated; user re-enters
          }
        }).catch(() => {});
      }
    }
    if (now - codeRotatedAt > 15 * 60 * 1000) rotateCode();
    for (const entry of [...peerByKey.values()]) {
      const silent = now - entry.lastSeen;
      if (entry.state === "active" && silent > UNRESPONSIVE_MS) {
        entry.state = "unresponsive";
        dlog(`peer-unresponsive key=${entry.key} name=${entry.name} ip=${entry.ip} silentMs=${silent}`);
        emit({ type: "peer-unresponsive", key: entry.key, ip: entry.ip, name: entry.name, silentMs: silent });
      }
      if (silent > GONE_MS) {
        peerByKey.delete(entry.key);
        peerIpRemove(entry.ip, entry.key);
        // QA2-7: peer record goes, id->IP tombstone stays (pruned
        // below only after tombstoneMs with nothing referencing it).
        for (const id of entry.ids) {
          peerById.delete(id);
          const bind = idBinding.get(id);
          if (bind) bind.lastSeen = Math.max(bind.lastSeen, entry.lastSeen);
        }
        dlog(`peer-left key=${entry.key} name=${entry.name} ip=${entry.ip} silentMs=${silent}`);
        emit({ type: "peer-left", key: entry.key, ids: [...entry.ids], ip: entry.ip, name: entry.name, silentMs: silent });
      }
    }
    for (const [bid, bind] of [...idBinding]) {
      if (now - bind.lastSeen > tombstoneMs && !idReferenced(bid)) idBinding.delete(bid);
    }
    // QA3: rate-limit maps must not grow unbounded per address.
    for (const [fip, rec] of [...linkFailures]) if (now - rec.windowStart > 120000 && rec.lockedUntil < now) linkFailures.delete(fip);
    for (const [cip, rec] of [...linkChallenges]) if (now - rec.windowStart > 120000) linkChallenges.delete(cip);
    for (const [rk, rec] of [...rateBuckets]) if (now - rec.windowStart > 120000) rateBuckets.delete(rk); // SEC
    for (const [pip, rec] of [...pendingApprovals]) if (now - rec.at > 600000) pendingApprovals.delete(pip); // SEC
    // v48: receive-progress lifecycle. Entries whose reports stopped
    // flip to "interrupted" in the snapshot by themselves (see
    // rxSnapshot); here we only broadcast those flips and drop state
    // that can never move again — terminal entries after a grace
    // period, anything once its phone has been gone a while, and
    // ancient entries unconditionally. A transfer card must never
    // outlive its transfer.
    for (const [rkey, rec] of [...rxByIp]) {
      const m = rec.items;
      let dropped = false;
      for (const [name, e] of [...m]) {
        const age = now - e.at;
        const terminal = e.status === "failed" || e.status === "cancelled";
        const peerGone = rec.id ? !peerById.has(rec.id) : !peerByIp.has(rec.ip);
        if ((terminal && age > rxTerminalMs) || age > rxDropMs || (peerGone && age > 60000)) {
          m.delete(name);
          dropped = true;
        }
      }
      if (!m.size) {
        rxByIp.delete(rkey);
        rxSig.delete(rkey);
        if (dropped) emit({ type: "rx-progress", ip: rec.ip, id: rec.id, name: rec.name, items: [] });
      } else {
        const sig = JSON.stringify(rxSnapshot(rkey));
        if (sig !== rxSig.get(rkey)) {
          rxSig.set(rkey, sig);
          emit({ type: "rx-progress", ip: rec.ip, id: rec.id, name: rec.name, items: rxSnapshot(rkey) });
        }
      }
    }
    // v48: expire resumable-upload sessions idle past the TTL — the
    // partial file is deleted and the batch card released, so stale
    // sessions cannot pile up or block a future same-name upload.
    for (const [id, up] of [...uploads]) {
      if (up.updatedAt && now - up.updatedAt > sessionTtlMs) {
        try {
          fs.unlinkSync(up.partPath);
        } catch {}
        uploads.delete(id);
        batchRemove(id);
        saveSessions();
        dlog(`upload-expired id=${id} name=${up.name}`);
      }
    }
    // If the PC's LAN address changed (DHCP, sleep/wake, network switch),
    // re-announce on mDNS so phones find the PC at its new address.
    if (bonjour && mdnsService) {
      const ip = lanIp();
      if (ip !== lastLanIp) {
        const old = lastLanIp;
        lastLanIp = ip;
        dlog(`network-change ${old} -> ${ip}; re-announcing mDNS`);
        try {
          mdnsService.stop(() => {
            try {
              mdnsService = bonjour.publish({
                name: `OurDrop-${ownId.slice(0, 8)}`,
                type: "ourdrop",
                port: server.address().port,
                txt: mdnsTxt(),
              });
            } catch {}
          });
        } catch {}
      }
    }
  }, 1000);
  sweep.unref?.();

  return new Promise((resolve, reject) => {
    const tryPort = (pt) => {
      server.once("error", (e) => {
        if (e.code === "EADDRINUSE" && pt < port + 10) tryPort(pt + 1);
        else reject(e);
      });
      server.listen(pt, "0.0.0.0", async () => {
        dlog(`server-started port=${pt} ip=${lanIp()} device=${os.hostname()}`);
        const socketPeer = new Map(); // ws socket -> peer key
        ws = attachWebSocket(
          server,
          (ip, msg, socket) => {
            if (!ip) return;
            if (socket) {
              socket._odId = validId(msg?.id);
              socket._odKind = msg?.kind === "pc" || msg?.kind === "phone" ? msg.kind : null;
              socket._odLocalTrusted = isLocalIp(ip) && tokenOk(msg?.token);
            }
            const entry = notePeer(ip, { id: msg?.id || null, name: msg?.device || null, kind: msg?.kind || null, via: "ws" });
            if (entry && socket) socketPeer.set(socket, entry.key);
          },
          (socket) => {
            // Any WS frame (incl. auto-pong) keeps the session fresh.
            const key = socketPeer.get(socket);
            const entry = key ? peerByKey.get(key) : null;
            if (entry) {
              entry.lastSeen = Date.now();
              if (entry.state === "unresponsive") {
                entry.state = "active";
                dlog(`peer-active key=${entry.key} name=${entry.name} ip=${entry.ip} via=ws`);
                emit({ type: "peer-active", key: entry.key, ip: entry.ip, name: entry.name });
              }
            }
          },
          (socket) => {
            // The socket closed (OS-level event): if this peer has also
            // been silent on every other channel for a few seconds, it
            // is gone RIGHT NOW — do not wait for the sweep threshold.
            // (A WebView reload closes its socket too, but then the
            // phone's HTTP polls keep lastSeen fresh and this no-ops.)
            const key = socketPeer.get(socket);
            socketPeer.delete(socket);
            const entry = key ? peerByKey.get(key) : null;
            if (entry && entry.state === "active" && Date.now() - entry.lastSeen > 3000) {
              entry.state = "unresponsive";
              dlog(`peer-unresponsive key=${entry.key} name=${entry.name} ip=${entry.ip} via=ws-close`);
              emit({ type: "peer-unresponsive", key: entry.key, ip: entry.ip, name: entry.name, silentMs: Date.now() - entry.lastSeen });
            }
          }
        );
        if (advertise) {
          try {
            const { Bonjour } = await import("bonjour-service");
            bonjour = new Bonjour();
            mdnsService = bonjour.publish({
              name: `OurDrop-${ownId.slice(0, 8)}`,
              type: "ourdrop",
              port: pt,
              txt: mdnsTxt(),
            });
          } catch {}
        }
        startDiscovery();
        resolve({ server, port: pt, getSharedDir, ws, ownId, localToken: localTokenValue, getCode: () => connectCode, noteNearby });
      });
    };
    tryPort(port);
  });
}

// Standalone run: `node server/server.mjs`
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const baseDir = path.join(__dirname, "..");
  startServer({ baseDir }).then(({ port, localToken }) => {
    console.log(`\n  ${APP_NAME} is running!`);
    console.log(`  On this PC : http://127.0.0.1:${port}/#token=${localToken}`);
    console.log(`  On mobile  : http://${lanIp()}:${port}   (same Wi-Fi)\n`);
  });
}
