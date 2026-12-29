// v67 version scheme: public v67 everywhere, build 67.
import fs from "node:fs";
import { check } from "./helpers.mjs";
const S="OurDrop-Software-Project-67";
const main=fs.readFileSync(`${S}/ourdrop-app/electron/main.mjs`,"utf8");
const manifest=fs.readFileSync(`${S}/ourdrop/android/src-project/app/src/main/AndroidManifest.xml`,"utf8");
const pkg=JSON.parse(fs.readFileSync(`${S}/ourdrop-app/package.json`,"utf8"));
const server=fs.readFileSync(`${S}/ourdrop-app/server/server.mjs`,"utf8");
const m=main.match(/const OURDROP_BUILD = (\d+);/);
check("PC OURDROP_BUILD=67", !!m && Number(m[1])===67);
check("PC mine uses OURDROP_BUILD", main.includes("const mine = OURDROP_BUILD;"));
check("PC package version 67.0.0", pkg.version==="67.0.0");
check("PC popup current shows v67", main.includes('current: "v67"'));
check("Android versionCode 67", manifest.includes('android:versionCode="67"'));
check("Android versionName 67.0", manifest.includes('android:versionName="67.0"'));
check("discovery version 67, no leftover build field", server.includes("version: 67, classroom:") && !server.includes("build: 67") && !server.includes("version: 64"));
check("mDNS version 67", server.includes('version: "67"'));
check("info version 67", /version: 67,\s*\n\s*ownId/.test(server));
console.log("update-compare done");
