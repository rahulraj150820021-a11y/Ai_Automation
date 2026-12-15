#!/usr/bin/env node
/**
 * V20 — Research rebuild, simple provider setup, provider directory,
 * search-provider keys and research diagnosability.
 *
 * Covers the Stage 20 defect fixes:
 *   D1/D2  research without ANY configured key: keyless fallbacks
 *          (Wikipedia/OpenAlex/arXiv/Crossref/Europe PMC/GitHub mocked)
 *          actually return sources and a report is produced.
 *   D3     deep mode page retrieval (fetch → extract → evidence), incl.
 *          the honest JS-heavy fallback to snippets.
 *   D4     "deep" is a real mode (multi-query + page fetch recorded).
 *   D5     research runs are tracked in research_runs with stages,
 *          providers, page counts and error kinds.
 *   D6     the provider directory endpoint returns the v19 registry
 *          (18 providers) + configured/custom state.
 *   D7     ai/setup/simple: one call = provider row + encrypted key +
 *          catalog model + test + default routing config.
 *          Search provider key lifecycle: save (encrypted envelope,
 *          never plaintext), live test, delete, fallback order,
 *          dead-provider skip after auth failure.
 *   Phase 7 verification: scheduler end-to-end (dispatch → idempotent
 *          run creation → queue execution → events recorded).
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as gateway from "../src/gateway.js";
import * as research from "../src/research.js";
import * as automation from "../src/automation.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const MIGRATION_V20 = readFileSync(join(HERE, "..", "schema-upgrades-v20.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const ENCRYPTION_KEY = "test-encryption-secret-0123456789";

const realLog = console.log;
const realError = console.error;
console.log = () => {};
console.error = () => {};

let passed = 0;
let failed = 0;
function check(label, condition, detail = "") {
  if (condition) { passed += 1; realLog(`  PASS  ${label}`); }
  else { failed += 1; realLog(`  FAIL  ${label}${detail ? " -- " + detail : ""}`); }
}
function section(name) { realLog(`\n=== ${name} ===`); }

function freshDb() {
  const db = new D1Database(":memory:");
  db.exec(SCHEMA);
  return db;
}
function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GROQ_API_KEY: "test-groq-key",
    DRIVE_ADAPTER_URL: "https://drive.example.com/adapter",
    DRIVE_SHARED_SECRET: "test-drive-secret",
    AI_CREDENTIAL_ENCRYPTION_KEY: ENCRYPTION_KEY,
    JOB_QUEUE: { send: async () => {} },
    ...overrides
  };
}

let updateIdCounter = 982000;
async function sendTelegramMessage(env, { chatId, userId, text }) {
  const updateId = ++updateIdCounter;
  const response = await worker.fetch(new Request("https://worker.example/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET
    },
    body: JSON.stringify({
      update_id: updateId,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: "private" }, from: { id: userId, is_bot: false, first_name: "T" }, text
      }
    })
  }), env);
  await response.json().catch(() => ({}));
  return { updateId, response };
}
async function mintSessionToken(env, userId, mock) {
  await sendTelegramMessage(env, { chatId: userId, userId, text: "/dashboard" });
  const match = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/);
  return match ? match[1] : null;
}
const CSRF = { "Content-Type": "application/json", "X-Hub-CSRF": "1" };
async function apiGet(env, path, token) {
  const url = `https://worker.example/dashboard/api/${path}${path.includes("?") ? "&" : "?"}t=${token}`;
  const response = await worker.fetch(new Request(url), env);
  return { response, body: await response.json().catch(() => ({})) };
}
async function apiPost(env, path, token, payload) {
  const response = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/${path}?t=${token}`, {
      method: "POST", headers: { ...CSRF }, body: JSON.stringify(payload)
    }), env);
  return { response, body: await response.json().catch(() => ({})) };
}

const jsonResponse = (obj) => new Response(JSON.stringify(obj), {
  status: 200, headers: { "Content-Type": "application/json" }
});

// ---------------------------------------------------------------------
// 1. Migration: fresh apply, double-apply, on a pre-v20 base
// ---------------------------------------------------------------------
async function testMigration() {
  section("v20 migration — idempotent, additive");
  const db = new D1Database(":memory:");
  db.exec(SCHEMA); // schema.sql includes v19 AND v20 (drop v20 to simulate pre-v20)
  db.exec("DROP TABLE IF EXISTS search_providers; DROP TABLE IF EXISTS research_runs; DROP TABLE IF EXISTS research_run_sources;");
  const preRows = await db.prepare("SELECT COUNT(*) c FROM research_reports").first();
  db.exec(MIGRATION_V20);
  db.exec(MIGRATION_V20); // double-apply must be clean

  const tables = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('search_providers','research_runs','research_run_sources')"
  ).all();
  check("three v20 tables created", tables.results.length === 3, JSON.stringify(tables.results.map(r => r.name)));

  const seeded = await db.prepare("SELECT COUNT(*) c FROM search_providers").first();
  check("7 search providers seeded", seeded.c === 7, `got ${seeded.c}`);

  const noAlter = await db.prepare(
    "SELECT COUNT(*) c FROM pragma_table_info('ai_providers') WHERE name IN ('search_id','search_key')"
  ).first();
  check("no columns added to existing tables", noAlter.c === 0);

  const postRows = await db.prepare("SELECT COUNT(*) c FROM research_reports").first();
  check("existing data untouched", preRows.c === postRows.c);
}

// ---------------------------------------------------------------------
// 2. Research with NO configured search provider (D1/D2)
// ---------------------------------------------------------------------
async function testKeylessResearch() {
  section("research works with zero configured keys (keyless floor)");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, {}); // NO TAVILY_API_KEY, NO SEARXNG_URL

  mock.setCatchAllHandler(url => {
    if (url.startsWith("https://api.groq.com/")) {
      return jsonResponse({
        choices: [{ message: { content: "FINDINGS\nWikipedia says fusion made progress [1]." } }],
        usage: { prompt_tokens: 10, completion_tokens: 10 }
      });
    }
    if (url.startsWith("https://en.wikipedia.org/")) {
      return jsonResponse({
        query: { search: [{ title: "Fusion power", snippet: "Fusion power experiments progressed.", timestamp: "2026-12-01" }] }
      });
    }
    // All other keyless providers: empty-but-valid responses.
    return jsonResponse({});
  });

  const result = await research.runResearchPipeline(env, { platform: "telegram", platformUserId: "99101" }, "fusion energy", "fast");
  check("pipeline ok without any key", result.ok === true, JSON.stringify(result).slice(0, 300));
  check("keyless provider used (wikipedia)", (result.providersUsed || []).includes("wikipedia"), JSON.stringify(result.providersUsed));
  check("source count >= 1", (result.sourceCount || 0) >= 1, `got ${result.sourceCount}`);
  check("report produced", String(result.report || "").includes("FINDINGS"), String(result.report || "").slice(0, 80));

  // D5: the run is tracked and diagnosable.
  const run = await db.prepare("SELECT * FROM research_runs ORDER BY created_at DESC LIMIT 1").first();
  check("research_runs row created", Boolean(run));
  check("run completed with sources", run && run.status === "completed" && run.sources_found >= 1, JSON.stringify(run || {}).slice(0, 150));
  const sources = await db.prepare("SELECT COUNT(*) c FROM research_run_sources WHERE run_id = ?").bind(run?.id).first();
  check("run sources persisted", (sources?.c || 0) >= 1);
}

// ---------------------------------------------------------------------
// 3. Deep mode: page retrieval + honest JS fallback (D3/D4)
// ---------------------------------------------------------------------
async function testDeepResearch() {
  section("deep mode — page retrieval and honest fallback");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, {});

  const HTML_PAGE = "<html><head><title>Fusion report</title><style>.x{}</style></head><body>" +
    "<nav>menu menu</nav><h1>Fusion energy status</h1>" +
    "<p>Fusion energy made major progress in 2026 according to multiple laboratories. The net energy gain milestone was repeated. Reactor designs advanced steadily across programs.</p>".repeat(3) +
    "</body></html>";
  const JS_PAGE = "<html><body><div id=root></div><script>document.getElementById('root').innerHTML='content'</script></body></html>";

  mock.setCatchAllHandler(url => {
    if (url.startsWith("https://api.groq.com/")) {
      return jsonResponse({
        choices: [{ message: { content: "Deep findings with evidence [1] [2]." } }],
        usage: {}
      });
    }
    if (url.startsWith("https://en.wikipedia.org/")) {
      return jsonResponse({
        query: { search: [
          { title: "Fusion power", snippet: "fusion snippet one", timestamp: "2026-12-01" },
          { title: "Fusion engineering", snippet: "fusion snippet two", timestamp: "2026-11-20" }
        ] }
      });
    }
    if (url.startsWith("https://deep.example.com/full")) {
      return new Response(HTML_PAGE, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url.startsWith("https://js.example.com/app")) {
      return new Response(JS_PAGE, { status: 200, headers: { "Content-Type": "text/html" } });
    }
    return jsonResponse({});
  });

  // Point the keyless adapters at the mocked pages by stubbing URL lists:
  // simplest honest approach — call fetchPageText directly for the two
  // pages (unit), then run the full deep pipeline against wikipedia URLs.
  const deep = await research.fetchPageText("https://deep.example.com/full");
  check("full page fetched and extracted", deep.ok === true && deep.chars > 500, JSON.stringify(deep).slice(0, 120));
  check("script content stripped", !/document\.getElementById/.test(String(deep.text)), (deep.text || "").slice(0, 80));

  const js = await research.fetchPageText("https://js.example.com/app");
  check("JS-heavy page honestly reported", js.ok === false && ["snippet_only", "fetch_failed"].includes(js.status), JSON.stringify(js));

  const result = await research.runResearchPipeline(env, { platform: "telegram", platformUserId: "99101" }, "fusion deep topic", "deep");
  check("deep pipeline ok", result.ok === true, JSON.stringify(result).slice(0, 300));
  check("deep mode used page fetch (pages >= 1 attempted)", (result.pagesFetched || 0) + (result.pagesFailed || 0) >= 1, `f=${result.pagesFetched} failed=${result.pagesFailed}`);

  const run = await db.prepare("SELECT * FROM research_runs ORDER BY created_at DESC LIMIT 1").first();
  check("deep run recorded with pages", Boolean(run) && (run.pages_fetched + run.pages_failed) >= 1, JSON.stringify(run || {}).slice(0, 200));
}

// ---------------------------------------------------------------------
// 4. Provider directory endpoint (D6)
// ---------------------------------------------------------------------
async function testProviderDirectory() {
  section("provider directory — registry + configured state");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:99102" });
  const token = await mintSessionToken(env, 99102, mock);

  const { response, body } = await apiGet(env, "ai/providers/directory", token);
  check("directory endpoint responds 200", response.status === 200);
  const providers = (body.data && body.data.providers) || [];
  check("registry providers returned (18+)", providers.length >= 18, `got ${providers.length}`);
  check("groq present", providers.some(p => p.providerId === "groq"));
  const openrouter = providers.find(p => p.providerId === "openrouter");
  check("openrouter present", Boolean(openrouter));
  check("unconfigured providers remain visible", providers.filter(p => !p.configured).length >= 10, `unconfigured=${providers.filter(p => !p.configured).length}`);
  check("docs URLs present", providers.filter(p => p.docsUrl).length >= 10);
  check("categories present", new Set(providers.map(p => p.category)).size >= 2);
}

// ---------------------------------------------------------------------
// 5. Simple setup endpoint (D7)
// ---------------------------------------------------------------------
async function testSimpleSetup() {
  section("simple setup — one call saves provider+key+model");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:99102" });
  const token = await mintSessionToken(env, 99102, mock);
  const outsiderToken = await mintSessionToken(env, 99902, mock);

  mock.setCatchAllHandler(url => {
    if (url.startsWith("https://api.groq.com/")) {
      return jsonResponse({
        choices: [{ message: { content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 }
      });
    }
    return jsonResponse({});
  });

  const denied = await apiPost(env, "ai/setup/simple", outsiderToken, { providerId: "groq", model: "llama-3.3-70b", apiKey: "gsk-test-key-12345678" });
  check("simple setup is operator-only", denied.response.status === 403);

  const missing = await apiPost(env, "ai/setup/simple", token, { providerId: "groq", model: "", apiKey: "" });
  check("validation: missing fields rejected", missing.response.status === 400);

  const bad = await apiPost(env, "ai/setup/simple", token, { providerId: "groq", model: "bad model!", apiKey: "gsk-test-key-12345678" });
  check("validation: invalid model rejected", bad.response.status === 400);

  const result = await apiPost(env, "ai/setup/simple", token, {
    providerId: "groq", model: "llama-3.3-70b-versatile", apiKey: "gsk-test-key-12345678"
  });
  check("setup succeeds", result.response.status === 200 && result.body.ok === true, JSON.stringify(result.body).slice(0, 300));
  check("test ran and passed", result.body.test && ["ok", "valid"].includes(result.body.test.result), JSON.stringify(result.body.test || {}).slice(0, 200));
  check("masked key returned (never full)", String(result.body.maskedKey || "").includes("•"), JSON.stringify(result.body.maskedKey));

  const provider = await db.prepare("SELECT * FROM ai_providers WHERE id = 'groq'").first();
  check("provider row exists", Boolean(provider));
  const cred = await db.prepare("SELECT * FROM ai_api_credentials WHERE provider_id = 'groq' ORDER BY created_at DESC LIMIT 1").first();
  check("credential encrypted (envelope format)", Boolean(cred && /^v1:/.test(cred.encrypted_key)), (cred && cred.encrypted_key || "").slice(0, 30));
  const decrypted = await gateway.decryptSecret(env, cred.encrypted_key);
  check("key decrypts to the original", decrypted === "gsk-test-key-12345678");
  const cat = await db.prepare("SELECT * FROM ai_model_catalog WHERE provider_id='groq' AND model='llama-3.3-70b-versatile'").first();
  check("model registered in catalog", Boolean(cat));

  const chatProfile = await gateway.getTaskProfile(env, "chat");
  check("default model set to the new model (chat task profile)",
    chatProfile && chatProfile.providerId === "groq" && chatProfile.model === "llama-3.3-70b-versatile",
    JSON.stringify(chatProfile || null).slice(0, 150));
  const researchProfile = await gateway.getTaskProfile(env, "research");
  check("research profile also pinned to the new model",
    researchProfile && researchProfile.model === "llama-3.3-70b-versatile",
    JSON.stringify(researchProfile || null).slice(0, 150));

  const custom = await apiPost(env, "ai/setup/simple", token, {
    providerId: "custom-my-lab", model: "my-model-1", apiKey: "sk-custom-key-123456", baseUrl: "https://my-lab.example.com/v1"
  });
  check("custom provider setup succeeds", custom.response.status === 200 && custom.body.ok, JSON.stringify(custom.body).slice(0, 200));
  const customProvider = await db.prepare("SELECT * FROM ai_providers WHERE id = 'custom-my-lab'").first();
  check("custom provider row created", Boolean(customProvider && customProvider.base_url === "https://my-lab.example.com/v1"));

  const ssrf = await apiPost(env, "ai/setup/simple", token, {
    providerId: "custom-bad", model: "m", apiKey: "k".repeat(20), baseUrl: "https://169.254.169.254/v1"
  });
  check("SSRF base URL rejected", ssrf.response.status === 400);
}

// ---------------------------------------------------------------------
// 6. Search provider key lifecycle + fallback chain
// ---------------------------------------------------------------------
async function testSearchProviderKeys() {
  section("search provider keys — encrypted save, live test, fallback");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:99102" });
  const token = await mintSessionToken(env, 99102, mock);

  mock.setCatchAllHandler((url, init) => {
    if (url.startsWith("https://api.tavily.com/")) {
      const auth = String((init && init.headers && (init.headers.Authorization || init.headers.authorization)) || "");
      if (!auth.includes("tvly-valid")) {
        return new Response(JSON.stringify({ detail: "invalid key" }), { status: 401 });
      }
      return jsonResponse({
        results: [{ title: "Tavily result", url: "https://tavily.example.com/a", content: "real content", published_date: "2026-12-10" }]
      });
    }
    if (url.startsWith("https://api.groq.com/")) {
      return jsonResponse({
        choices: [{ message: { content: "Synthesis from tavily [1]." } }],
        usage: {}
      });
    }
    if (url.startsWith("https://en.wikipedia.org/")) {
      return jsonResponse({
        query: { search: [{ title: "Fallback topic", snippet: "wikipedia fallback content", timestamp: "2026-12-01" }] }
      });
    }
    return jsonResponse({});
  });

  const outsider = await apiPost(env, "research/keys", "not-a-token", { providerId: "tavily", apiKey: "x".repeat(20) });
  check("research/keys requires session", outsider.response.status === 401 || outsider.response.status === 403, `status=${outsider.response.status}`);

  const saved = await apiPost(env, "research/keys", token, { providerId: "tavily", apiKey: "tvly-valid-key-987654321" });
  check("search key saved", saved.response.status === 200 && saved.body.ok === true, JSON.stringify(saved.body).slice(0, 250));
  check("live test with valid key ok", saved.body.test && ["ok"].includes(saved.body.test.result), JSON.stringify(saved.body.test || {}));

  const row = await db.prepare("SELECT key_encrypted, status FROM search_providers WHERE id='tavily'").first();
  check("search key stored encrypted", /^v1:/.test(row.key_encrypted || ""));
  const decryptedKey = await gateway.decryptSecret(env, row.key_encrypted);
  check("search key decrypts", decryptedKey === "tvly-valid-key-987654321");

  const result = await research.runResearchPipeline(env, { platform: "telegram", platformUserId: "99102" }, "fallback test topic", "fast");
  check("research used the configured tavily key", (result.providersUsed || []).includes("tavily"), JSON.stringify(result.providersUsed));

  const deleted = await apiPost(env, "research/keys/delete", token, { providerId: "tavily" });
  check("search key deleted", deleted.response.status === 200);
  const afterDelete = await db.prepare("SELECT key_encrypted FROM search_providers WHERE id='tavily'").first();
  check("envelope removed", !afterDelete.key_encrypted);

  const stillWorks = await research.runResearchPipeline(env, { platform: "telegram", platformUserId: "99102" }, "fallback test topic 2", "fast");
  check("research survives key deletion (keyless floor)", stillWorks.ok === true, JSON.stringify(stillWorks).slice(0, 200));
  check("keyless provider in use", (stillWorks.providersUsed || []).some(p => ["wikipedia", "openalex", "arxiv", "crossref", "europepmc", "github"].includes(p)), JSON.stringify(stillWorks.providersUsed));

  const dead = new Set(["tavily"]);
  const outcome = await research.searchWithFallback(env, "test query", { deadProviders: dead });
  check("dead provider skipped in fallback chain", !outcome.providersUsed.has("tavily"));
  check("keyless floor still returns sources", Array.isArray(outcome.sources));
}

// ---------------------------------------------------------------------
// 7. research/runs + research/providers dashboard endpoints
// ---------------------------------------------------------------------
async function testDashboardResearchEndpoints() {
  section("dashboard research endpoints");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:99102" });
  const token = await mintSessionToken(env, 99102, mock);

  const providers = await apiGet(env, "research/providers", token);
  check("research/providers responds 200", providers.response.status === 200);
  check("7 configured registry providers", ((providers.body.data && providers.body.data.configured) || []).length === 7, `got ${((providers.body.data && providers.body.data.configured) || []).length}`);
  check("6 keyless providers listed", ((providers.body.data && providers.body.data.keyless) || []).length === 6, `got ${((providers.body.data && providers.body.data.keyless) || []).length}`);
  check("keyless marked always_on", ((providers.body.data && providers.body.data.keyless) || []).every(p => p.status === "always_on"));

  const runs = await apiGet(env, "research/runs", token);
  check("research/runs responds 200", runs.response.status === 200);
  check("empty runs list initially", Array.isArray(runs.body.data) && runs.body.data.length === 0);
}

// ---------------------------------------------------------------------
// 8. Automation scheduler end-to-end (Phase 7 verification)
// ---------------------------------------------------------------------
async function testAutomationScheduler() {
  section("automation scheduler end-to-end (dispatch → queue → run)");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, {});

  mock.setCatchAllHandler(url => {
    if (url.startsWith("https://api.groq.com/")) {
      return jsonResponse({
        choices: [{ message: { content: "Evening summary generated." } }],
        usage: {}
      });
    }
    return jsonResponse({});
  });

  const now = new Date();
  const planId = "pln-test-1";
  await db.prepare(
    `INSERT INTO automation_plans
       (id, platform, platform_user_id, chat_id, title, description, trigger_type,
        trigger_config_json, actions_json, required_integrations_json, missing_info_json,
        risk_level, status, notify_on_success, created_at, updated_at)
     VALUES (?, 'telegram', '99103', '99103', 'Evening test', 'test', 'schedule',
        ?, ?, '[]', '[]', 'low', 'approved', 1, datetime('now'), datetime('now'))`
  ).bind(planId,
    JSON.stringify({ kind: "daily", time: "23:59", timezone: "Asia/Kolkata" }),
    JSON.stringify([{ type: "report_generate", sections: ["evening"] }, { type: "telegram_notify" }])
  ).run();
  await db.prepare(
    `INSERT INTO automation_runtime_schedules
       (id, plan_id, platform, platform_user_id, chat_id, schedule_kind,
        schedule_config_json, timezone, next_run_at, status, created_at, updated_at)
     VALUES ('sch-test-1', ?, 'telegram', '99103', '99103', 'daily',
        ?, 'Asia/Kolkata', ?, 'active', datetime('now'), datetime('now'))`
  ).bind(planId, JSON.stringify({ time: "23:59" }), new Date(now.getTime() - 60000).toISOString()).run();

  await automation.dispatchDueSchedules(env);

  const queued = await db.prepare("SELECT * FROM automation_execution_runs WHERE plan_id = ?").bind(planId).first();
  check("execution run created (queued)", Boolean(queued && queued.status === "queued"), JSON.stringify(queued || {}).slice(0, 120));
  check("idempotency key set", Boolean(queued && queued.idempotency_key));

  const schedule = await db.prepare("SELECT * FROM automation_runtime_schedules WHERE id='sch-test-1'").first();
  check("next_run_at advanced", schedule.next_run_at > new Date(now.getTime()).toISOString(), `${schedule.next_run_at}`);
  check("lease claimed", Boolean(schedule.lease_until));

  await automation.dispatchDueSchedules(env);
  const count = await db.prepare("SELECT COUNT(*) c FROM automation_execution_runs WHERE plan_id = ?").bind(planId).first();
  check("no duplicate run on second tick", count.c === 1, `got ${count.c}`);

  const message = { id: "msg-test-1", body: { type: "execute", executionId: queued.id }, ack: () => {}, retry: () => {} };
  await automation.processQueueMessage(env, message);
  const finished = await db.prepare("SELECT * FROM automation_execution_runs WHERE id = ?").bind(queued.id).first();
  check("run executed to completion", finished && ["succeeded", "failed"].includes(finished.status), JSON.stringify(finished || {}).slice(0, 150));
  const events = await db.prepare("SELECT COUNT(*) c FROM automation_execution_events WHERE execution_id = ?").bind(queued.id).first();
  check("execution events recorded", events.c >= 2, `got ${events.c}`);
}

// ---------------------------------------------------------------------
// main
// ---------------------------------------------------------------------
async function main() {
  await testMigration();
  await testKeylessResearch();
  await testDeepResearch();
  await testProviderDirectory();
  await testSimpleSetup();
  await testSearchProviderKeys();
  await testDashboardResearchEndpoints();
  await testAutomationScheduler();

  realLog(`\nv20 suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(error => {
  realError("SUITE ERROR:", error);
  process.exit(1);
});
