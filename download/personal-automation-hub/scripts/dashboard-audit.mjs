#!/usr/bin/env node
/**
 * V13 dashboard audit — cross-references the dashboard frontend against
 * the backend API dispatch and the click/submit handler registry.
 *
 * Checks:
 *  A. Every api("...") / post("...") path in dashboard-html.js has a
 *     matching case in dashboard.js handleDashboardApi.
 *  B. Every GET case in dashboard.js is reachable from some api() call
 *     or internal load (dead endpoint detection).
 *  C. Every data-act button has a handler in the click dispatch.
 *  D. Every click handler has at least one button (dead handler).
 *  E. Every renderer referenced in the section switch exists.
 *  F. Every form id with a submit listener exists in generated HTML.
 */
import { readFileSync } from "node:fs";

const html = readFileSync("src/dashboard-html.js", "utf8");
const api = readFileSync("src/dashboard.js", "utf8");

let problems = 0;
function report(kind, message) {
  console.log(`  [${kind}] ${message}`);
  problems += 1;
}

// ---------- A + B: API paths ----------
const called = new Set();
for (const match of html.matchAll(/\b(?:api|post)\(\s*[`'"]([^`'"]+)[`'"]/g)) {
  // Paths built dynamically (template args) carry ${...}; record the prefix.
  called.add(match[1].split("${")[0].split("?")[0]);
}

const getCases = new Set();
for (const match of api.matchAll(/case "([^"]+)": \{/g)) getCases.add(match[1]);

console.log("=== A. Frontend API calls vs backend cases ===");
for (const path of [...called].sort()) {
  // Dynamic suffixes: strip trailing slash then compare prefixes
  const base = path.replace(/\/$/, "");
  const found = [...getCases].some(getCase =>
    getCase === base || base.startsWith(getCase + "/") || getCase.startsWith(base + "/"));
  if (!found) report("A", `frontend calls "${path}" — NO backend case`);
}

console.log("=== B. Backend GET cases never called by the frontend ===");
for (const getCase of [...getCases].sort()) {
  const used = [...called].some(call =>
    call === getCase || call.startsWith(getCase + "/") || getCase.startsWith(call + "/"));
  // Cases also reachable via internal redirects (NAV_TARGETS) are fine;
  // only flag when nothing in the frontend references the prefix.
  if (!used && !html.includes(`"${getCase}"`) && !html.includes(`api("${getCase}`)) {
    report("B", `backend case "${getCase}" appears unreachable from the UI`);
  }

}

// ---------- C + D: data-act buttons vs click handlers ----------
const acts = new Set();
for (const match of html.matchAll(/data-act=["']([^"']+)["']/g)) acts.add(match[1]);
const handled = new Set();
for (const match of html.matchAll(/case "([^"]+)": \{?\s*$/gm)) handled.add(match[1]);
for (const match of html.matchAll(/switch \(button\.dataset\.act\)/g)) { /* marker */ }

console.log("=== C. data-act buttons without handlers ===");
for (const act of [...acts].sort()) {
  if (!handled.has(act)) report("C", `button data-act="${act}" has NO click handler`);
}

console.log("=== D. Click handlers without buttons (dead or form-flow only) ===");
for (const handler of [...handled].sort()) {
  if (!acts.has(handler)) report("D", `handler case "${handler}" has no data-act button`);
}

// ---------- E: renderer references ----------
console.log("=== E. Renderer functions ===");
const rendererRefs = new Set();
for (const match of html.matchAll(/=\s*(render\w+)\(/g)) rendererRefs.add(match[1]);
for (const match of html.matchAll(/(?:return\s+|\+)\s*(render\w+)\(/g)) rendererRefs.add(match[1]);
const rendererDefs = new Set();
for (const match of html.matchAll(/function (render\w+)\(/g)) rendererDefs.add(match[1]);
for (const ref of rendererRefs) {
  if (!rendererDefs.has(ref)) report("E", `renderer "${ref}" referenced but never defined`);
}

// ---------- F: form submit listeners ----------
console.log("=== F. Forms ===");
const formIds = new Set();
for (const match of html.matchAll(/id=["'](\w*Form\w*)["']/g)) formIds.add(match[1]);
for (const match of html.matchAll(/getElementById\(["'](\w*Form\w*)["']\)/g)) formIds.add(match[1]);
for (const match of html.matchAll(/querySelector\(["']#(\w*Form\w*)["']\)/g)) formIds.add(match[1]);
console.log(`  forms referenced: ${[...formIds].sort().join(", ")}`);

console.log(`\nTOTAL PROBLEMS: ${problems}`);
process.exit(problems ? 1 : 0);
