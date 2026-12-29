import fs from "node:fs"; import { check } from "./helpers.mjs";
const app=fs.readFileSync("OurDrop-Software-Project-67/ourdrop-app/src/App.tsx","utf8");
const css=fs.readFileSync("OurDrop-Software-Project-67/ourdrop-app/src/styles.css","utf8");
check("S3 collapsed shows first 6", app.includes("sendTargets.slice(0, 6)"));
check("S3 See more (N more)", app.includes("See more ({sendTargets.length - 6} more)"));
check("S3 expanded search box", app.includes('placeholder="Search devices"') && app.includes("picker.query"));
check("S3 Phones/PCs groups with counts", app.includes("Phones ({phones.length})") && app.includes("PCs ({pcs.length})"));
check("S3 Show less", app.includes("Show less"));
check("S3 search empty state", app.includes("No device matches your search."));
check("S3 buttons always visible (flex card, list scrolls, btns flex none)",
  css.includes(".pickerCard { display: flex; flex-direction: column;") &&
  css.includes(".pickerList { overflow-y: auto;") &&
  css.includes(".pickerBtns { margin-top: 14px; flex: none; }"));
check("S3 Select all/Cancel/Send present", app.includes(">Select all</button>") && app.includes(">Cancel</button>") && app.includes("}>Send</button>"));
console.log("step3 done");
