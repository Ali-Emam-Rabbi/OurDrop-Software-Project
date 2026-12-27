import fs from "node:fs"; import { check } from "./helpers.mjs";
const app=fs.readFileSync("OurDrop-Software-Project-65/ourdrop-app/src/App.tsx","utf8");
check("S10 default selection = all targets incl receive-only",
  app.includes('setPicker({ selected: new Set(sendTargets.map((t) => t.id)), known:'));
check("S10 Select all = all targets incl receive-only",
  app.includes('selected: new Set(sendTargets.map((t) => t.id)), known:') && app.includes('deselected: new Set() })}>Select all</button>'));
check("S10 no receive-only exclusion filter left in picker", !app.includes("filter((t) => !t.receiveOnly)"));
check("S10 receive-only label still shown", app.includes("Receive only (classroom)"));
console.log("step10 done");
