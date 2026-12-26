# OurDrop v63 — Source Recovery Notes

Recovered 2026-12-26. Rule followed throughout: theme, colours, animation and
design unchanged; only lost code recovered. Nothing was published or uploaded.

## What the base actually was
The supplied "Source Code v61" zip is v60 code (package.json 60.0.0, no
ShareActivity/ShareStore, no clipboard). Recovery therefore restored three
layers on top of it: v61 Share-menu sending, v62 clipboard sync, v63 clipboard
history delete/clear + re-send fix.

## Per-component recovery

### Exact plain source (from OurDrop-PC-v63.zip `resources/app/`)
- `ourdrop-app/server/server.mjs` — v63 exact (v62 clipboard store + routes
  `/api/clipboard`, `/api/clipboard-sync`; v63 `/api/clipboard-delete`,
  `/api/clipboard-clear`). Pure additions over base; nothing removed.
- `ourdrop-app/server/ws.mjs` — identical to base.
- `ourdrop-app/electron/main.mjs` — v63 exact (clipboard watcher, Electron 45
  async-clipboard hotfix).
- `ourdrop-app/electron/preload.cjs` — v63 exact (adds `copyText`).
- `electron/preview-preload.cjs` — identical to base.
- Version set to 63.0.0: `package.json`, `installer/OurDrop.nsi`
  (63.0.0.0 / 63.0.0), Android `versionCode 63 / versionName 63.0`
  (manifest, `app/build.gradle`, `build-manual.sh`) — decoded from the v63 APK
  with aapt2 (package `com.ourdrop.app`).

### Android Java (decompiled from v63 APK classes.dex with jadx 1.5.1)
Proof method: base Java was compiled → d8 → jadx and diffed jadx-vs-jadx, so
decompiler artifacts cancel out. Only `ReceiveService` and `WebViewActivity`
changed; `ShareActivity` + `ShareStore` are new; the other 11 classes are
identical. After integration the recovered tree was recompiled and
re-decompiled: 15/18 files identical to v63 decompile, remaining diffs are
compiler branch-layout polarity only (semantics identical).
- New `ShareActivity.java` + `ShareStore.java` (v61): SEND / SEND_MULTIPLE /
  ClipData URI collection, staging in `files/od_shares/` with index.json,
  progress UI, then opens WebViewActivity.
- `ReceiveService.java`: `pollClipboard()` — PC→phone clipboard (applies
  pc-origin latest item once, `clip_applied_id/ts`, `clip_remote_text`).
- `WebViewActivity.java`: bridge `listSharedFiles/ackSharedFile/copyToClipboard`,
  `/__odshare/<token>` serving, `maybePushSharedFiles()`,
  `maybeSyncPhoneClipboard()` (phone→PC), `UI_GEN` 33 → 36.
- **v63 re-send fix**: `ReceiveService.enqueueDownload(name, size, mtime)`
  dedupe guard changed from
  `if (dl.contains(key) || dl.contains(pairKey)) return;` to
  `if (dl.contains(key)) return;` — the stale `name|size` pair key was
  blocking every re-send of a once-received file.
- `AndroidManifest.xml`: ShareActivity (exported, SEND + SEND_MULTIPLE,
  mime `*/*`) added exactly as decoded; all else identical.
- New `res/layout/activity_share.xml`: reconstructed and verified
  attribute-by-attribute against the compiled layout. No other res changes
  from v61–v63 (no new strings/colours/styles/drawables).

### React UI (reconstructed from the minified v63 bundle)
Same bundle in APK and PC. All strings, class names, API calls and WS events
are bundle-exact; only original identifier names/comments are reconstructed.
- Clipboard view (nav: PC sidebar + drawer after Transfer History; phone
  bottom nav Home/Files/Clipboard/History/Devices), latest-item card with
  FROM PC / FROM PHONE badge, relative time, Copy and remove pills, history
  list with PC → PHONE / PHONE → PC badges, Clear all with inline confirm,
  phone-only "Send to PC" box, off-state card.
- Settings "Clipboard sync" On/Off card (exact PC/phone texts from bundle).
- Copy path: Electron `copyText` → Android `copyToClipboard` →
  `navigator.clipboard`. WS events clipboard / clipboard-settings /
  clipboard-delete / clipboard-clear handled.
- v61 Share handling in UI: `__odShared` drain, `/__odshare/<token>` fetch,
  waiting-for-connection state, ack on done/cancel.
- About version string `OurDrop v60` → `OurDrop v63`. No other UI diffs:
  full string/class/component diff vs base is clean beyond the above.
- Clipboard CSS: all 11 clip rules extracted verbatim from bundle CSS into
  `styles.css` (same position as bundle). Clipboard icon SVG extracted.

### Binary assets restored (missing from the supplied zip)
From the v63 APK/PC zip, cross-checked against Drive "Full Source Code v60"
zip (original uncrunched files used where available):
- `ourdrop-app/public/`: dev-photo.jpg, dev-photo-2.jpg, hero-3d.jpg,
  icon-192.png, icon-512.png, logo.png, project-artistre.png,
  project-breast-ai.png, project-zynox.png, fonts/GeneralSans-*.woff2 (4).
- `ourdrop-app/build/`: icon.png, icon.ico.
- Android `assets/fonts/`: Inter-Bold.ttf, Inter-Regular.ttf.
- Android `res/drawable-nodpi/`: dev_photo.png, dev_photo2.png,
  logo_splash.png, wave_a.png, wave_b.png.
- Android `res/drawable/keep_connected_art.png`, `res/font/general_sans_*.ttf` (4).
- Android `res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/` launcher PNGs (15).
- `ourdrop/android/libs/zxing-core-3.5.3.jar` (hash-identical to the v60
  full-source copy), `gradle/wrapper/gradle-wrapper.jar`,
  `ourdrop-app/REGRESSION.md` (from v60 full source).

## Verification (all local; no phone/PC live test possible here)
- PASS `npm install` + `npm run build` (tsc + vite). Built CSS is 36,403
  bytes — identical size to the v63 bundle CSS; clipboard strings present;
  JS bundle 477,904 vs 477,899 bytes in v63.
- PASS server clipboard API locally: GET/POST (pc+phone), delete, sync
  off (POST rejected 403 clipboard_disabled), sync on, clear; WS events
  clipboard/clipboard-delete/clipboard-settings/clipboard-clear emitted.
- PASS Android APK build via the project's own `build-manual.sh`
  (aapt2 → javac → d8 → zipalign → apksigner), signed with the original
  release keystore — signer certificate SHA-256 identical to the v63 APK,
  so it installs over the existing app. versionCode 63 / versionName 63.0.
- Rebuilt APK is 4,303,035 bytes — exactly the v63 APK's size. 72 of 81
  entries byte-identical; differences are the web bundle hash filenames
  (near-identical content), classes.dex (60 bytes smaller), manifest
  compileSdk stamp (built against android-35 platform locally; source
  still targets 34), one layout binary encoding, and signature files.
- NOT verified: live behaviour on Ali's phone/PC (clipboard sync, share
  sending, re-send) — that needs his device test. Design/theme/animation
  were not touched; UI strings/classes are bundle-exact.

## Honest limits
- Original variable names/comments in decompiled/reconstructed code
  (Android new code, React clipboard code) cannot be recovered from
  dex/minified bundle; they are written in the existing code style.
  Logic, strings, numbers, prefs keys and structure are exact as proven
  by the recompile/re-decompile diff and bundle string diff.
- `fetchHash` in api.ts is unused and absent from the bundle (tree-shaken);
  left as-is since absence does not prove removal from v63 source.
- README.md in the tree is still the v60 text (as in the supplied zip);
  it was not rewritten, since that would be a change beyond recovery.
- Keystore and its password are NOT in the source zip.

## QA re-check 2026-12-26 (Ali-requested, independent)
Everything changed was re-verified: exact-file identity, web build,
server clipboard API end-to-end, Electron syntax, Android rebuild,
UI/API/CSS review, zip contents, regression diff. One bug found and
fixed: `res/layout/activity_about.xml` still said "OurDrop v60"
(original v63 APK says v63); also `tools/exe-edit` version identity
and NSIS default payload/output names updated 60 -> 63. APK and
source zip rebuilt after the fix; rebuilt APK now has 73/81 entries
byte-identical to the original v63 APK (same total size 4,303,035).
