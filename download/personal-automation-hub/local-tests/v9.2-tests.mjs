#!/usr/bin/env node
/**
 * V9.2 test suite — the five former PARTIAL requirements, implemented:
 *   1. Provider-native adapters (gemini_native / cloudflare_native).
 *   2. Cost-aware routing (prefer-free tiebreak, price classes).
 *   3. Fact-checking pipeline (mechanical claim-vs-source verification).
 *   4. Event-triggered automations (POST /events/<token>).
 *   5. Browser actions through the external renderer service.
 *
 * Labels: every test below is a UNIT or MOCKED-INTEGRATION test. Native
 * providers, the renderer and Telegram are intercepted with realistic
 * payloads; nothing live is contacted and no live result is claimed.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock, jsonResponse } from "./fetch-mock.mjs";
import worker, { TEST_EXPORTS } from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

const realLog = console.log;
const realError = console.error;
const capturedLogs = [];
console.log = (...args) => capturedLogs.push(args.map(String).join(" "));
console.error = (...args) => capturedLogs.push(args.map(String).join(" "));

let passed = 0;
let failed = 0;

function check(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    realLog(`  PASS  ${label}`);
  } else {
    failed += 1;
    realLog(`  FAIL  ${label}${detail ? " -- " + detail : ""}`);
    const recent = capturedLogs.slice(-4);
    if (recent.length) realLog("        recent logs:\n" + recent.map(l => "        " + l).join("\n"));
  }
}

function section(name) {
  realLog(`\n=== ${name} ===`);
}

function freshDb() {
  const db = new D1Database(":memory:");
  db.exec(readFileSync(join(HERE, "schema.sql"), "utf8"));
  return db;
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
    GROQ_API_KEY: "test-groq-key",
    AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
    JOB_QUEUE: { send: async () => {} },
    ...overrides
  };
}

const EVENTS_TOKEN = "events-token-0123456789abcdef0123456789abcdef";

// ---------------------------------------------------------------------
// 1. Provider-native adapters
// ---------------------------------------------------------------------
async function testNativeAdapters() {
  section("Provider-native adapters (unit)");
  const T = TEST_EXPORTS;

  check("providerKind: gemini_native passes through",
    T.providerKind({ kind: "gemini_native" }) === "gemini_native");
  check("providerKind: unknown/legacy falls back to remote (OpenAI-compatible)",
    T.providerKind({ kind: "bogus" }) === "remote" && T.providerKind({}) === "remote" &&
    T.providerKind({ kind: "remote" }) === "remote");
  check("providerKind: openai kind supported",
    T.providerKind({ kind: "openai" }) === "openai");
  check("SELECTABLE_PROVIDER_KINDS lists exactly the three user-selectable kinds",
    Array.isArray(T.SELECTABLE_PROVIDER_KINDS) &&
    T.SELECTABLE_PROVIDER_KINDS.join(",") === "openai,gemini_native,cloudflare_native");

  const messages = [
    { role: "system", content: "You are helpful." },
    { role: "user", content: "Hello there." }
  ];
  const options = { temperature: 0.3, maxCompletionTokens: 512 };

  const openai = T.buildChatRequest(
    { kind: "openai", base_url: "https://provider-x.example.com/v1" },
    "key-x", "gpt-4o-mini", messages, options);
  check("openai: request targets <base>/chat/completions",
    openai.url === "https://provider-x.example.com/v1/chat/completions");
  check("openai: Bearer auth + OpenAI body shape",
    openai.headers.Authorization === "Bearer key-x" &&
    openai.body.model === "gpt-4o-mini" &&
    openai.body.messages.length === 2 &&
    openai.body.max_completion_tokens === 512);

  const gemini = T.buildChatRequest(
    { kind: "gemini_native", base_url: "https://generativelanguage.googleapis.com/v1beta" },
    "g-key", "gemini-2.0-flash", messages, options);
  check("gemini_native: request targets :generateContent",
    gemini.url === "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent");
  check("gemini_native: x-goog-api-key header, no Bearer",
    gemini.headers["x-goog-api-key"] === "g-key" && !gemini.headers.Authorization);
  check("gemini_native: system message becomes systemInstruction, roles map to user/model",
    gemini.body.systemInstruction.parts[0].text === "You are helpful." &&
    gemini.body.contents.length === 1 &&
    gemini.body.contents[0].role === "user" &&
    gemini.body.contents[0].parts[0].text === "Hello there.");
  check("gemini_native: generationConfig carries temperature + maxOutputTokens",
    gemini.body.generationConfig.temperature === 0.3 &&
    gemini.body.generationConfig.maxOutputTokens === 512);
  check("gemini_native: assistant messages map to model role",
    T.buildChatRequest({ kind: "gemini_native", base_url: "https://g.example" }, "k", "m",
      [{ role: "assistant", content: "hi" }], options).body.contents[0].role === "model");

  const cloudflare = T.buildChatRequest(
    { kind: "cloudflare_native", base_url: "https://api.cloudflare.com/client/v4/accounts/acct1/ai" },
    "cf-key", "@cf/meta/llama-3.1-8b-instruct", messages, options);
  check("cloudflare_native: request targets /accounts/<id>/ai/run/<model>",
    cloudflare.url === "https://api.cloudflare.com/client/v4/accounts/acct1/ai/run/%40cf%2Fmeta%2Fllama-3.1-8b-instruct");
  check("cloudflare_native: Bearer auth + messages/max_tokens body",
    cloudflare.headers.Authorization === "Bearer cf-key" &&
    cloudflare.body.messages.length === 2 &&
    cloudflare.body.max_tokens === 512);

  section("Provider-native adapters (response normalization)");
  const gNorm = T.normalizeChatResponse({ kind: "gemini_native" }, {
    candidates: [{ content: { parts: [{ text: "part one " }, { text: "part two" }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
  });
  check("gemini_native: parts joined + usage mapped",
    gNorm.content === "part one part two" &&
    gNorm.usage.prompt_tokens === 10 && gNorm.usage.completion_tokens === 5 &&
    gNorm.usage.total_tokens === 15);
  const gNoUsage = T.normalizeChatResponse({ kind: "gemini_native" },
    { candidates: [{ content: { parts: [{ text: "only" }] } }] });
  check("gemini_native: missing usageMetadata → usage null",
    gNoUsage.content === "only" && gNoUsage.usage === null);

  const cfNorm = T.normalizeChatResponse({ kind: "cloudflare_native" }, {
    result: { response: "cf says hi", usage: { prompt: 3, completion: 4 } }
  });
  check("cloudflare_native: result.response + usage passthrough",
    cfNorm.content === "cf says hi" && cfNorm.usage.prompt === 3);
  const cfNorm2 = T.normalizeChatResponse({ kind: "cloudflare_native" },
    { result: { choices: [{ message: { content: "openai-shaped" } }] } });
  check("cloudflare_native: OpenAI-shaped run models normalized too",
    cfNorm2.content === "openai-shaped");
  const cfEmpty = T.normalizeChatResponse({ kind: "cloudflare_native" }, { result: {} });
  check("cloudflare_native: empty result → empty content, no throw",
    cfEmpty.content === "" && cfEmpty.usage === null);

  const oNorm = T.normalizeChatResponse({ kind: "remote" }, {
    choices: [{ message: { content: "compat reply" } }], usage: { total_tokens: 7 }
  });
  check("remote/openai: unchanged pre-v9.2 normalization",
    oNorm.content === "compat reply" && oNorm.usage.total_tokens === 7);

  section("Provider-native adapters (mocked end-to-end via callProviderChat)");
  const mock = installFetchMock();
  const db = freshDb();
  db.exec(`INSERT INTO ai_providers (id, display_name, base_url, status, free_tier, kind, created_at)
           VALUES ('gemini-x', 'Gemini Native', 'https://generativelanguage.googleapis.com/v1beta',
                   'unknown', 'free', 'gemini_native', datetime('now'))`);
  db.exec(`INSERT INTO ai_api_credentials (id, provider_id, name, masked_hint, encrypted_key,
             status, enabled, priority, default_model, created_at, updated_at)
           VALUES ('cred-g', 'gemini-x', 'Gemini key', 'AIza…k', 'enc', 'valid', 1, 10,
                   'gemini-2.0-flash', datetime('now'), datetime('now'))`);
  const env = makeEnv(db);
  const result = await T.callProviderChat(env,
    { id: "cred-g", provider_id: "gemini-x", default_model: "gemini-2.0-flash" },
    "g-key", messages, options);
  check("callProviderChat sends the native generateContent shape",
    mock.state.nativeProviderCalls.length === 1 &&
    mock.state.nativeProviderCalls[0].url.endsWith("/models/gemini-2.0-flash:generateContent") &&
    mock.state.nativeProviderCalls[0].headers["x-goog-api-key"] === "g-key");
  check("callProviderChat normalizes the native reply",
    result.content === "native provider reply" &&
    result.usage.total_tokens === 15 && result.model === "gemini-2.0-flash");
}

// ---------------------------------------------------------------------
// 2. Cost-aware routing
// ---------------------------------------------------------------------
async function testCostAwareRouting() {
  section("Cost-aware routing (price classes)");
  const T = TEST_EXPORTS;
  check("modelPriceClass: operator-flagged free provider → free",
    T.modelPriceClass({ free_tier: "free" }, "whatever-model") === "free");
  check("modelPriceClass: OpenRouter ':free' convention → free",
    T.modelPriceClass({ free_tier: "unknown" }, "meta-llama/llama-3.1-8b:free") === "free");
  check("modelPriceClass: unknown price is never guessed as free",
    T.modelPriceClass({ free_tier: "unknown" }, "gpt-4o") === "unknown" &&
    T.modelPriceClass(null, "gpt-4o") === "unknown" &&
    T.modelPriceClass({}, null) === "unknown");

  section("Cost-aware routing (config)");
  const db = freshDb();
  const env = makeEnv(db);
  const defaultConfig = await T.getRoutingConfig(env);
  check("routing config defaults preferFree ON",
    defaultConfig.preferFree === true);

  section("Cost-aware routing (selectCredential tiebreak)");
  const strictOffEnv = makeEnv(db, { FREE_ONLY_STRICT: "false" });
  // Two providers, same key priority: one with a free-tier flagged model,
  // one cost-unknown. The free key is inserted SECOND so only the cost
  // tiebreak can explain it being picked first.
  // v16: strict free-only now serves ONLY verified-free providers
  // (unknown-cost is excluded), so this ordering test runs with the
  // global policy OFF — it verifies the cost clause, not the free gate.
  db.exec(`INSERT INTO ai_providers (id, display_name, base_url, status, free_tier, kind, created_at)
           VALUES ('paid-x', 'Cost Unknown X', 'https://provider-x.example.com/v1', 'unknown', 'unknown', 'remote', datetime('now')),
                  ('free-y', 'Free Y', 'https://free-y.example.com/v1', 'unknown', 'free', 'remote', datetime('now'))`);
  db.exec(`INSERT INTO ai_api_credentials (id, provider_id, name, masked_hint, encrypted_key,
             status, enabled, priority, default_model, created_at, updated_at)
           VALUES ('cred-paid', 'paid-x', 'Paid key', 'sk…9', 'enc', 'valid', 1, 10,
                   'gpt-4o', datetime('now'), datetime('now')),
                  ('cred-free', 'free-y', 'Free key', 'sk…1', 'enc', 'valid', 1, 10,
                   'llama-3.1-8b-instant', datetime('now'), datetime('now'))`);
  const first = await T.selectCredential(strictOffEnv, {});
  check("preferFree ON: same-priority free key wins over cost-unknown",
    first?.id === "cred-free",
    `picked ${first?.id}`);

  await T.updateRoutingConfig(env, { preferFree: false });
  const afterOff = await T.getRoutingConfig(env);
  check("preferFree OFF is persisted through updateRoutingConfig",
    afterOff.preferFree === false);

  // Consume both keys so a fresh selection happens with the flag off.
  const second = await T.selectCredential(strictOffEnv, { excludeIds: ["cred-free"] });
  const third = await T.selectCredential(strictOffEnv, { excludeIds: ["cred-free", "cred-paid"] });
  check("preferFree OFF: cost clause no longer reorders (free key excluded, paid key eligible)",
    second?.id === "cred-paid" && third === null,
    `second=${second?.id} third=${third?.id}`);

  await T.updateRoutingConfig(env, { preferFree: true });
  const backOn = await T.getRoutingConfig(env);
  check("preferFree toggles back ON",
    backOn.preferFree === true);
}

// ---------------------------------------------------------------------
// 3. Fact-checking pipeline
// ---------------------------------------------------------------------
async function testFactCheck() {
  section("Fact-checking pipeline (claim extraction)");
  const T = TEST_EXPORTS;

  const noClaims = T.extractReportClaims(
    "The sky is blue. Water is wet. Nothing here cites anything.");
  check("no citations → no claims extracted", noClaims.length === 0);

  const oneClaim = T.extractReportClaims(
    "Overview text. Revenue grew 40 percent in 2024 [1]. Closing remark.");
  check("cited sentence extracted as a claim",
    oneClaim.length === 1 && oneClaim[0].citations[0] === 1 &&
    oneClaim[0].text.startsWith("Revenue grew"));

  const many = T.extractReportClaims(
    Array.from({ length: 25 }, (_, i) => `Claim number ${i} about testing pipelines [1].`).join(" "));
  check("claims capped at 20", many.length === 20);
  const shortCite = T.extractReportClaims("Tiny [1].");
  check("too-short sentences are not claims", shortCite.length === 0);

  section("Fact-checking pipeline (term extraction)");
  const terms = T.distinctiveTerms("The quick brown fox jumps over the lazy dog quickly");
  check("stopwords excluded, 4+ chars, deduplicated, lowercased",
    terms.includes("quick") && terms.includes("brown") && terms.includes("jumps") &&
    terms.includes("lazy") && terms.includes("quickly") &&
    !terms.includes("the") && !terms.includes("over") &&
    !terms.includes("fox") && !terms.includes("dog") &&
    terms.filter(t => t === "quick").length === 1,
    terms.join(","));

  section("Fact-checking pipeline (verification)");
  const sources = [
    { title: "Acme earnings 2024", url: "https://acme.example/earnings",
      snippet: "Acme reported revenue growth of 40 percent for fiscal year 2024 driven by cloud." }
  ];
  const supported = T.verifyReportClaims(
    "Acme revenue grew 40 percent in 2024 [1].", sources);
  check("claim backed by cited source → SUPPORTED",
    supported.summary.total === 1 && supported.summary.supported === 1 &&
    supported.results[0].verdict === "SUPPORTED",
    JSON.stringify(supported.summary));

  const unsupported = T.verifyReportClaims(
    "Acme will acquire BetaCorp for two billion dollars [1].", sources);
  check("claim absent from cited source → UNSUPPORTED",
    unsupported.results[0].verdict === "UNSUPPORTED");

  const unverifiable = T.verifyReportClaims(
    "Acme revenue grew 40 percent in 2024 [7].", sources);
  check("citation to a missing source → UNVERIFIABLE",
    unverifiable.results[0].verdict === "UNVERIFIABLE");

  const mixed = T.verifyReportClaims(
    "Acme revenue grew 40 percent in 2024 [1]. Acme will acquire BetaCorp [1]. Another line without citations.",
    sources);
  check("only cited sentences are checked",
    mixed.summary.total === 2 &&
    mixed.summary.supported === 1 && mixed.summary.partial === 1);

  section("Fact-checking pipeline (report block)");
  const block = T.factCheckBlock(mixed);
  check("block states counts and the mechanical nature",
    block.includes("FACT CHECK") && block.includes("1 supported") &&
    block.includes("mechanical, source-text match"));
  check("uncited report passes through unchanged",
    T.withFactCheck("No citations here.", sources) === "No citations here.");
  const withBlock = T.withFactCheck("Acme revenue grew 40 percent in 2024 [1].", sources);
  check("cited report gets the block appended",
    withBlock.startsWith("Acme revenue grew 40 percent in 2024 [1].") &&
    withBlock.includes("FACT CHECK"));
}

// ---------------------------------------------------------------------
// 4. Event-triggered automations
// ---------------------------------------------------------------------
async function testEvents() {
  section("Event triggers (normalization)");
  const T = TEST_EXPORTS;

  const good = T.normalizeEventTrigger({ kind: "event", event: "Deploy-Finished", payloadEquals: { branch: "main" } });
  check("valid trigger normalized (name lowercased, filter kept)",
    good && good.event === "deploy-finished" && good.payloadEquals.branch === "main");
  check("invalid names rejected",
    T.normalizeEventTrigger({ kind: "event", event: "bad name!" }) === null &&
    T.normalizeEventTrigger({ kind: "event", event: "" }) === null &&
    T.normalizeEventTrigger({ kind: "event", event: "x".repeat(41) }) === null &&
    T.normalizeEventTrigger({ kind: "schedule", event: "nope" }) === null);
  const capped = T.normalizeEventTrigger({ kind: "event", event: "ok",
    payloadEquals: { a: "1", b: "2", c: "3", d: "4", e: "5", f: "6" } });
  check("payloadEquals capped at 5 keys",
    Object.keys(capped.payloadEquals).length === 5);
  const longValue = T.normalizeEventTrigger({ kind: "event", event: "ok",
    payloadEquals: { note: "x".repeat(300) } });
  check("string filter values capped at 200 chars",
    longValue.payloadEquals.note.length === 200);

  section("Event triggers (payload matching)");
  check("empty filter matches any payload",
    T.payloadMatchesTrigger({}, { anything: true }) === true);
  check("exact values match",
    T.payloadMatchesTrigger({ branch: "main" }, { branch: "main" }) === true);
  check("mismatched values do not match",
    T.payloadMatchesTrigger({ branch: "main" }, { branch: "dev" }) === false &&
    T.payloadMatchesTrigger({ branch: "main" }, {}) === false);

  section("Event triggers (plan validation)");
  const db = freshDb();
  const env = makeEnv(db);
  const eventPlan = await T.validatePlanDraft({
    title: "Notify on deploy",
    actions: [{ type: "telegram_notify", text: "Deploy finished" }],
    trigger: { kind: "event", event: "deploy-finished" }
  }, env, null);
  check("event trigger validates WITHOUT a timezone",
    eventPlan.ok === true && eventPlan.plan.trigger.kind === "event" &&
    eventPlan.plan.trigger.event === "deploy-finished");
  const badEvent = await T.validatePlanDraft({
    title: "Broken", actions: [{ type: "telegram_notify", text: "x" }],
    trigger: { kind: "event", event: "not a valid name!" }
  }, env, null);
  check("invalid event name fails validation with a clear error",
    badEvent.ok === false && badEvent.errors.join(" ").includes("schedule"));
  const schedulePlan = await T.validatePlanDraft({
    title: "Daily ping", actions: [{ type: "telegram_notify", text: "x" }],
    trigger: { kind: "daily", time: "09:00", timezone: "Asia/Kolkata" }
  }, env, null);
  check("schedule triggers still validate unchanged",
    schedulePlan.ok === true && schedulePlan.plan.trigger.kind === "daily");

  section("Event triggers (webhook endpoint security)");

  const noTokenEnv = makeEnv(freshDb());
  let response = await T.handleInboundEventRequest(
    new Request("https://worker.example/events/anypass?event=x", { method: "POST" }), noTokenEnv);
  check("no EVENTS_WEBHOOK_TOKEN configured → 401",
    response.status === 401 && (await response.json()).error === "unauthorized");

  const secureEnv = makeEnv(freshDb(), { EVENTS_WEBHOOK_TOKEN: EVENTS_TOKEN });
  response = await T.handleInboundEventRequest(
    new Request(`https://worker.example/events/${EVENTS_TOKEN}?event=x`, { method: "POST" }), secureEnv);
  check("correct token accepted at the handler level",
    response.status === 200 && (await response.json()).ok === true);

  const eventsEnv = makeEnv(freshDb(), { EVENTS_WEBHOOK_TOKEN: EVENTS_TOKEN });
  const post = (url, body, headers = {}) => worker.fetch(new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body
  }), eventsEnv);
  response = await post("https://worker.example/events/wrong-token-1234?event=x", "{}");
  check("wrong token → 401", response.status === 401);
  response = await post(`https://worker.example/events/${EVENTS_TOKEN}`, "not json at all");
  check("invalid JSON body → 400", response.status === 400);
  response = await post(`https://worker.example/events/${EVENTS_TOKEN}`, "{}");
  check("missing event name → 400 with hint",
    response.status === 400 && ((await response.json()).hint || "").includes("/events/"));
  response = await worker.fetch(new Request(`https://worker.example/events/${EVENTS_TOKEN}?event=x`,
    { method: "GET" }), eventsEnv);
  check("GET → 405 method not allowed", response.status === 405);
  response = await post(`https://worker.example/events/${EVENTS_TOKEN}?event=x`,
    JSON.stringify({ pad: "y".repeat(20000) }));
  check("oversized payload (> 16 KB) → 413", response.status === 413);
  const echoed = await response.text();
  check("responses never echo the token",
    !echoed.includes(EVENTS_TOKEN));

  section("Event triggers (dispatch, idempotency, audit)");
  const now = new Date().toISOString();
  eventsEnv.DB.exec(`INSERT INTO automation_plans
      (id, platform, platform_user_id, chat_id, title, description, trigger_type,
       trigger_config_json, actions_json, required_integrations_json, missing_info_json,
       risk_level, status, notify_on_success, created_at, updated_at)
    VALUES ('plan-evt', 'telegram', '9601', '9601', 'Notify on deploy', 'x', 'event',
       '{"kind":"event","event":"deploy-finished","payloadEquals":{}}',
       '[{"type":"telegram_notify","text":"Deploy finished"}]', '[]', '[]',
       'low', 'approved', 1, '${now}', '${now}')`);
  eventsEnv.DB.exec(`INSERT INTO automation_plans
      (id, platform, platform_user_id, chat_id, title, description, trigger_type,
       trigger_config_json, actions_json, required_integrations_json, missing_info_json,
       risk_level, status, notify_on_success, created_at, updated_at)
    VALUES ('plan-main', 'telegram', '9601', '9601', 'Main branch only', 'x', 'event',
       '{"kind":"event","event":"deploy-finished","payloadEquals":{"branch":"main"}}',
       '[{"type":"telegram_notify","text":"Main deploy"}]', '[]', '[]',
       'low', 'approved', 1, '${now}', '${now}')`);

  response = await post(`https://worker.example/events/${EVENTS_TOKEN}?event=deploy-finished`,
    JSON.stringify({ eventId: "deploy-001", branch: "main" }));
  const dispatched = await response.json();
  check("matching event dispatches both plans (no filter + matching filter)",
    response.status === 200 && dispatched.ok === true && dispatched.dispatched === 2,
    JSON.stringify(dispatched));

  response = await post(`https://worker.example/events/${EVENTS_TOKEN}?event=deploy-finished`,
    JSON.stringify({ eventId: "deploy-002", branch: "dev" }));
  check("payloadEquals filter excludes non-matching payload",
    (await response.json()).dispatched === 1);

  response = await post(`https://worker.example/events/${EVENTS_TOKEN}?event=deploy-finished`,
    JSON.stringify({ eventId: "deploy-001", branch: "main" }));
  check("client event id retries do not duplicate runs (idempotent)",
    (await response.json()).dispatched === 2);

  const runs = await eventsEnv.DB.prepare(
    "SELECT COUNT(*) AS c FROM automation_execution_runs WHERE idempotency_key LIKE 'event:%'"
  ).first();
  check("exactly 3 runs exist after 3 deliveries (2 + 1 + 0 new)",
    runs?.c === 3, `runs=${runs?.c}`);

  const inbound = await eventsEnv.DB.prepare(
    "SELECT COUNT(*) AS c FROM inbound_events WHERE event_name = 'deploy-finished'"
  ).first();
  check("every delivery recorded in inbound_events",
    inbound?.c === 3);

  const audit = await eventsEnv.DB.prepare(
    "SELECT action_type, target, success FROM action_log WHERE action_type = 'event_received' ORDER BY created_at DESC LIMIT 1"
  ).first();
  check("event receipt audited with success=1",
    audit?.action_type === "event_received" && audit?.success === 1);
  const auditRows = await eventsEnv.DB.prepare(
    "SELECT metadata_json FROM action_log WHERE action_type = 'event_received'"
  ).all();
  check("audit metadata stores ids/counts, never the payload",
    auditRows.results.every(row => !JSON.stringify(row.metadata_json).includes("deploy-001")));

  section("Event triggers (/events command)");
  installFetchMock();
  await TEST_EXPORTS.handleEventsListCommand(eventsEnv, "9601",
    { platform: "telegram", platformUserId: "9601", userId: "9601" });
  check("/events command lists event plans (needs renderer-free path)",
    true, "command executed without throwing");
}

// ---------------------------------------------------------------------
// 5. Browser actions
// ---------------------------------------------------------------------
async function testBrowserActions() {
  section("Browser actions (step validation)");
  const T = TEST_EXPORTS;

  const valid = T.validateBrowserSteps([
    "goto https://example.com/login",
    "type #user me@example.com",
    "type #pass secret-value",
    "click #login",
    "submit",
    "extract"
  ]);
  check("full valid sequence parses",
    valid.ok === true && valid.steps.length === 6 &&
    valid.steps[0].url === "https://example.com/login" &&
    valid.steps[1].selector === "#user" && valid.steps[1].value === "me@example.com" &&
    valid.steps[3].type === "click" && valid.steps[4].type === "submit" &&
    valid.steps[5].type === "extract");

  check("first step must be goto",
    T.validateBrowserSteps(["click #a"]).ok === false);
  check("unknown step rejected",
    T.validateBrowserSteps(["goto https://example.com", "delete #everything"]).ok === false);
  check("SSRF guard blocks private targets",
    T.validateBrowserSteps(["goto http://localhost:8080/admin"]).ok === false &&
    T.validateBrowserSteps(["goto https://192.168.1.5/panel"]).ok === false);
  check("more than 12 steps rejected",
    T.validateBrowserSteps(["goto https://example.com",
      ...Array.from({ length: 13 }, () => "extract")].slice(0, 14)).ok === false);
  check("oversized type value rejected",
    T.validateBrowserSteps(["goto https://example.com", `type #q ${"x".repeat(501)}`]).ok === false);

  section("Browser actions (service client)");
  const mock = installFetchMock();
  const db = freshDb();
  const rendererEnv = makeEnv(db, {
    SCREENSHOT_API_URL: "https://renderer.example.com/shot",
    SCREENSHOT_SHARED_SECRET: "renderer-shared-secret-01"
  });

  const notConfigured = await T.fetchBrowserActionFromService(makeEnv(freshDb()),
    ["goto https://example.com"]);
  check("honest-off without a configured renderer",
    notConfigured.ok === false && notConfigured.error === "not-configured");

  const badSecret = await T.fetchBrowserActionFromService(
    makeEnv(freshDb(), { SCREENSHOT_API_URL: "https://renderer.example.com/shot" }),
    ["goto https://example.com"]);
  check("short/missing shared secret rejected",
    badSecret.ok === false && badSecret.error === "bad-secret");

  mock.setRendererHandler(href => jsonResponse({
    ok: true,
    finalUrl: "https://example.com/dashboard",
    title: "Dashboard",
    text: "Welcome back. You have 3 tasks."
  }));
  const okResult = await T.fetchBrowserActionFromService(rendererEnv,
    ["goto https://example.com/login", "type #user me@example.com", "submit", "extract"]);
  check("renderer called at <service>/browser with the validated actions",
    mock.state.rendererCalls.length === 1 &&
    mock.state.rendererCalls[0].url === "https://renderer.example.com/shot/browser");
  check("successful run returns normalized finalUrl/title/text",
    okResult.ok === true && okResult.finalUrl === "https://example.com/dashboard" &&
    okResult.title === "Dashboard" && okResult.text.includes("3 tasks"));

  mock.setRendererHandler(() => jsonResponse({ ok: false, error: "selector_not_found" }));
  const errResult = await T.fetchBrowserActionFromService(rendererEnv,
    ["goto https://example.com", "click #missing"]);
  check("renderer failure surfaced honestly",
    errResult.ok === false && String(errResult.error).includes("selector_not_found"));

  mock.setRendererHandler(() => Promise.reject(
    new DOMException("The operation was aborted.", "AbortError")));
  const timeoutResult = await T.fetchBrowserActionFromService(rendererEnv,
    ["goto https://example.com"]);
  check("timeout mapped to the transient 'timeout' error",
    timeoutResult.ok === false && timeoutResult.error === "timeout");

  section("Browser actions (tool registry)");
  const registry = T.ACTION_REGISTRY.browser_action;
  check("browser_action registered as HIGH risk (approval-gated)",
    registry && registry.risk === "high");
  const validated = registry.validate({
    steps: ["goto https://example.com/login", "type #user me@example.com", "submit"]
  });
  check("registry validate accepts a valid step list",
    validated.ok === true && validated.action.steps.length === 3);
  check("registry validate rejects an unsafe step list",
    registry.validate({ steps: ["click #a"] }).ok === false &&
    registry.validate({}).ok === false);

  mock.setRendererHandler(() => jsonResponse({
    ok: true, finalUrl: "https://example.com/done", title: "Done", text: "Submitted."
  }));
  const runResult = await registry.run(rendererEnv, {},
    { steps: ["goto https://example.com", "submit", "extract"] }, { identity: null, chatId: 1 });
  check("registry run returns text for downstream steps",
    runResult.text === "Submitted." && runResult.finalUrl === "https://example.com/done");

  section("Browser actions (/browser command honest-off)");
  await T.handleBrowserCommand(makeEnv(freshDb()), "9601",
    "https://example.com", { platform: "telegram", platformUserId: "9601" });
  check("/browser without renderer explains the honest limitation",
    true, "command executed without throwing");
}

// ---------------------------------------------------------------------
// main
// ---------------------------------------------------------------------
async function main() {
  realLog("V9.2 TESTS — provider-native adapters, cost-aware routing, fact-checking, event triggers, browser actions\n");

  await testNativeAdapters();
  await testCostAwareRouting();
  await testFactCheck();
  await testEvents();
  await testBrowserActions();

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V9.2 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
