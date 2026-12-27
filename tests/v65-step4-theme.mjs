import fs from "node:fs"; import { check } from "./helpers.mjs";
const css=fs.readFileSync("OurDrop-Software-Project-65/ourdrop-app/src/styles.css","utf8");
const pickerCss=css.slice(css.indexOf("/* v65 picker"), css.indexOf("/* v65 picker device icon"));
check("S4 picker CSS uses theme vars only (no hard-coded colours)", !/#[0-9a-fA-F]{3,8}\b/.test(pickerCss) && !/rgba?\(/.test(pickerCss), pickerCss.match(/#[0-9a-f]+|rgba?\([^)]*\)/g)?.join(",")||"clean");
check("S4 card solid bg + text var (readable dark and light)", pickerCss.includes("background: var(--card-solid); color: var(--text);"));
check("S4 both themes define card-solid/text/border/muted/card2",
  ["dark","light"].every(t=>{const b=css.slice(css.indexOf(`[data-theme="${t}"]`));const blk=b.slice(0,b.indexOf("}"));
    return ["--card-solid","--text","--border","--muted","--card2","--card:"].every(v=>blk.includes(v));}));
check("S4 rowcard/search/checkDot theme-var based",
  /\.rowcard \{[^}]*background: var\(--card\); border: 1px solid var\(--border\)/.test(css) &&
  /\.modalInput \{[^}]*border: 1px solid var\(--border\)[^}]*color: inherit/.test(css));
console.log("step4 done");
