// v65 version scheme: public v65 everywhere, build 65.
import fs from "node:fs";
import { check } from "./helpers.mjs";
const S="OurDrop-Software-Project-65";
const main=fs.readFileSync(`${S}/ourdrop-app/electron/main.mjs`,"utf8");
const manifest=fs.readFileSync(`${S}/ourdrop/android/src-project/app/src/main/AndroidManifest.xml`,"utf8");
const pkg=JSON.parse(fs.readFileSync(`${S}/ourdrop-app/package.json`,"utf8"));
const server=fs.readFileSync(`${S}/ourdrop-app/server/server.mjs`,"utf8");
const m=main.match(/const OURDROP_BUILD = (\d+);/);
check("PC OURDROP_BUILD=65", !!m && Number(m[1])===65);
check("PC mine uses OURDROP_BUILD", main.includes("const mine = OURDROP_BUILD;"));
check("PC package version 65.0.0", pkg.version==="65.0.0");
check("PC popup current shows v65", main.includes('current: "v65"'));
check("Android versionCode 65", manifest.includes('android:versionCode="65"'));
check("Android versionName 65.0", manifest.includes('android:versionName="65.0"'));
check("discovery version 65, no leftover build field", server.includes("version: 65, classroom:") && !server.includes("build: 65") && !server.includes("version: 64"));
check("mDNS version 65", server.includes('version: "65"'));
check("info version 65", /version: 65,\s*\n\s*ownId/.test(server));
console.log("update-compare done");
