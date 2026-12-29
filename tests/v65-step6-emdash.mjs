import fs from "node:fs"; import path from "node:path"; import { check } from "./helpers.mjs";
const app = fs.readFileSync("OurDrop-Software-Project-67/ourdrop-app/src/App.tsx", "utf8");
// QA fix: ALL App.tsx text (UI strings and comments) em dash free.
check("S6 App.tsx whole file has zero em dashes", !app.includes("—"), "count=" + (app.match(/—/g) || []).length);
const picker = app.slice(app.indexOf("picker && (() =>"), app.indexOf("{toast &&"));
check("S6 picker subtitle uses middle dot", picker.includes('"Phone"} · {t.ip}'));
// Native Android + Electron UI strings: em dash inside a quoted
// string counts; comments do not.
function quotedEmDashes(file) {
  const t = fs.readFileSync(file, "utf8"); let instr = false, esc = false, cnt = 0;
  for (const ch of t) {
    if (instr && ch === "—") cnt++;
    if (esc) esc = false;
    else if (ch === "\\" && instr) esc = true;
    else if (ch === '"') instr = !instr;
    else if (ch === "\n") instr = false;
  }
  return cnt;
}
function walk(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []);
}
const java = walk("OurDrop-Software-Project-67/ourdrop/android/src-project/app/src/main/java", ".java");
const res = walk("OurDrop-Software-Project-67/ourdrop/android/src-project/app/src/main/res", ".xml");
check("S6 native Android UI strings zero em dashes",
  [...java, ...res].reduce((a, f) => a + quotedEmDashes(f), 0) === 0,
  java.length + " java, " + res.length + " xml");
check("S6 Electron UI strings zero em dashes",
  quotedEmDashes("OurDrop-Software-Project-67/ourdrop-app/electron/main.mjs") === 0);
console.log("step6 done");
