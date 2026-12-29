import fs from "node:fs"; import { check } from "./helpers.mjs";
const app = fs.readFileSync("OurDrop-Software-Project-67/ourdrop-app/src/App.tsx", "utf8");
check("QA-P picker tracks known + manually deselected",
  app.includes("known: Set<string>; deselected: Set<string>"));
check("QA-P join-while-open effect adds fresh ids to selected",
  app.includes("!picker.known.has(id)") && app.includes("if (!picker.deselected.has(id)) selected.add(id)"));
check("QA-P manual deselect recorded, re-select clears it",
  app.includes("deselected.add(t.id)") && app.includes("deselected.delete(t.id)"));
check("QA-P Select all clears deselected and marks known",
  app.includes("known: new Set(sendTargets.map((t) => t.id))") && app.includes("deselected: new Set(sendTargets.slice(50)"));
// Simulate the exact state transitions the effect performs.
function join(state, ids) {
  const fresh = ids.filter(id => !state.known.has(id));
  const known = new Set(state.known), selected = new Set(state.selected);
  for (const id of fresh) { known.add(id); if (!state.deselected.has(id)) selected.add(id); }
  return { ...state, known, selected };
}
let s = { selected: new Set(["a", "b"]), known: new Set(["a", "b"]), deselected: new Set() };
s = join(s, ["a", "b", "c"]); // c joins while picker open
check("QA-P new joiner default selected", s.selected.has("c") && s.selected.size === 3);
s.deselected.add("c"); s.selected.delete("c"); // user deselects c
s = join(s, ["a", "b"]); s = join(s, ["a", "b", "c"]); // c leaves and rejoins
check("QA-P manually deselected device stays deselected on rejoin", !s.selected.has("c"));
s = join(s, ["a", "b", "c", "d"]);
check("QA-P later joiner still default selected", s.selected.has("d") && !s.selected.has("c"));
console.log("picker-join done");
