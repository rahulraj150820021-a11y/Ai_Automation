#!/usr/bin/env python3
"""v10 dashboard-html.js patch: AI Control Center (15 tabs) + mobile overhaul."""
BASE = "/home/z/my-project/download/personal-automation-hub/"
p = BASE + "src/dashboard-html.js"
s = open(p).read()

def rep(old, new, what):
    global s
    assert old in s, f"ANCHOR MISSING ({what}): {old[:80]!r}"
    assert s.count(old) == 1, f"ANCHOR NOT UNIQUE ({what}): {old[:80]!r}"
    s = s.replace(old, new)
    print(f"  ok: {what}")

# ------------------------------------------------------------------ 1. CSS
rep(""".switch{display:inline-flex;align-items:center;gap:.4rem}
@media (max-width:900px){
  .layout{flex-direction:column}
  aside{width:100%;height:auto;position:static;padding:.5rem}
  aside h1{padding:.4rem .4rem .6rem}
  aside .health{padding-bottom:.6rem}
  aside nav{flex-direction:row;flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;padding-bottom:.4rem}
  aside nav button{white-space:nowrap;flex:0 0 auto}
  main{padding:.6rem}
  th,td{padding:.4rem .35rem;font-size:.74rem}
}""",
""".switch{display:inline-flex;align-items:center;gap:.4rem}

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
}""",
    "CSS mobile overhaul")

# ------------------------------------------------- 2. bottom nav + More sheet markup
rep("""<div id="toast" role="status"></div>""",
"""<nav class="bottomnav" id="bottomnav" aria-label="Primary sections"></nav>
<div class="moresh" id="moresh" role="dialog" aria-modal="true" aria-label="All sections">
  <div class="panel"><div id="moreshList"></div><button class="close" id="moreshClose">Close</button></div>
</div>
<div id="toast" role="status"></div>""",
    "bottom nav markup")

# ------------------------------------------------- 3. SECTIONS: consolidate AI entries
rep("""  ["ai","AI Control Center"],
  ["keys","API Key Manager"],
  ["provider-health","Provider Health"],
  ["models","Model Manager"],
  ["automations","Automations"],""",
"""  ["ai","AI Control Center"],
  ["automations","Automations"],""",
    "SECTIONS consolidation")

rep("""const NAV_TARGETS = {
  overview:"overview", ai:"ai/routing", keys:"ai/keys", "provider-health":"ai/health",
  models:"ai/models", automations:"plans", plans:"plans", schedules:"schedules",""",
"""const NAV_TARGETS = {
  overview:"overview", ai:"ai/routing", automations:"plans", plans:"plans", schedules:"schedules",""",
    "NAV_TARGETS cleanup")

# ------------------------------------------------- 4. AI tabs state + mobile nav init
rep("""const nav = document.getElementById("nav");
for (const [id, label] of SECTIONS) {
  const b = document.createElement("button");
  b.textContent = label;
  b.dataset.section = id;
  b.setAttribute("aria-label", label);
  nav.appendChild(b);
}
function renderNav(){
  [...nav.children].forEach(b => b.classList.toggle("active", b.dataset.section === current));
  document.getElementById("sectionTitle").textContent =
    (SECTIONS.find(s => s[0] === current) || ["","Overview"])[1];
}""",
"""const nav = document.getElementById("nav");
for (const [id, label] of SECTIONS) {
  const b = document.createElement("button");
  b.textContent = label;
  b.dataset.section = id;
  b.setAttribute("aria-label", label);
  nav.appendChild(b);
}

// v10 — AI Control Center sub-tabs (each backed by real endpoints).
const AI_TABS = [
  ["overview","Overview"],["providers","Providers"],["keys","API Keys"],
  ["models","Model Explorer"],["model-config","Model Config"],["routing","AI Routing"],
  ["task-models","Task Models"],["free-models","Free Models"],["quotas","Quotas"],
  ["usage","Usage Analytics"],["logs","Request Logs"],["multi-model","Multi-Model"],
  ["health","Provider Health"],["playground","Playground"],["advanced","Advanced"]
];
let aiTab = "overview";
let aiLogsPage = 1;

// v10 — mobile bottom navigation + grouped More sheet.
const BOTTOM_NAV = [
  ["overview","Overview","◉"],["ai","AI Center","✦"],["automations","Automations","⚙"],
  ["tasks","Tasks","☑"],["agent-activity","Activity","≡"],["more","More","☰"]
];
const NAV_GROUPS = [
  ["Home", ["overview"]],
  ["AI Control Center", ["ai"]],
  ["Automation", ["automations","plans","schedules","runs","skills","tools"]],
  ["Work", ["tasks","goals","research","memory","knowledge","graph","files","images","voice"]],
  ["Monitoring", ["usage","analytics","alerts","monitoring","agent-activity"]],
  ["System", ["security","backup","integrations","oauth","monitors","settings"]]
];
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
moreshList.innerHTML = NAV_GROUPS.map(([group, ids]) =>
  "<h3>" + group + "</h3>" + ids.map(id => {
    const label = (SECTIONS.find(s => s[0] === id) || [id, id])[1];
    return '<button class="item" data-section="' + id + '">' + label + "</button>";
  }).join("")
).join("");
function closeMoreSheet(){ moresh.classList.remove("open"); }
document.getElementById("moreshClose").onclick = closeMoreSheet;
moresh.addEventListener("click", event => { if (event.target === moresh) closeMoreSheet(); });

function renderNav(){
  [...nav.children].forEach(b => b.classList.toggle("active", b.dataset.section === current));
  [...bottomnav.children].forEach(b => b.classList.toggle("active", b.dataset.section === current));
  const label = (SECTIONS.find(s => s[0] === current) || ["","Overview"])[1];
  document.getElementById("sectionTitle").textContent =
    current === "ai" ? "AI Control Center — " + (AI_TABS.find(t => t[0] === aiTab) || ["","Overview"])[1] : label;
}""",
    "AI tabs + mobile nav init")

# ------------------------------------------------- 5. routing form: 5 strategies
rep("""    '<div><label for="rotStrategy">Strategy</label><select id="rotStrategy"><option value="priority-rr"' + (d.strategy === "priority-rr" ? " selected" : "") + '>Priority + round-robin</option><option value="strict-priority"' + (d.strategy === "strict-priority" ? " selected" : "") + '>Strict priority</option></select></div>' +""",
"""    '<div><label for="rotStrategy">Strategy</label><select id="rotStrategy">' +
      '<option value="priority-rr"' + (d.strategy === "priority-rr" ? " selected" : "") + ">Priority + round-robin</option>" +
      '<option value="strict-priority"' + (d.strategy === "strict-priority" ? " selected" : "") + ">Strict priority</option>" +
      '<option value="free-first"' + (d.strategy === "free-first" ? " selected" : "") + ">Free-first (known-free before priority)</option>" +
      '<option value="lowest-latency"' + (d.strategy === "lowest-latency" ? " selected" : "") + ">Lowest latency (fastest recorded)</option>" +
      '<option value="lowest-cost"' + (d.strategy === "lowest-cost" ? " selected" : "") + ">Lowest cost (free split, then latency)</option>" +
      "</select></div>" +""",
    "routingForm strategies")

# ------------------------------------------------- 6. load(): CC dispatcher
rep("""      case "ai": {
        const [health, routing] = await Promise.all([
          api("ai/health"), api("ai/routing")
        ]);
        html = renderAi(health.data.metrics) + routingForm(routing.data);
        break;
      }
      case "keys": html = keysForm() + renderKeys(data.data); break;
      case "provider-health": html = renderProviderHealth(data.data); break;
      case "models": html = renderModels(data.data); break;""",
"""      case "ai": html = await loadAi(); break;
      case "keys": html = keysForm() + renderKeys(data.data); break;
      case "provider-health": html = renderProviderHealth(data.data); break;
      case "models": html = renderModels(data.data); break;""",
    "load() CC dispatch")

print("part 1 of 2 complete")
open(p, "w").write(s)
