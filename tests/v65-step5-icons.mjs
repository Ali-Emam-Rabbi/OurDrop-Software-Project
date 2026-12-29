import fs from "node:fs"; import { check } from "./helpers.mjs";
const app=fs.readFileSync("OurDrop-Software-Project-67/ourdrop-app/src/App.tsx","utf8");
const css=fs.readFileSync("OurDrop-Software-Project-67/ourdrop-app/src/styles.css","utf8");
const picker=app.slice(app.indexOf("picker && (() =>"), app.indexOf("{toast &&"));
check("S5 picker uses clean tile + line icons", picker.includes('className="pickerIcon"') && picker.includes('"monitor"') && picker.includes('"phone"'));
check("S5 no emoji in picker", !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(picker));
const tile=css.slice(css.indexOf(".pickerIcon {"));
check("S5 tile plain theme-var, no gradient/cartoon fill", tile.includes("background: var(--card2)") && !tile.slice(0,400).includes("gradient"));
console.log("step5 done");
