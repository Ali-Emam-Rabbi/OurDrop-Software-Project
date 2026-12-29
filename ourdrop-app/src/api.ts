import { sha256OfBlob } from "./sha256";

export interface FileItem {
  name: string;
  size: number;
  mtime: number;
  origin?: string | null;
  outbox?: boolean;
}
export interface Info {
  app: string;
  device: string;
  ip: string;
  folder: string;
  port: number;
  approvalRequired?: boolean;
  youApproved?: boolean;
  /** The shared PC⇄phone display name (the PC hostname stays in `device`). */
  displayName?: string;
  nameTs?: number;
  /** True when the storage folder is one Windows protects with Controlled Folder Access. */
  protectedFolder?: boolean;
  version?: number;
  ownId?: string;
  ownName?: string;
  ips?: string[];
  clipboardAll?: boolean;
  classroom?: boolean;
  receiveOnly?: boolean;
  code?: string;
}
export interface Peer {
  ip: string;
  name?: string;
  ago: number;
  state?: string;
  id?: string | null;
  key?: string;
  kind?: string;
  approved?: boolean;
  classroom?: boolean;
  receiveOnly?: boolean;
}
export interface NearbyPc { id: string; name: string; ip: string; port: number; lastSeen?: number; classroom?: boolean; receiveOnly?: boolean; stale?: boolean; direction?: string }
export interface Delivery { id?: string; batchId?: string | null; fileId?: string | null; batchTotal?: number; targetId: string; targetName: string; name: string; path?: string; size: number; sent: number; status: string; started?: boolean; at: number; error?: string }
export interface DeliveryGroup { key: string; batchId?: string | null; fileId?: string | null; name: string; path?: string; size: number; total: number; delivered: number; failed: number; cancelled?: number; sending: number; at: number; archived?: number; sentBytes?: number; totalBytes?: number }
export interface NearbyInfo {
  ownId: string; ownName: string; code: string;
  classroom: boolean; receiveOnly: boolean; clipboardAll: boolean;
  nearby: NearbyPc[]; linked: NearbyPc[]; pending?: NearbyPc[]; deliveries: Delivery[]; deliveryGroups?: DeliveryGroup[];
}
export interface HistItem {
  name: string;
  size: number;
  dir: "sent" | "received";
  time: number;
  loc?: string;
  verified?: boolean;
  /** v65 grouped send: one history entry per file/batch, with a
      delivered summary (40/40, or 38/40 with 2 failed). */
  groupKey?: string;
  delivered?: number;
  failed?: number;
  cancelled?: number;
  total?: number;
}

export const fmtSize = (b: number) => {
  b = Math.max(0, Number(b) || 0); // v67: never "-1 B"
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + " GB";
  if (b >= 1048576) return (b / 1048576).toFixed(1) + " MB";
  if (b >= 1024) return (b / 1024).toFixed(0) + " KB";
  return b + " B";
};

// persistent device identity (sent on API calls so the PC can name peers)
export function deviceId(): string {
  // On Android the native side owns the identity: the SAME id the
  // ReceiveService uses, so upload origins and the service's
  // own-upload skip compare equal. Adopt it whenever the bridge is up.
  try {
    const native = (window as any).OurDropAndroid?.getDeviceId?.();
    if (typeof native === "string" && native) {
      if (localStorage.getItem("od_device_id") !== native) localStorage.setItem("od_device_id", native);
      return native;
    }
  } catch {}
  let id = localStorage.getItem("od_device_id");
  if (!id) {
    id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem("od_device_id", id);
  }
  return id;
}
export function deviceName(): string {
  // QA30: on Android the native side owns the stored name (same
  // SharedPreferences ReceiveService reads), defaulting to
  // manufacturer+model — web and native never flip-flop.
  try {
    const native = (window as any).OurDropAndroid?.getDeviceName?.();
    if (typeof native === "string" && native.trim()) return native.trim().slice(0, 40);
  } catch {}
  return localStorage.getItem("od_device_name") || ((window as any).OurDropAndroid ? "Android device" : "PC");
}
export function setDeviceName(n: string) {
  const v = n.trim().slice(0, 40);
  try { (window as any).OurDropAndroid?.setDeviceName?.(v); } catch {}
  if (v) localStorage.setItem("od_device_name", v);
  else localStorage.removeItem("od_device_name");
}
export const deviceKind = () => ((window as any).OurDropAndroid ? "phone" : "pc");
// QA20: percent-encode the name header (Bangla/emoji are not legal
// raw header values); the server decodes it.
// SEC: PC-local control token. In the Electron app it arrives
// via preload (never in the served bundle, so LAN phones never
// see it); standalone browser use bootstraps from the #token=
// fragment the server prints, then strips it from the URL.
export function localToken(): string {
  try {
    const t = (window as any).odDesktop?.getLocalToken?.();
    if (typeof t === "string" && t) return t;
  } catch {}
  try {
    const m = /[#&]token=([A-Za-z0-9]+)/.exec(location.hash || "");
    if (m) {
      sessionStorage.setItem("od_local_token", m[1]);
      history.replaceState(null, "", location.pathname + location.search);
      return m[1];
    }
    return sessionStorage.getItem("od_local_token") || "";
  } catch { return ""; }
}
const H = () => {
  const t = localToken();
  return { "x-od-device": encodeURIComponent(deviceName()), "x-od-id": deviceId(), "x-od-kind": deviceKind(), ...(t ? { "x-od-local-token": t } : {}) };
};

export async function fetchInfo(): Promise<Info> {
  const r = await fetch("/api/info", { headers: H() });
  // v54: an HTTP error (the offline origin, a proxy, a portal)
  // must count as "no session", exactly like a rejected fetch —
  // otherwise the dashboard would treat a dead origin as a live
  // PC and never show the Not connected state.
  if (!r.ok) throw new Error("info failed");
  return r.json();
}
/** Set the shared display name on the PC (latest-update-wins there).
 *  Resolves with the server's verdict — on a lost race, the current
 *  winning name/ts so the caller can converge to it. */
export async function postSharedName(
  name: string,
  ts: number,
): Promise<{ ok: boolean; name: string; ts: number }> {
  const r = await fetch("/api/name", {
    method: "POST",
    headers: { ...H(), "Content-Type": "application/json" },
    body: JSON.stringify({ name, ts }),
  });
  return r.json();
}
// ---- clipboard sync (v62; history delete/clear v63) ----
// The PC server is the single store: the last 20 items, newest
// first, each tagged with the device it came from. The on/off
// switch is a shared setting either device may flip.
export interface ClipItem {
  id: string;
  text: string;
  origin: "pc" | "phone";
  originId?: string | null;
  originName?: string;
  originKind?: string;
  ts: number;
}
export async function fetchClipboard(): Promise<{ enabled: boolean; allEnabled: boolean; items: ClipItem[] } | null> {
  try {
    const r = await fetch("/api/clipboard", { headers: H() });
    if (!r.ok) return null;
    const j = await r.json();
    return { enabled: j.enabled !== false, allEnabled: j.allEnabled !== false, items: Array.isArray(j.items) ? j.items : [] };
  } catch {
    return null;
  }
}
export async function postClipboard(
  text: string,
  origin: "pc" | "phone",
): Promise<{ ok: boolean; item?: ClipItem; error?: string }> {
  const r = await fetch("/api/clipboard", {
    method: "POST",
    headers: { ...H(), "Content-Type": "application/json" },
    body: JSON.stringify({ text, origin }),
  });
  return r.json().catch(() => ({ ok: false, error: "bad_response" }));
}
export async function deleteClipboardItem(id: string): Promise<boolean> {
  try {
    const r = await fetch("/api/clipboard-delete", {
      method: "POST",
      headers: { ...H(), "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.ok === true;
  } catch {
    return false;
  }
}
export async function clearClipboard(): Promise<boolean> {
  try {
    const r = await fetch("/api/clipboard-clear", {
      method: "POST",
      headers: { ...H(), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.ok === true;
  } catch {
    return false;
  }
}
/** Flip the shared clipboard-sync switch; resolves with the
 *  server's verdict (anything but an explicit false reads as on). */
export async function setClipboardSync(enabled: boolean): Promise<{ ok: boolean; enabled: boolean; error?: string }> {
  // v67: a 403 (approval / classroom) is a refusal, not a success.
  // The old "anything but false is on" read a refusal as ON and
  // the toast lied.
  try {
    const r = await fetch("/api/clipboard-sync", {
      method: "POST",
      headers: { ...H(), "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok !== true) return { ok: false, enabled: !enabled, error: j.error || "failed" };
    return { ok: true, enabled: j.enabled !== false };
  } catch {
    return { ok: false, enabled: !enabled, error: "network" };
  }
}
export async function fetchFiles(): Promise<FileItem[]> {
  const r = await fetch("/api/files", { headers: H() });
  const j = await r.json();
  // v54: the offline dashboard must render with every API call
  // failing — never let a non-array body (e.g. an error JSON from
  // a proxy or portal) reach state and crash the list renders.
  return Array.isArray(j) ? j : [];
}
export async function fetchPeers(): Promise<Peer[]> {
  try {
    const r = await fetch("/api/peers", { headers: H() });
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}
export async function deleteAllFiles(): Promise<{ deleted: number; failed: number }> {
  const r = await fetch("/api/files", { method: "DELETE", headers: H() });
  if (!r.ok) throw new Error("delete-all failed");
  return r.json();
}
export function deleteFile(name: string) {
  return fetch("/api/delete?name=" + encodeURIComponent(name), { method: "DELETE", headers: H() });
}
export async function fetchHash(name: string): Promise<string | null> {
  try {
    const r = await fetch("/api/hash?name=" + encodeURIComponent(name), { headers: H() });
    const j = await r.json();
    return j.sha256 || null;
  } catch {
    return null;
  }
}

// ---- approvals (PC-local UI only; server enforces) ----
export interface Approvals {
  required: boolean;
  pending: { ip: string; name: string }[];
  approved: string[];
}
export async function fetchApprovals(): Promise<Approvals | null> {
  try {
    const r = await fetch("/api/approvals", { headers: H() });
    if (!r.ok) return null;
    return r.json();
  } catch {
    return null;
  }
}
export async function approveIp(ip: string) {
  await fetch("/api/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...H() },
    body: JSON.stringify({ ip }),
  });
}
export async function setRequireApproval(on: boolean) {
  await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...H() },
    body: JSON.stringify({ require_approval: on }),
  });
}

// ---- transfer history ----
const HKEY = "od_history";
export function loadHistory(): HistItem[] {
  try {
    return JSON.parse(localStorage.getItem(HKEY) || "[]");
  } catch {
    return [];
  }
}
export function clearHistory() {
  localStorage.setItem(HKEY, "[]");
  window.dispatchEvent(new Event("od-history"));
}
export function addHistory(h: HistItem) {
  const list = loadHistory();
  list.unshift(h);
  localStorage.setItem(HKEY, JSON.stringify(list.slice(0, 200)));
  window.dispatchEvent(new Event("od-history"));
}
/** v65: update the grouped entry for a batch instead of adding one
    history row per student (2 files x 40 students = 2 entries). */
export function upsertHistory(h: HistItem) {
  if (!h.groupKey) { addHistory(h); return; }
  const list = loadHistory();
  const i = list.findIndex((x) => x.groupKey === h.groupKey);
  if (i >= 0) list[i] = { ...list[i], ...h };
  else list.unshift(h);
  localStorage.setItem(HKEY, JSON.stringify(list.slice(0, 200)));
  window.dispatchEvent(new Event("od-history"));
}

// ---- display name (personalises the dashboard welcome; stored only on
// this device, never sent anywhere) ----
const NAME_KEY = "od_display_name";
export function loadDisplayName(): string {
  try {
    return (localStorage.getItem(NAME_KEY) || "").trim();
  } catch {
    return "";
  }
}
export function saveDisplayName(n: string) {
  localStorage.setItem(NAME_KEY, n.trim());
  window.dispatchEvent(new Event("od-name"));
}

// ---- chunked, resumable upload ----
// Pause = stop sending (partial file stays on the server).
// Resume = ask the server how much it has, continue from there.
// Cancel = tell the server to delete the partial file.
// v48 reliability: sessions survive restarts on BOTH sides — the
// client re-attaches by session id, or by file identity when the id
// was lost (the server persists sessions and rebuilds the offset
// from the partial file). Every request has a timeout; a failed
// chunk retries with backoff after re-syncing to the server's true
// offset, so a Wi-Fi drop self-heals instead of freezing the card.
export class ChunkedUpload {
  id: string | null = null;
  sent = 0;
  hash: string | null = null;
  private ctl: AbortController | null = null;
  state: "idle" | "uploading" | "paused" | "done" | "error" | "cancelled" = "idle";
  /** Last time a chunk was confirmed by the server (UI stall hint). */
  lastActivity = 0;

  constructor(public file: File) {}
  private isCancelled() { return (this.state as string) === "cancelled"; }

  private timedCtl(ms: number) {
    const c = new AbortController();
    this.ctl = c;
    const t = window.setTimeout(() => {
      try {
        c.abort();
      } catch {}
    }, ms);
    return { signal: c.signal, done: () => window.clearTimeout(t) };
  }

  private async syncStatus(): Promise<boolean> {
    if (!this.id) return false;
    try {
      const r = await fetch("/api/upload/status?id=" + this.id, { headers: H() });
      if (!r.ok) return false;
      const j = await r.json();
      this.sent = j.received;
      return true;
    } catch {
      return false;
    }
  }

  private async tryResume(): Promise<boolean> {
    try {
      const r = await fetch("/api/upload/resume", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...H() },
        body: JSON.stringify({ name: this.file.name, size: this.file.size }),
      });
      if (!r.ok) return false;
      const j = await r.json();
      this.id = j.id;
      this.sent = j.received || 0;
      return true;
    } catch {
      return false;
    }
  }

  /** Attach to the server's session for this file: by id when we
   *  still have one, else by identity, else a fresh session. */
  private async attach() {
    if (this.isCancelled()) throw new Error("cancelled");
    if (this.id && (await this.syncStatus())) return;
    if (this.isCancelled()) throw new Error("cancelled");
    this.id = null;
    if (await this.tryResume()) return;
    if (this.isCancelled()) throw new Error("cancelled");
    const r = await fetch("/api/upload/init", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...H() },
      body: JSON.stringify({ name: this.file.name, size: this.file.size }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "init failed");
    this.id = j.id;
    this.sent = j.received || 0;
    if (this.isCancelled()) {
      // Cancel landed while init was in flight: remove the fresh
      // session instead of uploading into it.
      try { await fetch("/api/upload?id=" + this.id, { method: "DELETE", headers: H() }); } catch {}
      throw new Error("cancelled");
    }
  }

  private async sendRemaining(onProgress: (sent: number) => void) {
    const CHUNK = 4 * 1024 * 1024;
    let failures = 0;
    while (this.sent < this.file.size) {
      if (this.state !== "uploading") throw new Error("paused");
      const end = Math.min(this.sent + CHUNK, this.file.size);
      const blob = this.file.slice(this.sent, end);
      try {
        const { signal, done } = this.timedCtl(25000);
        let r: Response;
        let j: any = {};
        try {
          r = await fetch(`/api/upload/chunk?id=${this.id}&offset=${this.sent}`, {
            method: "POST",
            headers: H(),
            body: blob,
            signal,
          });
          j = await r.json().catch(() => ({}));
        } finally {
          done();
        }
        if (r.status === 409 && typeof j.received === "number") {
          // Our offset disagreed with the server's partial file —
          // adopt the server's truth and continue from there.
          this.sent = j.received;
          failures = 0;
          this.lastActivity = Date.now();
          onProgress(this.sent);
          continue;
        }
        if (r.status === 404) throw new Error("session-gone");
        if (!r.ok) throw new Error(j.error || "chunk failed");
        this.sent = j.received;
        failures = 0;
        this.lastActivity = Date.now();
        onProgress(this.sent);
      } catch (e: any) {
        if (this.state !== "uploading") throw e; // paused / cancelled
        if (e?.message === "session-gone" || e?.message === "approval_required") throw e;
        failures++;
        if (failures > 40) throw new Error("interrupted");
        await new Promise((res) => window.setTimeout(res, Math.min(8000, 500 * 2 ** Math.min(failures, 4))));
        if (this.state !== "uploading") throw new Error("paused");
        // The chunk may or may not have landed — re-sync before
        // retrying so bytes are never double-counted or skipped.
        await this.syncStatus();
      }
    }
  }

  async start(onProgress: (sent: number) => void): Promise<{ name: string; sha256: string | null; verified: boolean }> {
    let rounds = 0;
    for (;;) {
      if (this.isCancelled()) throw new Error("cancelled");
      await this.attach();
      if (this.isCancelled()) throw new Error("cancelled"); // v67 race
      this.state = "uploading";
      this.lastActivity = Date.now();
      try {
        await this.sendRemaining(onProgress);
      } catch (e: any) {
        if (e?.message === "session-gone" && ++rounds <= 3) {
          this.id = null; // re-attach (resume lookup or fresh) and continue
          continue;
        }
        throw e;
      }
      if (this.isCancelled()) throw new Error("cancelled");
      if (!this.hash) this.hash = await sha256OfBlob(this.file);
      if (this.isCancelled()) throw new Error("cancelled");
      const fr = await fetch("/api/upload/finalize", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...H() },
        body: JSON.stringify({ id: this.id }),
      });
      const fj = await fr.json().catch(() => ({}));
      if (this.isCancelled()) throw new Error("cancelled");
      if (fr.ok) {
        this.state = "done";
        return { name: fj.name, sha256: fj.sha256, verified: !!fj.sha256 && fj.sha256 === this.hash };
      }
      if (fj.error === "incomplete" && ++rounds <= 3) continue; // loop sends what is missing
      throw new Error(fj.error || "finalize failed");
    }
  }

  pause() {
    if (this.state === "uploading") {
      this.state = "paused";
      this.ctl?.abort();
    }
  }
  async cancel() {
    this.state = "cancelled";
    this.ctl?.abort();
    if (this.id) {
      try {
        await fetch("/api/upload?id=" + this.id, { method: "DELETE", headers: H() });
      } catch {}
    }
  }
}

/** Cancel a phone-side download from the PC transfer card (v48). */
export async function cancelRxDownload(name: string) {
  try {
    await fetch("/api/rx-cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...H() },
      body: JSON.stringify({ name }),
    });
  } catch {}
}

/**
 * Sends a file that exists as a filesystem path (native dialog picks,
 * drag & drop in the desktop app) WITHOUT copying it anywhere: the
 * file is registered in the server's outbox and the phone downloads
 * it straight from its original location. start() resolves once the
 * offer is live — the queue item then waits for the server's
 * "outbox-delivered" event (handled in App) to show delivery.
 * Pause withdraws the offer; Resume re-offers; Cancel withdraws.
 */
export class OutboxUpload {
  id: string | null = null;
  state: "idle" | "uploading" | "paused" | "done" | "error" | "cancelled" = "idle";
  offered = false;

  constructor(public path: string, public name: string, public size: number, public targets?: string[]) {}

  async start(_onProgress: (sent: number) => void): Promise<{ name: string; sha256: string | null; verified: boolean }> {
    const r = await fetch("/api/outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...H() },
      body: JSON.stringify({ items: [{ name: this.name, path: this.path }], targets: this.targets }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Could not offer the file");
    const res = Array.isArray(j.results) ? j.results[0] : null;
    if (!res || !res.ok) throw new Error((res && res.error) || "Could not offer the file");
    if (this.state === "cancelled" || this.state === "paused") {
      // v67: Cancel/Pause landed while the offer was registering;
      // withdraw it instead of leaving it live.
      try { await fetch("/api/outbox?name=" + encodeURIComponent(this.name), { method: "DELETE", headers: H() }); } catch {}
      throw new Error(this.state === "paused" ? "paused" : "cancelled");
    }
    this.offered = true;
    this.state = "done";
    return { name: res.name || this.name, sha256: null, verified: false };
  }

  pause() {
    this.state = "paused";
    if (this.offered) {
      this.offered = false;
      fetch("/api/outbox?name=" + encodeURIComponent(this.name), { method: "DELETE", headers: H() }).catch(() => {});
    }
  }

  async cancel() {
    this.state = "cancelled";
    if (this.offered) {
      this.offered = false;
      try {
        await fetch("/api/outbox?name=" + encodeURIComponent(this.name), { method: "DELETE", headers: H() });
      } catch {}
    }
  }
}

// ---- v64 multi-device (PC-local routes; server enforces) ----
export async function fetchNearby(): Promise<NearbyInfo | null> {
  try {
    const r = await fetch("/api/nearby", { headers: H() });
    if (!r.ok) return null;
    return r.json();
  } catch { return null; }
}

/** Per-student rows for one delivery group (live + archived
 *  failed), fetched on expand so counts and Re-send stay correct
 *  past the nearby detail slice and past eviction. */
export async function fetchDeliveryItems(batchId: string | null | undefined, name: string, key?: string): Promise<Delivery[]> {
  try {
    const q = new URLSearchParams();
    if (batchId) q.set("batchId", batchId);
    if (name) q.set("name", name);
    if (key) q.set("key", key);
    const r = await fetch("/api/delivery-items?" + q.toString(), { headers: H() });
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch { return []; }
}
async function postLocal(path: string, body: any): Promise<any> {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", ...H() }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}
export const connectByCode = (code: string, ip?: string) => postLocal("/api/connect", { code, ip });
export const discoverPcs = () => postLocal("/api/discover", {});
export const refreshCode = () => postLocal("/api/code-refresh", {});
export const setClassroom = (enabled: boolean, receiveOnly: boolean) => postLocal("/api/classroom", { enabled, receiveOnly });
export const setClipboardAll = (enabled: boolean) => postLocal("/api/clipboard-all", { enabled });
export const approveAll = () => postLocal("/api/approve-all", {});
export const setServerDeviceName = (name: string) => postLocal("/api/device-name", { name });
export const sendToPc = (targets: NearbyPc[], items: { name: string; path: string }[]) =>
  postLocal("/api/send-to-pc", { targets, items });
/** v67: cancel PC/classroom sends (one delivery, one group, or all). */
export const cancelDelivery = (sel: { id?: string; key?: string; all?: boolean }) =>
  postLocal("/api/delivery-cancel", sel);
/** v67: Receive Cancel all (phone downloads + incoming uploads). */
export async function cancelAllReceive() {
  await Promise.allSettled([
    fetch("/api/rx-cancel", { method: "POST", headers: { "Content-Type": "application/json", ...H() }, body: JSON.stringify({ all: true }) }),
    fetch("/api/upload-cancel-all", { method: "POST", headers: { "Content-Type": "application/json", ...H() }, body: JSON.stringify({}) }),
  ]);
}

// ---- WebSocket live events ----
export type WsEvent = { type: string; [k: string]: any };
export function connectWs(onEvent: (e: WsEvent) => void, onState: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry: number = 0;
  const open = () => {
    if (closed) return;
    try {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${location.host}/ws`);
    } catch {
      schedule();
      return;
    }
    ws.onopen = () => {
      onState(true);
      retry = 0;
      ws?.send(JSON.stringify({ device: deviceName(), id: deviceId(), kind: deviceKind(), token: localToken() || undefined }));
    };
    ws.onmessage = (m) => {
      try {
        onEvent(JSON.parse(m.data));
      } catch {}
    };
    ws.onclose = () => {
      onState(false);
      schedule();
    };
    ws.onerror = () => {
      try {
        ws?.close();
      } catch {}
    };
  };
  const schedule = () => {
    if (closed) return;
    retry = window.setTimeout(open, Math.min(15000, 1500 + retry * 0 + 2000));
  };
  open();
  return () => {
    closed = true;
    window.clearTimeout(retry);
    try {
      ws?.close();
    } catch {}
  };
}
