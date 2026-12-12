#!/usr/bin/env python3
"""v10 dashboard-html.js patch part 2: CC renderers, loadAi, wiring, delegation."""
BASE = "/home/z/my-project/download/personal-automation-hub/"
p = BASE + "src/dashboard-html.js"
s = open(p).read()

def rep(old, new, what):
    global s
    assert old in s, f"ANCHOR MISSING ({what}): {old[:80]!r}"
    assert s.count(old) == 1, f"ANCHOR NOT UNIQUE ({what}): {old[:80]!r}"
    s = s.replace(old, new)
    print(f"  ok: {what}")

# ------------------------------------------------- 0. avoid duplicate initial fetch for the CC section
rep("""  const target = NAV_TARGETS[current];
  try {
    const suffix = current === "runs" ? "?page=" + page : "";
    const data = await api(target + suffix);""",
"""  const target = NAV_TARGETS[current];
  try {
    const suffix = current === "runs" ? "?page=" + page : "";
    // The AI Control Center fetches per-tab data itself (loadAi).
    const data = current === "ai" ? null : await api(target + suffix);""",
    "skip duplicate CC fetch")

# ------------------------------------------------- 1. event delegation: aitab + more + new acts
rep("""  const button = event.target.closest("button[data-act], button[data-section]");
  if (!button) return;

  if (button.dataset.section) {
    current = button.dataset.section;
    page = 1;
    renderNav();
    load();
    return;
  }""",
"""  const button = event.target.closest("button[data-act], button[data-section], button[data-aitab], button[data-more]");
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
  }""",
    "delegation: aitab + more sheet")

rep("""    case "test": {
      toast("Testing key (one cheap request)…");
      const result = await post("ai/keys/test", { credentialId: id });
      if (result) { toast("Test result: " + result.label); load(); }
      break;
    }""",
"""    case "test": {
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
    }""",
    "delegation: favorite + reencrypt acts")

# ------------------------------------------------- 2. CC renderers + loadAi (before the section loader)
rep("""// ---------------------------- section loader ----------------------------""",
"""// ------------------------ AI Control Center (v10) ------------------------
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
    "Free tier: " + esc(pr.free_tier || "unknown") + "<br>" +
    "Keys: " + (pr.healthyKeys || 0) + " healthy / " + (pr.keyCount || 0) + " total</div></div>"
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
      '<details class="collapse"><summary>' + esc(pid) + " (" + (cat[pid].length) + ")</summary><div class=\\"body\\">" +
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
    : emptyNote("No known-free models discovered yet. Free-tier classification appears after a provider is detected free or a \\":free\\" model is seen in a key test."));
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
      + '<div class="pager"><button id="logsPrev"' + (l.page <= 1 ? " disabled" : "") + ">‹ Prev</button><span>" + l.page + " / " + l.pages + "</span><button id="logsNext"" + (l.page >= l.pages ? " disabled" : "") + ">Next ›</button></div>"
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
    '<p class="note">These controls cannot be bypassed from task profiles or the playground. Model capability claims, pricing and quotas are only shown from recorded data — never invented.</p></div>';
}

async function loadAi(){
  switch (aiTab) {
    case "overview": {
      const o = await api("ai/overview");
      return aiTabsStrip() + renderCcOverview(o.data);
    }
    case "providers": {
      const h = await api("ai/health");
      return aiTabsStrip() + renderCcProviders(h.data);
    }
    case "keys": {
      const h = await api("ai/health");
      return aiTabsStrip() + keysForm() + renderKeys(h.data);
    }
    case "models": {
      const [cat, fav] = await Promise.all([api("ai/models"), api("ai/favorites")]);
      return aiTabsStrip() + renderCcModels(cat.data.catalog, fav.data.favorites);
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
      const params = new URLSearchParams();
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

// ---------------------------- section loader ----------------------------""",
    "CC renderers + loadAi")

# ------------------------------------------------- 3. bindSection: CC wiring at the start
rep("""function bindSection(){
  const pagerPrev = document.getElementById("prevPage");""",
"""function bindSection(){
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

  const pagerPrev = document.getElementById("prevPage");""",
    "bindSection CC wiring")

print("part 2 of 2 complete")
open(p, "w").write(s)
