# OurDrop v64 — multi-device update

Built 2026-12-26 from the recovered v63 source, step by step with a
simulation test at every step. Theme, colours, animation, layout and
existing behaviour are unchanged: `styles.css` differs from v63 by
exactly one rule (`.modalCard` gains `max-height: 90dvh; overflow:
auto` so the device picker scrolls with 15–20 devices — QA fix),
new UI reuses existing cards/rows/segmented toggles/modal classes,
and with one device connected the Send flow is exactly the old
no-extra-click flow. **Not device-tested** — Ali's phone/PC test is the
final proof. Nothing was published or uploaded anywhere.

## The 10 updates

1. **Multi-phone target select** — Send with 2+ devices opens a picker
   (tick one, some, or "Select all"). Offers are per-target: only
   selected phones see/download the file, each selected phone gets its
   own copy, the offer clears only when every target delivered. No
   more first-grab.
2. **PC to PC** — PCs discover each other on the same network (mDNS +
   lightweight UDP announce every 5 s, event/slow-timer only), appear
   under Devices → Connect another PC with real names, and send
   directly PC→PC (chunked upload to that PC's shared folder).
   Any-to-any among 2 PCs + laptop.
3. **Short connect code** — each PC shows a 6-digit code in Devices.
   It changes on every start, every 15 minutes, and with "New code".
   Type it on the other PC to connect; pairing approval still applies.
   Manual address entry kept as fallback. **The code is never
   broadcast** (not in UDP announce, mDNS TXT, or the nearby list —
   a broadcast code would authenticate nothing) and, since QA
   round 2, **never sent to a candidate PC either**: connecting
   proves knowledge of the code with a SPAKE2 PAKE exchange
   (fresh ephemeral keys per candidate, mutual confirmation), so
   a rogue nearby PC captures nothing reusable or
   offline-brute-forceable and gets only one online guess per
   attempt. Wrong-code guesses are rate-limited (10/min per
   address).
   Nearby PCs are listed by name only — there is no one-click
   connect; you type that PC's code.
4. **Classroom mode** — teacher PC: Devices → Classroom mode On.
   Students join with the code, "Approve all" approves everyone at
   once, teacher sends to all at once from Home, and Devices →
   Deliveries shows per-student Received / Sending % / Failed with
   Re-send for anyone missing. "Receive only" stops students sending
   to the teacher and turns clipboard off in class — it does **not**
   block a student's own phone taking the file from their own PC
   (teacher → student PC → own phone chain works while still
   connected to the teacher; the Send picker separates phone/teacher).
5. **Clipboard to all devices** — Settings → "Clipboard to all
   devices" (default On). Phone→phone copy now sets the other phone's
   system clipboard; PC copy goes to all phones. Clipboard text is
   **not** sent between PCs. Off = a phone's copy is not pushed to
   other phones; only the old paired PC⇄phone behaviour. Clipboard history shows which device
   each item came from. **Deliberate preservation:** the Windows
   clipboard is still never changed automatically — PC items land in
   the Clipboard view and only the Copy button changes it, exactly as
   v63 designed. Say the word if PC auto-apply is wanted instead.
6. **Per-device names** — Settings → Device Name on each phone/PC
   (defaults: PC hostname, phone manufacturer+model — never identical
   generics). Names show in the picker, Devices, progress and
   clipboard origin.
7. **Same-name + same-size bug fixed** — resume lookup now matches the
   same device; two devices sending same-name+same-size different
   files at once both arrive intact (simulated, SHA-verified).
8. **Ethernet "no connection" banner fixed** — the PC now advertises
   its Ethernet address first and ignores Wi-Fi/virtual/APIPA
   addresses when choosing the QR/address, so cable + Wi-Fi together
   shows the reachable address. Workaround no longer needed.
9. **Progress shows the device** — send rows show "To <name>",
   receiving card shows "From <names>", deliveries are per device.
10. **Scale** — simulated below, including 20 PCs.

## Test evidence (simulation, this machine)

216 checks, all passing (57 original + 57 QA-round + 61 QA-round-2 + 41 QA-round-3), run step by step:

- Interface ranking: Ethernet > Wi-Fi, virtual/APIPA excluded (4).
- Per-target offers, send-to-all offers, clipboard origin identity,
  same-name corruption fix, resume isolation (15).
- Code link, PC→PC direct send + delivery tracking, classroom
  receive-only + clipboard-off, classroom chain to own phone (12).
- v63 regression: phone⇄PC send/receive, legacy offer, clipboard
  sync/delete/clear/off, approval gate, delete, re-send same file
  (15).
- **20-PC stress (Ali's question): 20 students joined the teacher PC
  by code, send-to-all delivered to 20/20 with SHA-256 intact
  (2 MB file, ~0.4 s on localhost), clipboard reached 20/20, 10
  simultaneous uploads OK, teacher still responsive — no crash, no
  error, no code cap.** Real Wi-Fi will be slower (shared bandwidth)
  but nothing in the app limits device count (9).
- QA round (57 checks, `tests/qa-fixes.mjs`): same-IP isolation,
  impersonation rejected, rx-progress spoof rejected, DownloadManager
  delivery clears the offer, delivered target cannot re-download,
  range-coverage delivery, caps rejected instead of silent drops,
  changed-source 409, code absent from announce/mDNS/nearby +
  connect-by-code candidate trial + wrong-code lockout, link
  poisoning blocked (pending until approval), approve-all
  pending-only, classroom kind-spoof blocked, WLAN ranking, Bangla
  name header round-trip, upload-session ownership, clipboard
  cross-origin dedupe, missing-file failed delivery, chunk
  no-progress abort, linked-PC expiry, picker/modal UI checks.
- QA round 3 (41 checks, `tests/qa3-fixes.mjs`): fresh-id/ownId
  classroom bypass blocks with teacher phone unaffected, clipboard
  origin spoof + duplicate-header identity, rotation invalidates
  pending link sessions, session replay/flood, rate-limit lockout,
  whitespace targets, suffix/invalid Range, bad chunk offsets and
  sizes, tombstone boundary, enx/wlx ranking, grapheme truncation.
- QA round 2 (61 checks, `tests/qa2-fixes.mjs`): code-changed
  event carries no code, rogue-candidate capture/replay/clear-code
  rejection + manual-address connect, impersonator upload/clipboard/
  delete/name blocks, headerless classroom bypass blocks with
  teacher phone unaffected, empty/invalid targets rejected +
  delivered not resurrected, headerless same-IP one-at-a-time
  delivery, id tombstone after peer-gone extended by offer
  reference, re-link field-rewrite blocked, oversize chunk +
  received-jump + finalize-size-lie failures, wlp*/Wi-Fi-Direct
  ranking, emoji-safe name truncation, idsig exclusion.
- Web build passes; CSS bundle 36.43 kB (v63 36.40 kB — the one
  modal-scroll rule), theme otherwise untouched.
- APK: versionCode 64 / 64.0, signer certificate identical to v63 —
  installs over v63 without data loss.

## Performance (Ali's constraint)

Discovery is mDNS (event-driven) + one small UDP broadcast every 5 s;
linked-PC heartbeat every 5 s only for linked PCs; no new phone
polling (existing polls reused). Idle server measured 10 s:
**v63 ~0.100% CPU / 66.5 MB RSS vs v64 ~0.100% CPU / 66.6 MB RSS** —
near-identical (both at the measurement floor).

## QA round fixes (2026-12-26, after first v64 build)

An adversarial QA pass live-reproduced 30 bugs in the new v64 code;
all 30 are fixed in this build, smallest-fix style, no design/theme/
layout change except the one modal-scroll CSS rule above, and the 5
known v63 bugs Ali said to leave are still untouched. Summary:
per-target offers are now isolated per device even behind one IP,
device ids are bound to their registering IP, receive-progress and
delete routes can no longer spoof/withdraw other devices' offers,
DownloadManager and Range downloads mark delivery correctly,
already-delivered targets cannot re-download, caps error instead of
silently dropping, changed source files are refused, the connect
code is no longer broadcast (typed-code candidate trial + rate
limit, rename re-publishes mDNS), unapproved linkers stay pending
and cannot overwrite a linked id, classroom receive-only/clipboard
rules use the server's device record (not a spoofable header) and
cover chunk/finalize and clipboard delete/clear/sync, approve-all
only approves devices that actually asked, clipboard dedupe is
cross-origin, upload sessions are owner-only, interface ranking
treats WLAN as Wi-Fi, PC→PC sends verify target identity, abort on
no progress, run max 4 in parallel and record missing-file
failures, linked PCs expire after ~3 missed identity-checked
heartbeats, discovery input is validated/capped and announced only
on LAN interfaces, Bangla/emoji device names survive headers
(web/Android/Electron/server all encode/decode), the picker cannot
broadcast from a stale selection and scrolls at 20 devices,
receive-progress merges per device with names, pathless files are
blocked to PC-only targets with a toast, the clipboard-all toggle
reverts on failure, duplicate/unapproved targets are deduped/
excluded, phone progress says "To PC", dead-target re-send toasts,
device name can be cleared to default (40-char field, one toast),
receive-only teacher PCs are labelled and deselected by default,
"Send to all" is now "Select all", and the phone's stored device
name is shared between web Settings and native code.

## QA round 2 fixes (2026-12-26, after QA-round build)

A second adversarial pass live-reproduced 11 more bugs in the v64
code; all 11 are fixed in this build, smallest-fix style, no
design/theme/layout change, and the 5 known v63 bugs Ali said to
leave are still untouched:

1. The code-rotation WebSocket event no longer carries the code
   itself (WS is unauthenticated; the UI only used it as a refresh
   trigger — verified in App.tsx).
2. The typed code is never sent to candidate PCs. Link uses a
   SPAKE2 PAKE proof (P-256, fresh ephemeral per candidate,
   single-use 30 s session, mutual confirmation, rate limit
   preserved; manual address + code uses the same mechanism).
   A plain HMAC of a 6-digit code would be offline-brute-forceable,
   so it was not used. A rogue candidate captures nothing it can
   replay or brute-force; it gets one online guess per attempt.
   Residual: a rogue that impersonates the teacher in discovery
   can still relay a live attempt in real time (it never learns
   the code, and pairing approval still applies) — discovery
   itself is unauthenticated, as before.
3. An impersonator (known device id from a different address) is
   blocked from upload sessions (chunk/status/finalize/delete/
   resume), clipboard read/post/origin, downloads, deletes,
   delete-all, name changes and link attempts; upload ownership
   also checks the session/bound address.
4. Classroom receive-only/clipboard rules also block headerless
   requests from a known student-PC address (linked, pending, or
   registered PC peer). The teacher's own phone (own id, different
   address) and the student's own-phone chain are unaffected.
5. Present-but-empty/non-array/invalid offer targets are rejected
   (400) instead of widening to a legacy broadcast; absent targets
   still means legacy. A legacy re-offer no longer widens or
   resurrects a delivered targeted offer, and the delivered check
   runs before the legacy visibility return.
6. One headerless (DownloadManager) download marks only the first
   undelivered same-address target delivered; the next download
   marks the next.
7. The device-id↔address binding is now a tombstone kept 60 s
   after last contact (the 20 s peer-gone sweep no longer deletes
   it) and longer while an offer/upload still references the id.
8. A same-address re-link refreshes liveness only — it cannot
   silently rewrite the linked/pending record's name, port,
   classroom or receive-only fields (heartbeat still updates
   name/labels from the verified peer).
9. Received bytes are capped at file size: oversize chunks are
   rejected and rolled back, a peer reporting a received-jump
   fails the delivery, and "delivered" requires finalize to
   confirm the exact size.
10. Interface ranking: Linux `wlp*`/`wlo*` count as Wi-Fi, Windows
    "Local Area Connection* N" (Wi-Fi Direct) is no longer ranked
    as Ethernet, and device-name truncation is by code points so
    emoji surrogate pairs are never split.
11. The source zip no longer contains `OurDrop.apk.idsig` (build
    output removed after APK build and excluded in the zip).

## QA round 3 fixes (2026-12-26, after QA-round-2 build)

A third adversarial pass re-probed the round-2 fixes from new
angles (round-2 fixes themselves held: replay, rate limit,
tombstone, headerless one-at-a-time delivery, re-link rewrite,
oversize chunk) and live-reproduced more bugs in the v64 code;
all fixed in this build, smallest-fix style, no design/theme/
layout change, and the 5 known v63 bugs Ali said to leave are
still untouched:

1. Classroom receive-only could be bypassed from the student PC's
   own address by inventing a fresh "phone" device id. Now any id
   from a known student-PC address is blocked (a phone sharing
   that exact address via NAT is indistinguishable and blocked
   too; the teacher's phone has its own address and still works,
   and the student's own-phone chain talks to their own PC).
2. Claiming this PC's own device id from the LAN (it is public
   via /api/info and discovery) bypassed classroom rules; it is
   now treated as impersonation. The real owner only presents it
   from loopback. Device ids with illegal characters (e.g. a
   joined duplicate header) are no longer identities.
3. Clipboard origin is derived server-side: a headerless/remote
   caller can no longer post as this PC (origin id/name spoof).
4. Rotating the connect code now invalidates link sessions
   issued under the old code (previously a session challenged
   before rotation still completed within its 30 s life), and a
   challenge flood can no longer evict another PC's pending
   session (per-address session cap; global cap rejects).
5. Remote display-name change, file delete, delete-all and hash
   now require pairing approval (and obey classroom
   receive-only); a far-future name timestamp can no longer lock
   the shared name. Note: if approval is switched on after a
   phone paired, that phone must be approved once before it can
   delete — the pending-approval prompt covers this.
6. Whitespace-padded offer targets are normalized (they silently
   matched no device); suffix Range requests serve the last
   bytes (previously the first); invalid Range, negative/NaN/
   fractional chunk offsets and negative/unsafe upload sizes are
   rejected cleanly instead of 500s or stuck sessions.
7. Linux `enx*` (USB Ethernet) ranks as wired and `wlx*` (USB
   Wi-Fi) as Wi-Fi; device-name truncation is by grapheme
   cluster so ZWJ/flag emoji are never split; rate-limit maps
   are pruned.

## Security round (Ali approved items 1, 2, 3 — 2026-12-26)

Security audit first (hacker / AI-agent on the same Wi-Fi), discussed
with Ali, then only the approved items fixed. Item 4 (approval
default) unchanged by Ali's decision; item 5 (fake-PC pinning +
encryption) left for later discussion.

1. **Crash fixes** — a single malformed unauthenticated request
   (`GET http://[`) crashed the PC app (URL parse before the handler
   try); downloading a subfolder of the shared folder crashed it
   (EISDIR, unhandled stream error); downloading a 0-byte file also
   crashed it. All fixed + headers-safe error handling; subfolders
   can no longer be trashed via the file-delete route either.
2. **Clipboard WS leak + memory exhaustion** (two of the five
   previously-left v63 bugs, now authorised): WebSocket events are
   filtered per socket — unapproved, classroom-blocked, impersonator
   and loopback-without-token sockets receive no clipboard text,
   delivery records or approval prompts; foreign-Origin sockets are
   rejected. Request bodies are size-capped per route (16 KB
   default, 768 KB clipboard, 1 MB send/outbox) with 413 past the
   cap; an 8 MB body no longer buffers in memory. The other three
   left bugs (settings-toggle 403 lie, Bangla 100 KB char/byte,
   share-stuck) remain untouched.
3. **CSRF / info leak / flood batch** — PC-local control now needs
   loopback **and** a per-boot secret token held only by the
   Electron UI (preload) and main process; a malicious website in
   the browser can no longer turn approval off, approve devices,
   register/send local files, or inject clipboard. Standalone
   browser use bootstraps via the `#token=` URL the server prints.
   `/api/info` no longer leaks folder path / LAN IPs / boot id to
   the LAN; unapproved devices see an empty file/peer list.
   Flood caps: peers, new-peer rate, approval prompts, WS
   connections/frame size/rate/backpressure, upload sessions,
   clipboard/rx rate, offers, send queue, discovery replies,
   nearby-per-IP, HTTP connections/header timeout, hash cache.
   mDNS service name no longer embeds the Windows hostname.

Behaviour note: loopback is no longer auto-approved when pairing
approval is ON (that was the website hole) — the PC's own UI uses
the token, phones/PCs approve as before. Tests: new
`tests/security-fixes.mjs` 33/33; full suite **249/249 pass**
(216 previous + 33 security), idle CPU 0.100% = v63, styles.css
still exactly one line vs v63. Residual risks (item 5, later):
traffic is plaintext on the LAN, a fake PC can impersonate a
paired PC name when the real PC is off, approval is IP-based and
permanent once granted, received executables open without an
extra warning.

## Honest limits / flagged changes

- **Discovery could not be observed in this VM** (no LAN
  broadcast/multicast loopback): code-connect was tested end-to-end
  via the manual-address fallback and via seeded discovery
  candidates, and discovery uses standard mDNS TXT + UDP
  broadcast/query (neither carries the connect code). First real test: two PCs on Ali's
  network — if the other PC does not appear under Devices within a
  few seconds, use code + address, and tell Spark.
- The original PC payload contained **no node_modules**, so the
  bonjour (mDNS) import silently failed in the v63 PC build. The v64
  PC payload now includes bonjour-service + its small dependencies
  (~0.4 MB) so discovery actually works on PC. This is a packaging
  addition, flagged here, not a behaviour change.
- `OurDrop.exe` version stamp: the resedit tool was not present in
  the recovered tree, so the exe file-properties stamp may still read
  63.0.0; the app itself, installer and About all say 64.
- Classroom receive-only blocks student **PCs** sending to the
  teacher; a phone uploading directly to the teacher PC is still
  governed by pairing approval only (teacher's own phone keeps
  working in class).
- Of the 5 known v63 bugs Ali said to leave, the two security
  ones were fixed in the security round above at his approval;
  the other three remain untouched.
- Linux .deb built last from the final fixed payload
  (`ourdrop_64.0.0_amd64.deb`, Electron 45.2.3 Linux x64 runtime,
  checksum-verified; package contents + payload hashes verified,
  GUI not run in this VM).

## Deliverables

- `OurDrop-Software-Project-64-source.zip` — full source (no
  keystore/password, no node_modules/build outputs)
- `OurDrop-v64.apk` — Android, installs over v63
- `OurDrop-Setup-v64.exe` — Windows installer
- `OurDrop-PC-v64.zip` — portable PC build
- `V64-NOTES.md` — this file

## Post-release fix (2026-12-27, Ali's device screenshot)

- **Duplicate picker entry fixed:** one connected phone appeared
  twice in "Send to..." ("Android device" + "OPPO CPH1937", same
  IP). Cause: DownloadManager downloads are headerless, creating a
  generic IP-only peer, while the native service sends `x-od-id`,
  creating the real id-keyed peer; the two never merged. Server
  `notePeer()` now folds the id-less generic entry away once the
  id-keyed peer is present, headerless requests refresh the
  id-keyed peer, and the picker dedupes same ip+kind preferring
  the real name. Two real devices at one IP (both with ids) stay
  separate.
- **"Start with Windows" now defaults OFF** for fresh installs
  (Ali's instruction); turn it on in Settings if wanted. Existing
  stored preferences are respected. Tray/background running
  (minimize to tray) stays default ON as before.
- **Device Name in Settings is now read-only** (Ali's
  instruction); only "Your Display Name" can be changed.
  Same version 64 / versionCode 64 — no v65.
- **New rotating taglines** under "Share Files" for v64
  (PC ⇄ PC, multi-device, classroom, clipboard sync);
  existing lines and animation unchanged.
- Tests: new `tests/dup-peer-fix.mjs` 10/10; full suite 259/259.
- Not yet published: GitHub release / Drive still carry the
  previous build until Ali says to replace.
