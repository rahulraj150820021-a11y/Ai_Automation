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
:root{--bg:#0e131f;--card:#161d2e;--card2:#1c2540;--text:#e8ecf4;--muted:#8b96ab;--accent:#4f8cff;--ok:#2ecc71;--warn:#e6a23c;--bad:#e05252;--radius:.7rem}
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
#toast{position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);max-width:min(92vw,34rem);background:var(--card2);border-radius:.6rem;padding:.7rem 1rem;font-size:.85rem;display:none;z-index:10;box-shadow:0 .3rem 1.2rem rgba(0,0,0,.5)}
#toast.error{color:var(--bad)}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:.6rem;padding-bottom:1rem}
.stat{background:var(--card);border-radius:var(--radius);padding:.8rem}
.stat .num{font-size:1.35rem;font-weight:700}
.stat .label{color:var(--muted);font-size:.72rem}
.tablewrap{overflow-x:auto;background:var(--card);border-radius:var(--radius)}
table{width:100%;border-collapse:collapse;font-size:.82rem;min-width:540px}
th,td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid #222b40;vertical-align:top}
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
.ai-tabs{display:flex;gap:.4rem;flex-wrap:wrap;margin:0 0 1rem;padding:.35rem;background:var(--card);border:1px solid #26314a;border-radius:.7rem}
.ai-tab{border:1px solid transparent;border-radius:.5rem;padding:.45rem .8rem;background:transparent;color:var(--muted);font-size:.8rem;cursor:pointer}
.ai-tab:hover{background:var(--card2);color:var(--text)}
.ai-tab.active{background:var(--accent);color:#fff}
.ai-panel{display:grid;gap:.8rem}
.ai-panel h3{font-size:.95rem;margin:.25rem 0}
.ai-intro{display:flex;align-items:flex-start;justify-content:space-between;gap:.8rem;flex-wrap:wrap;margin-bottom:.6rem}
.ai-intro p{color:var(--muted);font-size:.8rem;max-width:58rem}
.ai-warning{padding:.75rem .9rem;border:1px solid rgba(230,162,60,.35);background:rgba(230,162,60,.08);border-radius:.6rem;color:var(--warn);font-size:.82rem}
.ai-good{padding:.75rem .9rem;border:1px solid rgba(46,204,113,.25);background:rgba(46,204,113,.07);border-radius:.6rem;color:var(--ok);font-size:.82rem}
.ai-provider-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:.6rem}
.ai-provider{background:var(--card);border:1px solid #26314a;border-radius:.65rem;padding:.8rem;min-width:0}
.ai-provider strong{display:block;overflow-wrap:anywhere}
.ai-provider .note{padding:.2rem 0}
.ai-section-title{display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin:.7rem 0 .4rem}
.ai-section-title h3{margin:0}
.ai-inline{display:flex;gap:.45rem;flex-wrap:wrap;align-items:center}
.ai-inline .badge{white-space:nowrap}
@media(max-width:600px){.ai-tabs{overflow-x:auto;flex-wrap:nowrap}.ai-tab{white-space:nowrap;flex:0 0 auto}}
@media (max-width:900px){
  .layout{flex-direction:column}
  aside{width:100%;height:auto;position:static;padding:.5rem}
  aside h1{padding:.4rem .4rem .6rem}
  aside .health{padding-bottom:.6rem}
  aside nav{flex-direction:row;flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;padding-bottom:.4rem}
  aside nav button{white-space:nowrap;flex:0 0 auto}
  main{padding:.6rem}
  th,td{padding:.4rem .35rem;font-size:.74rem}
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
    <button class="hbtn" id="refreshBtn" title="Reload the current section">Refresh</button>
  </header>
  <div id="content" aria-live="polite"><div class="loading">Loading…</div></div>
</main>
</div>
<div id="toast" role="status"></div>
<script>
"use strict";
const SECTIONS = [
  ["overview","Overview"],
  ["ai","AI API Control Center"],
  ["keys","API Key Manager"],
  ["provider-health","Provider Health"],
  ["models","Model Manager"],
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
  ["monitors","Page Monitors"],
  ["settings","Settings"],
  ["monitoring","System Logs"]
];
const NAV_TARGETS = {
  overview:"overview", ai:"ai/health", keys:"ai/keys", "provider-health":"ai/health",
  models:"ai/models", automations:"plans", plans:"plans", schedules:"schedules",
  runs:"runs", memory:"memory", knowledge:"knowledge", graph:"graph", goals:"goals", tasks:"tasks",
  research:"research", files:"files", images:"images", voice:"voice/settings",
  usage:"usage", analytics:"analytics", alerts:"alerts", security:"security/overview",
  backup:"backups", skills:"skills", tools:"tools", monitors:"monitors",
  "agent-activity":"agent-activity", integrations:"integrations", oauth:"oauth",
  settings:"settings", monitoring:"monitoring/summary"
};
let current = "overview";
let page = 1;
let aiTab = "overview";
let loadVersion = 0;

const nav = document.getElementById("nav");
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
}
function esc(v){ return String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function toast(text, isError){
  const t = document.getElementById("toast");
  t.textContent = text;
  t.className = isError ? "error" : "";
  t.style.display = "block";
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.style.display = "none"; }, 4500);
}
async function api(path, options = {}, body){
  const headers = { ...(options.headers || {}), "X-Hub-CSRF": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch("/dashboard/api/" + path, {
    ...options,
    headers,
    credentials: "same-origin",
    body: body !== undefined ? JSON.stringify(body) : options.body
  });
  if (response.status === 401) {
    throw Object.assign(new Error("Session expired. Generate a new link with /dashboard in chat."), { unauthorized: true });
  }
  const data = await response.json().catch(() => ({
    ok: false, error: { code: "invalid_response", message: "Invalid server response" }
  }));
  if (!data.ok) {
    const detail = typeof data.error === "string"
      ? data.error
      : (data.error?.message || "Request failed");
    throw new Error(detail + (data.error?.code ? " (code: " + data.error.code + ")" : ""));
  }
  return data;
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
function renderOverview(d){
  let html = statsGrid([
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
  const t = table(["Run","Status","Attempts","Created","Last error"], d.map(r => [
    "<span class='note'>" + esc(r.id) + "</span>", badge(r.status),
    esc(r.attempt_count) + "/" + esc(r.max_attempts),
    when(r.created_at), esc((r.last_error || "").slice(0, 110))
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
  return "<div class='card'><p><b>Google Workspace — native OAuth 2.0</b></p>" +
    (d.configured
      ? "<p class='note'>Client configured. Redirect URI to register in Google Cloud: <code>" + esc(d.redirectUri) + "</code></p>" +
        "<button class='hbtn r-ok' data-act='google-connect'>Connect a Google account</button>"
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
function keysForm(providers = []){
  const providerOptions = (Array.isArray(providers) ? providers : []).map(provider =>
    '<option value="' + esc(provider.id) + '">' + esc(provider.display_name || provider.id) +
    ' (' + esc(provider.kind || "openai") + ')</option>'
  ).join("");
  const providerControl = providerOptions
    ? '<select id="kProvider" required>' + providerOptions + '</select>'
    : '<select id="kProvider" required disabled><option value="">Add a provider first</option></select>';
  return '<form class="card" id="addKeyForm">' +
    '<h3>Add an API credential</h3>' +
    '<div class="row">' +
    '<div><label for="kProvider">Provider</label>' + providerControl + '</div>' +
    '<div><label for="kName">Key name</label><input id="kName" maxlength="60" placeholder="Primary key" required></div>' +
    '<div><label for="kKey">API key</label><input id="kKey" type="password" autocomplete="new-password" placeholder="Paste API key" required></div>' +
    '</div>' +
    '<div class="row">' +
    '<div><label for="kModel">Default model (optional)</label><input id="kModel" maxlength="120" placeholder="provider/model-id"></div>' +
    '<div><label for="kPriority">Priority (0 = highest)</label><input id="kPriority" type="number" min="0" max="1000" value="100"></div>' +
    '<div><label for="kTest">Test after saving</label><select id="kTest"><option value="yes">Yes — one test request</option><option value="no">No — test later</option></select></div>' +
    '</div>' +
    '<button class="submit" type="submit"' + (providerOptions ? '' : ' disabled') + '>Encrypt and save key</button>' +
    '<p class="note">Credentials are encrypted with AES-256-GCM before storage. Secret values are never returned to the browser after saving.</p>' +
    '</form>';
}
function providerForm(){
  return '<form class="card" id="addProviderForm">' +
    '<h3>Add a provider or OpenAI-compatible gateway</h3>' +
    '<div class="row">' +
    '<div><label for="providerName">Display name</label><input id="providerName" maxlength="40" required placeholder="Kilo Gateway"></div>' +
    '<div><label for="providerKind">API format</label><select id="providerKind">' +
    '<option value="openai">OpenAI-compatible</option>' +
    '<option value="gemini_native">Google Gemini native</option>' +
    '<option value="cloudflare_native">Cloudflare Workers AI</option>' +
    '</select></div>' +
    '<div><label for="providerFreeTier">Cost classification</label><select id="providerFreeTier">' +
    '<option value="unknown">Unknown — verify before routing</option>' +
    '<option value="free">Free tier verified</option>' +
    '<option value="paid">Paid</option>' +
    '</select></div>' +
    '<div><label for="providerUrl">HTTPS base URL</label><input id="providerUrl" type="url" maxlength="300" required placeholder="https://api.example.com/v1"></div>' +
    '</div>' +
    '<button class="submit" type="submit">Add provider</button>' +
    '<p class="note">Only public HTTPS endpoints are accepted. Private IPs, localhost, URL credentials and non-standard ports are blocked. Add the provider first, then store its API key.</p>' +
    '</form>';
}
function quotaForm(providers = []){
  const options = providers.map(p => '<option value="' + esc(p.id) + '">' +
    esc(p.display_name || p.id) + '</option>').join("");
  return '<form class="card" id="quotaForm"><h3>Provider quota limits</h3>' +
    '<div class="row">' +
    '<div><label for="quotaProvider">Provider</label><select id="quotaProvider" required>' + options + '</select></div>' +
    '<div><label for="quotaRequests">Daily request limit</label><input id="quotaRequests" type="number" min="0" step="1" value="0"></div>' +
    '<div><label for="quotaTokens">Daily token limit</label><input id="quotaTokens" type="number" min="0" step="1" value="0"></div>' +
    '</div><button class="submit" type="submit"' + (providers.length ? '' : ' disabled') + '>Save provider limits</button>' +
    '<p class="note">Use 0 for unlimited. Limits are enforced by the router with its configured safety margin; upstream provider limits still apply.</p></form>';
}
function renderQuotaTable(providers = []){
  if (!providers.length) return emptyNote("No providers registered.");
  return table(["Provider","Cost class","Daily requests","Daily tokens","Quota state","Circuit"], providers.map(p => [
    "<b>" + esc(p.display_name || p.id) + "</b><br><span class='note'>" + esc(p.id) + "</span>",
    badge(p.free_tier || "unknown"),
    p.daily_request_limit == null ? "Unlimited" : esc(p.daily_request_limit),
    p.daily_token_limit == null ? "Unlimited" : esc(p.daily_token_limit),
    badge(p.quota_state || "ok"),
    badge(p.circuit_state || p.status || "unknown")
  ]));
}
function renderAiControlCenter(data){
  const health = data.health || {};
  const routing = data.routing || {};
  const metrics = health.metrics || {};
  const providers = health.providers || [];
  const keys = health.keys || [];
  const tabs = [
    ["overview","Overview"],["providers","Providers & keys"],["models","Model catalog"],
    ["routing","Routing"],["quotas","Quotas"],["usage","Usage"]
  ];
  let html = '<div class="ai-intro"><div><p>Manage every connected AI provider, encrypted credential, discovered model, routing policy and provider quota from one control center. Changes are saved to the hub runtime.</p></div>' +
    '<div class="ai-inline">' + badge(routing.autoRotationEnabled ? "rotation on" : "rotation off") +
    (routing.preferFree !== false ? badge("free preferred") : badge("cost preference off")) +
    '</div></div><div class="ai-tabs" role="tablist" aria-label="AI API sections">' +
    tabs.map(([id,label]) => '<button type="button" class="ai-tab' + (aiTab === id ? ' active' : '') +
      '" role="tab" aria-selected="' + (aiTab === id ? 'true' : 'false') + '" data-ai-tab="' + id + '">' + label + '</button>').join("") +
    '</div><div class="ai-panel">';
  if (aiTab === "overview") {
    html += statsGrid([
      ["Providers", "providerCount"],["Stored keys","totalKeys"],["Enabled keys","enabledKeys"],
      ["Healthy keys","healthyKeys"],["Models discovered","modelCount"],["Requests today","requestsToday"],
      ["Tokens today","tokensToday"],["Failovers today","failoversToday"]
    ], {
      providerCount: providers.length, totalKeys: metrics.totalKeys || 0,
      enabledKeys: metrics.enabledKeys || 0, healthyKeys: metrics.healthyKeys || 0,
      modelCount: data.modelCount || 0, requestsToday: metrics.requestsToday || 0,
      tokensToday: (metrics.promptTokensToday || 0) + (metrics.completionTokensToday || 0),
      failoversToday: metrics.failoversToday || 0
    });
    if (!metrics.healthyKeys) {
      html += '<div class="ai-warning"><b>No healthy managed AI keys are available.</b> Add a provider credential and test it. A configured legacy Worker secret is only a fallback, not proof that managed routing is healthy.</div>';
    } else {
      html += '<div class="ai-good">At least one managed credential is currently marked healthy.</div>';
    }
    html += '<div class="ai-section-title"><h3>Provider status</h3><button class="hbtn" data-ai-tab="providers">Manage providers and keys →</button></div>';
    html += '<div class="ai-provider-list">' + (providers.length ? providers.map(p =>
      '<div class="ai-provider"><div class="ai-inline"><strong>' + esc(p.display_name || p.id) + '</strong>' +
      badge(p.status || "unknown") + badge(p.free_tier || "unknown") + '</div><p class="note">' + esc(p.kind || "openai") + ' · ' +
      esc(p.keyCount || 0) + ' keys · ' + esc(p.healthyKeys || 0) + ' healthy</p><p class="note">' +
      esc(p.base_url || "") + '</p></div>'
    ).join("") : '<p class="note">No providers registered yet.</p>') + '</div>';
    html += '<div class="ai-section-title"><h3>Routing snapshot</h3><button class="hbtn" data-ai-tab="routing">Configure routing →</button></div>';
    html += '<div class="stat"><div class="num">' + esc(routing.strategy || "priority-rr") +
      '</div><div class="label">Strategy · next eligible: ' +
      esc(routing.nextEligibleKey?.name || "none") + '</div></div>';
  } else if (aiTab === "providers") {
    html += providerForm() + keysForm(providers);
    html += '<div class="ai-section-title"><h3>Provider health</h3><button class="hbtn" data-act="test-all-keys">Test all enabled keys</button></div>';
    html += renderProviderHealth(health);
    html += '<div class="ai-section-title"><h3>Stored credentials</h3></div>' + renderKeys(keys);
  } else if (aiTab === "models") {
    html += '<div class="ai-section-title"><h3>Discovered model catalog</h3></div>' + renderModels(data.models || {});
    html += emptyNote("The catalog contains models actually returned by providers during credential tests. Model priority and per-role overrides are not exposed here until they have persistent runtime support.");
  } else if (aiTab === "routing") {
    html += routingForm(routing);
    html += '<div class="ai-warning">The strict free-only policy is controlled by the Worker environment setting. This panel does not override that safety boundary.</div>';
  } else if (aiTab === "quotas") {
    html += quotaForm(providers) + renderQuotaTable(providers);
  } else if (aiTab === "usage") {
    html += statsGrid([
      ["Requests today","requestsToday"],["Prompt tokens","promptTokensToday"],
      ["Completion tokens","completionTokensToday"],["Failures","failuresToday"],
      ["Average latency","avgLatency"]
    ], {
      requestsToday: metrics.requestsToday || 0,
      promptTokensToday: metrics.promptTokensToday || 0,
      completionTokensToday: metrics.completionTokensToday || 0,
      failuresToday: metrics.failuresToday || 0,
      avgLatency: metrics.avgLatencyMs == null ? "—" : Math.round(metrics.avgLatencyMs) + " ms"
    });
    html += table(["Provider","Keys","Healthy keys","Status"], providers.map(p => [
      esc(p.display_name || p.id), esc(p.keyCount || 0), esc(p.healthyKeys || 0), badge(p.status || "unknown")
    ]));
  }
  return html + '</div>';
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
    '<div><label for="rotStrategy">Strategy</label><select id="rotStrategy"><option value="priority-rr"' + (d.strategy === "priority-rr" ? " selected" : "") + '>Priority + round-robin</option><option value="strict-priority"' + (d.strategy === "strict-priority" ? " selected" : "") + '>Strict priority</option></select></div>' +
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
    "</div><button class=\"submit\" type=\"submit\">Save notification preferences</button></form>";
}

// ---------------------------- section loader ----------------------------
async function load(){
  const content = document.getElementById("content");
  const version = ++loadVersion;
  content.innerHTML = '<div class="loading">Loading…</div>';
  const target = NAV_TARGETS[current];
  try {
    const suffix = current === "runs" ? "?page=" + page : "";
    const data = await api(target + suffix);
    let html = "";
    switch (current) {
      case "overview": html = renderOverview(data.data); break;
      case "ai": {
        const [routing, keys, models] = await Promise.all([
          api("ai/routing"), api("ai/keys"), api("ai/models")
        ]);
        const modelCount = Object.values(models.data.catalog || {}).reduce((sum, rows) => sum + rows.length, 0);
        html = renderAiControlCenter({
          health: data.data, routing: routing.data, keys: keys.data,
          models: models.data, modelCount
        });
        break;
      }
      case "keys": {
        const providers = await api("ai/health");
        html = keysForm(providers.data.providers || []) + renderKeys(data.data);
        break;
      }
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
      case "research": html = researchForm() + renderResearch(data.data); break;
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
    if (version !== loadVersion) return;
    content.innerHTML = html;
    bindSection();
  } catch (error) {
    if (version !== loadVersion) return;
    if (error.unauthorized) {
      content.innerHTML = '<div class="err">Session expired. Generate a new link with /dashboard in chat.</div>';
      return;
    }
    content.innerHTML = '<div class="err">Could not load this section: ' + esc(error.message) + '</div>';
  }
}
function bindSection(){
  const pagerPrev = document.getElementById("prevPage");
  if (pagerPrev) pagerPrev.onclick = () => { if (page > 1) { page -= 1; load(); } };
  const pagerNext = document.getElementById("nextPage");
  if (pagerNext) pagerNext.onclick = () => { page += 1; load(); };

  const addProviderForm = document.getElementById("addProviderForm");
  if (addProviderForm) addProviderForm.onsubmit = async event => {
    event.preventDefault();
    const result = await post("ai/providers", {
      name: document.getElementById("providerName").value.trim(),
      kind: document.getElementById("providerKind").value,
      freeTier: document.getElementById("providerFreeTier").value,
      baseUrl: document.getElementById("providerUrl").value.trim()
    });
    if (result) { toast("Provider added. Add its API key next."); load(); }
  };

  const quotaFormEl = document.getElementById("quotaForm");
  if (quotaFormEl) quotaFormEl.onsubmit = async event => {
    event.preventDefault();
    const result = await post("ai/quota", {
      providerId: document.getElementById("quotaProvider").value,
      dailyRequestLimit: Number(document.getElementById("quotaRequests").value),
      dailyTokenLimit: Number(document.getElementById("quotaTokens").value)
    });
    if (result) { toast(result.message || "Provider quota saved."); load(); }
  };

  const addKeyForm = document.getElementById("addKeyForm");
  if (addKeyForm) addKeyForm.onsubmit = async event => {
    event.preventDefault();
    const result = await post("ai/keys", {
      providerId: document.getElementById("kProvider").value,
      name: document.getElementById("kName").value,
      apiKey: document.getElementById("kKey").value,
      defaultModel: document.getElementById("kModel").value || null,
      priority: Number(document.getElementById("kPriority").value) || 100,
      testNow: document.getElementById("kTest").value === "yes"
    });
    if (result) {
      document.getElementById("kKey").value = "";
      toast(result.message || "Key stored (encrypted).");
      load();
    }
  };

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
document.addEventListener("click", async event => {
  const button = event.target.closest("button[data-act], button[data-section], button[data-ai-tab]");
  if (!button) return;

  if (button.dataset.aiTab) {
    aiTab = button.dataset.aiTab;
    load();
    return;
  }

  if (button.dataset.section) {
    current = button.dataset.section;
    page = 1;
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
    case "test-all-keys": {
      if (!confirmDialog("Test every enabled key? This sends one test request per key and may consume provider quota.")) return;
      toast("Testing enabled keys…");
      const result = await post("ai/keys/test", { all: true, confirm: true });
      if (result) {
        const passed = (result.results || []).filter(item => item.ok || item.result === "valid").length;
        toast("Key tests finished: " + passed + " healthy of " + (result.results || []).length + ".");
        load();
      }
      break;
    }
    case "test": {
      toast("Testing key (one cheap request)…");
      const result = await post("ai/keys/test", { credentialId: id });
      if (result) { toast("Test result: " + result.label); load(); }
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
