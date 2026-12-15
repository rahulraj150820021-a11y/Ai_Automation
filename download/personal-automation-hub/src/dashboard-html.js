// =====================================================================
// DASHBOARD HTML (standalone module)
// =====================================================================
// The complete single-page dashboard: markup, styles and the client
// application (sections, renderers, forms, action delegation). Served by
// the worker with per-session tokens; all data flows through
// /dashboard/api/* with CSRF protection (see the worker's dashboard
// request handler). Pure function: no imports, no side effects.

export function dashboardHtml(authorized) {
  const body = authorized ? `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Personal Automation Hub — Control Center</title>
<style>
:root{--bg:#0e131f;--card:#161d2e;--card2:#1c2540;--text:#e8ecf4;--muted:#8b96ab;--accent:#4f8cff;--ok:#2ecc71;--warn:#e6a23c;--bad:#e05252;--radius:.7rem;--line:#222b40;--shadow:rgba(0,0,0,.5)}
html[data-theme="light"]{--bg:#f2f5fa;--card:#ffffff;--card2:#e8edf5;--text:#1a2233;--muted:#5b6678;--accent:#2f6fe4;--ok:#188a47;--warn:#9a6a0c;--bad:#c23b3b;--line:#dce2ec;--shadow:rgba(20,30,60,.18)}
@media (prefers-color-scheme: light){
  html:not([data-theme="dark"]):not([data-theme="light"]){--bg:#f2f5fa;--card:#ffffff;--card2:#e8edf5;--text:#1a2233;--muted:#5b6678;--accent:#2f6fe4;--ok:#188a47;--warn:#9a6a0c;--bad:#c23b3b;--line:#dce2ec;--shadow:rgba(20,30,60,.18)}
}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);line-height:1.55}
a{color:var(--accent)}
button{font:inherit}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.layout{display:flex;min-height:100vh}
aside{width:230px;flex:0 0 auto;background:var(--card);padding:1rem .7rem;display:flex;flex-direction:column;gap:.15rem;position:sticky;top:0;height:100vh;overflow-y:auto}
aside h1{font-size:1rem;padding:.2rem .4rem 1rem}
aside .health{font-size:.72rem;color:var(--muted);padding:.1rem .4rem .8rem;cursor:pointer;background:none;border:0;text-align:left}
aside nav{display:flex;flex-direction:column;gap:.1rem}
aside nav button{display:flex;align-items:center;gap:.5rem;padding:.45rem .6rem;border:0;border-radius:.45rem;background:transparent;color:var(--text);font-size:.85rem;cursor:pointer;text-align:left}
aside nav button:hover{background:var(--card2)}
aside nav button.active{background:var(--accent);color:#fff}
main{flex:1 1 auto;min-width:0;padding:1rem;max-width:1100px;margin:0 auto;width:100%}
main header{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;padding:.2rem 0 1rem}
main h2{font-size:1.15rem;flex:1 1 auto}
.hbtn{padding:.4rem .8rem;border:0;border-radius:.5rem;background:var(--card);color:var(--text);font-size:.8rem;cursor:pointer}
.hbtn:hover{background:var(--card2)}
#toast{position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);max-width:min(92vw,34rem);background:var(--card2);border-radius:.6rem;padding:.7rem 1rem;font-size:.85rem;display:none;z-index:10;box-shadow:0 .3rem 1.2rem var(--shadow)}
#toast.error{color:var(--bad)}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:.6rem;padding-bottom:1rem}
.stat{background:var(--card);border-radius:var(--radius);padding:.8rem}
.stat .num{font-size:1.35rem;font-weight:700}
.stat .label{color:var(--muted);font-size:.72rem}
.tablewrap{overflow-x:auto;background:var(--card);border-radius:var(--radius)}
table{width:100%;border-collapse:collapse;font-size:.82rem;min-width:540px}
th,td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:.7rem;text-transform:uppercase}
.badge{display:inline-block;padding:.08rem .5rem;border-radius:1rem;font-size:.7rem;font-weight:600}
.b-ok{background:rgba(46,204,113,.15);color:var(--ok)}
.b-warn{background:rgba(230,162,60,.15);color:var(--warn)}
.b-bad{background:rgba(224,82,82,.15);color:var(--bad)}
.b-muted{background:rgba(139,150,171,.15);color:var(--muted)}
.b-info{background:rgba(79,140,255,.15);color:var(--accent)}
.rowbtns button{margin:.15rem .25rem .15rem 0;padding:.28rem .6rem;border:0;border-radius:.45rem;font-size:.72rem;cursor:pointer;color:#fff}
.r-ok{background:var(--ok)}.r-bad{background:var(--bad)}.r-warn{background:var(--warn)}.r-accent{background:var(--accent)}.r-muted{background:#4a556c}
.note{color:var(--muted);font-size:.78rem;padding:.5rem 0}
.loading,.err{padding:1.2rem;color:var(--muted);font-size:.9rem}
.err{color:var(--bad)}
form.card{background:var(--card);border-radius:var(--radius);padding:1rem;display:grid;gap:.7rem;margin-bottom:1rem}
form.card .row{display:grid;gap:.7rem;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
label{font-size:.78rem;color:var(--muted);display:block;padding-bottom:.2rem}
input,select{width:100%;padding:.5rem .6rem;border-radius:.5rem;border:1px solid #2a3550;background:#0d1322;color:var(--text);font-size:.85rem}
textarea{width:100%;min-height:3.2rem;padding:.5rem .6rem;border-radius:.5rem;border:1px solid #2a3550;background:#0d1322;color:var(--text);font-size:.85rem;resize:vertical}
.submit{justify-self:start;padding:.5rem 1rem;border:0;border-radius:.5rem;background:var(--accent);color:#fff;font-size:.85rem;cursor:pointer}
.submit.danger{background:var(--bad)}
.pager{display:flex;gap:.5rem;align-items:center;padding:.6rem 0}
.pager button{padding:.3rem .8rem;border:0;border-radius:.45rem;background:var(--card);color:var(--text);cursor:pointer;font-size:.8rem}
.pager button:disabled{opacity:.4;cursor:default}
.switch{display:inline-flex;align-items:center;gap:.4rem}

/* ---- v10: AI Control Center tabs ---- */
.tabs{display:flex;gap:.25rem;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:0 0 .8rem;scrollbar-width:thin}
.tabs .tab{flex:0 0 auto;padding:.45rem .8rem;border:0;border-radius:2rem;background:var(--card);color:var(--muted);font-size:.8rem;cursor:pointer;white-space:nowrap;min-height:44px}
.tabs .tab:hover{background:var(--card2);color:var(--text)}
.tabs .tab.active{background:var(--accent);color:#fff}
.ccard{background:var(--card);border-radius:var(--radius);padding:.9rem;margin-bottom:.8rem}
.ccard h3{font-size:.92rem;padding-bottom:.4rem}
.kv{display:grid;grid-template-columns:1fr;gap:.25rem;font-size:.8rem}
.kv div{display:flex;justify-content:space-between;gap:.6rem}
.kv span{color:var(--muted)}
details.collapse{background:var(--card);border-radius:var(--radius);margin-bottom:.7rem;overflow:hidden}
details.collapse summary{padding:.75rem .9rem;cursor:pointer;font-size:.85rem;font-weight:600;list-style:none;min-height:44px;display:flex;align-items:center}
details.collapse summary::-webkit-details-marker{display:none}
details.collapse summary::after{content:"▾";margin-left:auto;color:var(--muted);transition:transform .15s}
details.collapse[open] summary::after{transform:rotate(180deg)}
details.collapse .body{padding:0 .9rem .9rem}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:.7rem;padding-bottom:1rem}
.card-unit{background:var(--card);border-radius:var(--radius);padding:.8rem;font-size:.8rem}
.card-unit .title{font-weight:600;padding-bottom:.35rem;display:flex;gap:.4rem;align-items:center;flex-wrap:wrap}
.card-unit .meta{color:var(--muted);font-size:.72rem;line-height:1.5}
.pgw-result{white-space:pre-wrap;font-size:.82rem;max-height:22rem;overflow-y:auto}
.filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.6rem;background:var(--card);border-radius:var(--radius);padding:.8rem;margin-bottom:.8rem}

/* ---- v10: mobile navigation ---- */
.bottomnav{display:none}
.moresh{display:none;position:fixed;inset:0;z-index:30;background:rgba(5,8,15,.72)}
.moresh.open{display:block}
.moresh .panel{position:absolute;bottom:0;left:0;right:0;max-height:82vh;overflow-y:auto;background:var(--card);border-radius:1rem 1rem 0 0;padding:1rem 1rem calc(1.2rem + env(safe-area-inset-bottom))}
.moresh .panel h3{font-size:.72rem;color:var(--muted);text-transform:uppercase;padding:.9rem .2rem .3rem}
.moresh .panel button.item{display:block;width:100%;text-align:left;padding:.7rem .5rem;border:0;background:none;color:var(--text);font-size:.9rem;cursor:pointer;min-height:44px;border-radius:.5rem}
.moresh .panel button.item:hover{background:var(--card2)}
.moresh .panel .close{margin-top:.8rem;width:100%;padding:.7rem;border:0;border-radius:.5rem;background:var(--card2);color:var(--text);cursor:pointer;min-height:44px}

@media (max-width:900px){
  .layout{display:block}
  aside{display:none}
  .bottomnav{display:grid;grid-template-columns:repeat(6,1fr);position:fixed;bottom:0;left:0;right:0;z-index:20;background:var(--card);border-top:1px solid #222b40;padding:.3rem .2rem calc(.3rem + env(safe-area-inset-bottom))}
  .bottomnav button{border:0;background:none;color:var(--muted);font-size:.62rem;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:.15rem;padding:.35rem .1rem;min-height:48px;min-width:0}
  .bottomnav button .ico{font-size:1.05rem;line-height:1}
  .bottomnav button.active{color:var(--accent)}
  main{padding:.7rem .7rem calc(5.4rem + env(safe-area-inset-bottom));max-width:100%}
  main h2{font-size:1.05rem}
  .hbtn{padding:.5rem .8rem;min-height:44px}
  input,select,textarea{font-size:16px}
  .submit,.rowbtns button,.pager button{min-height:44px}
  table{min-width:460px}
  th,td{padding:.45rem .4rem;font-size:.75rem}
  .stats{grid-template-columns:repeat(auto-fill,minmax(130px,1fr))}
  .cards{grid-template-columns:1fr}
}
@media (max-width:400px){
  main{padding:.55rem .55rem calc(5.2rem + env(safe-area-inset-bottom))}
  .stats{grid-template-columns:repeat(2,1fr)}
  table{min-width:420px}
  .tabs .tab{padding:.4rem .65rem;font-size:.75rem}
}
/* --- Theme + badge + skeleton (v13) --- */
#themeToggle{border:1px solid var(--line);background:var(--card);color:var(--text);
  border-radius:var(--radius);padding:.35rem .6rem;cursor:pointer;font-size:.85rem;align-self:flex-start}
.navbadge{display:inline-block;min-width:1.1rem;padding:.05rem .3rem;margin-left:auto;
  border-radius:.8rem;background:var(--warn);color:#fff;font-size:.68rem;font-weight:700;text-align:center}
.loading{color:var(--muted);padding:1rem .2rem;position:relative;overflow:hidden}
.loading::after{content:"";position:absolute;inset:0;transform:translateX(-100%);
  background:linear-gradient(90deg,transparent,var(--card2),transparent);
  animation:shimmer 1.3s infinite}
@keyframes shimmer{100%{transform:translateX(100%)}}
/* --- Chat markdown (v16) --- */
.bubble-btns{display:flex;flex-direction:column;gap:.1rem}
.md-code{position:relative;background:var(--bg);border:1px solid var(--line);
  border-radius:var(--radius);padding:.6rem;margin:.4rem 0;overflow-x:auto;max-width:100%}
.md-code code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.78rem;
  white-space:pre-wrap;word-break:break-word}
.md-copy{position:absolute;top:.25rem;right:.25rem;font-size:.68rem}
.bubble code{background:var(--card2);border-radius:.3rem;padding:.05rem .3rem;font-size:.85em}
.bubble a{color:var(--accent)}
.bubble ul{margin:.3rem 0 .3rem 1.1rem}
#chatRenameInput{padding:.35rem .5rem;border-radius:var(--radius);border:1px solid var(--line);
  background:var(--bg);color:inherit;font-size:.85rem;max-width:11rem}
/* --- Command palette (v16) --- */
#cmdk{position:fixed;inset:0;z-index:60;display:none;background:rgba(0,0,0,.45);
  align-items:flex-start;justify-content:center;padding-top:12vh}
#cmdk.open{display:flex}
#cmdk-box{width:min(92vw,30rem);background:var(--card);border:1px solid var(--line);
  border-radius:var(--radius);box-shadow:0 .5rem 2rem var(--shadow);overflow:hidden}
#cmdk-box input{width:100%;padding:.8rem 1rem;border:0;background:transparent;color:inherit;
  font-size:1rem;outline:none;border-bottom:1px solid var(--line)}
#cmdk-list{max-height:50vh;overflow-y:auto}
#cmdk-list button{display:flex;width:100%;justify-content:space-between;gap:.6rem;
  padding:.55rem .9rem;background:none;border:0;color:var(--text);font-size:.88rem;cursor:pointer;text-align:left}
#cmdk-list button:hover,#cmdk-list button.sel{background:var(--card2)}
/* --- Apps Script runner (v13) --- */
.innercard{border:1px solid var(--line);border-radius:var(--radius);padding:.6rem;margin-top:.5rem}
.asresult{background:var(--bg);border:1px solid var(--line);border-radius:var(--radius);
  padding:.6rem;font-size:.72rem;white-space:pre-wrap;word-break:break-word;max-height:16rem;overflow-y:auto;margin:.5rem 0 0}
/* --- Global search (v13) --- */
#headerSearch{flex:0 1 16rem;min-width:8rem}
#headerSearch input{width:100%;padding:.45rem .6rem;border-radius:var(--radius);
  border:1px solid var(--line);background:var(--bg);color:inherit;font-size:.85rem}
@media (max-width:900px){
  #headerSearch{flex:1 1 100%;order:3}
  #themeToggle{display:none} /* the More sheet carries it on phones */
}
.searchrow{display:block;margin-bottom:.25rem}
.searchrow .chat-item{width:100%}
/* --- AI Chat (v13) --- */
.chatwrap{display:flex;gap:.7rem;align-items:stretch;min-height:60vh}
.chatlist{width:16rem;flex:0 0 auto;display:flex;flex-direction:column;gap:.5rem;
  background:var(--card);border-radius:var(--radius);padding:.7rem;overflow-y:auto;max-height:75vh}
.chatpick{width:100%;padding:.5rem;border-radius:var(--radius);background:var(--bg);
  color:inherit;border:1px solid var(--line);font-size:.85rem}
.chatitems{display:flex;flex-direction:column;gap:.25rem}
.chat-item{display:flex;flex-direction:column;align-items:stretch;text-align:left;gap:.15rem;
  background:transparent;border:1px solid transparent;border-radius:var(--radius);
  padding:.45rem .55rem;cursor:pointer;color:inherit;font-size:.82rem}
.chat-item:hover{border-color:var(--line)}
.chat-item.on{border-color:var(--line);background:var(--bg)}
.chat-item-source{font-size:.75rem;opacity:.75}
.chat-item-title{font-weight:600;word-break:break-all}
.chat-item-meta{font-size:.72rem;opacity:.65}
.chatmain{flex:1;display:flex;flex-direction:column;min-width:0;
  background:var(--card);border-radius:var(--radius);padding:.7rem;gap:.5rem}
.chathead{display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap}
.chatthread{flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:.45rem;
  min-height:18rem;max-height:60vh;padding:.4rem}
.bubble-row{display:flex;align-items:flex-end;gap:.35rem;max-width:88%}
.bubble-row.mine{align-self:flex-end;flex-direction:row-reverse}
.bubble{background:var(--bg);border:1px solid var(--line);border-radius:.9rem;
  padding:.55rem .8rem;white-space:pre-wrap;word-break:break-word;font-size:.9rem;line-height:1.5}
.bubble-row.mine .bubble{background:var(--line)}
.bubble-btn{border:0;background:transparent;color:inherit;opacity:.55;cursor:pointer;padding:.2rem}
.bubble-btn:hover{opacity:1}
.bubble-thinking{display:flex;align-items:center;gap:.4rem;opacity:.8}
.dotpulse{width:.5rem;height:.5rem;border-radius:50%;background:currentColor;
  animation:pulse 1.1s ease-in-out infinite}
@keyframes pulse{0%,100%{opacity:.25}50%{opacity:1}}
.chatform{display:flex;gap:.5rem;align-items:flex-end}
.chatform textarea{flex:1;resize:vertical;min-height:2.6rem;max-height:12rem;padding:.6rem;
  border-radius:var(--radius);border:1px solid var(--line);background:var(--bg);color:inherit;font:inherit}
.chatform .submit{min-height:2.6rem}
@media (max-width:900px){
  .chatwrap{flex-direction:column}
  .chatlist{width:auto;max-height:none}
  .chatitems{display:none} /* the select replaces the list on phones */
  .chatthread{max-height:55vh}
}
</style>
</head>
<body>
<div class="layout">
<aside>
  <h1>Automation Hub</h1>
  <button class="health" id="globalHealth" title="Global system health">● health: checking…</button>
  <nav id="nav" aria-label="Dashboard sections"></nav>
</aside>
<main>
  <header>
    <h2 id="sectionTitle">Overview</h2>
    <form id="headerSearch" role="search">
      <input id="headerSearchInput" type="search" placeholder="Search everything…" aria-label="Search everything" maxlength="120">
    </form>
    <button class="hbtn" id="cmdkBtn" title="Command palette (Ctrl+K)">&#8984;K</button>
    <button class="hbtn" id="refreshBtn" title="Reload the current section">Refresh</button>
  </header>
  <div id="content" aria-live="polite"><div class="loading">Loading…</div></div>
</main>
</div>
<nav class="bottomnav" id="bottomnav" aria-label="Primary sections"></nav>
<div class="moresh" id="moresh" role="dialog" aria-modal="true" aria-label="All sections">
  <div class="panel"><div id="moreshList"></div><button class="close" id="moreshClose">Close</button></div>
</div>
<div id="cmdk" aria-hidden="true"><div id="cmdk-box" role="dialog" aria-modal="true" aria-label="Command palette">
<input id="cmdkInput" type="text" placeholder="Go to a section or AI tab…" aria-label="Search commands" autocomplete="off">
<div id="cmdk-list" role="listbox"></div>
</div></div>
<div id="toast" role="status"></div>
<script>
"use strict";
// --- Failure-resistant startup (Stage 18): capture silent failures ------
// These run first. Function declarations below (renderErrorState, load)
// are hoisted, so even if a later top-level statement throws, the user
// still gets an actionable error state instead of an eternal Loading… .
let firstBootError = null;
function recordBootError(error){
  firstBootError = firstBootError || error;
  if (typeof renderErrorState === "function" && !bootSettled && navPending === 0) {
    try {
      renderErrorState(Object.assign(
        new Error("Startup failed: " + String(error && error.message || error)),
        { kind: "exception" }), { retryable: true });
    } catch { /* never let error handling throw */ }
  }
}
window.addEventListener("error", event => {
  recordBootError(event.error || new Error(String(event.message || "script error")));
});
window.addEventListener("unhandledrejection", event => {
  recordBootError(event.reason && event.reason.message ? event.reason : new Error(String(event.reason || "unhandled rejection")));
});
setTimeout(() => {
  // Bounded startup watchdog. Fires ONLY when nothing has settled and no
  // navigation request is pending: a pending request is progressing
  // (its own timeout will resolve it eventually), so this never fires a
  // false timeout for a slow-but-progressing load and never launches
  // duplicate requests — it only renders a diagnostic state.
  if (bootSettled || navPending > 0) return;
  recordBootError(new Error("Startup did not complete within 12 seconds"));
}, 12000);
const SECTIONS = [
  ["overview","Overview"],
  ["chat","Chat"],
  ["ai","AI Control Center"],
  ["automations","Automations"],
  ["plans","Plans"],
  ["schedules","Schedules"],
  ["runs","Execution Runs"],
  ["memory","Memory"],
  ["knowledge","Knowledge Base"],
  ["graph","Knowledge Graph"],
  ["goals","Goals"],
  ["tasks","Tasks"],
  ["research","Research"],
  ["files","File Intelligence"],
  ["images","Image Intelligence"],
  ["voice","Voice Settings"],
  ["usage","Usage Analytics"],
  ["analytics","Analytics & Insights"],
  ["alerts","Notification Center"],
  ["security","Security Center"],
  ["backup","Backup and Recovery"],
  ["skills","Skills & Agents"],
  ["tools","Tools"],
  ["agent-activity","Agent Activity"],
  ["integrations","Integrations"],
  ["oauth","OAuth Connections"],
  ["appsscript","Apps Script"],
  ["storage","Storage"],
  ["monitors","Page Monitors"],
  ["settings","Settings"],
  ["monitoring","System Logs"]
];
const NAV_TARGETS = {
  overview:"overview", chat:"chat/conversations", ai:"ai/routing", automations:"plans", plans:"plans", schedules:"schedules",
  runs:"runs", memory:"memory", knowledge:"knowledge", graph:"graph", goals:"goals", tasks:"tasks",
  research:"research", files:"files", images:"images", voice:"voice/settings",
  usage:"usage", analytics:"analytics", alerts:"alerts", security:"security/overview",
  backup:"backups", skills:"skills", tools:"tools", monitors:"monitors",
  "agent-activity":"agent-activity", integrations:"integrations", oauth:"oauth",
  appsscript:"appsscript", storage:"storage", search:"search",
  settings:"settings", monitoring:"monitoring/summary"
};
let current = "overview";
let page = 1;
// --- Request cancellation architecture (Stage 18) ----------------------
// Only the SECTION LOAD owns a cancellable request. Background polls
// (badge, health), form actions and concurrent Promise.all() fetches run
// independently and can never abort each other. A late response from an
// old section is discarded by the epoch guard before it can overwrite
// the currently selected section.
let navAbort = null;   // controller of the CURRENT section load only
let navEpoch = 0;       // incremented on every load(); stale responses check it
let navPending = 0;     // how many section loads are in flight right now
let bootSettled = false; // a deliberate state (data or error) was reached
const NAV_TIMEOUT_MS = 30000;

// v13 theme: persisted choice, prefers-color-scheme default, applied
// before the first render (no flash).
(function initTheme(){
  const saved = localStorage.getItem("hub.theme");
  document.documentElement.dataset.theme = saved ||
    (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
})();
function toggleTheme(){
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("hub.theme", next);
  const buttons = document.querySelectorAll("[data-act='theme-toggle']");
  buttons.forEach(b => { b.textContent = next === "light" ? "🌙 Dark mode" : "☀ Light mode"; });
}

// ---- Command palette (v16): Ctrl/Cmd+K quick navigation ----
let cmdkIndex = 0;
// Built lazily on first open: AI_TABS is declared later in this script,
// and evaluating it here (at boot) would be a temporal-dead-zone
// ReferenceError that kills the whole dashboard — caught by the Stage 17
// browser E2E, not by the parse-only served-script guard.
let cmdkItemsCache = null;
function cmdkItems(){
  if (!cmdkItemsCache) {
    cmdkItemsCache = SECTIONS.map(pair => ({ label: pair[1], target: pair[0] }))
      .concat(AI_TABS.map(pair => ({ label: "AI: " + pair[1], target: "ai", aiTab: pair[0] })));
  }
  return cmdkItemsCache;
}
function cmdkFilter(text){
  const q = String(text || "").trim().toLowerCase();
  const items = cmdkItems();
  return !q ? items : items.filter(item => item.label.toLowerCase().includes(q));
}
function renderCmdkList(){
  const list = document.getElementById("cmdk-list");
  if (!list) return;
  const items = cmdkFilter(document.getElementById("cmdkInput").value).slice(0, 12);
  if (cmdkIndex >= items.length) cmdkIndex = Math.max(0, items.length - 1);
  list.innerHTML = items.map((item, index) =>
    '<button role="option" aria-selected="' + (index === cmdkIndex) + '" class="' + (index === cmdkIndex ? "sel" : "") + '" data-cmdk="' + index + '">' +
    esc(item.label) + (item.aiTab ? " <span class='note'>" + esc(item.aiTab) + "</span>" : "") +
    "</button>").join("") || '<div style="padding:.7rem .9rem" class="note">No matches.</div>';
  list._items = items;
}
function openCmdk(){
  const palette = document.getElementById("cmdk");
  if (!palette) return;
  palette.classList.add("open");
  palette.setAttribute("aria-hidden", "false");
  cmdkIndex = 0;
  renderCmdkList();
  const input = document.getElementById("cmdkInput");
  if (input) { input.value = ""; input.focus(); }
}
function closeCmdk(){
  const palette = document.getElementById("cmdk");
  if (!palette) return;
  palette.classList.remove("open");
  palette.setAttribute("aria-hidden", "true");
}
function runCmdk(item){
  if (!item) return;
  closeCmdk();
  if (item.aiTab) { aiTab = item.aiTab; current = "ai"; }
  else { current = item.target; }
  renderNav();
  load();
}

let searchQuery = "";
const nav = document.getElementById("nav");
const headerSearch = document.getElementById("headerSearch");
headerSearch.addEventListener("submit", event => {
  event.preventDefault();
  const value = String(document.getElementById("headerSearchInput").value || "").trim();
  if (value.length < 2) { toast("Type at least 2 characters to search."); return; }
  searchQuery = value;
  current = "search";
  closeMoreSheet();
  renderNav();
  load();
});
const themeButton = document.createElement("button");
themeButton.id = "themeToggle";
themeButton.dataset.act = "theme-toggle";
themeButton.textContent = document.documentElement.dataset.theme === "light" ? "🌙 Dark mode" : "☀ Light mode";
nav.parentNode.insertBefore(themeButton, nav);
for (const [id, label] of SECTIONS) {
  const b = document.createElement("button");
  b.textContent = label;
  b.dataset.section = id;
  b.setAttribute("aria-label", label);
  nav.appendChild(b);
}

// v10 — AI Control Center sub-tabs (each backed by real endpoints).
const AI_TABS = [
  ["overview","Overview"],["directory","All Providers"],["keys","API Keys"],
  ["models","Model Explorer"],["model-config","Model Config"],["routing","AI Routing"],
  ["task-models","Task Models"],["free-models","Free Models"],["search-providers","Search Providers"],
  ["quotas","Quotas"],
  ["usage","Usage Analytics"],["logs","Request Logs"],["multi-model","Multi-Model"],
  ["health","Provider Health"],["playground","Playground"],["advanced","Advanced"]
];
let aiTab = "overview";
let aiLogsPage = 1;

// v10 — mobile bottom navigation + grouped More sheet.
const BOTTOM_NAV = [
  ["overview","Overview","◉"],["chat","Chat","✎"],["ai","AI Center","✦"],
  ["automations","Automations","⚙"],["agent-activity","Activity","≡"],["more","More","☰"]
];
const NAV_GROUPS = [
  ["Home", ["overview", "chat"]],
  ["AI Control Center", ["ai"]],
  ["Automation", ["automations","plans","schedules","runs","skills","tools"]],
  ["Work", ["tasks","goals","research","memory","knowledge","graph","files","images","voice"]],
  ["Monitoring", ["usage","analytics","alerts","monitoring","agent-activity"]],
  ["System", ["security","backup","integrations","oauth","appsscript","storage","monitors","settings"]]
];
// navBadgeCount must be declared before the more-sheet builder below
// (it runs at boot, top-level — a TDZ access here killed the whole
// dashboard script since v13; found by the Stage 17 browser E2E).
let navBadgeCount = 0;
const bottomnav = document.getElementById("bottomnav");
for (const [id, label, ico] of BOTTOM_NAV) {
  const b = document.createElement("button");
  b.dataset.section = id === "more" ? "" : id;
  if (id === "more") { b.dataset.more = "1"; delete b.dataset.section; }
  b.innerHTML = '<span class="ico" aria-hidden="true">' + ico + "</span><span>" + label + "</span>";
  b.setAttribute("aria-label", label);
  bottomnav.appendChild(b);
}
const moresh = document.getElementById("moresh");
const moreshList = document.getElementById("moreshList");
moreshList.innerHTML = '<button class="item" data-act="theme-toggle">' +
  (document.documentElement.dataset.theme === "light" ? "🌙 Dark mode" : "☀ Light mode") +
  "</button>" + NAV_GROUPS.map(([group, ids]) =>
  "<h3>" + group + "</h3>" + ids.map(id => {
    const label = (SECTIONS.find(s => s[0] === id) || [id, id])[1];
    const badge = (id === "automations" && navBadgeCount > 0)
      ? ' <span class="navbadge">' + navBadgeCount + "</span>" : "";
    return '<button class="item" data-section="' + id + '">' + label + badge + "</button>";
  }).join("")
).join("");
function closeMoreSheet(){ moresh.classList.remove("open"); }
document.getElementById("moreshClose").onclick = closeMoreSheet;
moresh.addEventListener("click", event => { if (event.target === moresh) closeMoreSheet(); });

async function refreshNavBadge(){
  // ONE cheap request per dashboard load (cached 30s server-side):
  // pending approvals + failed runs deserve attention from anywhere.
  try {
    // Dedicated signal: the badge poll is a background cosmetic fetch —
    // it must never cancel (or be cancelled by) the section data request
    // in flight. Passing a signal opts api() out of the single-flight
    // navigation entirely (Stage 17 browser-E2E finding: the boot-time
    // badge poll aborted the initial Overview load).
    const badgeSignal = new AbortController().signal;
    const result = await api("alerts/count", { signal: badgeSignal });
    const count = (result.data && result.data.pendingAttention) || 0;
    if (count !== navBadgeCount) {
      navBadgeCount = count;
      renderNav();
    }
  } catch { /* the badge is cosmetic; never block navigation */ }
}

function renderNav(){
  [...nav.children].forEach(b => b.classList.toggle("active", b.dataset.section === current));
  [...bottomnav.children].forEach(b => b.classList.toggle("active", b.dataset.section === current));
  const label = (SECTIONS.find(s => s[0] === current) || ["","Overview"])[1];
  document.getElementById("sectionTitle").textContent =
    current === "ai" ? "AI Control Center — " + (AI_TABS.find(t => t[0] === aiTab) || ["","Overview"])[1] : label;
}
function esc(v){ return String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function slugify(v){ return String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40); }
function toast(text, isError){
  const t = document.getElementById("toast");
  t.textContent = text;
  t.className = isError ? "error" : "";
  t.style.display = "block";
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.style.display = "none"; }, 4500);
}
async function api(path, options = {}, body){
  // Explicit request ownership (Stage 18): api() itself NEVER aborts
  // anything. Callers that need cancellation pass their own controller
  // via options.signal (the section load, the chat turn); every other
  // request — badge/health background polls, form actions, the
  // Promise.all() section fetches — runs independently, so concurrent
  // requests can no longer cancel each other. Caller headers are
  // preserved; CSRF + same-origin credentials always apply.
  const headers = { ...(options.headers || {}), "X-Hub-CSRF": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch("/dashboard/api/" + path, {
      ...options, headers, credentials: "same-origin",
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (error) {
    if (error && (error.name === "AbortError" || error.name === "TimeoutError")) throw error;
    // fetch() itself failed: offline, DNS, connection refused.
    throw Object.assign(new Error("Network request failed"), { kind: "network" });
  }
  if (response.status === 401) {
    throw Object.assign(new Error("Session expired. Generate a new link with /dashboard in chat."), { unauthorized: true });
  }
  if (response.status === 429) {
    throw Object.assign(new Error("Too many requests — please wait a moment and retry."), { kind: "rate_limited" });
  }
  if (response.status >= 500) {
    throw Object.assign(new Error("The server is temporarily unavailable."), { kind: "server" });
  }
  const data = await response.json().catch(() => ({
    ok: false, error: { code: "invalid_response", message: "Invalid server response" }
  }));
  if (!data.ok) {
    const detail = typeof data.error === "string"
      ? data.error
      : (data.error?.message || "Request failed");
    const error = new Error(detail + (data.error?.code ? " (code: " + data.error.code + ")" : ""));
    error.kind = "api";
    throw error;
  }
  return data;
}

// --- User-facing error states (Stage 18) --------------------------------
// One renderer for every deliberate failure state. Inline onclick is used
// on purpose: these buttons must work even when the delegated click
// handler has not been reached yet (function declarations hoist, so
// load() is callable even if a later top-level statement failed).
function renderErrorState(error, opts = {}){
  const content = document.getElementById("content");
  const kind = opts.kind || error?.kind || (error?.unauthorized ? "unauthorized" : "api");
  const titles = {
    unauthorized: "Session expired",
    network: "Network problem",
    rate_limited: "Rate limited",
    server: "Server unavailable",
    timeout: "Request timed out",
    exception: "Unexpected dashboard error",
    api: "Could not load this section"
  };
  const copy = {
    unauthorized: "Your dashboard session is no longer valid. Send /dashboard to the bot in chat and open the fresh link.",
    network: "The dashboard could not reach the server. Check your connection, then retry.",
    rate_limited: "The server asked us to slow down. Retry in a moment.",
    server: "The server returned an error (5xx). It is usually temporary — retry shortly.",
    timeout: "The request did not complete within " + (NAV_TIMEOUT_MS / 1000) + " seconds.",
    exception: "The dashboard stopped loading because of an unexpected error."
  };
  const body = copy[kind] || String(error?.message || "Request failed.");
  // The underlying message is preserved for API failures (user-facing by
  // server design) and frontend exceptions (client-side code failing —
  // safe to show and essential for troubleshooting). Network/5xx/…
  // kinds use fixed copy only.
  const detail = (kind === "api" || kind === "exception") ? String(error?.message || "") : "";
  const diag = (error && !error.unauthorized && error.name && kind !== "api" && kind !== "unauthorized")
    ? String(error.name) : "";
  const retry = (opts.retryable !== false && kind !== "unauthorized")
    ? '<button class="hbtn r-ok" data-act="retry-load">Retry</button> ' : "";
  content.innerHTML =
    '<div class="err"><p><b>' + esc(titles[kind] || "Could not load this section") + '</b></p>' +
    "<p>" + esc(body) + "</p>" +
    (detail ? "<p class='note'>" + esc(detail) + "</p>" : "") +
    (diag ? "<p class='note'>Diagnostic: " + esc(diag) + "</p>" : "") +
    "<p>" + retry + '<button class="hbtn" data-act="error-refresh">Refresh</button></p></div>';
  // Bind DIRECTLY (not via the delegated handler): these states must be
  // actionable even when the click delegation has not been reached or has
  // failed — exactly the situations that render error states. No inline
  // handlers: the page forbids them by design (platform suite).
  const retryButton = content.querySelector("[data-act=retry-load]");
  if (retryButton) retryButton.addEventListener("click", () => load());
  const refreshButton = content.querySelector("[data-act=error-refresh]");
  if (refreshButton) refreshButton.addEventListener("click", () => location.reload());
}
async function post(path, body){
  try {
    return await api(path, { method: "POST" }, body);
  } catch (error) {
    if (error.unauthorized) { toast(error.message, true); return null; }
    toast(error.message, true);
    return null;
  }
}
function confirmDialog(question){
  return window.confirm(question);
}
function badge(status){
  const map = {succeeded:"b-ok",valid:"b-ok",approved:"b-ok",active:"b-ok",done:"b-ok",ok:"b-ok",verified:"b-ok",
    enabled:"b-ok",queued:"b-warn",running:"b-warn",awaiting_approval:"b-warn",pending:"b-warn",open:"b-warn",
    rate_limited:"b-warn",untested:"b-warn",degraded:"b-warn",warning:"b-warn",
    paused:"b-muted",disabled:"b-muted",unknown:"b-muted",dismissed:"b-muted",info:"b-info",
    failed:"b-bad",invalid:"b-bad",rejected:"b-bad",cancelled:"b-bad",expired:"b-bad",dropped:"b-bad",quarantined:"b-bad",critical:"b-bad"};
  return '<span class="badge ' + (map[status] || "b-muted") + '">' + esc(status) + "</span>";
}
function when(value){ return value ? String(value).replace("T"," ").slice(0,16) + " UTC" : "—"; }
function statsGrid(items, data){
  return '<div class="stats">' + items.map(([label,key]) =>
    '<div class="stat"><div class="num">' + esc(data[key] ?? 0) + '</div><div class="label">' + label + "</div></div>"
  ).join("") + "</div>";
}
function table(head, rows){
  return '<div class="tablewrap"><table>' +
    "<tr>" + head.map(h => "<th>" + h + "</th>").join("") + "</tr>" +
    rows.map(r => "<tr>" + r.map(c => "<td>" + c + "</td>").join("") + "</tr>").join("") +
    "</table></div>";
}
function emptyNote(text){ return '<p class="note">' + esc(text) + "</p>"; }

// ---------------------------- renderers ----------------------------
function renderSearchResults(d){
  if (!d || typeof d !== "object") return emptyNote("Nothing to search.");
  const head = '<div class="card"><p><b>Search results</b> for “' + esc(d.query) + "”</p>";
  if (d.note) return head + '<p class="note">' + esc(d.note) + "</p></div>";
  const group = (title, rows, empty, targetSection) =>
    '<div class="card"><p><b>' + esc(title) + "</b> (" + rows.length + ')</p>' +
    (rows.length
      ? rows.map(row =>
          '<div class="searchrow"><button class="chat-item" data-section="' + esc(targetSection) + '">' +
          esc(row.primary) + '<span class="chat-item-meta">' + esc(row.secondary) + "</span></button></div>").join("")
      : emptyNote(empty)) + "</div>";
  return head + "</div>" +
    group("Conversations", (d.conversations || []).map(r => ({
      primary: (r.role === "user" ? "You: " : "Assistant: ") + r.excerpt,
      secondary: r.chat_id + " · " + when(r.created_at)
    })), "No matching messages.", "chat") +
    group("Automations", (d.automations || []).map(r => ({
      primary: r.title, secondary: r.status + " · " + r.id
    })), "No matching automations.", "plans") +
    group("Tasks", (d.tasks || []).map(r => ({
      primary: r.title, secondary: r.status
    })), "No matching tasks.", "tasks") +
    group("Registered tools", (d.tools || []).map(r => ({
      primary: r.name, secondary: "risk: " + r.risk
    })), "No matching tools.", "tools") +
    group("Activity logs", (d.logs || []).map(r => ({
      primary: String(r.message).slice(0, 110), secondary: r.scope + " · " + when(r.created_at)
    })), "No matching log entries.", "monitoring");
}

function renderHealth(h){
  if (!h || typeof h !== "object") return "";
  const item = (label, ok, detail) =>
    "<tr><td>" + esc(label) + "</td><td>" + (ok ? badge("ok") : badge("failing")) + "</td><td>" +
    (detail ? '<span class="note">' + esc(detail) + "</span>" : "") + "</td></tr>";
  let rows = "";
  rows += item("Database", h.database && h.database.ok,
    h.database && h.database.ok ? h.database.latencyMs + " ms" : "queries failing");
  rows += item("AI providers", h.providers && h.providers.ok,
    (h.providers?.open || []).length ? "circuit open: " + h.providers.open.join(", ") : (h.providers?.total || 0) + " configured");
  rows += item("Google", h.google && h.google.ok,
    (h.google?.failing || []).length ? "failing: " + h.google.failing.join(", ") : (h.google?.connected || 0) + " account(s)");
  rows += item("Apps Script", h.appsScript && h.appsScript.ok,
    (h.appsScript?.failing || []).length ? "failing: " + h.appsScript.failing.join(", ") : (h.appsScript?.connected || 0) + " connected");
  rows += item("Queues", h.queues && h.queues.ok,
    (h.queues?.active || 0) + " active" + (h.queues?.overdue ? ", " + h.queues.overdue + " overdue" : ""));
  return '<div class="card"><p><b>System health</b></p>' +
    '<div class="tablewrap"><table><thead><tr><th>Subsystem</th><th>Status</th><th>Detail</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
    (h.lastSucceededRun?.completed_at
      ? '<p class="note">Last successful automation: ' + when(h.lastSucceededRun.completed_at) + "</p>"
      : '<p class="note">No successful automation runs yet.</p>') +
    ((h.recentFailures || []).length
      ? '<p class="note"><b>Recent failures</b></p><ul class="plainlist">' +
        h.recentFailures.map(f =>
          "<li>" + badge(f.level) + " <code>" + esc(f.scope) + "</code> — " + esc(String(f.message).slice(0, 90)) +
          ' <span class="note">(' + when(f.created_at) + ")</span></li>").join("") + "</ul>"
      : '<p class="note">No recent failures recorded.</p>') +
    "</div>";
}

function renderOverview(d){
  let html = (d && d.health) ? renderHealth(d.health) : "";
  html += statsGrid([
    ["Active automations","activePlans"],["Awaiting approval","pendingPlans"],["Active schedules","activeSchedules"],
    ["Succeeded runs","succeededRuns"],["Failed runs","failedRuns"],["Memories","memories"],
    ["Open tasks","openTasks"],["Active goals","activeGoals"],["Knowledge docs","knowledgeDocs"]
  ], d);
  html += d.nextRun
    ? '<p class="note">Next run: ' + esc(d.nextRun.title) + " at " + when(d.nextRun.at) + "</p>"
    : emptyNote("No upcoming scheduled runs.");
  html += emptyNote("Everything here is live data. Approvals, pausing and key management live in their own sections.");
  return html;
}
function renderAi(metrics){
  const m = metrics || {};
  return statsGrid([
    ["Total keys","totalKeys"],["Enabled","enabledKeys"],["Healthy","healthyKeys"],
    ["Invalid","invalidKeys"],["Quarantined","quarantinedKeys"],["Untested","untestedKeys"],
    ["Requests today","requestsToday"],["Prompt tokens today","promptTokensToday"],
    ["Completion tokens today","completionTokensToday"],["Failures today","failuresToday"],
    ["Failovers today","failoversToday"]
  ], m);
}
function renderKeys(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No API keys stored. Add one below — it is encrypted before it is saved and never shown again.");
  return table(
    ["Key","Provider","Status","Priority","Requests","Errors","Last used","Actions"],
    d.map(k => [
      "<b>" + esc(k.name) + "</b><br><span class='note'>" + esc(k.maskedHint) + "</span>",
      esc(k.providerId),
      badge(k.status) + (k.enabled ? "" : ' <span class="badge b-muted">disabled</span>'),
      esc(k.priority),
      esc(k.requestCount), esc(k.errorCount), when(k.lastUsedAt),
      '<span class="rowbtns">' +
      '<button class="r-accent" data-act="test" data-id="' + esc(k.id) + '">Test</button>' +
      (k.enabled
        ? '<button class="r-warn" data-act="disable" data-id="' + esc(k.id) + '">Disable</button>'
        : '<button class="r-ok" data-act="enable" data-id="' + esc(k.id) + '">Enable</button>') +
      '<button class="r-bad" data-act="delete" data-id="' + esc(k.id) + '">Delete</button>' +
      "</span>"
    ])
  );
}
function renderProviderHealth(d){
  const p = table(["Provider","Status","Keys","Healthy"], (d.providers || []).map(prov => [
    esc(prov.display_name) + "<br><span class='note'>" + esc(prov.base_url) + "</span>",
    badge(prov.status), esc(prov.keyCount), esc(prov.healthyKeys)
  ]));
  const k = table(["Key","Status","Avg latency","Rate-limited until","Last tested","Last error"], (d.keys || []).map(key => [
    esc(key.name) + " <span class='note'>" + esc(key.maskedHint) + "</span>",
    badge(key.status), key.avgLatencyMs ? esc(key.avgLatencyMs) + "ms" : "—",
    key.rateLimitedUntil && key.rateLimitedUntil > new Date().toISOString() ? when(key.rateLimitedUntil) : "—",
    when(key.lastTestedAt), esc((key.lastError || "").slice(0, 80))
  ]));
  return (d.providers || []).length ? p + k : emptyNote("No providers configured.");
}
function renderModels(d){
  const catalog = d.catalog || {};
  const providers = Object.keys(catalog);
  if (!providers.length) return emptyNote("No models recorded yet. Models are discovered when a key is tested — never invented.");
  return providers.map(provider =>
    table(["Model","Seen"], catalog[provider].map(entry => [esc(entry.model), when(entry.seenAt)])) +
    '<p class="note">Provider: ' + esc(provider) + "</p>"
  ).join("");
}
function renderPlans(d, sectionId){
  if (!Array.isArray(d) || !d.length) return emptyNote("No plans yet. Create one in Automations, or ask in chat: \\"Remind me every evening at 6 to review my tasks\\".");
  return table(["Plan","Status","Schedule","Actions"], d.map(p => [
    "<b>" + esc(p.title) + "</b>" + (p.description ? "<br><span class='note'>" + esc(p.description.slice(0,100)) + "</span>" : "") +
    "<br><span class='note'>" + esc(p.id) + "</span>",
    badge(p.status),
    esc(p.trigger) + "<br><span class='note'>" + (p.actions || []).map(a => esc(a)).join("; ") + "</span>",
    '<span class="rowbtns">' +
    (p.status === "awaiting_approval"
      ? '<button class="r-ok" data-act="approve" data-id="' + esc(p.id) + '">Approve</button> <button class="r-bad" data-act="reject" data-id="' + esc(p.id) + '">Reject</button>'
      : p.status === "approved"
        ? '<button class="r-warn" data-act="pause" data-id="' + esc(p.id) + '">Pause</button> <button class="r-bad" data-act="cancel" data-id="' + esc(p.id) + '">Cancel</button> <button class="r-muted" data-act="duplicate" data-id="' + esc(p.id) + '">Duplicate</button>'
        : '<button class="r-muted" data-act="duplicate" data-id="' + esc(p.id) + '">Duplicate</button>') +
    "</span>"
  ]));
}
function renderSchedules(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No active schedules. Approve a plan to create one.");
  return table(["Automation","Kind","Timezone","Next run","Status"], d.map(s => [
    esc(s.title), esc(s.schedule_kind), esc(s.timezone),
    s.next_run_at ? when(s.next_run_at) : "—", badge(s.status)
  ]));
}
function renderRuns(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No execution runs on this page.");
  const t = table(["Run","Status","Attempts","Created","Last error",""], d.map(r => [
    "<span class='note'>" + esc(r.id) + "</span>", badge(r.status),
    esc(r.attempt_count) + "/" + esc(r.max_attempts),
    when(r.created_at), esc((r.last_error || "").slice(0, 110)),
    (r.status === "failed" || r.status === "cancelled")
      ? '<button class="hbtn" data-act="run-retry" data-id="' + esc(r.id) + '">Retry</button>'
      : ""
  ]));
  return t + '<div class="pager">' +
    '<button id="prevPage" ' + (page <= 1 ? "disabled" : "") + '>&#8592; Newer</button>' +
    '<button id="nextPage" ' + (d.length < 25 ? "disabled" : "") + '>Older &#8594;</button>' +
    '<span class="note">Page ' + page + " · 25 per page</span></div>";
}
function renderMemory(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No memories saved. Use /remember in chat.");
  return table(["Key","Value","Category","Updated"], d.map(m => [
    esc(m.memory_key), esc(String(m.memory_value).slice(0, 200)), esc(m.category), when(m.updated_at)
  ]));
}
function renderKnowledge(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No knowledge documents. Save with /kb save <title>: <content>.");
  return table(["Title","Type","Updated"], d.map(k => [esc(k.title), esc(k.source_type), when(k.updated_at)]));
}
function renderGoals(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No goals. Create with /goal add <title>.");
  return table(["Goal","Priority","Target","Status"], d.map(g => [
    esc(g.title), esc(g.priority), esc(g.target_date || "—"), badge(g.status)
  ]));
}
function renderTasks(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No tasks. Create with /task add <title>.");
  return table(["Task","Due","Status","Priority"], d.map(t => [
    esc(t.title), t.due_at ? when(t.due_at) : "—", badge(t.status),
    esc("I" + (t.importance || 3) + "/U" + (t.urgency || 3))
  ]));
}
function renderResearch(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No research reports yet. Start one below — it runs in the background and delivers to your chat.");
  return table(["Topic","Status","Created"], d.map(r => [esc(r.topic), badge(r.status), when(r.created_at)]));
}
function renderUsage(d){
  const u = table(["Day","Purpose","Model","Prompt tokens","Completion tokens","Calls"], (d.dailyUsage || []).map(row => [
    esc(row.day), esc(row.purpose), esc(row.model), esc(row.prompt_tokens), esc(row.completion_tokens), esc(row.calls)
  ]));
  return (d.dailyUsage || []).length ? u : emptyNote("No AI usage recorded in the last 7 days.") +
    '<p class="note">' + esc(d.costNote || "") + "</p>";
}
function renderAlerts(d){
  const prefs = (d && d.prefs) || [];
  let html = "";
  if (Array.isArray(d) ? d.length : false) {
    html += table(["Severity","Kind","Message","Created"], d.map(a => [
      badge(a.severity), esc(a.kind), esc(String(a.message).slice(0, 160)), when(a.created_at)
    ]));
  } else {
    html += emptyNote("No alerts recorded.");
  }
  return html;
}
function renderSecurity(d){
  let html = table(["Config check","Status"], (d.configChecks || []).map(c => [esc(c.name), badge(c.status)]));
  html += "<p class='note'>Active sessions</p>";
  html += (d.sessions || []).length
    ? table(["Session","Platform","User","Expires","Last used"], d.sessions.map(s => [
        "<span class='note'>" + esc(s.id) + "</span>", esc(s.platform), esc(s.platformUserId), when(s.expiresAt), when(s.lastUsedAt)
      ]))
    : emptyNote("No active sessions.");
  html += "<p class='note'>Recent security events</p>";
  html += (d.securityEvents || []).length
    ? table(["When","Event","Details"], d.securityEvents.map(e => [
        when(e.created_at), esc(e.kind), esc(String(JSON.stringify(e.details_json)).slice(0, 90))
      ]))
    : emptyNote("No security events.");
  html += "<p class='note'>API key audit history</p>";
  html += (d.credentialAudit || []).length
    ? table(["When","Actor","Action","Provider"], d.credentialAudit.map(e => [
        when(e.createdAt), esc(e.actor), esc(e.action), esc(e.providerId || "—")
      ]))
    : emptyNote("No credential changes recorded.");
  html += '<button class="hbtn" data-act="revoke-sessions" style="margin-top:.6rem">Revoke all dashboard sessions</button>';
  return html;
}
function renderBackups(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No backups yet. Create one below — it is verified before being marked successful.");
  return table(["Created","Status","Size","Checksum","Download"], d.map(b => [
    when(b.created_at),
    badge(b.verified === 1 ? "verified" : b.status),
    Math.round(b.size_bytes / 1024) + " KB",
    "<span class='note'>" + esc(String(b.checksum || "").slice(0, 16)) + "…</span>",
    '<a href="/dashboard/api/backups/download?id=' + encodeURIComponent(b.id) + '">Download</a>'
  ]));
}
function renderFiles(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No files processed yet. Send a document to the Telegram bot (PDF, DOCX, XLSX, TXT, CSV, JSON, Markdown) — extraction runs locally in the Worker, then ask /file <id> <question> in chat.");
  return table(["File","Status","Type","Size","Chars","Chunks","Created"], d.map(f => [
    "<b>" + esc(f.title || f.file_name) + "</b><br><span class='note'>" + esc(f.id) + "</span>",
    badge(f.status), esc(f.mime_type), Math.round(f.size_bytes/1024) + " KB",
    esc(f.extracted_chars), esc(f.chunk_count), when(f.created_at)
  ]));
}
function renderGraph(d){
  const s = d.stats || {};
  let html = statsGrid([["Entities","entities"],["Relationships","relationships"]], s);
  html += '<form class="card" id="graphForm"><div class="row">' +
    '<div><label for="gq">Search the graph</label><input id="gq" maxlength="80" placeholder="project name, person, topic"></div></div>' +
    '<button class="submit" type="submit">Search</button>' +
    '<p class="note">Every entity records its source (knowledge document, research report or uploaded file).</p></form>';
  if (Array.isArray(d.searchResults) && d.searchResults.length) {
    html += table(["Entity","Kind","Source","Related"], d.searchResults.map(e => [
      "<b>" + esc(e.name) + "</b>", esc(e.kind), esc(e.source),
      esc((e.related || []).join("; ") || "—")
    ]));
  }
  return html;
}
function renderImages(d){
  let html = statsGrid([["Vision calls (recorded)","calls"],["Avg latency","avgLatencyMs"]], {
    calls: d.calls ?? 0, avgLatencyMs: d.avgLatencyMs ?? "—"
  });
  html += table(["Setting","Value"], [
    ["Vision model", d.visionModel ? esc(d.visionModel) : "not configured"],
    ["Status", d.visionConfigured ? badge("ok") : '<span class="badge b-warn">not configured</span>'],
    ["Policy", esc(d.configuredNote)]
  ]);
  return html;
}
function renderVoice(d){
  let html = table(["Setting","Value"], [
    ["Voice replies", d.voiceReplies ? "on" : "off"],
    ["Language", esc(d.language)],
    ["Speed", esc(d.speed) + "x"],
    ["Transcription model (Groq free tier)", esc(d.transcriptionModel)],
    ["TTS endpoint", d.ttsConfigured ? badge("ok") : '<span class="badge b-warn">not configured (self-hosted, VOICE_TTS_BASE_URL)</span>'],
    ["Vision model", d.visionModel ? esc(d.visionModel) : "not configured"]
  ]);
  html += '<form class="card" id="voiceForm"><div class="row">' +
    '<div><label for="vReplies">Voice replies</label><select id="vReplies"><option value="on"' + (d.voiceReplies ? " selected" : "") + '>on</option><option value="off"' + (!d.voiceReplies ? " selected" : "") + '>off</option></select></div>' +
    '<div><label for="vLang">Language (Whisper)</label><input id="vLang" maxlength="8" placeholder="auto" value="' + esc(d.language) + '"></div>' +
    '<div><label for="vSpeed">Speed (0.5–2.0)</label><input id="vSpeed" type="number" min="0.5" max="2" step="0.1" value="' + esc(d.speed) + '"></div>' +
    '</div><button class="submit" type="submit">Save voice settings</button>' +
    '<p class="note">Spoken replies require a self-hosted TTS endpoint (Kokoro-82M / Indic-TTS on your own machine — see VOICE.md). Without it, replies always stay in text; transcription works independently.</p></form>';
  return html;
}
function renderAnalytics(d){
  const r = d.automationRuns7d || {};
  let html = statsGrid([
    ["Runs 7d","total"],["Succeeded 7d","succeeded"],["Failed 7d","failed"],
    ["Success rate","successRateText"],["Tokens 7d","tokens7d"],
    ["Research 7d","researchReports7d"],["Tasks done 7d","tasksCompleted7d"],
    ["Memories added 7d","memoriesAdded7d"],["Queue avg","queueMsText"]
  ], {
    total: r.total ?? 0, succeeded: r.succeeded ?? 0, failed: r.failed ?? 0,
    successRateText: r.successRate === null || r.successRate === undefined ? "—" : r.successRate + "%",
    tokens7d: d.tokens7d ?? 0, researchReports7d: d.researchReports7d ?? 0,
    tasksCompleted7d: d.tasksCompleted7d ?? 0, memoriesAdded7d: d.memoriesAdded7d ?? 0,
    queueMsText: (d.queueAvgMs ?? 0) + "ms"
  });
  if ((d.tokensByPurpose || []).length) {
    html += table(["Purpose","Tokens","Calls"], d.tokensByPurpose.map(row => [
      esc(row.purpose), esc(row.tokens), esc(row.calls)
    ]));
  }
  html += emptyNote(esc(d.forecastNote || ""));
  return html;
}
function renderSkills(d){
  let html = table(["Skill","Version","Risk","Required integrations","Actions"], (d.skills || d).map(skill => [
    "<b>" + esc(skill.name) + "</b><br><span class='note'>" + esc(skill.description) + "</span>" +
    (skill.enabled ? "" : ' <span class="badge b-muted">disabled</span>'),
    esc(skill.version), badge(skill.risk_level === "low" ? "ok" : skill.risk_level),
    esc((skill.requiredIntegrations || []).join(", ") || "—"),
    '<span class="rowbtns"><button class="' + (skill.enabled ? "r-warn" : "r-ok") + '" data-act="skill-toggle" data-id="' + esc(skill.name) + '" data-on="' + (skill.enabled ? "false" : "true") + '">' + (skill.enabled ? "Disable" : "Enable") + "</button></span>"
  ]));
  if (Array.isArray(d.agents)) {
    html += "<p class='note'>AI agents</p>" + table(["Agent","Role","Tools","Budget/request"], d.agents.map(agent => [
      "<b>" + esc(agent.name) + "</b>", esc(agent.role),
      esc(agent.tools.join(", ")), esc(agent.modelBudgetPerRequest)
    ]));
  }
  return html;
}
function renderTools(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No tools registered.");
  return table(["Tool","Category","Risk","Approval","Actions"], d.map(tool => [
    "<b>" + esc(tool.name) + "</b><br><span class='note'>" + esc(tool.id) + "</span>",
    esc(tool.category), badge(tool.risk),
    tool.requiresApproval ? "required" : "not required",
    '<span class="rowbtns"><button class="' + (tool.enabled ? "r-warn" : "r-ok") + '" data-act="tool-toggle" data-id="' + esc(tool.id) + '" data-on="' + (tool.enabled ? "false" : "true") + '">' + (tool.enabled ? "Disable" : "Enable") + "</button></span>"
  ])) +
  emptyNote("Tools are code-registered and permission-checked. Disabling a tool refuses it in both new plans and already-approved plans (the run fails honestly).");
}
function renderAgentActivity(d){
  if (!d || typeof d !== "object") return emptyNote("No agent activity yet.");
  const suggestions = d.suggestions || [];
  const usage = d.modelUsage || [];
  return (suggestions.length
    ? "<h3>Proactive suggestions</h3>" +
      table(["When","Kind","Reason","Status"], suggestions.map(s => [
        when(s.created_at), esc(s.kind), esc(String(s.reason || "").slice(0, 100)), badge(s.status)
      ]))
    : emptyNote("No proactive suggestions yet — the agent observes failures and deadlines, never acts on its own.")) +
    "<h3>Model usage by purpose</h3>" +
    (usage.length
      ? table(["Purpose","Calls","Tokens"], usage.map(u => [
          esc(u.purpose), String(u.calls), String(u.tokens || 0)
        ]))
      : emptyNote("No model calls recorded yet."));
}
function renderIntegrations(d){
  if (!d || typeof d !== "object") return emptyNote("No integration data.");
  const list = d.integrations || [];
  const forms = (d.kinds || []).map(kind =>
    '<div class="card"><p><b>' + esc(kind.label) + '</b></p>' +
    '<div class="rowbtns">' + (kind.credentialFields || []).map(f =>
      '<input class="txt" id="int-' + esc(kind.kind) + "-" + esc(f.key) + '" placeholder="' + esc(f.label) + (f.required ? " (required)" : " (optional)") + '">').join("") +
    '<input class="txt" id="int-' + esc(kind.kind) + '-name" placeholder="Name (optional)">' +
    '<button class="hbtn r-ok" data-act="integration-add" data-id="' + esc(kind.kind) + '">Connect</button></div></div>'
  ).join("");
  return "<div class='card'><p><b>Connected integrations</b></p>" +
    (list.length
      ? table(["Service","Name","Status","Last check","Actions"], list.map(i => [
          esc(i.kindLabel), esc(i.name),
          i.status === "connected" ? badge("connected") : badge(i.status),
          when(i.last_health_check_at) + (i.last_health_ok === 0 && i.last_error ? "<br><span class='note'>" + esc(i.last_error) + "</span>" : ""),
          '<span class="rowbtns"><button class="hbtn" data-act="integration-health" data-id="' + esc(i.id) + '">Health</button>' +
          '<button class="r-warn" data-act="integration-delete" data-id="' + esc(i.id) + '">Remove</button></span>'
        ]))
      : emptyNote("Nothing connected yet. Credentials are encrypted at rest and never displayed again after saving.")) +
    "</div><h3>Add a service</h3>" + forms +
    emptyNote("Weather (Open-Meteo) needs no integration — /weather works out of the box.");
}
function renderOauth(d){
  if (!d || typeof d !== "object") return emptyNote("No OAuth data.");
  const accounts = d.accounts || [];
  const accountRows = accounts.map(a => [
    "<b>" + esc(a.email) + "</b>" + (a.primary ? " (primary)" : "") +
      "<br><span class='note'>" + (a.scopes || []).length + " scopes granted</span>",
    a.status === "connected" ? badge("connected") : badge(a.status),
    when(a.connectedAt),
    when(a.lastHealthCheckAt),
    '<span class="rowbtns"><button class="hbtn" data-act="google-health">Health</button>' +
    '<button class="r-warn" data-act="google-disconnect" data-id="' + esc(a.id) + '">Disconnect</button></span>'
  ]);
  const checklist = [
    ["Google OAuth Client ID (GOOGLE_OAUTH_CLIENT_ID)", Boolean(d.configured)],
    ["Google OAuth Client Secret (GOOGLE_OAUTH_CLIENT_SECRET)", Boolean(d.clientSecretConfigured)],
    ["Redirect URI registered in Google Cloud Console (shown below)", null],
    ["Google account connected", accounts.length > 0],
    ["All required scopes granted", accounts.some(a => (a.scopes || []).length >= 10)]
  ].map(([label, state]) =>
    "<div><span>" + esc(label) + "</span><div>" +
    (state === null ? "see below" : (state ? "✓ done" : "— pending")) + "</div></div>"
  ).join("");
  return "<div class='card'><p><b>Google Workspace — native OAuth 2.0</b></p>" +
    "<div class='kv' style='padding:.4rem 0'>" + checklist + "</div>" +
    (d.configured
      ? "<p class='note'>Register this EXACT redirect URI in Google Cloud Console → APIs & Services → Credentials → your OAuth client → Authorized redirect URIs: <code>" + esc(d.redirectUri) + "</code></p>" +
        "<button class='hbtn r-ok' data-act='google-connect'>Connect a Google account</button>" +
        (d.clientSecretConfigured ? "" : "<p class='note'>GOOGLE_OAUTH_CLIENT_ID is set but GOOGLE_OAUTH_CLIENT_SECRET is not — the consent screen would start but the token exchange would always fail. Set it as a Worker secret (see INTEGRATIONS.md).</p>")
      : "<p class='note'>GOOGLE_OAUTH_CLIENT_ID is not set — see INTEGRATIONS.md for the one-time Google Cloud setup (free).</p>") +
    "</div>" +
    (accountRows.length
      ? table(["Account","Status","Connected","Last health","Actions"], accountRows)
      : emptyNote("No Google account connected. The Apps Script adapter path keeps working independently.")) +
    "<div class='card'><p><b>Requested scopes (least privilege)</b></p><p class='note'>" +
      (d.scopes || []).map(s => esc(s.replace("https://www.googleapis.com/auth/", ""))).join(" · ") +
      "</p><p class='note'>gmail.send can be omitted when connecting to disable sending entirely.</p></div>";
}
function renderMonitors(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No page monitors. Create one from Telegram: /monitor <https url>");
  return table(["URL","Last checked","Last changed","Id"], d.map(m => [
    esc(m.url), when(m.last_checked_at), when(m.last_changed_at),
    "<span class='note'>" + esc(m.id) + "</span>"
  ]));
}
function renderSettings(d){
  const rows = Array.isArray(d) ? d : [];
  return rows.length
    ? table(["Setting","Value","Updated"], rows.map(s => [esc(s.key), esc(s.value), when(s.updated_at)]))
    : emptyNote("No settings stored yet.");
}
function renderMonitoring(d){
  let html = statsGrid([
    ["Errors 24h","errors24h"],["Warnings 24h","warnings24h"],["Telegram errors 24h","telegramErrors24h"],
    ["Failed runs 24h","failedRuns24h"],["Queued runs","queuedRuns"],["Rate limits 24h","rateLimitEvents24h"],
    ["Failovers 7d","providerFailures7d"]
  ], d);
  const latency = d.providerLatency || [];
  if (latency.length) {
    html += table(["Provider","Avg latency","Requests"], latency.map(l => [
      esc(l.provider_id), Math.round(Number(l.latency) || 0) + "ms", esc(l.requests)
    ]));
  }
  html += '<div id="eventsHere"></div>';
  return html;
}

// ---------------------------- forms ----------------------------
let directoryCache = null;   // v20: provider directory for the form dropdown
function keysForm(){
  // v20 simple form: provider (directory dropdown) + model + key.
  // Advanced fields (name, priority, test) stay visible but optional.
  const options = (directoryCache || [])
    .map(p => '<option value="' + esc(p.providerId) + '">' + esc(p.name) + (p.configured ? " ✓" : "") + '</option>')
    .join("");
  return '<form class="card" id="addKeyForm">' +
    '<div class="row">' +
    '<div><label for="kProvider">Provider</label><select id="kProvider" required>' +
      '<option value="" disabled selected>— select a provider —</option>' + options +
      '<option value="__custom">Custom provider…</option>' +
    "</select></div>" +
    '<div><label for="kModel">Model name / ID</label><input id="kModel" maxlength="120" placeholder="gpt-4o-mini / gemini-2.0-flash / llama-3.3-70b" required></div>' +
    '<div><label for="kKey">API key</label><input id="kKey" type="password" autocomplete="off" placeholder="paste your key" required></div>' +
    "</div>" +
    '<div class="row">' +
    '<div id="kBaseWrap" style="display:none"><label for="kBase">Base URL (custom providers)</label><input id="kBase" maxlength="300" placeholder="https://api.example.com/v1"></div>' +
    '<div><label for="kTest">Test after saving</label><select id="kTest"><option value="yes">Yes</option><option value="no">No</option></select></div>' +
    '<div><label for="kDefault">Make default model</label><select id="kDefault"><option value="yes">Yes</option><option value="no">No</option></select></div>' +
    "</div>" +
    '<button class="submit" type="submit">Save provider</button>' +
    '<p class="note">1. select provider · 2. type the model ID · 3. paste the key — saved encrypted (AES-256-GCM), tested immediately, and usable by chat, research and automations. The key is never shown again.</p>' +
    "</form>";
}
function renderDirectory(d){
  if (!d || !Array.isArray(d.providers) || !d.providers.length) {
    return emptyNote("Provider directory unavailable — apply schema-upgrades-v19.sql + v20 to load the registry.");
  }
  const cats = {};
  for (const p of d.providers) (cats[p.category] = cats[p.category] || []).push(p);
  return Object.entries(cats).map(([cat, list]) =>
    "<h4>" + esc(cat) + " (" + list.length + ")</h4>" +
    table(["Provider","Endpoint","Setup","Docs"],
      list.map(p => [
        "<b>" + esc(p.name) + "</b><br><span class='note'>" + esc(p.providerId) + (p.apiProtocol ? " · " + esc(p.apiProtocol) : "") + "</span>",
        "<span class='note'>" + esc((p.baseUrl || "—").slice(0, 60)) + "</span>",
        p.configured
          ? '<span class="badge b-ok">configured</span>'
          : (p.requiresKey ? '<span class="badge b-muted">awaiting key</span>' : '<span class="badge b-ok">keyless</span>'),
        p.docsUrl ? '<a href="' + esc(p.docsUrl) + '" target="_blank" rel="noopener">docs ↗</a>' : "—"
      ])) + (p_isLocalNote(cat))
  ).join("");
  function p_isLocalNote(cat){ return cat === "local" ? "<p class='note'>Local endpoints (Ollama, vLLM, LM Studio…) must be reachable over https from the Worker — localhost on your computer is NOT reachable from Cloudflare.</p>" : ""; }
}
function renderSearchProviders(d){
  if (!d || !Array.isArray(d.configured)) return emptyNote("Search providers unavailable.");
  const configured = table(
    ["Provider","Category","Key","Status","Priority","Requests","Errors","Last success","Actions"],
    d.configured.map(p => [
      "<b>" + esc(p.displayName) + "</b>" + (p.docsUrl ? "<br><span class='note'><a href='" + esc(p.docsUrl) + "' target='_blank' rel='noopener'>docs ↗</a></span>" : ""),
      esc(p.category),
      p.hasKey ? '<span class="badge b-ok">saved</span>' : '<span class="badge b-muted">no key</span>',
      badge(p.status) + (p.statusDetail ? "<br><span class='note'>" + esc(String(p.statusDetail).slice(0, 80)) + "</span>" : ""),
      esc(p.priority), esc(p.requestCount), esc(p.errorCount),
      p.lastSuccessAt ? when(p.lastSuccessAt) : "—",
      '<span class="rowbtns">' +
      (p.hasKey
        ? '<button class="r-accent" data-act="sptest" data-id="' + esc(p.id) + '">Test</button>' +
          '<button class="r-bad" data-act="spdelete" data-id="' + esc(p.id) + '">Remove key</button>'
        : '<button class="r-ok" data-act="spadd" data-id="' + esc(p.id) + '">Add key</button>') +
      "</span>"
    ])
  );
  const keyless = table(
    ["Provider","Category","Auth","Note"],
    (d.keyless || []).map(p => [
      "<b>" + esc(p.displayName) + "</b>", esc(p.category),
      '<span class="badge b-ok">keyless</span>',
      "<span class='note'>" + esc(p.note || "Free public API — always-available fallback.") + "</span>"
    ])
  );
  return "<h4>Configured (with API keys)</h4>" + configured +
    "<h4>Always-on keyless fallbacks</h4>" +
    "<p class='note'>These free public APIs (Wikipedia, OpenAlex, arXiv, Crossref, Europe PMC, GitHub) run with no key and no signup — research never fails for lack of a search key. They are tried after your configured providers.</p>" + keyless;
}
function renderResearchRuns(d){
  if (!Array.isArray(d) || !d.length) return emptyNote("No research runs yet.");
  return table(
    ["Topic","Mode","Status","Stage","Sources","Pages ok/fail","Duration","Error","When"],
    d.map(r => [
      "<b>" + esc(r.topic) + "</b>", esc(r.mode), badge(r.status === "completed" ? "succeeded" : r.status),
      esc(r.stage || "—"), esc(r.sources_found),
      esc((r.pages_fetched || 0) + "/" + (r.pages_failed || 0)),
      r.duration_ms ? Math.round(r.duration_ms / 1000) + "s" : "—",
      r.error_kind ? "<span class='note'>" + esc(r.error_kind + (r.error_detail ? ": " + String(r.error_detail).slice(0, 80) : "")) + "</span>" : "—",
      when(r.created_at)
    ])
  );
}
function automationForm(){
  return '<form class="card" id="addPlanForm">' +
    '<div class="row">' +
    '<div><label for="pTitle">Title</label><input id="pTitle" maxlength="80" required placeholder="Evening review"></div>' +
    '<div><label for="pDesc">Description</label><input id="pDesc" maxlength="200" placeholder="Sends my evening summary"></div>' +
    "</div>" +
    '<div class="row">' +
    '<div><label for="pKind">Schedule kind</label><select id="pKind"><option>daily</option><option>weekdays</option><option>weekly</option><option>monthly</option><option>once</option></select></div>' +
    '<div><label for="pTime">Time (HH:MM local)</label><input id="pTime" placeholder="18:00" value="18:00"></div>' +
    '<div><label for="pDate">Date (once only, YYYY-MM-DD)</label><input id="pDate" placeholder="2026-12-24"></div>' +
    '<div><label for="pTz">Timezone (IANA)</label><input id="pTz" placeholder="Asia/Kolkata" value="Asia/Kolkata"></div>' +
    "</div>" +
    '<div><label for="pActions">Actions (JSON list — validated server-side)</label><textarea id="pActions">[{"type":"report_generate","sections":["evening"]},{"type":"telegram_notify"}]</textarea></div>' +
    '<button class="submit" type="submit">Create plan</button>' +
    '<p class="note">Every plan is created "awaiting approval" — nothing runs until you approve it in the Plans section. Actions are validated against the server-side registry.</p>' +
    "</form>";
}
function researchForm(){
  return '<form class="card" id="researchForm">' +
    '<div class="row"><div><label for="rTopic">Research topic</label><input id="rTopic" maxlength="200" required placeholder="latest developments in fusion energy"></div></div>' +
    '<button class="submit" type="submit">Start background research</button>' +
    '<p class="note">Runs asynchronously; the cited report is delivered to your chat when ready.</p></form>';
}
function settingsForm(){
  return '<form class="card" id="settingsForm">' +
    '<div class="row">' +
    '<div><label for="sMorning">Morning briefing time (HH:MM)</label><input id="sMorning" placeholder="08:00"></div>' +
    '<div><label for="sEvening">Evening summary time (HH:MM)</label><input id="sEvening" placeholder="19:00"></div>' +
    '<div><label for="sTz">Default timezone (IANA)</label><input id="sTz" placeholder="Asia/Kolkata"></div>' +
    '<div><label for="sProactive">Proactive agent</label><select id="sProactive"><option value="">—</option><option value="on">on</option><option value="off">off</option></select></div>' +
    "</div>" +
    '<button class="submit" type="submit">Save settings</button></form>';
}
function routingForm(d){
  return '<form class="card" id="routingForm">' +
    '<div class="row">' +
    '<div><label for="rotSwitch">Automatic rotation</label><select id="rotSwitch"><option value="on"' + (d.autoRotationEnabled ? " selected" : "") + '>ON</option><option value="off"' + (!d.autoRotationEnabled ? " selected" : "") + '>OFF</option></select></div>' +
    '<div><label for="rotStrategy">Strategy</label><select id="rotStrategy">' +
      '<option value="priority-rr"' + (d.strategy === "priority-rr" ? " selected" : "") + ">Priority + round-robin</option>" +
      '<option value="strict-priority"' + (d.strategy === "strict-priority" ? " selected" : "") + ">Strict priority</option>" +
      '<option value="free-first"' + (d.strategy === "free-first" ? " selected" : "") + ">Free-first (known-free before priority)</option>" +
      '<option value="lowest-latency"' + (d.strategy === "lowest-latency" ? " selected" : "") + ">Lowest latency (fastest recorded)</option>" +
      '<option value="lowest-cost"' + (d.strategy === "lowest-cost" ? " selected" : "") + ">Lowest cost (free split, then latency)</option>" +
      "</select></div>" +
    '<div><label for="rotCost">Prefer free models</label><select id="rotCost"><option value="on"' + (d.preferFree !== false ? " selected" : "") + '>ON</option><option value="off"' + (d.preferFree === false ? " selected" : "") + '>OFF</option></select></div>' +
    '<div><label for="softLimit">Daily soft token limit</label><input id="softLimit" type="number" min="1" placeholder="unlimited" value="' + esc(d.dailySoftTokenLimit || "") + '"></div>' +
    '<div><label for="hardLimit">Daily hard token limit</label><input id="hardLimit" type="number" min="1" placeholder="unlimited" value="' + esc(d.dailyHardTokenLimit || "") + '"></div>' +
    "</div>" +
    '<button class="submit" type="submit">Save routing</button>' +
    '<p class="note">Next eligible key: ' + (d.nextEligibleKey ? esc(d.nextEligibleKey.name) + " (" + esc(d.nextEligibleKey.maskedHint) + ")" : "none — legacy secret only") +
    " · Rate-limited providers are never bypassed with another key of the same provider.</p></form>";
}
function alertsPrefsForm(prefs){
  return '<form class="card" id="prefsForm"><div class="row">' +
    prefs.map(p =>
      '<div><label for="pref_' + esc(p.category) + '">' + esc(p.category) + '</label>' +
      '<select id="pref_' + esc(p.category) + '" data-category="' + esc(p.category) + '">' +
      '<option value="on"' + (p.enabled ? " selected" : "") + '>notify</option>' +
      '<option value="off"' + (!p.enabled ? " selected" : "") + '>silent</option></select></div>'
    ).join("") +
    '</div><button class="submit" type="submit">Save notification preferences</button></form>';
}

// ------------------------ AI Control Center (v10) ------------------------
function aiTabsStrip(){
  return '<div class="tabs" role="tablist" aria-label="AI Control Center">' +
    AI_TABS.map(([id, label]) =>
      '<button role="tab" aria-selected="' + (aiTab === id) + '" class="tab' +
      (aiTab === id ? " active" : "") + '" data-aitab="' + id + '">' + label + "</button>"
    ).join("") + "</div>";
}
function kv(pairs){
  return '<div class="kv">' + pairs.map(([k, v]) => "<div><span>" + k + "</span><div>" + v + "</div></div>").join("") + "</div>";
}
function statBlock(title, pairs){
  return '<div class="ccard"><h3>' + title + "</h3>" + kv(pairs) + "</div>";
}
function renderCcOverview(o){
  if (!o || o.unavailable) return emptyNote("AI overview is not available right now.");
  const p = o.providers, k = o.keys, m = o.models, u = o.usage;
  return statsGrid([
    ["Providers", "pTotal"], ["Healthy providers", "pHealthy"], ["Keys", "kTotal"],
    ["Valid keys", "kValid"], ["Discovered models", "mTotal"], ["Known-free models", "mFree"]
  ], { pTotal: p.total, pHealthy: p.healthy, kTotal: k.total, kValid: k.valid, mTotal: m.total, mFree: m.freeKnown })
    + '<div class="cards">'
    + statBlock("Credentials", [["Valid / enabled", k.valid], ["Invalid", k.invalid], ["Disabled", k.disabled],
        ["Quarantined", k.quarantined], ["Untested", k.untested], ["Rate-limited now", k.rateLimitedNow]])
    + statBlock("Requests today", [["Requests", u.today.requests], ["Failures", u.today.failures],
        ["Avg latency", u.today.avgLatencyMs === null || u.today.avgLatencyMs === undefined ? "Not available" : Math.round(u.today.avgLatencyMs) + " ms"],
        ["Failovers today", o.failoversToday]])
    + statBlock("Requests this month", [["Requests", u.month.requests], ["Failures", u.month.failures],
        ["Prompt tokens", u.month.promptTokens], ["Completion tokens", u.month.completionTokens]])
    + statBlock("Routing", [["Strategy", esc(o.routing.strategy)], ["Auto rotation", o.routing.autoRotationEnabled ? "ON" : "OFF"],
        ["Prefer free", o.routing.preferFree ? "ON" : "OFF"], ["Free-only strict", o.routing.freeOnlyStrict ? "strict" : "off"],
        ["Estimated cost", o.estimatedCost === null ? "Not available" : o.estimatedCost]])
    + "</div>"
    + '<p class="note">Cost is shown as "Not available" until verified per-model pricing is configured — it is never invented. '
    + "Models are recorded from provider responses during key tests; capability metadata is never guessed.</p>";
}
function providerForm(){
  return '<form class="card" id="providerForm">' +
    '<div class="row">' +
    '<div><label for="prName">Provider name</label><input id="prName" maxlength="40" placeholder="My Gateway" required></div>' +
    '<div><label for="prUrl">Base URL (https)</label><input id="prUrl" type="url" placeholder="https://api.example.com/v1" required></div>' +
    '<div><label for="prKind">API format</label><select id="prKind"><option value="openai">OpenAI-compatible (/v1/chat/completions)</option><option value="gemini_native">Google Gemini native</option><option value="cloudflare_native">Cloudflare Workers AI</option></select></div>' +
    "</div>" +
    '<button class="submit" type="submit">Add provider</button>' +
    '<p class="note">The URL is validated server-side (https only). Custom headers and request timeouts are not supported yet — see docs/AI_PROVIDER_SETUP.md.</p></form>';
}
function renderCcProviders(h){
  if (!h || !Array.isArray(h.providers)) return emptyNote("Provider data is not available right now.");
  return providerForm() + '<div class="cards">' + h.providers.map(pr =>
    '<div class="card-unit"><div class="title">' + esc(pr.display_name) + " " +
    badge(pr.quota_state === "exhausted" ? "paused" : (pr.circuit_state === "open" ? "degraded" : "ok")) + "</div>" +
    '<div class="meta">ID: ' + esc(pr.id) + (pr.kind ? " · " + esc(pr.kind) : "") + "<br>" +
    "Free tier: " + esc(pr.free_tier || "unknown") + ' <select class="chatpick" data-act="provider-classify" data-id="' + esc(pr.id) + '" aria-label="Pricing classification for ' + esc(pr.display_name) + '">' +
      ["free", "paid", "unknown"].map(tier =>
        '<option value="' + tier + '"' + ((pr.free_tier || "unknown") === tier ? " selected" : "") + ">" + tier + "</option>").join("") +
    "</select><br>" +
    "Keys: " + (pr.healthyKeys || 0) + " healthy / " + (pr.keyCount || 0) + ' total</div><div class="note">Free-only mode serves only "free" — set this only from verified pricing.</div></div>'
  ).join("") + "</div>" +
  (h.providers.length ? "" : emptyNote("No providers yet. Add one above, or add a key for the built-in Groq/OpenAI providers in the API Keys tab."));
}
function renderCcModels(cat, favorites){
  const favSet = new Set((favorites || []).map(f => f.providerId + "|" + f.model));
  const providers = Object.keys(cat || {});
  if (!providers.length) return emptyNote("No models discovered yet. Test a key in the API Keys tab — models are recorded from provider responses, never invented.");
  return '<p class="note">Search filters all discovered models. ★ marks favorites (saved per provider+model, UI-only — favorites never change routing).</p>' +
    '<div class="filters"><div><label for="mSearch">Search</label><input id="mSearch" placeholder="llama, gpt-oss…"></div></div>' +
    providers.map(pid =>
      '<details class="collapse"><summary>' + esc(pid) + " (" + (cat[pid].length) + ')</summary><div class="body">' +
      '<div class="tablewrap"><table><tr><th>Model</th><th>Seen</th><th></th></tr>' +
      cat[pid].map(row =>
        "<tr><td>" + esc(row.model) + "</td><td>" + when(row.seenAt) + "</td>" +
        '<td><button class="hbtn" data-act="favorite" data-provider="' + esc(pid) + '" data-model="' + esc(row.model) + '">' +
        (favSet.has(pid + "|" + row.model) ? "★" : "☆") + "</button></td></tr>"
      ).join("") + "</table></div></div></details>"
    ).join("");
}
function renderModelConfig(h){
  if (!h || !Array.isArray(h.keys) || !h.keys.length) return emptyNote("No keys yet. A key's default model is used for every request on that key — set it in the API Keys tab after adding a key.");
  return '<p class="note">Each key serves requests with its default model. The runtime also applies Task Models (next tab) as a preference layer on top.</p>' +
    '<div class="cards">' + h.keys.map(key =>
      '<form class="card-unit" data-keyedit="' + esc(key.id) + '">' +
      '<div class="title">' + esc(key.name) + " " + badge(key.status) + "</div>" +
      '<div class="meta">' + esc(key.maskedHint) + " · priority " + key.priority + "</div>" +
      '<label style="padding-top:.4rem">Default model</label>' +
      '<input class="editModel" maxlength="120" value="' + esc(key.model || "") + '" placeholder="openai/gpt-oss-120b">' +
      '<label style="padding-top:.4rem">Priority (0 = highest)</label>' +
      '<input class="editPriority" type="number" min="0" max="1000" value="' + key.priority + '">' +
      '<button class="submit" type="submit" style="margin-top:.6rem">Save</button></form>'
    ).join("") + "</div>";
}
function renderTaskModels(tp, providers){
  if (!tp || !Array.isArray(tp.profiles)) return emptyNote("Task profiles are not available right now.");
  const providerOptions = '<option value="">— any (global routing) —</option>' +
    (tp.providers || []).map(pr =>
      '<option value="' + esc(pr.id) + '">' + esc(pr.displayName) + " (" + esc(pr.freeTier || "unknown") + ")</option>"
    ).join("");
  return '<form class="card" id="taskProfileForm">' +
    '<div class="row">' +
    '<div><label for="tpTask">Task</label><select id="tpTask">' +
      tp.profiles.map(pf => '<option value="' + esc(pf.task) + '">' + esc(pf.label) + "</option>").join("") + "</select></div>" +
    '<div><label for="tpProvider">Preferred provider</label><select id="tpProvider">' + providerOptions + "</select></div>" +
    '<div><label for="tpModel">Preferred model</label><input id="tpModel" maxlength="120" placeholder="openai/gpt-oss-120b"></div>' +
    "</div>" +
    '<div class="row">' +
    '<div><label for="tpFree">Free-only for this task</label><select id="tpFree"><option value="off">No</option><option value="on">Yes — skip paid providers</option></select></div>' +
    '<div><label for="tpMaxTokens">Max tokens</label><input id="tpMaxTokens" type="number" min="0" max="8192" placeholder="default"></div>' +
    '<div><label for="tpTemp">Temperature (0-2)</label><input id="tpTemp" type="number" min="0" max="2" step="0.1" placeholder="default"></div>' +
    "</div>" +
    '<button class="submit" type="submit">Save task profile</button> ' +
    '<button class="hbtn" type="button" id="tpClear" style="min-height:44px">Clear this profile</button>' +
    '<p class="note">A task profile BIASES routing — the preferred provider and model are tried first. It never bypasses the strict free-only policy, provider quotas, circuit breakers or your daily token budgets; if the preferred key is ineligible the request falls back to normal routing.</p></form>' +
    '<div class="tablewrap"><table><tr><th>Task</th><th>Provider</th><th>Model</th><th>Free-only</th><th>Updated</th></tr>' +
    tp.profiles.map(pf =>
      "<tr><td>" + esc(pf.label) + "</td><td>" + (pf.providerId ? esc(pf.providerId) : "—") + "</td>" +
      "<td>" + (pf.model ? esc(pf.model) : "—") + "</td><td>" + (pf.freeOnly ? "yes" : "no") + "</td>" +
      "<td>" + when(pf.updatedAt) + "</td></tr>"
    ).join("") + "</table></div>";
}
function renderFreeModels(cat, h, favorites){
  const freeProviders = new Set((h?.providers || []).filter(pr => pr.free_tier === "free").map(pr => pr.id));
  const favSet = new Set((favorites || []).map(f => f.providerId + "|" + f.model));
  const rows = [];
  for (const [pid, models] of Object.entries(cat || {})) {
    for (const row of models) {
      const knownFree = freeProviders.has(pid) || row.model.includes(":free");
      if (knownFree) rows.push({ pid, model: row.model, seenAt: row.seenAt });
    }
  }
  return '<p class="note">A model is listed here ONLY when it is known free: the provider is flagged free, or the model id follows the ":free" convention. Everything else stays "unknown cost" and is never guessed free. Provider flags come from automatic detection (a paid-response marks a provider paid).</p>' +
    (rows.length ? '<div class="tablewrap"><table><tr><th>Provider</th><th>Model</th><th>Last seen</th><th></th></tr>' +
      rows.map(r =>
        "<tr><td>" + esc(r.pid) + "</td><td>" + esc(r.model) + "</td><td>" + when(r.seenAt) + "</td>" +
        '<td><button class="hbtn" data-act="favorite" data-provider="' + esc(r.pid) + '" data-model="' + esc(r.model) + '">' +
        (favSet.has(r.pid + "|" + r.model) ? "★" : "☆") + "</button></td></tr>"
      ).join("") + "</table></div>"
    : emptyNote('No known-free models discovered yet. Free-tier classification appears after a provider is detected free or a ":free" model is seen in a key test.'));
}
function renderQuotas(h){
  if (!h || !Array.isArray(h.providers)) return emptyNote("Provider data is not available right now.");
  return '<p class="note">Per-provider daily quotas are enforced before every request. A provider that exceeds its limit is paused until 00:00 UTC — no key rotation can bypass it. 0 clears a limit.</p>' +
    '<div class="cards">' + h.providers.map(pr =>
      '<form class="card-unit" data-quota="' + esc(pr.id) + '">' +
      '<div class="title">' + esc(pr.display_name) + " " + badge(pr.quota_state === "exhausted" ? "paused" : "ok") + "</div>" +
      '<div class="meta">ID: ' + esc(pr.id) + "</div>" +
      '<label style="padding-top:.4rem">Daily request limit</label>' +
      '<input class="qRequests" type="number" min="0" value="' + (pr.daily_request_limit ?? "") + '" placeholder="unlimited">' +
      '<label style="padding-top:.4rem">Daily token limit</label>' +
      '<input class="qTokens" type="number" min="0" value="' + (pr.daily_token_limit ?? "") + '" placeholder="unlimited">' +
      '<button class="submit" type="submit" style="margin-top:.6rem">Save quota</button></form>'
    ).join("") + "</div>" +
    '<p class="note">Daily request/token limits live on the provider row; the request counts reset at 00:00 UTC. Global token budgets are in AI Routing.</p>';
}
function renderLogs(l, providers){
  if (!l || !Array.isArray(l.rows)) return emptyNote("Request logs are not available right now.");
  const providerOptions = '<option value="">All providers</option>' +
    (providers || []).map(pr => '<option value="' + esc(pr.id) + '">' + esc(pr.id) + "</option>").join("");
  return '<form class="filters" id="logFilters">' +
    '<div><label for="lfProvider">Provider</label><select id="lfProvider">' + providerOptions + "</select></div>" +
    '<div><label for="lfModel">Model contains</label><input id="lfModel" maxlength="80" placeholder="gpt-oss"></div>' +
    '<div><label for="lfStatus">Status</label><select id="lfStatus"><option value="">All</option><option value="ok">Succeeded</option><option value="failed">Failed</option></select></div>' +
    '<div style="align-self:end"><button class="submit" type="submit" style="min-height:44px">Apply</button></div>' +
    "</form>" +
    (l.rows.length ? '<div class="tablewrap"><table><tr><th>Time</th><th>Task</th><th>Provider</th><th>Model</th><th>Tokens</th><th>Latency</th><th>Result</th></tr>' +
      l.rows.map(row =>
        "<tr><td>" + when(row.createdAt) + "</td><td>" + esc(row.purpose) + "</td><td>" + esc(row.providerId || "legacy") + "</td>" +
        "<td>" + esc(row.model) + "</td><td>" + (row.totalTokens || 0) + "</td>" +
        "<td>" + (row.latencyMs == null ? "—" : Math.round(row.latencyMs) + " ms") + "</td>" +
        "<td>" + badge(row.success ? "succeeded" : "failed") +
        (row.errorKind ? ' <span class="note">' + esc(row.errorKind) + "</span>" : "") + "</td></tr>"
      ).join("") + "</table></div>"
      + '<div class="pager"><button id="logsPrev"' + (l.page <= 1 ? " disabled" : "") + ">‹ Prev</button><span>" + l.page + " / " + l.pages + '</span><button id="logsNext"' + (l.page >= l.pages ? " disabled" : "") + ">Next ›</button></div>"
    : emptyNote("No requests match these filters yet."));
}
function renderMultiModel(c){
  if (!c) return emptyNote("Multi-model configuration is not available right now.");
  return '<form class="card" id="multiModelForm">' +
    '<div class="row">' +
    '<div><label for="mmEnabled">Multi-model research</label><select id="mmEnabled"><option value="on"' + (c.enabled ? " selected" : "") + '>Enabled</option><option value="off"' + (!c.enabled ? " selected" : "") + '>Disabled</option></select></div>' +
    '<div><label for="mmModels">Max models per run (1-3)</label><input id="mmModels" type="number" min="1" max="3" value="' + c.maxModels + '"></div>' +
    '<div><label for="mmRounds">Max rounds (1-2)</label><input id="mmRounds" type="number" min="1" max="2" value="' + c.maxRounds + '"></div>' +
    "</div>" +
    '<div class="row">' +
    '<div><label for="mmTokens">Max tokens per run (500-24000)</label><input id="mmTokens" type="number" min="500" max="24000" value="' + c.maxTokens + '"></div>' +
    '<div><label for="mmTimeout">Timeout ms (5000-120000)</label><input id="mmTimeout" type="number" min="5000" max="120000" value="' + c.timeoutMs + '"></div>' +
    "</div>" +
    '<button class="submit" type="submit">Save multi-model settings</button>' +
    '<p class="note">These caps govern the multi-model research modes (compare / consensus). The config can only LOWER the hard per-task ceiling — the dashboard can never raise it past the safe maximum. Simple requests always use a single model.</p></form>';
}
function renderPlayground(h){
  const providerOptions = '<option value="">Auto (router picks)</option>' +
    (h?.providers || []).map(pr => '<option value="' + esc(pr.id) + '">' + esc(pr.display_name) + (pr.free_tier === "paid" ? " (paid)" : "") + "</option>").join("");
  return '<form class="card" id="playgroundForm">' +
    '<div class="row">' +
    '<div><label for="pgProvider">Provider</label><select id="pgProvider">' + providerOptions + "</select></div>" +
    '<div><label for="pgModel">Model (optional)</label><input id="pgModel" maxlength="120" placeholder="key default"></div>' +
    "</div>" +
    '<div><label for="pgPrompt">Prompt (max 2000 characters)</label><textarea id="pgPrompt" maxlength="2000" required placeholder="Say hello in one sentence."></textarea></div>' +
    '<button class="submit" type="submit">Run test call</button>' +
    '<p class="note">One real capped call (300 tokens, temperature 0.2) through the same gateway as every other request — quotas, free-only policy and circuit breakers all apply. No tools are executed. If you selected a provider not flagged free, the call may consume paid quota — check the provider badge first.</p></form>' +
    '<div id="pgResult"></div>';
}
// ---------------------------- AI Chat (v13) ----------------------------
// The dashboard chat shares the exact Telegram pipeline: the same stored
// history, summaries, memory, router (tools/search) and the sticky
// conversation model assignment. One conversation, one history, two
// clients. Streaming is not implemented (provider adapters are single
// request/response) — the send button shows a real thinking state and
// can be aborted client-side.
let chatState = { current: null, key: null, model: null, pinned: false, list: null, log: [], sending: false, lastUsage: null, selected: null, turnId: null };

function renderChat(d){
  const conversations = (d && d.conversations) || [];
  chatState.list = conversations;
  if (!chatState.current) {
    const active = conversations.find(c => c.chatId === chatState.selected) || conversations[0];
    chatState.current = active ? active.chatId : null;
    chatState.key = active ? active.key : null;
    chatState.model = active ? active.model : null;
    chatState.pinned = active ? active.pinned : false;
    chatState.title = active ? active.title : null;
  }
  const list = conversations.map(c =>
    '<button class="chat-item' + (c.chatId === chatState.current ? " on" : "") + '" data-act="chat-open" data-id="' + esc(c.chatId) + '">' +
      '<span class="chat-item-source">' + (c.source === "dashboard" ? "✎" : "✉") + "</span>" +
      '<span class="chat-item-title">' + esc(c.title || String(c.chatId).slice(0, 22)) + "</span>" +
      '<span class="chat-item-meta">' + (c.model ? esc(c.model) + (c.pinned ? " 📌" : "") : "auto") + " · " + when(c.lastAt) + "</span>" +
    "</button>").join("");

  return '<div class="chatwrap">' +
    '<div class="chatlist">' +
      '<div class="rowbtns" style="margin-bottom:.5rem">' +
        '<button class="hbtn" data-act="chat-new">＋ New chat</button>' +
      "</div>" +
      '<select id="chatPick" aria-label="Choose conversation" class="chatpick">' +
        (conversations.length
            ? conversations.map(c => '<option value="' + esc(c.chatId) + '"' + (c.chatId === chatState.current ? " selected" : "") + ">" +
              esc((c.source === "dashboard" ? "✎ " : "✉ ") + (c.title || String(c.chatId).slice(0, 26)) + (c.model ? " — " + c.model : "")) + "</option>").join("")
          : '<option value="">No conversations yet</option>') +
      "</select>" +
      (list ? '<div class="chatitems">' + list + "</div>" : emptyNote("Send your first message to start a chat.")) +
    "</div>" +
    '<div class="chatmain">' +
      '<div class="chathead">' +
        '<div><b id="chatTitleText">' + esc(chatState.title || chatState.current || "Chat") + '</b>' +
        (chatState.current ? ' <button class="bubble-btn" data-act="chat-rename" aria-label="Rename conversation">✎</button>' : "") +
        ' <span class="note" id="chatModelNote">' +
          (chatState.current
            ? "model: " + (chatState.model ? esc(chatState.model) + (chatState.pinned ? " (pinned)" : "") : "automatic routing")
            : "start a conversation") + "</span></div>" +
        '<div class="rowbtns">' +
          '<select id="chatModelPick" aria-label="Pin model" class="chatpick">' +
            '<option value="">Model: automatic</option>' +
          "</select>" +
          '<button class="hbtn" data-act="chat-refresh">↻</button>' +
          (chatState.current ? '<button class="r-warn" data-act="chat-delete">Delete</button>' : "") +
        "</div>" +
      "</div>" +
      '<div class="chatthread" id="chatThread">' +
        (chatState.current ? '<div class="loading">Loading messages…</div>' : emptyNote("Say something — your Telegram history is here too.")) +
      "</div>" +
      '<form id="chatForm" class="chatform">' +
        '<textarea id="chatInput" rows="2" maxlength="8000" placeholder="Message your assistant…" aria-label="Message" ' +
          (chatState.current ? "" : "disabled") + "></textarea>" +
        '<button class="submit" type="submit" id="chatSend" ' + (chatState.current ? "" : "disabled") + ">Send</button>" +
        '<button class="hbtn" type="button" id="chatStop" style="display:none">■ Stop</button>' +
      "</form>" +
    "</div>" +
  "</div>";
}

function chatBubble(message, index, isLast){
  const mine = message.role === "user";
  const body = mine || message.failed
    ? esc(message.content)
    : mdToHtml(message.content);
  const actions = mine ? "" :
    '<button class="bubble-btn" data-act="chat-copy" data-id="' + index + '" aria-label="Copy reply">⧉</button>' +
    (isLast && !chatState.sending
      ? '<button class="bubble-btn" data-act="chat-regenerate" aria-label="Regenerate reply">↻</button>'
      : "");
  return '<div class="bubble-row ' + (mine ? "mine" : "") + '">' +
    '<div class="bubble">' + body + "</div>" +
    '<span class="bubble-btns">' + actions + "</span>" +
  "</div>";
}

/** Safe minimal markdown for assistant replies: HTML-escaped FIRST, then
 *  only our own tags are introduced. Fenced code blocks with a copy
 *  button, inline code, bold, italic, links (https only), simple
 *  headings and list markers. Never trusts model output as HTML. */
function mdToHtml(text){
  const src = String(text || "");
  const blocks = [];
  // Pull fenced code blocks out before any other transform. The fence is
  // built from char codes because this whole script lives inside the
  // page template — a literal backtick would terminate it.
  const FENCE = String.fromCharCode(96, 96, 96);
  const fencePattern = new RegExp(FENCE + "([a-zA-Z0-9+#-]*)\\\\n([\\\\s\\\\S]*?)" + FENCE, "g");
  let work = src.replace(fencePattern, (m0, lang, code) => {
    blocks.push({ lang, code });
    return "\\u00a7BLOCK" + (blocks.length - 1) + "\\u00a7";
  });
  work = esc(work);
  // Fenced blocks return as pre+code with a copy button.
  work = work.replace(/\\u00a7BLOCK(\\d+)\\u00a7/g, (m0, i2) => {
    const block = blocks[Number(i2)];
    return '<pre class="md-code"><button class="bubble-btn md-copy" data-act="code-copy" type="button">&#10625; copy</button>' +
      '<code>' + esc(block.code.replace(/\\n$/, "")) + "</code></pre>";
  });
  const lines = work.split("\\n");
  const out = [];
  let inList = false;
  for (const line of lines) {
    const listMatch = line.match(/^\\s*[-\u2022]\\s+(.*)$/);
    if (listMatch) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push("<li>" + inlineMd(listMatch[1]) + "</li>");
      continue;
    }
    if (inList) { out.push("</ul>"); inList = false; }
    const heading = line.match(/^(#{1,4})\\s+(.*)$/);
    if (heading) {
      out.push("<b>" + inlineMd(heading[2]) + "</b>");
      continue;
    }
    out.push(inlineMd(line));
  }
  if (inList) out.push("</ul>");
  const liFix = new RegExp("</li><br><li>", "g");
  const openListFix = new RegExp("<br><ul>", "g");
  const closeListFix = new RegExp("</ul><br>", "g");
  return out.filter(part => part !== "").join("<br>")
    .replace(liFix, "</li><li>")
    .replace(openListFix, "<ul>").replace(closeListFix, "</ul>");
}
function inlineMd(escaped){
  const TICK = String.fromCharCode(96);
  const tickPattern = new RegExp(TICK + "([^" + TICK + "]+)" + TICK, "g");
  return String(escaped)
    .replace(tickPattern, "<code>$1</code>")
    .replace(/\\*\\*([^*]+)\\*\\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\\*([^*]+)\\*/g, "$1<i>$2</i>")
    .replace(/\\[([^\\]]+)\\]\\((https:\\/\\/[^\\s)]+)\\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

function renderChatThread(){
  const thread = document.getElementById("chatThread");
  if (!thread) return;
  thread.innerHTML = chatState.log.length
    ? chatState.log.map((m, i) => chatBubble(m, i, i === chatState.log.length - 1)).join("") +
      (chatState.sending ? '<div class="bubble-row"><div class="bubble bubble-thinking"><span class="dotpulse"></span> thinking…</div></div>' : "")
    : emptyNote("No messages in this conversation yet.");
  const titleEl = document.getElementById("chatTitleText");
  if (titleEl) titleEl.textContent = chatState.title || chatState.current || "Chat";
  const usage = chatState.lastUsage;
  const modelNote = document.getElementById("chatModelNote");
  if (modelNote) {
    modelNote.textContent = chatState.model
      ? "model: " + chatState.model + (chatState.pinned ? " (pinned)" : "")
      : "automatic routing";
    if (usage) {
      modelNote.textContent += " · last: " + usage.prompt_tokens + "+" + usage.completion_tokens + " tokens" +
        (usage.latency_ms ? ", " + usage.latency_ms + " ms" : "");
    }
  }
  thread.scrollTop = thread.scrollHeight;
}

async function loadChatThread(){
  if (!chatState.current) { chatState.log = []; renderChatThread(); return; }
  const result = await api("chat/messages?chat=" + encodeURIComponent(chatState.current));
  const data = result.data || {};
  chatState.log = data.messages || [];
  if (chatState.list) {
    const active = chatState.list.find(c => c.chatId === chatState.current);
    chatState.title = active ? active.title : chatState.title;
  }
  chatState.model = data.model || null;
  chatState.pinned = data.pinned === true;
  chatState.key = data.key || chatState.key;
  chatState.lastUsage = data.lastUsage || null;
  renderChatThread();
  await loadChatModelOptions();
}

/** Model selector: the honest recorded catalog (never invented). */
async function loadChatModelOptions(){
  const select = document.getElementById("chatModelPick");
  if (!select) return;
  let options = '<option value="">Model: automatic</option>';
  try {
    const result = await api("ai/models");
    const catalog = (result.data && result.data.catalog) || {};
    for (const [providerId, models] of Object.entries(catalog)) {
      for (const entry of models.slice(0, 50)) {
        options += '<option value="' + esc(providerId + "|" + entry.model) + '">' +
          esc(entry.model + " (" + providerId + ")") + "</option>";
      }
    }
    const pinValue = chatState.providerId && chatState.model
      ? chatState.providerId + "|" + chatState.model : "";
    select.innerHTML = options;
    if (pinValue) select.value = pinValue;
  } catch {
    select.innerHTML = options; // catalog unavailable → automatic only
  }
}

async function sendChatMessage(){
  const input = document.getElementById("chatInput");
  const form = document.getElementById("chatForm");
  if (!input || !form || chatState.sending || !chatState.current) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  chatState.sending = true;
  // Stage 17: the client proposes the turnId so Stop can cancel this
  // exact turn server-side while it is still in flight.
  chatState.turnId = crypto.randomUUID();
  chatState.log.push({ role: "user", content: text });
  renderChatThread();
  updateChatSendButtons(true);

  // v16: this turn's request owns its abort controller — Stop cancels
  // the browser's wait; the server may still finish (the reply then
  // appears on the next refresh, never silently dropped).
  chatState.abort = new AbortController();
  let result = null;
  try {
    result = await api("chat/send", { method: "POST", signal: chatState.abort.signal },
      { chat: chatState.current, message: text, turnId: chatState.turnId });
  } catch (error) {
    if (chatState.abort.signal.aborted) {
      chatState.log.push({ role: "assistant", failed: true,
        content: "⚠ Stopped. Server-side cancellation was requested; if the turn ran on another isolate it may still complete there — refresh to check." });
    } else {
      chatState.log.push({ role: "assistant", failed: true,
        content: "⚠ " + (error.message || "The request failed.") });
    }
  }
  chatState.sending = false;
  chatState.abort = null;
  if (result && result.ok) {
    chatState.log.push({ role: "assistant", content: result.reply });
    chatState.model = result.model || chatState.model;
    chatState.lastUsage = result.usage || null;
  } else if (result && !result.ok) {
    chatState.log.push({ role: "assistant", failed: true,
      content: "⚠ " + ((result.error && result.error.message) || result.error || "The request failed.") + "  (Tap ↻ to retry.)" });
  }
  updateChatSendButtons(false);
  renderChatThread();
  if (result && result.ok) loadChatConversations();
}
function updateChatSendButtons(sending){
  const send = document.getElementById("chatSend");
  const stop = document.getElementById("chatStop");
  if (send) send.style.display = sending ? "none" : "";
  if (stop) stop.style.display = sending ? "" : "none";
}

/** Regenerate: drop the last assistant reply in the view and re-send
 *  the last user message through the same pipeline. Both attempts stay
 *  in the stored history — refresh shows everything. */
async function regenerateChatReply(){
  if (chatState.sending || !chatState.current) return;
  let lastUser = null;
  while (chatState.log.length) {
    const last = chatState.log[chatState.log.length - 1];
    chatState.log.pop();
    if (last.role === "user") { lastUser = last.content; break; }
  }
  if (!lastUser) { renderChatThread(); return; }
  const input = document.getElementById("chatInput");
  if (input) { input.value = lastUser; }
  await sendChatMessage();
}

async function loadChatConversations(){
  const result = await api("chat/conversations");
  const conversations = (result.data && result.data.conversations) || [];
  if (chatState.current) {
    const active = conversations.find(c => c.chatId === chatState.current);
    chatState.model = active ? active.model : chatState.model;
    chatState.pinned = active ? active.pinned : chatState.pinned;
    chatState.title = active ? (active.title || chatState.title) : chatState.title;
  }
  chatState.list = conversations;
}

function bindChat(){
  const form = document.getElementById("chatForm");
  const pick = document.getElementById("chatPick");
  const modelPick = document.getElementById("chatModelPick");
  if (form) form.addEventListener("submit", event => {
    event.preventDefault();
    sendChatMessage();
  });
  const stop = document.getElementById("chatStop");
  if (stop) stop.addEventListener("click", async () => {
    // Stage 17: best-effort SERVER-side cancellation first (aborts the
    // provider request in the Worker), then the local fetch. If the
    // cancel lands on another isolate the server honestly reports a
    // miss and only the browser wait stops.
    if (chatState.turnId) {
      try { await post("chat/cancel", { turnId: chatState.turnId }); } catch {}
    }
    if (chatState.abort) chatState.abort.abort();
  });
  if (pick) pick.addEventListener("change", () => {
    chatState.current = pick.value || null;
    loadChatThread();
  });
  if (modelPick) modelPick.addEventListener("change", async () => {
    if (!chatState.key) return;
    const value = modelPick.value;
    const result = value
      ? await post("ai/conversation-pin", {
          conversationKey: chatState.key,
          providerId: value.split("|")[0],
          model: value.split("|").slice(1).join("|"),
          pinned: true
        })
      : await post("ai/conversation-pin", { conversationKey: chatState.key, pinned: false });
    if (result && result.ok) {
      chatState.pinned = Boolean(value);
      if (!value) chatState.model = null;
      toast(value ? "Model pinned — it is used first and never changed silently." : "Automatic routing restored.");
      loadChatThread();
    } else {
      toast((result && result.error) || "Could not change the model.", true);
    }
  });
  if (chatState.current) loadChatThread();
}

function renderAppsScript(d){
  if (!d || typeof d !== "object") return emptyNote("No Apps Script data.");
  const connections = d.connections || [];
  const rows = connections.map(c => {
    const fns = c.functions || [];
    const fnRows = fns.map(fn =>
      "<tr><td><code>" + esc(fn.action) + "</code>" + (fn.requiresApproval ? ' <span class="badge">approval</span>' : "") + "</td>" +
      "<td>" + esc((fn.description || "").slice(0, 60)) + "</td><td>" + esc(fn.risk) + "</td>" +
      "<td>" + (fn.enabled ? "✓" : "—") + "</td>" +
      "<td>" + fn.callCount + (fn.failCount ? " <span class='r-warn'>(" + fn.failCount + " failed)</span>" : "") + "</td>" +
      "<td>" + when(fn.lastExecutedAt) + "</td>" +
      '<td><button class="hbtn" data-act="appsscript-toggle-fn" data-id="' + esc(c.id) + '" data-fn="' + esc(fn.action) + '" data-on="' + (fn.enabled ? "1" : "0") + '">' + (fn.enabled ? "Disable" : "Enable") + '</button></td></tr>'
    ).join("");
    return "<div class='card'><p><b>" + esc(c.name) + "</b> " +
      (c.lastCheckOk ? badge("connected") : badge(c.status)) +
      (c.deploymentVersion ? " <span class='note'>v" + esc(c.deploymentVersion) + "</span>" : "") + "</p>" +
      "<p class='note'>" + esc(c.functionsEnabled) + "/" + esc(c.functionsTotal) + " functions enabled · endpoint <code>" + esc(c.endpointUrl.slice(0, 60)) + "…</code></p>" +
      (c.lastError ? "<p class='r-warn' style='margin:.2rem 0'>" + esc(c.lastError.slice(0, 120)) + "</p>" : "") +
      "<div class='rowbtns'>" +
      '<button class="hbtn" data-act="appsscript-test" data-id="' + esc(c.id) + '">Test connection</button>' +
      '<button class="hbtn" data-act="appsscript-edit-toggle" data-id="' + esc(c.id) + '">Edit</button>' +
      '<button class="r-warn" data-act="appsscript-delete" data-id="' + esc(c.id) + '">Delete</button></div>' +
      '<form id="asEdit-' + esc(c.id) + '" style="display:none" class="card innercard">' +
        '<div class="row"><div><label>Name</label><input id="asEditName-' + esc(c.id) + '" maxlength="60" value="' + esc(c.name) + '"></div>' +
        '<div><label>Deployment URL</label><input id="asEditUrl-' + esc(c.id) + '" value="' + esc(c.endpointUrl) + '"></div>' +
        '<div><label>New secret (leave blank to keep)</label><input id="asEditSecret-' + esc(c.id) + '" type="password" placeholder="unchanged"></div></div>' +
        '<button class="submit" data-act="appsscript-save" data-id="' + esc(c.id) + '" type="button">Save changes</button>' +
      '</form>' +
      (fnRows ? "<div class='tablewrap'><table><thead><tr><th>Function</th><th>Description</th><th>Risk</th><th>On</th><th>Calls</th><th>Last run</th><th></th></tr></thead><tbody>" + fnRows + "</tbody></table></div>" : "<p class='note'>No functions synced yet — run Test connection.</p>") +
      '<div class="innercard"><p class="note"><b>Run a function</b> (enabled ones only)</p>' +
        '<div class="row">' +
          '<div><label>Function</label><select id="asRunFn-' + esc(c.id) + '">' +
            (c.functions || []).filter(fn => fn.enabled).map(fn =>
              '<option value="' + esc(fn.action) + '">' + esc(fn.action) + (fn.requiresApproval ? " (needs confirmation)" : "") + '</option>').join("") +
          '</select></div>' +
          '<div><label>Arguments (JSON)</label><input id="asRunArgs-' + esc(c.id) + '" placeholder="{}" value="{}"></div></div>' +
        '<div class="rowbtns"><button class="hbtn" data-act="appsscript-run" data-id="' + esc(c.id) + '">Run</button></div>' +
        '<pre id="asRunResult-' + esc(c.id) + '" style="display:none" class="asresult"></pre>' +
      "</div>" +
      "</div>";
  }).join("");

  return "<div class='card'><p><b>Google Apps Script</b> — run your own deployed functions as tools</p>" +
    "<p class='note'>1. Open script.google.com → New project. 2. Paste the starter template below (set the SECRET). 3. Deploy → New deployment → Web app → Execute as: Me, Access: Anyone. 4. Copy the /exec URL. 5. Add it here with the SAME secret. 6. Test connection, then enable the functions you want.</p>" +
    '<form id="appsscriptForm" class="row"><div><label>Name</label><input id="asName" maxlength="60" placeholder="My scripts"></div>' +
    '<div><label>Deployment URL</label><input id="asUrl" placeholder="https://script.google.com/macros/s/…/exec"></div>' +
    '<div><label>Connection secret</label><input id="asSecret" type="password" placeholder="same value as in the template"></div></form>' +
    '<button class="submit" data-act="appsscript-add">Add connection</button></div>' +
    (rows || emptyNote("No Apps Script connections yet.")) +
    "<div class='card'><p><b>Starter template</b> (v" + esc(d.starterVersion || "?") + ") <button class='hbtn' data-act='appsscript-copy-template'>Copy template</button></p>" +
    "<textarea id='appsscriptTemplate' readonly style='width:100%;min-height:10rem;font-size:.72rem' aria-label='Apps Script starter template'>" + esc(d.starterTemplate || "") + "</textarea>" +
    "<p class='note'>The template verifies a timestamped HMAC-SHA256 signature and runs ONLY registered functions — no eval. Actions: gmail_search, calendar_events, drive_search, sheets_read, sheets_write + your own.</p></div>";
}

function renderStorage(d){
  if (!d || typeof d !== "object") return emptyNote("No storage data.");
  const tables = (d.tables || []).map(t =>
    "<tr><td>" + esc(t.label) + "</td><td><code>" + esc(t.table) + "</code></td><td>" + (t.rows === null ? "—" : t.rows) + "</td></tr>").join("");
  const policies = (d.retention || []).map(r =>
    "<tr><td>" + esc(r.label) + "</td>" +
    "<td><input type='number' min='0' max='3650' value='" + r.days + "' style='width:5rem' data-ret-days='" + esc(r.category) + "'" + (r.enabled ? "" : " disabled") + "></td>" +
    "<td><input type='checkbox' data-ret-enabled='" + esc(r.category) + "'" + (r.enabled ? " checked" : "") + "></td>" +
    "<td>" + (r.enabled && r.days > 0 ? r.deletable + " rows" : "—") + "</td>" +
    "<td><span class='note'>min " + r.floorDays + "d</span></td></tr>").join("");
  return "<div class='card'><p><b>D1 storage overview</b> " +
    (d.lastCleanupAt ? "<span class='note'>(last cleanup " + when(d.lastCleanupAt) + ", " + ((d.lastCleanup && d.lastCleanup.totalDeleted) || 0) + " rows)</span>" : "<span class='note'>(cleanup has not run yet — it runs daily via cron)</span>") + "</p>" +
    "<div class='tablewrap'><table><thead><tr><th>What</th><th>Table</th><th>Rows</th></tr></thead><tbody>" + tables + "</tbody></table></div>" +
    "<p class='note'>Counts are live SELECT COUNT(*) values — no estimates. Binary files live outside D1 by design (see STORAGE.md).</p></div>" +
    "<div class='card'><p><b>Retention policies</b></p>" +
    "<div class='tablewrap'><table><thead><tr><th>Data</th><th>Days</th><th>Enabled</th><th>Deletable now</th><th>Floor</th></tr></thead><tbody>" + policies + "</tbody></table></div>" +
    "<p class='note'>Disabled = kept until you delete it. Security audit events and conversations are OFF by default; audit events have a hard 365-day floor. Active jobs, pending approvals and credentials are never touched.</p>" +
    '<div class="rowbtns"><button class="submit" data-act="retention-save">Save policies</button>' +
    '<button class="r-warn" data-act="storage-cleanup">Run cleanup now</button></div></div>';
}

function renderAdvanced(routing){
  return '<div class="ccard"><h3>Encryption-key rotation</h3>' +
    kv([["Legacy secret", routing && routing.legacySecretActive ? "configured (fallback)" : "not set"],
        ["Next eligible key", routing && routing.nextEligibleKey ? esc(routing.nextEligibleKey.name) : "none — legacy only"]]) +
    '<p class="note">After rotating AI_CREDENTIAL_ENCRYPTION_KEY (with AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS set to the old secret, per SECURITY.md), run the re-encryption so the previous secret can be removed. Telegram alternative: /rotate_keys confirm.</p>' +
    '<button class="hbtn" data-act="reencrypt" style="min-height:44px">Re-encrypt all stored keys</button></div>' +
    '<div class="ccard"><h3>Policy floors</h3>' +
    kv([["Strict free-only mode", routing && routing.freeOnlyStrict === undefined ? "see AI Routing" : (routing && routing.freeOnlyStrict ? "strict" : "off")],
        ["Daily token budgets", "AI Routing tab"],
        ["Quota enforcement", "per provider — Quotas tab"]]) +
    '<p class="note">These controls cannot be bypassed from task profiles or the playground. Model capability claims, pricing and quotas are only shown from recorded data — never invented.</p></div>' +
    '<div class="ccard"><h3>Sticky task assignments (v12)</h3>' +
    ((routing && routing.assignments && routing.assignments.length)
      ? '<div class="tablewrap"><table><thead><tr><th>Task</th><th>Provider / model</th><th>Policy</th><th>Updated</th><th></th></tr></thead><tbody>' +
        routing.assignments.map(a =>
          '<tr><td><code>' + esc(a.task_id.slice(0, 44)) + '</code></td><td>' + esc(a.provider_id || "-") + ' / ' + esc(a.model || "-") +
          '</td><td>' + esc(a.assignment_policy) + (a.fallback_allowed ? " (fallback ok)" : " (pinned)") + '</td><td>' + when(a.updated_at) +
          '</td><td><button class="r-warn" data-act="assignment-clear" data-id="' + esc(a.task_id) + '">Reset</button></td></tr>').join("") +
        '</tbody></table></div>'
      : '<p class="note">No task assignments yet — the first AI request of each recurring task creates one and keeps it (sticky routing).</p>') +
    ((routing && routing.assignmentHistory && routing.assignmentHistory.length)
      ? '<p class="note"><b>Switch history</b> (why routing changed):</p><ul class="plainlist">' +
        routing.assignmentHistory.slice(0, 8).map(h =>
          '<li><code>' + esc(String(h.task_id).slice(0, 40)) + '</code> → ' + esc(h.to_provider_id || "-") + '/' + esc(h.to_model || "-") +
          ' — ' + esc(h.reason || "unknown") + ' <span class="note">(' + when(h.created_at) + ')</span></li>').join("") + '</ul>'
      : '') +
    ((routing && routing.conversations && routing.conversations.length)
      ? '<p class="note"><b>Conversation model selections</b>:</p><div class="tablewrap"><table><thead><tr><th>Chat</th><th>Provider / model</th><th></th><th></th></tr></thead><tbody>' +
        routing.conversations.map(c =>
          '<tr><td><code>' + esc(c.platform + ':' + String(c.platform_user_id).slice(0, 8) + ':' + String(c.chat_id).slice(0, 16)) + '</code></td>' +
          '<td>' + esc(c.provider_id || "-") + ' / ' + esc(c.model || "-") + '</td>' +
          '<td>' + (c.pinned ? "📌 pinned" : "auto") + '</td>' +
          '<td>' + (c.pinned ? '<button class="r-warn" data-act="conversation-unpin" data-id="' + esc(c.platform + ':' + c.platform_user_id + ':' + c.chat_id) + '">Unpin</button>' : '') + '</td></tr>').join("") +
        '</tbody></table></div>'
      : '<p class="note">Conversations remember their selected model automatically; pinned models are respected first and never changed silently.</p>') +
    '</div>';
}

async function loadAi(){
  switch (aiTab) {
    case "overview": {
      const o = await api("ai/overview");
      return aiTabsStrip() + renderCcOverview(o.data);
    }
    case "directory": {
      // v20: the full provider directory (registry + configured state),
      // also cached to power the simple API-key form dropdown.
      const d = await api("ai/providers/directory");
      directoryCache = (d.data && d.data.providers) || [];
      return aiTabsStrip() + renderDirectory(d.data);
    }
    case "providers": {
      const h = await api("ai/health");
      return aiTabsStrip() + renderCcProviders(h.data);
    }
    case "keys": {
      // The simple form needs the directory dropdown even when the
      // tab is opened directly — fetch it first (cached server-side).
      const [keys, dir] = await Promise.all([api("ai/keys"), api("ai/providers/directory")]);
      directoryCache = (dir.data && dir.data.providers) || [];
      return aiTabsStrip() + keysForm() + renderKeys(keys.data);
    }
    case "models": {
      const [cat, fav] = await Promise.all([api("ai/models"), api("ai/favorites")]);
      return aiTabsStrip() + renderCcModels(cat.data.catalog, fav.data.favorites);
    }
    case "search-providers": {
      const sp = await api("research/providers");
      return aiTabsStrip() + renderSearchProviders(sp.data);
    }
    case "model-config": {
      const h = await api("ai/health");
      return aiTabsStrip() + renderModelConfig(h.data);
    }
    case "routing": {
      const [h, r] = await Promise.all([api("ai/health"), api("ai/routing")]);
      return aiTabsStrip() + renderAi(h.data.metrics) + routingForm(r.data);
    }
    case "task-models": {
      const tp = await api("ai/task-profiles");
      return aiTabsStrip() + renderTaskModels(tp.data, tp.data.providers);
    }
    case "free-models": {
      const [cat, h, fav] = await Promise.all([api("ai/models"), api("ai/health"), api("ai/favorites")]);
      return aiTabsStrip() + renderFreeModels(cat.data.catalog, h.data, fav.data.favorites);
    }
    case "quotas": {
      const h = await api("ai/health");
      return aiTabsStrip() + renderQuotas(h.data);
    }
    case "usage": {
      const u = await api("usage");
      return aiTabsStrip() + renderUsage(u.data);
    }
    case "logs": {
      const l = await api("ai/logs?page=" + aiLogsPage);
      const h = await api("ai/health");
      return aiTabsStrip() + renderLogs(l.data, h.data && h.data.providers);
    }
    case "multi-model": {
      const c = await api("ai/multi-model");
      return aiTabsStrip() + renderMultiModel(c.data.config);
    }
    case "health": {
      const h = await api("ai/health");
      return aiTabsStrip() + renderProviderHealth(h.data);
    }
    case "playground": {
      const h = await api("ai/health");
      return aiTabsStrip() + renderPlayground(h.data);
    }
    case "advanced": {
      const r = await api("ai/routing");
      return aiTabsStrip() + renderAdvanced(r.data);
    }
    default:
      return aiTabsStrip() + emptyNote("Unknown tab.");
  }
}

// ---------------------------- section loader ----------------------------
async function load(){
  // Section loads are the ONLY cancellable requests, and only the
  // newest one wins: starting a navigation aborts the previous
  // NAVIGATION request (never a background/action request), every load
  // gets an epoch, and a late response from an old section is discarded
  // before it can overwrite the current section.
  const epoch = ++navEpoch;
  if (navAbort) navAbort.abort();
  const own = new AbortController();
  navAbort = own;
  navPending += 1;
  const timer = setTimeout(() => own.abort(), NAV_TIMEOUT_MS);
  const content = document.getElementById("content");
  content.innerHTML = '<div class="loading">Loading…</div>';
  const target = NAV_TARGETS[current];
  try {
    const suffix = current === "runs" ? "?page=" + page : "";
    // The AI Control Center fetches per-tab data itself (loadAi); the
    // search view carries its live query instead of a fixed target.
    const requestPath = current === "search"
      ? "search?q=" + encodeURIComponent(searchQuery)
      : target + suffix;
    const data = current === "ai" ? null : await api(requestPath, { signal: own.signal });
    if (epoch !== navEpoch) return; // a newer navigation owns the screen
    let html = "";
    switch (current) {
      case "overview": html = renderOverview(data.data); break;
      case "ai": html = await loadAi(); break;
      case "keys": html = keysForm() + renderKeys(data.data); break;
      case "provider-health": html = renderProviderHealth(data.data); break;
      case "models": html = renderModels(data.data); break;
      case "automations": html = automationForm() + renderPlans(data.data, current); break;
      case "plans": html = renderPlans(data.data, current); break;
      case "schedules": html = renderSchedules(data.data); break;
      case "runs": html = renderRuns(data.data); break;
      case "memory": html = renderMemory(data.data); break;
      case "knowledge": html = renderKnowledge(data.data); break;
      case "goals": html = renderGoals(data.data); break;
      case "tasks": html = renderTasks(data.data); break;
      case "research": {
        // v20: reports + the diagnosable run trace (failures visible).
        const [reports, runs] = await Promise.all([api("research"), api("research/runs")]);
        html = researchForm() + "<h3>Reports</h3>" + renderResearch(reports.data) +
          "<h3>Recent runs (diagnostics)</h3>" + renderResearchRuns(runs.data);
        break;
      }
      case "usage": html = renderUsage(data.data); break;
      case "alerts": {
        const [alerts, prefs] = await Promise.all([
          api("alerts"), api("alerts/preferences")
        ]);
        html = alertsPrefsForm(prefs.data) + renderAlerts(alerts.data);
        break;
      }
      case "security": {
        html = renderSecurity(data.data);
        const emergency = data.data.emergencyStop;
        if (emergency) {
          html = "<div class='card'><p><b>EMERGENCY STOP ACTIVE</b>" +
            (emergency.reason ? " — " + esc(emergency.reason) : "") +
            "</p><p class='note'>AI requests, scheduled automations and queued work are paused.</p>" +
            "<button class='hbtn r-ok' data-act='emergency-resume'>Resume all operations</button></div>" + html;
        } else if (data.data.emergencyStop) {
          html = "<div class='card'><p><b>Emergency stop</b></p><p class='note'>Instantly pause ALL AI requests, schedules and queued work (₹0 guarantee).</p><button class='hbtn r-warn' data-act='emergency-stop'>Engage emergency stop</button></div>" + html;
        } else {
          html = "<div class='card'><p><b>Emergency stop</b></p><p class='note'>Instantly pause ALL AI requests, schedules and queued work (₹0 guarantee).</p><button class='hbtn r-warn' data-act='emergency-stop'>Engage emergency stop</button></div>" + html;
        }
        break;
      }
      case "backup": html = renderBackups(data.data) +
        '<div style="padding:.4rem 0 .8rem"><button class="hbtn" data-act="backup-run">Create verified backup now</button></div>' +
        '<form class="card" id="restoreForm"><div class="row">' +
        '<div><label for="rbId">Backup id (restore)</label><input id="rbId" maxlength="40" placeholder="paste a backup id from the list"></div></div>' +
        '<button class="submit" type="submit">Preview restore</button>' +
        '<button class="submit danger" type="button" id="restoreConfirm" style="display:none;margin-left:.6rem">Confirm restore (merge)</button>' +
        '<p class="note">Preview first. Restore merges data: plans come back as AWAITING APPROVAL, memories/goals/tasks merge, credentials never travel in backups.</p></form>' +
        '<div id="restorePreview"></div>'; break;
      case "settings": html = settingsForm() + renderSettings(data.data); break;
      case "files": html = renderFiles(data.data); break;
      case "tools": html = renderTools(data.data); break;
      case "monitors": html = renderMonitors(data.data); break;
      case "chat": html = renderChat(data.data); break;
      case "search": html = renderSearchResults(data.data); break;
      case "appsscript": html = renderAppsScript(data.data); break;
      case "storage": html = renderStorage(data.data); break;
      case "agent-activity": html = renderAgentActivity(data.data); break;
      case "integrations": html = renderIntegrations(data.data); break;
      case "oauth": html = renderOauth(data.data); break;
      case "graph": html = renderGraph(data.data); break;
      case "images": html = renderImages(data.data); break;
      case "voice": html = renderVoice(data.data); break;
      case "analytics": html = renderAnalytics(data.data); break;
      case "skills": {
        const [skills, agents] = await Promise.all([api("skills"), api("agents")]);
        html = renderSkills(skills.data);
        html += "<p class='note'>AI agents</p>" + table(["Agent","Role","Tools","Model budget/request"], agents.data.map(agent => [
          "<b>" + esc(agent.name) + "</b>", esc(agent.role), esc(agent.tools.join(", ")), esc(agent.modelBudgetPerRequest)
        ]));
        break;
      }
      case "monitoring": {
        html = renderMonitoring(data.data);
        content.innerHTML = html;
        try {
          const events = await api("monitoring/events?limit=30");
          const holder = document.getElementById("eventsHere");
          if (holder) {
            holder.innerHTML = "<p class='note'>Recent events</p>" +
              (events.data.length
                ? table(["When","Level","Scope","Message"], events.data.map(e => [
                    when(e.created_at), badge(e.level), esc(e.scope), esc(String(e.message).slice(0,110))
                  ]))
                : emptyNote("No events recorded."));
          }
        } catch { /* events are secondary */ }
        return;
      }
    }
    if (epoch !== navEpoch) return; // re-check after in-switch awaits (loadAi, Promise.all)
    content.innerHTML = html;
    bindSection();
  } catch (error) {
    if (epoch !== navEpoch) return; // superseded: the newer load renders the section
    if (error.unauthorized) {
      renderErrorState(error, { kind: "unauthorized" });
      return;
    }
    if (own.signal.aborted) {
      // Not superseded but aborted: the navigation timeout fired. This
      // is a deliberate state with Retry — never an eternal Loading… .
      renderErrorState(Object.assign(new Error("The section request timed out."), { kind: "timeout" }), { retryable: true });
      return;
    }
    renderErrorState(error, { retryable: true });
  } finally {
    clearTimeout(timer);
    navPending -= 1;
    // A deliberate state was reached for the current section. Note: an
    // OLD request finishing never clears the NEWER controller — navAbort
    // is only ever replaced at the start of a newer load().
    if (epoch === navEpoch) bootSettled = true;
  }
}
function bindSection(){
  // --- AI Chat wiring (elements exist only on the chat section) ---
  if (document.getElementById("chatThread")) bindChat();

  // --- AI Control Center wiring (elements exist only on their tab) ---
  const providerFormEl = document.getElementById("providerForm");
  if (providerFormEl) providerFormEl.onsubmit = async event => {
    event.preventDefault();
    const result = await post("ai/providers", {
      name: document.getElementById("prName").value,
      baseUrl: document.getElementById("prUrl").value,
      kind: document.getElementById("prKind").value
    });
    if (result) { toast("Provider added: " + result.providerId); load(); }
  };

  document.querySelectorAll("form[data-keyedit]").forEach(formEl => {
    formEl.onsubmit = async event => {
      event.preventDefault();
      const result = await post("ai/keys/update", {
        credentialId: formEl.dataset.keyedit,
        defaultModel: formEl.querySelector(".editModel").value || null,
        priority: Number(formEl.querySelector(".editPriority").value) || 100
      });
      if (result) { toast("Key updated."); load(); }
    };
  });

  document.querySelectorAll("form[data-quota]").forEach(formEl => {
    formEl.onsubmit = async event => {
      event.preventDefault();
      const result = await post("ai/quota", {
        providerId: formEl.dataset.quota,
        dailyRequestLimit: Number(formEl.querySelector(".qRequests").value) || 0,
        dailyTokenLimit: Number(formEl.querySelector(".qTokens").value) || 0
      });
      if (result) { toast(result.message); load(); }
    };
  });

  const taskProfileForm = document.getElementById("taskProfileForm");
  if (taskProfileForm) {
    let profileData = null;
    const fillForm = () => {
      const pf = (profileData && profileData.profiles || []).find(p => p.task === document.getElementById("tpTask").value);
      document.getElementById("tpProvider").value = pf && pf.providerId ? pf.providerId : "";
      document.getElementById("tpModel").value = pf && pf.model ? pf.model : "";
      document.getElementById("tpFree").value = pf && pf.freeOnly ? "on" : "off";
      document.getElementById("tpMaxTokens").value = pf && pf.maxTokens ? pf.maxTokens : "";
      document.getElementById("tpTemp").value = pf && pf.temperature !== null && pf.temperature !== undefined ? pf.temperature : "";
    };
    api("ai/task-profiles").then(response => { profileData = response.data; fillForm(); }).catch(() => {});
    document.getElementById("tpTask").onchange = fillForm;
    taskProfileForm.onsubmit = async event => {
      event.preventDefault();
      const result = await post("ai/task-profiles", {
        task: document.getElementById("tpTask").value,
        providerId: document.getElementById("tpProvider").value || null,
        model: document.getElementById("tpModel").value || null,
        freeOnly: document.getElementById("tpFree").value === "on",
        maxTokens: Number(document.getElementById("tpMaxTokens").value) || null,
        temperature: document.getElementById("tpTemp").value === "" ? null : Number(document.getElementById("tpTemp").value)
      });
      if (result) { toast(result.cleared ? "Task profile cleared." : "Task profile saved."); load(); }
    };
    const tpClear = document.getElementById("tpClear");
    if (tpClear) tpClear.onclick = async () => {
      const result = await post("ai/task-profiles", {
        task: document.getElementById("tpTask").value, providerId: null, model: null,
        fallbackModels: [], freeOnly: false, maxTokens: null, temperature: null
      });
      if (result) { toast("Task profile cleared."); load(); }
    };
  }

  const multiModelForm = document.getElementById("multiModelForm");
  if (multiModelForm) multiModelForm.onsubmit = async event => {
    event.preventDefault();
    const result = await post("ai/multi-model", {
      enabled: document.getElementById("mmEnabled").value === "on",
      maxModels: Number(document.getElementById("mmModels").value) || 2,
      maxRounds: Number(document.getElementById("mmRounds").value) || 1,
      maxTokens: Number(document.getElementById("mmTokens").value) || 12000,
      timeoutMs: Number(document.getElementById("mmTimeout").value) || 60000
    });
    if (result) { toast("Multi-model settings saved."); load(); }
  };

  const logFilters = document.getElementById("logFilters");
  if (logFilters) {
    logFilters.onsubmit = async event => {
      event.preventDefault();
      const params = new URLSearchParams();
      const provider = document.getElementById("lfProvider").value;
      const model = document.getElementById("lfModel").value.trim();
      const status = document.getElementById("lfStatus").value;
      if (provider) params.set("providerId", provider);
      if (model) params.set("model", model);
      if (status) params.set("success", status);
      params.set("page", "1");
      aiLogsPage = 1;
      const l = await api("ai/logs?" + params.toString());
      document.getElementById("content").innerHTML = aiTabsStrip() + renderLogs(l.data, null);
      bindSection();
    };
    const logsPrev = document.getElementById("logsPrev");
    const logsNext = document.getElementById("logsNext");
    if (logsPrev) logsPrev.onclick = () => { if (aiLogsPage > 1) { aiLogsPage -= 1; load(); } };
    if (logsNext) logsNext.onclick = () => { aiLogsPage += 1; load(); };
  }

  const playgroundForm = document.getElementById("playgroundForm");
  if (playgroundForm) playgroundForm.onsubmit = async event => {
    event.preventDefault();
    const out = document.getElementById("pgResult");
    out.innerHTML = '<div class="loading">Running one capped real call…</div>';
    const result = await post("ai/playground", {
      providerId: document.getElementById("pgProvider").value || null,
      model: document.getElementById("pgModel").value || null,
      prompt: document.getElementById("pgPrompt").value
    });
    if (result) {
      out.innerHTML = '<div class="ccard"><h3>Result</h3>' + kv([
        ["Provider", esc(result.providerId)],
        ["Model", esc(result.model)],
        ["Key", esc(result.keyName || "")],
        ["Latency", Math.round(result.latencyMs) + " ms"],
        ["Tokens", result.tokens ? (result.tokens.prompt_tokens || 0) + " in / " + (result.tokens.completion_tokens || 0) + " out" : "not reported"],
        ["Cost class", esc(result.costClass)]
      ]) + '<div class="pgw-result" style="padding-top:.6rem">' + esc(result.response || "") + "</div></div>";
    } else {
      out.innerHTML = '<div class="err">The playground call failed — see the message above.</div>';
    }
  };

  const pagerPrev = document.getElementById("prevPage");
  if (pagerPrev) pagerPrev.onclick = () => { if (page > 1) { page -= 1; load(); } };
  const pagerNext = document.getElementById("nextPage");
  if (pagerNext) pagerNext.onclick = () => { page += 1; load(); };

  const addKeyForm = document.getElementById("addKeyForm");
  if (addKeyForm) {
    // v20 simple-setup form: base-URL row appears only for custom.
    const kProvider = addKeyForm.querySelector("#kProvider");
    const kBaseWrap = addKeyForm.querySelector("#kBaseWrap");
    if (kProvider) kProvider.onchange = () => {
      if (kBaseWrap) kBaseWrap.style.display = kProvider.value === "__custom" ? "" : "none";
    };
    addKeyForm.onsubmit = async event => {
      event.preventDefault();
      const selected = kProvider ? kProvider.value : "";
      if (!selected || selected === "__custom" && !document.getElementById("kBase").value) {
        toast("Select a provider (custom providers need a base URL).", true);
        return;
      }
      const isCustom = selected === "__custom";
      const result = await post("ai/setup/simple", {
        providerId: isCustom ? "custom-" + slugify(document.getElementById("kBase").value) : selected,
        model: document.getElementById("kModel").value,
        apiKey: document.getElementById("kKey").value,
        baseUrl: isCustom ? document.getElementById("kBase").value : undefined,
        kind: "openai",
        makeDefault: document.getElementById("kDefault").value === "yes"
      });
      if (result) {
        document.getElementById("kKey").value = "";
        toast(result.message || "Provider saved (encrypted).");
        load();
      }
    };
  }

  // v20: search-provider key actions (Test / Add key / Remove key).
  const spButtons = document.querySelectorAll("[data-act='sptest'],[data-act='spadd'],[data-act='spdelete']");
  spButtons.forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.id;
      if (btn.dataset.act === "spadd") {
        const key = prompt("Paste the " + id + " API key (it will be encrypted; never shown again):");
        if (!key) return;
        const result = await post("research/keys", { providerId: id, apiKey: key });
        if (result) toast(result.message);
        load();
        return;
      }
      if (btn.dataset.act === "spdelete") {
        if (!confirm("Remove the stored key for " + id + "? (Keyless fallbacks keep research working.)")) return;
        const result = await post("research/keys/delete", { providerId: id });
        if (result) toast(result.message);
        load();
        return;
      }
      const result = await post("research/keys/test", { providerId: id });
      if (result) toast(result.message);
      load();
    };
  });

  const addPlanForm = document.getElementById("addPlanForm");
  if (addPlanForm) addPlanForm.onsubmit = async event => {
    event.preventDefault();
    const kind = document.getElementById("pKind").value;
    let actions;
    try { actions = JSON.parse(document.getElementById("pActions").value); }
    catch { toast("The actions list is not valid JSON.", true); return; }
    const trigger = { kind, timezone: document.getElementById("pTz").value };
    if (kind === "once") { trigger.runAt = document.getElementById("pDate").value + "T" + document.getElementById("pTime").value; }
    else { trigger.time = document.getElementById("pTime").value; }
    const result = await post("automations/create", {
      title: document.getElementById("pTitle").value,
      description: document.getElementById("pDesc").value,
      trigger, actions
    });
    if (result) { toast(result.message); load(); }
  };

  const researchForm = document.getElementById("researchForm");
  if (researchForm) researchForm.onsubmit = async event => {
    event.preventDefault();
    const result = await post("research/start", { topic: document.getElementById("rTopic").value });
    if (result) { toast(result.message); document.getElementById("rTopic").value = ""; }
  };

  const settingsFormEl = document.getElementById("settingsForm");
  if (settingsFormEl) settingsFormEl.onsubmit = async event => {
    event.preventDefault();
    const updates = {};
    const map = { sMorning: "morning_briefing_time", sEvening: "evening_summary_time", sTz: "timezone", sProactive: "proactive_agent" };
    for (const [field, key] of Object.entries(map)) {
      const value = document.getElementById(field).value.trim();
      if (value) updates[key] = value;
    }
    const result = await post("settings", { updates });
    if (result) { toast("Settings saved."); load(); }
  };

  const graphFormEl = document.getElementById("graphForm");
  if (graphFormEl) graphFormEl.onsubmit = async event => {
    event.preventDefault();
    const query = document.getElementById("gq").value.trim();
    if (!query) return;
    try {
      const data = await api("graph?query=" + encodeURIComponent(query));
      document.getElementById("content").innerHTML = renderGraph(data.data);
      bindSection();
    } catch (error) { toast(error.message, true); }
  };

  const voiceFormEl = document.getElementById("voiceForm");
  if (voiceFormEl) voiceFormEl.onsubmit = async event => {
    event.preventDefault();
    const result = await post("voice/settings", {
      voiceReplies: document.getElementById("vReplies").value === "on",
      language: document.getElementById("vLang").value.trim() || "auto",
      speed: Number(document.getElementById("vSpeed").value) || 1.0
    });
    if (result) { toast("Voice settings saved."); load(); }
  };

  const restoreFormEl = document.getElementById("restoreForm");
  if (restoreFormEl) restoreFormEl.onsubmit = async event => {
    event.preventDefault();
    const backupId = document.getElementById("rbId").value.trim();
    if (!backupId) return;
    const result = await post("backups/preview", { backupId });
    const holder = document.getElementById("restorePreview");
    if (!result) return;
    const preview = result.data || result;
    if (!preview.counts) { toast("Preview failed.", true); return; }
    holder.innerHTML = "<p class='note'>Restore preview</p>" + table(["Data","Count"], Object.entries(preview.counts).map(([k, v]) => [esc(k), esc(v)])) +
      (preview.restoreBehavior || []).map(line => emptyNote(esc(line))).join("");
    const confirmBtn = document.getElementById("restoreConfirm");
    confirmBtn.style.display = "inline-block";
    confirmBtn.onclick = async () => {
      if (!confirmDialog("Restore this backup now (merge mode)? Plans return as awaiting approval.")) return;
      const restoreResult = await post("backups/restore", { backupId, confirm: true });
      if (restoreResult) { toast(restoreResult.message || "Restored."); load(); }
    };
  };

  const routingFormEl = document.getElementById("routingForm");
  if (routingFormEl) routingFormEl.onsubmit = async event => {
    event.preventDefault();
    const soft = document.getElementById("softLimit").value;
    const hard = document.getElementById("hardLimit").value;
    const result = await post("ai/routing", {
      autoRotationEnabled: document.getElementById("rotSwitch").value === "on",
      strategy: document.getElementById("rotStrategy").value,
      preferFree: document.getElementById("rotCost").value === "on",
      dailySoftTokenLimit: soft ? Number(soft) : null,
      dailyHardTokenLimit: hard ? Number(hard) : null
    });
    if (result) { toast("Routing configuration saved."); load(); }
  };

  const prefsFormEl = document.getElementById("prefsForm");
  if (prefsFormEl) prefsFormEl.onsubmit = async event => {
    event.preventDefault();
    let allOk = true;
    for (const select of prefsFormEl.querySelectorAll("select[data-category]")) {
      const result = await post("alerts/preferences", {
        category: select.dataset.category,
        enabled: select.value === "on"
      });
      if (!result) allOk = false;
    }
    if (allOk) toast("Notification preferences saved.");
  };
}

// ---------------------------- action delegation ----------------------------
document.addEventListener("change", async event => {
  const select = event.target;
  if (select?.dataset?.act === "provider-classify") {
    const result = await post("ai/providers/classify", {
      providerId: select.dataset.id, freeTier: select.value
    });
    if (result && result.ok) {
      toast('Classified as ' + select.value + ". Free-only routing now follows this.");
    } else {
      toast((result && result.error) || "Could not save the classification.", true);
      load();
    }
  }
});
document.addEventListener("click", async event => {
  const button = event.target.closest("button[data-act], button[data-section], button[data-aitab], button[data-more]");
  if (!button) return;

  if (button.dataset.more) {
    moresh.classList.add("open");
    return;
  }
  if (button.dataset.section) {
    current = button.dataset.section;
    page = 1;
    aiTab = "overview";
    closeMoreSheet();
    renderNav();
    load();
    return;
  }
  if (button.dataset.aitab) {
    aiTab = button.dataset.aitab;
    aiLogsPage = 1;
    renderNav();
    load();
    return;
  }

  const id = button.dataset.id;
  switch (button.dataset.act) {
    case "approve": case "reject": case "pause": case "cancel": {
      if (button.dataset.act === "cancel" &&
          !confirmDialog("Cancel this automation permanently? The schedule stops immediately.")) return;
      const result = await post("action", { action: button.dataset.act, planId: id });
      if (result) { toast(result.message); load(); }
      break;
    }
    case "duplicate": {
      const result = await post("automations/duplicate", { planId: id });
      if (result) { toast(result.message); load(); }
      break;
    }
    case "test": {
      toast("Testing key (one cheap request)…");
      const result = await post("ai/keys/test", { credentialId: id });
      if (result) { toast("Test result: " + result.label); load(); }
      break;
    }
    case "favorite": {
      const result = await post("ai/favorites", {
        providerId: button.dataset.provider, model: button.dataset.model
      });
      if (result) { toast(result.favorite ? "Added to favorites." : "Removed from favorites."); load(); }
      break;
    }
    case "reencrypt": {
      if (!confirmDialog("Re-encrypt every stored API key with the current encryption key? Run this after rotating AI_CREDENTIAL_ENCRYPTION_KEY (with _PREVIOUS set to the old secret).")) return;
      const result = await post("ai/keys/reencrypt", { confirm: true });
      if (result) {
        toast("Re-encrypted " + result.migrated + " key(s); " + result.unchanged + " already current; " +
          (result.failed ? result.failed.length + " failed (see audit log)" : "0 failed") + ".");
        load();
      }
      break;
    }
    case "enable": {
      const result = await post("ai/keys/status", { credentialId: id, status: "enable" });
      if (result) { toast("Key enabled."); load(); }
      break;
    }
    case "disable": {
      if (!confirmDialog("Disable this key? It will no longer be selected for AI requests.")) return;
      const result = await post("ai/keys/status", { credentialId: id, status: "disable", confirm: true });
      if (result) { toast("Key disabled."); load(); }
      break;
    }
    case "delete": {
      if (!confirmDialog("Delete this API key permanently? It can never be recovered or displayed again.")) return;
      const result = await post("ai/keys/delete", { credentialId: id, confirm: true });
      if (result) { toast(result.message); load(); }
      break;
    }
    case "google-connect": {
      const result = await api("google/connect");
      if (result && result.url) {
        window.location.href = result.url;
      } else if (result) {
        toast(result.error || "Could not start the OAuth flow.");
      }
      break;
    }
    case "google-disconnect": {
      if (!confirmDialog("Disconnect this Google account? Its tokens are revoked and deleted.")) return;
      const result = await post("google/disconnect", { accountId: id });
      if (result) { toast(result.message || "Disconnected."); load(); }
      break;
    }
    case "theme-toggle": {
      // The sidebar and mobile more-sheet buttons both carry
      // data-act="theme-toggle"; v13 shipped them without a dispatcher
      // case, so the toggle was a dead button until the Stage 17 browser
      // E2E caught it.
      toggleTheme();
      break;
    }
    case "provider-classify": {
      // change event on a select, not a click — handled by the delegated
      // change listener below; this case exists so a stray click is a no-op.
      break;
    }
    case "run-retry": {
      const result = await post("runs/retry", { id });
      if (result && result.ok) { toast(result.message || "Re-queued."); load(); }
      break;
    }
    case "chat-new": {
      const result = await post("chat/new", {});
      if (result && result.ok) {
        chatState.selected = result.chatId;
        chatState.current = result.chatId;
        chatState.key = null;
        chatState.model = null;
        chatState.pinned = false;
        load(); // re-render the section, then bindChat loads the empty thread
      }
      break;
    }
    case "chat-open": {
      chatState.selected = id;
      chatState.current = id;
      load();
      break;
    }
    case "chat-refresh": {
      loadChatThread();
      break;
    }
    case "chat-rename": {
      const head = document.querySelector(".chathead > div");
      if (!head) break;
      const current = chatState.title || "";
      head.innerHTML = '<b>Chat</b> ' +
        '<input id="chatRenameInput" maxlength="120" aria-label="Conversation title" value="' + esc(current) + '"> ' +
        '<button class="hbtn" data-act="chat-rename-save">Save</button> ' +
        '<button class="hbtn" data-act="chat-rename-cancel">Cancel</button>';
      const renameInput = document.getElementById("chatRenameInput");
      if (renameInput) { renameInput.focus(); renameInput.select(); }
      break;
    }
    case "chat-rename-save": {
      const input = document.getElementById("chatRenameInput");
      const title = input ? input.value.trim() : "";
      if (!title || !chatState.current) break;
      const result = await post("chat/rename", { chat: chatState.current, title });
      if (result && result.ok) {
        chatState.title = title;
        toast("Conversation renamed.");
        load();
      } else {
        toast((result && result.error) || "Rename failed.", true);
      }
      break;
    }
    case "chat-rename-cancel": {
      load();
      break;
    }
    case "chat-regenerate": {
      await regenerateChatReply();
      break;
    }
    case "code-copy": {
      const code = button.closest("pre")?.querySelector("code");
      if (!code) break;
      try {
        await navigator.clipboard.writeText(code.textContent);
        toast("Code copied.");
      } catch {
        toast("Copying was blocked by the browser.", true);
      }
      break;
    }
    case "chat-copy": {
      const message = chatState.log[Number(id)];
      if (message) {
        try {
          await navigator.clipboard.writeText(message.content);
          toast("Reply copied.");
        } catch {
          toast("Copying was blocked by the browser — select the text manually.", true);
        }
      }
      break;
    }
    case "chat-delete": {
      if (!chatState.current) break;
      if (!confirmDialog("Delete this conversation? Messages, summaries and the model preference are removed.")) break;
      const result = await post("chat/delete", { chat: chatState.current });
      if (result && result.ok) {
        chatState.selected = null;
        chatState.current = null;
        chatState.log = [];
        toast("Conversation deleted.");
        load();
      }
      break;
    }
    case "appsscript-add": {
      const name = (document.getElementById("asName") || {}).value || "";
      const endpointUrl = (document.getElementById("asUrl") || {}).value || "";
      const secret = (document.getElementById("asSecret") || {}).value || "";
      if (!name || !endpointUrl || !secret) { toast("Name, deployment URL and secret are all required."); break; }
      const result = await post("appsscript/add", { name, endpointUrl, secret });
      if (result && result.ok) {
        toast(result.tested && result.tested.ok ? "Connected — functions synced." : "Added, but the test connection failed: " + ((result.tested && result.tested.error) || "unknown error"));
        load();
      } else if (result) toast(result.error || "Could not add the connection.");
      break;
    }
    case "appsscript-edit-toggle": {
      const form = document.getElementById("asEdit-" + id);
      if (form) form.style.display = form.style.display === "none" ? "block" : "none";
      break;
    }
    case "appsscript-save": {
      const name = (document.getElementById("asEditName-" + id) || {}).value || "";
      const endpointUrl = (document.getElementById("asEditUrl-" + id) || {}).value || "";
      const secret = (document.getElementById("asEditSecret-" + id) || {}).value || "";
      const payload = { id, name, endpointUrl };
      if (secret) payload.secret = secret;
      const result = await post("appsscript/update", payload);
      if (result && result.ok) { toast("Connection updated."); load(); }
      break;
    }
    case "appsscript-run": {
      const fn = (document.getElementById("asRunFn-" + id) || {}).value || "";
      if (!fn) { toast("No enabled function to run."); break; }
      const argsRaw = ((document.getElementById("asRunArgs-" + id) || {}).value || "{}").trim() || "{}";
      let args = {};
      try { args = JSON.parse(argsRaw); }
      catch { toast("Arguments must be valid JSON (for example {} or " + '"{"query":"x"}"' + ").", true); break; }
      if (!confirmDialog('Run "' + fn + '" on this Apps Script connection now?')) break;
      const result = await post("appsscript/execute", { id, action: fn, args, confirmed: true });
      const out = document.getElementById("asRunResult-" + id);
      if (out) {
        out.style.display = "block";
        out.textContent = result && result.ok
          ? JSON.stringify(result.result, null, 2)
          : "Failed: " + ((result && result.error) || "unknown error");
      }
      if (result && result.ok) toast("Function executed — result below.");
      break;
    }
    case "appsscript-test": {
      const result = await post("appsscript/test", { id });
      toast(result && result.ok ? "Connection healthy — functions synced." : "Test failed: " + ((result && result.error) || "unknown"));
      load();
      break;
    }
    case "appsscript-delete": {
      if (!confirmDialog("Delete this Apps Script connection and its allowlist?")) break;
      const result = await post("appsscript/delete", { id });
      if (result && result.ok) { toast("Deleted."); load(); }
      break;
    }
    case "appsscript-toggle-fn": {
      const result = await post("appsscript/function-toggle", { id, action: button.dataset.fn, enabled: button.dataset.on !== "1" });
      if (result && result.ok) load();
      else toast((result && result.error) || "Toggle failed.");
      break;
    }
    case "appsscript-copy-template": {
      const area = document.getElementById("appsscriptTemplate");
      if (area) { area.select(); try { document.execCommand("copy"); toast("Template copied — paste it into your Apps Script project."); } catch { toast("Select the text and copy manually."); } }
      break;
    }
    case "retention-save": {
      const updates = [];
      document.querySelectorAll("[data-ret-days]").forEach(input => {
        updates.push({ category: input.dataset.retDays, days: Number(input.value) });
      });
      document.querySelectorAll("[data-ret-enabled]").forEach(input => {
        const category = input.dataset.retEnabled;
        const existing = updates.find(u => u.category === category);
        if (existing) existing.enabled = input.checked; else updates.push({ category, enabled: input.checked });
      });
      let saved = 0, failed = null;
      for (const update of updates) {
        const result = await post("storage/retention", update);
        if (result && result.ok) saved++; else failed = (result && result.error) || "failed";
      }
      toast(saved + " policies saved" + (failed ? " — " + failed : "."));
      load();
      break;
    }
    case "storage-cleanup": {
      if (!confirmDialog("Run the retention cleanup now? Only rows older than each enabled policy are deleted.")) break;
      const result = await post("storage/cleanup", {});
      toast(result && result.ok ? "Cleanup removed " + (result.totalDeleted + result.oauthDeleted) + " rows." : "Cleanup failed: " + ((result && result.error) || "operator only"));
      load();
      break;
    }
    case "assignment-clear": {
      const result = await post("ai/assignments/clear", { taskId: id });
      if (result && result.ok) { toast("Assignment reset — the task re-routes on its next request."); load(); }
      break;
    }
    case "conversation-unpin": {
      const result = await post("ai/conversation-pin", { conversationKey: id, pinned: false });
      if (result && result.ok) { toast("Pin removed — automatic routing resumes."); load(); }
      else toast((result && result.error) || "Could not remove the pin.");
      break;
    }
    case "google-health": {
      const result = await post("google/health", {});
      if (result) { toast("Health check finished."); load(); }
      break;
    }
    case "integration-add": {
      const kind = id;
      const fields = [...document.querySelectorAll('input[id^="int-' + kind + '-"]')];
      const credentials = {};
      let missing = false;
      fields.forEach(field => {
        const key = field.id.replace("int-" + kind + "-", "");
        if (key === "name") return;
        if (field.value.trim()) credentials[key] = field.value.trim();
        else if (field.placeholder.includes("required")) missing = true;
      });
      if (missing) { toast("Fill the required fields first."); break; }
      const nameField = document.getElementById("int-" + kind + "-name");
      const result = await post("integrations/add", {
        kind, name: nameField ? nameField.value : "", credentials
      });
      if (result) { toast(result.message || result.error); load(); }
      break;
    }
    case "integration-delete": {
      if (!confirmDialog("Remove this integration? Its stored credentials are deleted.")) return;
      const result = await post("integrations/delete", { integrationId: id });
      if (result) { toast(result.message || "Removed."); load(); }
      break;
    }
    case "integration-health": {
      const result = await post("integrations/health", { integrationId: id });
      if (result) { toast("Health: " + (result.healthy ? "OK — " + (result.detail || "") : "FAILED — " + (result.detail || ""))); load(); }
      break;
    }
    case "emergency-stop": {
      if (!confirmDialog("Engage the emergency stop? All AI requests, schedules and queued work pause until released.")) return;
      const result = await post("emergency/stop", { reason: "engaged from dashboard" });
      if (result) { toast(result.message || "Engaged."); load(); }
      break;
    }
    case "emergency-resume": {
      if (!confirmDialog("Release the emergency stop and resume operations?")) return;
      const result = await post("emergency/resume", { reason: "released from dashboard" });
      if (result) { toast(result.message || "Resumed."); load(); }
      break;
    }
    case "tool-toggle": {
      const enable = button.dataset.on === "true";
      if (!confirmDialog((enable ? "Enable" : "Disable") + " the '" + id + "' tool?")) return;
      const result = await post("tools/toggle", { toolType: id, enabled: enable });
      if (result) { toast("Tool " + (enable ? "enabled" : "disabled") + "."); load(); }
      break;
    }
    case "skill-toggle": {
      const enable = button.dataset.on === "true";
      if (!confirmDialog((enable ? "Enable" : "Disable") + " the '" + id + "' skill?")) return;
      const result = await post("skills/toggle", { name: id, enabled: enable });
      if (result) { toast("Skill " + (enable ? "enabled" : "disabled") + "."); load(); }
      break;
    }
    case "revoke-sessions": {
      if (!confirmDialog("Revoke all dashboard sessions (including this one)? You will need a new /dashboard link.")) return;
      const result = await post("security/revoke-sessions", {});
      if (result) { toast(result.message); setTimeout(() => location.reload(), 1200); }
      break;
    }
    case "backup-run": {
      if (!confirmDialog("Create and verify a backup now?")) return;
      toast("Creating backup…");
      const result = await post("backup/run", {});
      if (result) { toast("Backup completed and verified (" + Math.round(result.sizeBytes / 1024) + " KB)."); load(); }
      break;
    }
  }
});
document.getElementById("refreshBtn").onclick = () => load();
document.getElementById("globalHealth").onclick = async () => {
  try {
    const response = await fetch("/health");
    const data = await response.json();
    const h = document.getElementById("globalHealth");
    h.textContent = "● health: " + (data.ok ? "ok" : "degraded");
    h.style.color = data.ok ? "var(--ok)" : "var(--bad)";
  } catch {
    document.getElementById("globalHealth").textContent = "● health: unreachable";
  }
};
document.getElementById("globalHealth").click();

nav.addEventListener("keydown", event => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const buttons = [...nav.children];
    const index = buttons.indexOf(document.activeElement);
    if (index >= 0) {
      event.preventDefault();
      buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length].focus();
    }
  }
});
renderNav();
load();
refreshNavBadge();

document.getElementById("cmdkBtn").addEventListener("click", openCmdk);
document.getElementById("cmdk").addEventListener("click", event => {
  if (event.target.id === "cmdk") closeCmdk();
});
document.getElementById("cmdk-list").addEventListener("click", event => {
  const option = event.target.closest("button[data-cmdk]");
  if (!option) return;
  const items = document.getElementById("cmdk-list")._items || [];
  runCmdk(items[Number(option.dataset.cmdk)]);
});
document.getElementById("cmdkInput").addEventListener("input", () => {
  cmdkIndex = 0;
  renderCmdkList();
});
document.getElementById("cmdkInput").addEventListener("keydown", event => {
  const items = (document.getElementById("cmdk-list")._items || []);
  if (event.key === "ArrowDown") { event.preventDefault(); cmdkIndex = Math.min(items.length - 1, cmdkIndex + 1); renderCmdkList(); }
  else if (event.key === "ArrowUp") { event.preventDefault(); cmdkIndex = Math.max(0, cmdkIndex - 1); renderCmdkList(); }
  else if (event.key === "Enter") { event.preventDefault(); runCmdk(items[cmdkIndex]); }
  else if (event.key === "Escape") { closeCmdk(); }
});
document.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    const palette = document.getElementById("cmdk");
    if (palette && palette.classList.contains("open")) closeCmdk(); else openCmdk();
  } else if (event.key === "Escape") {
    closeCmdk();
  }
});
</script>
</body>
</html>` : `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Personal Automation Hub — Dashboard</title>
<style>
body{font-family:system-ui,sans-serif;background:#0e131f;color:#e8ecf4;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:1rem;}
.card{max-width:34rem;background:#161d2e;border-radius:.8rem;padding:2rem;line-height:1.6;}
</style>
</head>
<body>
<div class="card">
<h1>Personal Automation Hub</h1>
<p>This control center requires a private session link.</p>
<p>Open Telegram (or WhatsApp), send <b>/dashboard</b> to your hub bot, and open the link it replies with. The link exchanges for a short-lived secure session cookie automatically.</p>
<p>Session links expire after 7 days and can be regenerated anytime — generating a new one invalidates the previous link.</p>
</div>
</body>
</html>`;
  return body;
}
