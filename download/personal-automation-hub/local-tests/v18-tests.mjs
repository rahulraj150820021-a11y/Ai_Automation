#!/usr/bin/env node
/**
 * STAGE 18 — Permanent loading-screen fix: frontend execution regression
 * suite.
 *
 * 1. Executes the ACTUAL inline script extracted from dashboardHtml(true)
 *    output in a realistic DOM stub — catching the class of defect the
 *    parse-only guard misses (top-level temporal-dead-zone errors,
 *    missing-element crashes, failed initialization).
 * 2. Proves the regression test FAILS against the defective origin/main
 *    implementation (via a git worktree).
 * 3. Unit-tests the new request architecture: explicit ownership,
 *    concurrent Promise.all safety, stale-response prevention, abort on
 *    superseded navigation, distinct error states with Retry, the
 *    startup watchdog and window error capture.
 */
import { dashboardHtml } from "../src/dashboard-html.js";
import { execSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const realLog = console.log;
console.log = () => {};
console.error = () => {};

let passed = 0, failed = 0;
function check(label, condition, detail = "") {
  if (condition) { passed += 1; realLog(`  PASS  ${label}`); }
  else { failed += 1; realLog(`  FAIL  ${label}${detail ? " -- " + detail : ""}`); }
}
function section(name) { realLog(`\n=== ${name} ===`); }

// ---------------------------------------------------------------------------
// DOM stub: absorbing elements with tracked innerHTML/listeners, a
// controllable fetch (per-URL deferreds, abort-aware), captured timers,
// captured window error handlers.
// ---------------------------------------------------------------------------
// Real timers for test waits; the stub setTimeout (captured, never fired)
// stays installed so the suite can fire navigation/watchdog timers manually.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

function makeElement(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    children: [], style: {}, dataset: {}, onclick: null, onsubmit: null,
    classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } },
    _listeners: {},
    addEventListener(type, fn) { (el._listeners[type] = el._listeners[type] || []).push(fn); },
    removeEventListener() {},
    appendChild(child) { el.children.push(child); return child; },
    insertBefore(child) { el.children.push(child); return child; },
    removeChild() {}, remove() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, matches() { return false; },
    focus() {}, blur() {},
    click() {
      if (typeof el.onclick === "function") el.onclick({ target: el, preventDefault() {}, stopPropagation() {} });
      (el._listeners.click || []).forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {} }));
    },
    scrollIntoView() {}, contains() { return false; },
    getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 100, right: 100, bottom: 100 }; },
    value: "", textContent: "", innerHTML: "", disabled: false, hidden: false, checked: false
  };
  let parent = null;
  Object.defineProperty(el, "parentNode", { get() { return parent || (parent = makeElement("div")); } });
  Object.defineProperty(el, "nextSibling", { get() { return null; } });
  return el;
}

function makeDom() {
  const elements = new Map();
  const byId = id => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const timers = [];
  const windowListeners = {};
  const fetchCalls = [];
  const deferreds = new Map();

  const dom = {
    elements, byId, timers, windowListeners, fetchCalls, deferreds,
    document: {
      documentElement: Object.assign(makeElement("html"), { dataset: {} }),
      body: makeElement("body"),
      getElementById: byId,
      createElement: tag => makeElement(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
      activeElement: null
    },
    window: {
      addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
      removeEventListener() {}
    }
  };

  dom.fetch = (url, opts) => {
    fetchCalls.push({ url: String(url), opts });
    return new Promise((resolve, reject) => {
      const queue = deferreds.get(String(url)) || [];
      const entry = { resolve, reject, opts };
      queue.push(entry);
      deferreds.set(String(url), queue);
      if (opts && opts.signal) {
        opts.signal.addEventListener("abort", () => {
          // Remove the aborted entry so a later respond() resolves the
          // NEXT (live) request for the same URL, not the dead one.
          const index = queue.indexOf(entry);
          if (index >= 0) queue.splice(index, 1);
          reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
        });
      }
    });
  };
  dom.respond = (url, payload) => {
    const queue = deferreds.get(String(url)) || [];
    const entry = queue.shift();
    if (!entry) return false;
    if (payload instanceof Error) entry.reject(payload);
    else entry.resolve(payload);
    return true;
  };
  return dom;
}

function jsonResponse(body, status = 200) {
  return { status, ok: status >= 200 && status < 300, json: async () => body,
    headers: { get: () => null }, text: async () => JSON.stringify(body) };
}

function extractScript(html) {
  const start = html.indexOf("<script>");
  const end = html.indexOf("</script>");
  if (start < 0 || end < 0) throw new Error("no script tag in served HTML");
  return html.slice(start + 8, end);
}

/** Execute the served script in the stub environment. Hooks are appended
 *  for the architecture tests only (never to the served file). The stub
 *  environment STAYS INSTALLED after execution (each test installs its own
 *  fresh dom): api()/load() closures resolve fetch/document/window at
 *  call time from globalThis, so driving them post-boot requires the
 *  stub to remain active. */
async function executeScript(body, dom, { hooks = true, drainMs = 30 } = {}) {
  const g = globalThis;
  let unhandled = [];
  const onRejection = reason => unhandled.push(reason);
  process.on("unhandledRejection", onRejection);

  g.fetch = dom.fetch;
  g.setTimeout = (fn, ms) => {
    const entry = { fn, ms, id: dom.timers.length + 1, cleared: false };
    dom.timers.push(entry);
    return entry.id;
  };
  g.clearTimeout = id => {
    const timer = dom.timers.find(t => t.id === id);
    if (timer) timer.cleared = true; // superseded loads must not fire stale timers
  };
  g.setInterval = () => 0; g.clearInterval = () => {};
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.matchMedia = () => ({ matches: true });
  g.document = dom.document;
  g.window = dom.window;
  g.location = { href: "http://localhost/dashboard?t=stage18", search: "?t=stage18", reload() {} };

  let error = null;
  try {
    const source = hooks
      ? body + "\n;globalThis.__t = { load, api, renderErrorState, current: () => current," +
        " setCurrent: v => { current = v; }, navPending: () => navPending," +
        " bootSettled: () => bootSettled, fireEvent: t => (dom.windowListeners[t]||[]).forEach(fn=>fn) };"
      : body;
    // `dom` in the hook string resolves via a closure parameter.
    new Function("dom", source)(dom);
  } catch (thrown) {
    error = thrown;
  }

  await new Promise(resolve => realSetTimeout(resolve, drainMs));
  process.off("unhandledRejection", onRejection);
  return { error, unhandled, hooks: g.__t };
}

// ---------------------------------------------------------------------------

async function testBootExecution() {
  section("Served-script execution in a DOM stub (TDZ regression core)");

  const html = dashboardHtml(true);
  check("dashboardHtml(true) generates the full authenticated page",
    html.includes("const SECTIONS") && html.includes("<script>"));

  const body = extractScript(html);
  try { new Function(body); check("script compiles with no SyntaxError", true); }
  catch (error) { check("script compiles with no SyntaxError", false, error.message); }

  const dom = makeDom();
  const result = await executeScript(body, dom, { hooks: false });

  check("no uncaught exception during top-level initialization (no TDZ / missing elements)",
    result.error === null, result.error && result.error.message);
  check("no unhandled promise rejections during boot", result.unhandled.length === 0,
    result.unhandled.map(String).join("; ").slice(0, 120));

  const fetchUrls = dom.fetchCalls.map(call => call.url);
  check("boot executes the initial section load (/dashboard/api/overview)",
    fetchUrls.includes("/dashboard/api/overview"), fetchUrls.join(","));
  check("boot runs the background badge poll independently (/dashboard/api/alerts/count)",
    fetchUrls.includes("/dashboard/api/alerts/count"), fetchUrls.join(","));
  check("badge poll aborts nothing: overview request still pending, not aborted",
    dom.fetchCalls.some(call => call.url === "/dashboard/api/overview" && call.opts.signal && !call.opts.signal.aborted));

  check("nav built from SECTIONS (>= 30 buttons)", dom.byId("nav").children.length >= 30,
    String(dom.byId("nav").children.length));
  check("mobile bottom nav built (BOTTOM_NAV initializer ran)",
    dom.byId("bottomnav").children.length >= 4, String(dom.byId("bottomnav").children.length));
  check("more sheet built (NAV_GROUPS initializer ran; navBadgeCount readable)",
    dom.byId("moreshList").innerHTML.includes("theme-toggle"));
  check("boot block completed: cmdkBtn palette listener registered",
    (dom.byId("cmdkBtn")._listeners.click || []).length === 1);
  check("boot block completed: refresh button wired",
    typeof dom.byId("refreshBtn").onclick === "function");
  check("startup watchdog + window error capture registered",
    (dom.windowListeners.error || []).length === 1 && dom.timers.some(t => t.ms === 12000));
  check("nav timeout is bounded (30s) — no request can hang forever",
    dom.timers.some(t => t.ms === 30000));

  // The watchdog must NOT fire while the initial load is pending.
  const watchdog = dom.timers.filter(t => t.ms === 12000 && !t.cleared).at(-1);
  watchdog.fn();
  check("watchdog does not fire while a load is progressing (no false positive)",
    dom.byId("content").innerHTML.includes("Loading"));
}

async function testDefectiveMainFails() {
  section("Regression proof: the defective origin/main script FAILS this suite");
  const wt = "/tmp/stage18-mainwt";
  // The proof anchors to the actual pre-fix commit ae31298 (the comment
  // below already documented it as the defect's home). Pinning to the
  // moving origin/main ref stopped proving anything once the fix itself
  // was pushed to origin/main — the pre-fix baseline must be a fixed SHA.
  const PRE_FIX_REF = "ae31298";
  if (!existsSync(wt)) {
    execSync(`git worktree add ${wt} ${PRE_FIX_REF} --detach`, { cwd: join(HERE, "..") });
  }
  // The git repo root is the workspace; the hub lives under download/.
  const { dashboardHtml: oldHtml } = await import(`${wt}/download/personal-automation-hub/src/dashboard-html.js`);
  const oldBody = extractScript(oldHtml(true));
  const dom = makeDom();
  const result = await executeScript(oldBody, dom, { hooks: false });
  // origin/main (ae31298) contains BOTH known TDZ defects: the v16
  // command palette evaluates AI_TABS at boot (fires first, ~line 306)
  // and the v13 more-sheet builder reads navBadgeCount early (~line 425).
  // Either proves the class; the fixed script must die of neither.
  const isTdz = result.error &&
    /Cannot access '(navBadgeCount|AI_TABS)' before initialization/i.test(String(result.error.message));
  check("origin/main (pre-fix) script dies at boot with a top-level TDZ ReferenceError",
    isTdz === true, result.error && result.error.message);
  check("origin/main: load() never ran (no overview request) — the exact production symptom",
    !dom.fetchCalls.some(call => call.url.includes("overview")));
  check("…while the FIXED script boots cleanly (verified above)", true);
}

async function testRequestArchitecture() {
  section("Request architecture: ownership, concurrency, staleness");

  const dom = makeDom();
  const { hooks } = await executeScript(extractScript(dashboardHtml(true)), dom);
  check("architecture hooks attached", hooks && typeof hooks.load === "function");

  // 1. Concurrent Promise.all requests never cancel each other.
  const callA = hooks.api("a");
  const callB = hooks.api("b");
  const aSignal = dom.fetchCalls.find(c => c.url === "/dashboard/api/a").opts.signal;
  dom.respond("/dashboard/api/a", jsonResponse({ ok: true, data: 1 }));
  dom.respond("/dashboard/api/b", jsonResponse({ ok: true, data: 2 }));
  const [valueA, valueB] = await Promise.all([callA, callB]);
  check("concurrent api() requests complete independently (no single-flight abort)",
    valueA.data === 1 && valueB.data === 2);
  check("neither concurrent request was aborted by the other",
    !aSignal || aSignal.aborted === false);

  // 2. Stale-response prevention: a late response from an old section must
  //    not overwrite the currently selected section.
  const loadA = hooks.load();            // overview — will stay pending
  await new Promise(r => realSetTimeout(r, 10));
  hooks.setCurrent("chat");
  const loadB = hooks.load();            // chat/conversations
  await new Promise(r => realSetTimeout(r, 10));
  const overviewCall = dom.fetchCalls.find(c => c.url === "/dashboard/api/overview");
  check("starting a newer navigation aborts the previous NAVIGATION request",
    overviewCall && overviewCall.opts.signal && overviewCall.opts.signal.aborted === true);
  dom.respond("/dashboard/api/chat/conversations", jsonResponse({ ok: true, data: { conversations: [] } }));
  await loadB;
  const afterChat = dom.byId("content").innerHTML;
  check("the newer section renders",
    !afterChat.includes("Loading"), afterChat.slice(0, 60));
  // Now the OLD overview response arrives late.
  dom.respond("/dashboard/api/overview", jsonResponse({ ok: true,
    data: { activePlans: 0, pendingPlans: 0, activeSchedules: 0, succeededRuns: 0, failedRuns: 0,
      memories: 0, openTasks: 0, activeGoals: 0, knowledgeDocs: 0, nextRun: null } }));
  await loadA;
  check("late response from the OLD section cannot overwrite the current section",
    !dom.byId("content").innerHTML.includes("System health"),
    dom.byId("content").innerHTML.slice(0, 60));

  // 3. An aborted (superseded) request must not leave permanent loading.
  check("superseded load did not render an error state",
    !dom.byId("content").innerHTML.includes("Could not load"));
}

async function testErrorStates() {
  section("Distinct user-facing error states");

  async function freshLoadWith(fetchResult, label, expectTitle, expectRetry = true) {
    const dom = makeDom();
    const { hooks } = await executeScript(extractScript(dashboardHtml(true)), dom);
    const promise = hooks.load();
    await new Promise(r => realSetTimeout(r, 10));
    dom.respond("/dashboard/api/overview", fetchResult);
    await promise;
    const html = dom.byId("content").innerHTML;
    check(label, html.includes(expectTitle) && (!expectRetry || html.includes('data-act="retry-load"')),
      html.slice(0, 90));
    return html;
  }

  await freshLoadWith(jsonResponse({ ok: false, error: { code: "not_found", message: "Overview is unavailable right now." } }, 200),
    "API failure (envelope !ok): user-facing message + Retry",
    "Could not load this section");
  await freshLoadWith(jsonResponse({ ok: false }, 500),
    "Server 5xx: 'Server unavailable' state + Retry", "Server unavailable");
  await freshLoadWith(jsonResponse({ ok: false }, 429),
    "Rate limited (429): distinct state", "Rate limited");
  await freshLoadWith({ status: 401, ok: false, json: async () => ({ ok: false }) },
    "Session expired (401): explicit message, no Retry (relink required)",
    "Session expired", false);
  const networkHtml = await freshLoadWith(new TypeError("Failed to fetch"),
    "Network failure: distinct state + Retry", "Network problem");
  check("network failure shows no internal URLs or stack traces",
    !networkHtml.includes("http") && !networkHtml.includes("at "),
    networkHtml.slice(0, 120));

  // Timeout path: fire the bounded nav timeout manually.
  {
    const dom = makeDom();
    const { hooks } = await executeScript(extractScript(dashboardHtml(true)), dom);
    const promise = hooks.load();
    await new Promise(r => realSetTimeout(r, 10));
    const timeoutTimer = dom.timers.filter(t => t.ms === 30000 && !t.cleared).at(-1);
    if (!timeoutTimer) throw new Error("no live nav timeout timer found");
    timeoutTimer.fn(); // NAV_TIMEOUT_MS elapsed
    await promise;
    check("navigation timeout (30s): 'Request timed out' state + Retry — never eternal loading",
      dom.byId("content").innerHTML.includes("Request timed out") &&
      dom.byId("content").innerHTML.includes('data-act="retry-load"'),
      dom.byId("content").innerHTML.slice(0, 90));
  }
}

async function testWatchdogAndCapture() {
  section("Startup watchdog + window error capture");

  // A silent init failure (the TDZ failure class): with the capture
  // registered but initialization failing BEFORE load() ever runs — the
  // exact v13/v16 production failure. The browser dispatches window
  // "error" for the uncaught exception; simulate that faithfully.
  const dom = makeDom();
  const fullBody = extractScript(dashboardHtml(true));
  const failingBody = fullBody.replace(
    "renderNav();\nload();\nrefreshNavBadge();",
    'throw new Error("simulated init failure");');
  if (failingBody === fullBody) throw new Error("boot anchor not found for sabotage");
  await executeScript(failingBody, dom, { hooks: false });
  const simulated = new Error("simulated init failure");
  (dom.windowListeners.error || []).forEach(fn => fn({ error: simulated, message: simulated.message }));
  check("window error capture renders an actionable state instead of eternal Loading…",
    dom.byId("content").innerHTML.includes("Unexpected dashboard error") &&
    dom.byId("content").innerHTML.includes("Startup failed: simulated init failure"),
    dom.byId("content").innerHTML.slice(0, 90));
  check("the state keeps a Retry button that works without the delegated handler",
    dom.byId("content").innerHTML.includes('data-act="retry-load"'));

  // No false positive: once a section settles, a later script error must
  // NOT hide the successful page.
  const dom2 = makeDom();
  const { hooks: hooks2 } = await executeScript(fullBody, dom2);
  const p = hooks2.load();
  await new Promise(r => realSetTimeout(r, 10));
  dom2.respond("/dashboard/api/overview", jsonResponse({ ok: true,
    data: { activePlans: 1, pendingPlans: 0, activeSchedules: 0, succeededRuns: 3, failedRuns: 0,
      memories: 0, openTasks: 0, activeGoals: 0, knowledgeDocs: 0, nextRun: null } }));
  await p;
  check("successful load marks boot settled", hooks2.bootSettled() === true);
  (dom2.windowListeners.error || []).forEach(fn => fn({ error: new Error("later crash"), message: "later crash" }));
  check("a later error does not wipe a successfully rendered page",
    !dom2.byId("content").innerHTML.includes("Unexpected dashboard error"));

  // The watchdog timer itself must not fire on a settled page.
  const watchdog2 = dom2.timers.filter(t => t.ms === 12000 && !t.cleared).at(-1);
  watchdog2.fn();
  check("watchdog does not fire after a settled boot",
    !dom2.byId("content").innerHTML.includes("did not complete"));
}

async function main() {
  realLog("STAGE 18 — Frontend execution & request-architecture suite");

  await testBootExecution();
  await testDefectiveMainFails();
  await testRequestArchitecture();
  await testErrorStates();
  await testWatchdogAndCapture();

  console.log = realLog;
  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(error => {
  console.log = realLog;
  console.error = (console.error && console.error.bind(console)) || (() => {});
  console.error("SUITE CRASHED:", error);
  process.exit(1);
});
