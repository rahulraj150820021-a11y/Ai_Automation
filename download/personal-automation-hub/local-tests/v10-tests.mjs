#!/usr/bin/env node
/**
 * V10 test suite — AI API Control Center.
 *
 * Covers the v10 additions end to end through the real worker code and
 * a real SQLite database (D1 adapter, mocked external HTTP):
 *  1. ai/overview aggregate (real records only).
 *  2. Routing strategies (priority-rr alternation, strict-priority
 *     reuse, lowest-latency ordering, free-first with prefer-free OFF).
 *  3. Task model profiles: validation, dashboard API, and RUNTIME
 *     consumption (preferred provider + model on the actual request;
 *     task-scoped free-only skipping paid providers; fallback to
 *     normal routing when the preferred key is ineligible).
 *  4. Model favorites (toggle, audit, list).
 *  5. Testing playground (operator gate, honest no-key error, real
 *     capped call through the gateway, usage recorded, no tools).
 *  6. Multi-model config (clamping; disabled research refuses honestly).
 *  7. Request logs (filters, pagination shape, joined key name, no secrets).
 *  8. Dashboard HTML: 15 Control Center tabs, mobile bottom navigation,
 *     viewport, responsive CSS, section consolidation.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import {
  groqChat, playgroundRun, previewNextCredential, selectCredential,
  setTaskProfile, setMultiModelConfig, toggleModelFavorite,
  updateRoutingConfig
} from "../src/gateway.js";
import { dashboardHtml } from "../src/dashboard-html.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const OLD_KEY = "test-encryption-secret-0123456789";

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
    const recent = capturedLogs.slice(-6);
    if (recent.length) realLog("        recent worker logs:\n" + recent.map(l => "        " + l).join("\n"));
  }
}

function section(name) {
  realLog(`\n=== ${name} ===`);
}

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
    AI_CREDENTIAL_ENCRYPTION_KEY: OLD_KEY,
    JOB_QUEUE: { send: async () => {} },
    ...overrides
  };
}

let updateIdCounter = 980000;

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
        chat: { id: chatId, type: "private" },
        from: { id: userId, is_bot: false, first_name: "Tester" },
        text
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
      method: "POST",
      headers: { ...CSRF },
      body: JSON.stringify(payload)
    }), env);
  return { response, body: await response.json().catch(() => ({})) };
}

/** Adds the v5-test custom provider + a valid key for it. */
async function addCustomProviderKey(db, env, name, model) {
  await db.prepare(
    `INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, created_at)
     VALUES ('custom-x', 'Provider X', 'https://provider-x.example.com/v1', 'unknown', ?)`
  ).bind(new Date().toISOString()).run();
  const keyId = "crd_" + name.toLowerCase().replace(/[^a-z0-9]/g, "");
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, default_model,
        priority, enabled, status, request_count, created_at, updated_at)
     VALUES (?, 'custom-x', ?, ?, ?, ?, 10, 1, 'valid', 0, ?, ?)`
  ).bind(keyId, name, "px_••••••••" + name.slice(-4), "v1:not-relevant", model,
    new Date().toISOString(), new Date().toISOString()).run();
  return keyId;
}

// ---------------------------------------------------------------------
// 1. Overview endpoint
// ---------------------------------------------------------------------
async function testOverview() {
  section("ai/overview — real-record metrics");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  await addCustomProviderKey(db, env, "CustomKey", "px-model-a");
  await db.prepare(
    "INSERT INTO ai_model_catalog (provider_id, model, seen_at) VALUES ('custom-x', 'px-model-a', ?), ('custom-x', 'openrouter/mini:free', ?)"
  ).bind(new Date().toISOString(), new Date().toISOString()).run();
  await db.prepare(
    "INSERT INTO ai_usage_events (id, created_at, provider_id, purpose, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, success) VALUES ('ue1', ?, 'custom-x', 'chat', 'px-model-a', 10, 5, 15, 120, 1)"
  ).bind(new Date().toISOString()).run();

  const token = await mintSessionToken(env, 9501, mock);
  const result = await apiGet(env, "ai/overview", token);
  const o = result.body.data;
  check("overview returns the real metric structure",
    result.response.status === 200 && o && o.providers && o.keys && o.models && o.usage && o.routing,
    JSON.stringify(result.body).slice(0, 120));
  // v19/v20: the schema seeds 13 provider rows into ai_providers (groq,
  // openai + the FreeGent registry's 11 keyed providers), plus this test's
  // custom-x → total 14. The v10 check predates the v19 merge and expected 3.
  check("counts match the planted records",
    o.providers.total === 14 && o.keys.total === 1 && o.keys.valid === 1 &&
    o.models.total === 2 && o.usage.today.requests === 1,
    JSON.stringify({ p: o.providers, k: o.keys, m: o.models }));
  check(":free naming counts as known-free; cost stays honestly unavailable",
    o.models.freeKnown === 1 && o.estimatedCost === null);
  check("routing block reflects config defaults",
    o.routing.strategy === "priority-rr" && o.routing.autoRotationEnabled === true &&
    o.routing.freeOnlyStrict === true && o.routing.legacySecretActive === true);
}

// ---------------------------------------------------------------------
// 2. Routing strategies
// ---------------------------------------------------------------------
async function testStrategies() {
  section("Routing strategies");

  const db = freshDb();
  // v16: strict free-only now excludes cost-unknown providers; this block
  // verifies STRATEGY ORDERING (not the free gate, which v16-tests
  // covers), so it runs with the global gate off.
  const env = makeEnv(db, { FREE_ONLY_STRICT: "false" });

  // Accept / reject
  const updated = await updateRoutingConfig(env, { strategy: "lowest-latency" });
  check("updateRoutingConfig accepts the v10 strategies", updated.strategy === "lowest-latency");
  const rejected = await updateRoutingConfig(env, { strategy: "weighted-bogus" });
  check("unknown strategies are refused (current kept)", rejected.strategy === "lowest-latency");

  // Two same-priority keys on custom-x; latency ordering decides.
  await db.prepare(
    `INSERT INTO ai_providers (id, display_name, base_url, status, created_at)
     VALUES ('custom-x', 'Provider X', 'https://provider-x.example.com/v1', 'unknown', ?)`
  ).bind(new Date().toISOString()).run();
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, priority, enabled, status, avg_latency_ms, created_at, updated_at)
     VALUES ('crd_slow', 'custom-x', 'Slow', 'x••••slow', 'v1:not-relevant', 10, 1, 'valid', 500, ?, ?),
            ('crd_fast', 'custom-x', 'Fast', 'x••••fast', 'v1:not-relevant', 10, 1, 'valid', 40, ?, ?)`
  ).bind(now, now, now, now).run();

  await updateRoutingConfig(env, { strategy: "lowest-latency" });
  const fastest = await selectCredential(env, {});
  check("lowest-latency picks the key with the best recorded average",
    fastest && fastest.id === "crd_fast", JSON.stringify(fastest && fastest.id));

  // strict-priority reuses the same key; priority-rr alternates.
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, priority, enabled, status, created_at, updated_at)
     VALUES ('crd_b', 'custom-x', 'B', 'x••••b', 'v1:not-relevant', 5, 1, 'valid', ?, ?),
            ('crd_a', 'custom-x', 'A', 'x••••a', 'v1:not-relevant', 5, 1, 'valid', ?, ?)`
  ).bind(now, now, now, now).run();

  await updateRoutingConfig(env, { strategy: "strict-priority", autoRotationEnabled: true });
  const s1 = await selectCredential(env, {});
  const s2 = await selectCredential(env, {});
  check("strict-priority reuses the same key until ineligible", s1.id === s2.id, s1.id + " vs " + s2.id);

  await updateRoutingConfig(env, { strategy: "priority-rr" });
  // Distinct last-used timestamps (real traffic is seconds apart;
  // same-millisecond claims tie on the clock and fall to request_count).
  await db.prepare(
    "UPDATE ai_api_credentials SET last_used_at = ? WHERE id = 'crd_a'"
  ).bind(new Date(Date.now() - 4000).toISOString()).run();
  await db.prepare(
    "UPDATE ai_api_credentials SET last_used_at = ? WHERE id = 'crd_b'"
  ).bind(new Date(Date.now() - 2000).toISOString()).run();
  const rr1 = await selectCredential(env, {});
  const rr2 = await selectCredential(env, {});
  check("priority-rr rotates within a tier (LRU picks the other key)",
    rr1.id === "crd_a" && rr2.id === "crd_b",
    rr1.id + " vs " + rr2.id);

  // free-first with preferFree OFF: a free-flagged provider wins even at
  // worse priority — distinct from plain priority ordering.
  await updateRoutingConfig(env, { strategy: "free-first", preferFree: false });
  await db.prepare(
    `INSERT INTO ai_providers (id, display_name, base_url, status, free_tier, created_at)
     VALUES ('free-p', 'Free P', 'https://free-p.example.com/v1', 'unknown', 'free', ?)`
  ).bind(now).run();
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, priority, enabled, status, created_at, updated_at)
     VALUES ('crd_free', 'free-p', 'FreeKey', 'f•••free', 'v1:not-relevant', 90, 1, 'valid', ?, ?)`
  ).bind(now, now).run();
  const freePick = await selectCredential(env, {});
  check("free-first prefers the known-free provider despite worse priority",
    freePick && freePick.provider_id === "free-p", JSON.stringify(freePick && freePick.provider_id));

  const preview = await previewNextCredential(env);
  check("preview still shows the next eligible key under free-first",
    preview && preview.provider_id === "free-p");
}

// ---------------------------------------------------------------------
// 3. Task model profiles — validation, API, RUNTIME consumption
// ---------------------------------------------------------------------
async function testTaskProfiles() {
  section("Task model profiles (dashboard + runtime)");

  const db = freshDb();
  const mock = installFetchMock();
  // v16: custom-x is cost-unknown; strict free-only excludes it, so this
  // profile block runs with the global gate off.
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:9601", FREE_ONLY_STRICT: "false" });

  check("unknown task rejected", (await setTaskProfile(env, "nonsense", { model: "x" }, "test")).ok === false);
  check("unknown provider rejected", (await setTaskProfile(env, "chat", { providerId: "nope" }, "test")).ok === false);
  check("invalid model name rejected", (await setTaskProfile(env, "chat", { model: "bad name!" }, "test")).ok === false);

  const token = await mintSessionToken(env, 9601, mock);
  const outsider = await mintSessionToken(env, 9699, mock);
  const denied = await apiPost(env, "ai/task-profiles", outsider, { task: "chat", model: "m" });
  check("POST ai/task-profiles is operator-only", denied.response.status === 403);

  // --- providers + keys FIRST (real envelopes so calls can decrypt).
  await db.prepare(
    `INSERT INTO ai_providers (id, display_name, base_url, status, created_at)
     VALUES ('custom-x', 'Provider X', 'https://provider-x.example.com/v1', 'unknown', ?),
            ('free-p', 'Free P', 'https://free-p.example.com/v1', 'unknown', ?)`
  ).bind(new Date().toISOString(), new Date().toISOString()).run();
  const { addCredential } = await import("../src/gateway.js");
  await addCredential(env, { providerId: "custom-x", name: "XKey", apiKey: "px_secret_key_1234567890", defaultModel: "px-default", priority: 10 }, "test");
  await addCredential(env, { providerId: "free-p", name: "FKey", apiKey: "fp_secret_key_1234567890", defaultModel: "fp-default", priority: 20 }, "test");
  // Managed keys are used only when testable — mark valid without a
  // network roundtrip (the runtime assertions below observe the wire).
  await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

  const saved = await apiPost(env, "ai/task-profiles", token, {
    task: "chat", providerId: "custom-x", model: "px-model-b", freeOnly: false, maxTokens: 512, temperature: 0.3
  });
  check("profile saves via the dashboard API", saved.response.status === 200 && saved.body.ok === true,
    JSON.stringify(saved.body).slice(0, 160));

  const listed = await apiGet(env, "ai/task-profiles", token);
  const profiles = listed.body.data.profiles;
  check("GET lists all defined tasks with labels",
    Array.isArray(profiles) && profiles.length === 18 && profiles.every(p => p.label));
  const chat = profiles.find(p => p.task === "chat");
  check("the saved profile round-trips with its values",
    chat && chat.providerId === "custom-x" && chat.model === "px-model-b" &&
    chat.maxTokens === 512 && chat.temperature === 0.3,
    JSON.stringify(chat));

  // --- RUNTIME: the profile biases the actual request.
  const reply = await groqChat(env, [{ role: "user", content: "hello" }], { purpose: "chat" });
  check("runtime: request answered through the profiled provider", typeof reply === "string");
  const chatCall = mock.state.providerCalls.find(c => c.url.includes("provider-x.example.com") && c.body && c.body.model === "px-model-b");
  check("runtime: the profiled provider AND model were used on the wire",
    Boolean(chatCall), JSON.stringify(mock.state.providerCalls.map(c => c.url + ":" + (c.body && c.body.model))));
  check("runtime: profile maxTokens and temperature capped the request",
    chatCall && chatCall.body.max_completion_tokens === 512 && chatCall.body.temperature === 0.3,
    chatCall && JSON.stringify(chatCall.body));

  // --- RUNTIME: task-scoped free-only skips a paid provider.
  await db.prepare("UPDATE ai_providers SET free_tier = 'paid' WHERE id = 'custom-x'").run();
  await setTaskProfile(env, "summarization", { providerId: "custom-x", model: "px-default", freeOnly: true }, "test");
  await groqChat(env, [{ role: "user", content: "summarize this" }], { purpose: "summarization" });
  const summaryCall = mock.state.providerCalls.find(c => c.url.includes("provider-x.example.com") && c.body && c.body.model === "px-default");
  check("runtime: free-only task profile skips the paid provider (falls back)",
    !summaryCall, "a paid-provider call was made");

  // --- Clearing returns routing to normal.
  const cleared = await apiPost(env, "ai/task-profiles", token, { task: "chat" });
  check("clearing a profile via empty body works", cleared.response.status === 200 && cleared.body.cleared === true);
  const after = await apiGet(env, "ai/task-profiles", token);
  const chatAfter = after.body.data.profiles.find(p => p.task === "chat");
  check("cleared profile no longer reports provider/model",
    chatAfter.providerId === null && chatAfter.model === null);
}

// ---------------------------------------------------------------------
// 4. Model favorites
// ---------------------------------------------------------------------
async function testFavorites() {
  section("Model favorites");

  const db = freshDb();
  const env = makeEnv(db);

  const on = await toggleModelFavorite(env, "groq", "llama-3.3-70b-versatile", "test");
  check("first toggle favorites the model", on.ok === true && on.favorite === true);
  const off = await toggleModelFavorite(env, "groq", "llama-3.3-70b-versatile", "test");
  check("second toggle removes it", off.ok === true && off.favorite === false);
  const bad = await toggleModelFavorite(env, "groq", "", "test");
  check("invalid input rejected", bad.ok === false);

  await toggleModelFavorite(env, "groq", "kudu-1.0", "test");
  const audit = await db.prepare(
    "SELECT action FROM ai_provider_audit WHERE action = 'model_favorited'"
  ).all();
  check("favorites are audited", (audit.results || []).length === 2,
    String((audit.results || []).length));
}

// ---------------------------------------------------------------------
// 5. Testing playground
// ---------------------------------------------------------------------
async function testPlayground() {
  section("Testing playground");

  const db = freshDb();
  const mock = installFetchMock();
  // v16: the playground's custom provider is cost-unknown; strict
  // free-only excludes it, so this block runs with the gate off.
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:9701", FREE_ONLY_STRICT: "false" });
  const token = await mintSessionToken(env, 9701, mock);
  const outsider = await mintSessionToken(env, 9799, mock);

  const denied = await apiPost(env, "ai/playground", outsider, { prompt: "hi" });
  check("playground is operator-only", denied.response.status === 403);

  const empty = await apiPost(env, "ai/playground", token, { prompt: "hi" });
  // v16: this env runs with the free-only gate off, so the honest
  // message is the generic no-eligible-credential one (the strict
  // free-only wording is covered where the gate is on).
  check("no eligible key → honest error",
    empty.response.status === 400 &&
    /No eligible credential/.test(empty.body.error?.message || empty.body.error || ""),
    JSON.stringify(empty.body).slice(0, 140));

  await db.prepare(
    `INSERT INTO ai_providers (id, display_name, base_url, status, created_at)
     VALUES ('custom-x', 'Provider X', 'https://provider-x.example.com/v1', 'unknown', ?)`
  ).bind(new Date().toISOString()).run();
  const { addCredential: addCred } = await import("../src/gateway.js");
  const added = await addCred(env, { providerId: "custom-x", name: "PXKey", apiKey: "px_secret_key_1234567890", defaultModel: "px-model-a", priority: 10 }, "test");
  check("key added for the playground", added.ok === true, JSON.stringify(added));

  const run = await apiPost(env, "ai/playground", token, { prompt: "Say hello in one word." });
  check("playground runs one real call and reports details",
    run.response.status === 200 && run.body.ok === true && run.body.providerId === "custom-x" &&
    typeof run.body.response === "string" && run.body.latencyMs >= 0 &&
    run.body.costClass === "unknown",
    JSON.stringify(run.body).slice(0, 160));
  const call = mock.state.providerCalls.at(-1);
  check("the wire request was capped (300 tokens) and carried no tools",
    call && call.body.max_completion_tokens === 300 && call.body.tools === undefined,
    call && JSON.stringify(call.body));

  const usage = await db.prepare(
    "SELECT purpose, model, success FROM ai_usage_events WHERE purpose = 'playground'"
  ).first();
  check("playground usage recorded in the request log", usage && usage.success === 1 && usage.model === "px-model-a");
}

// ---------------------------------------------------------------------
// 6. Multi-model config
// ---------------------------------------------------------------------
async function testMultiModel() {
  section("Multi-model collaboration config");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:9801" });
  const token = await mintSessionToken(env, 9801, mock);

  const set = await apiPost(env, "ai/multi-model", token, { enabled: true, maxModels: 99, maxRounds: 0, maxTokens: 999999, timeoutMs: 10 });
  check("config clamps into range (99→3 models, 0→1 round, 999999→24000 tokens, 10ms→5000 floor)",
    set.body.maxModels === 3 && set.body.maxRounds === 1 &&
    set.body.maxTokens === 24000 && set.body.timeoutMs === 5000,
    JSON.stringify(set.body));

  const getBack = await apiGet(env, "ai/multi-model", token);
  check("config round-trips", getBack.body.data.config.maxModels === 3);

  // Two distinct valid models so the distinct-models gate passes and
  // the config gate is what refuses (no network calls are made).
  const nowMm = new Date().toISOString();
  await db.prepare(
    `INSERT INTO ai_providers (id, display_name, base_url, status, created_at)
     VALUES ('custom-x', 'Provider X', 'https://provider-x.example.com/v1', 'unknown', ?),
            ('free-p', 'Free P', 'https://free-p.example.com/v1', 'unknown', ?)`
  ).bind(nowMm, nowMm).run();
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, default_model, priority, enabled, status, created_at, updated_at)
     VALUES ('crd_m1', 'custom-x', 'M1', 'm••••m1', 'v1:not-relevant', 'model-one', 10, 1, 'valid', ?, ?),
            ('crd_m2', 'free-p', 'M2', 'm••••m2', 'v1:not-relevant', 'model-two', 20, 1, 'valid', ?, ?)`
  ).bind(nowMm, nowMm, nowMm, nowMm).run();

  // Disabled config makes multi-model research refuse honestly.
  await setMultiModelConfig(env, { enabled: false }, "test");
  const { multiModelResearch } = await import("../src/hardening.js");
  const refused = await multiModelResearch(env, { userId: "u1", platform: "telegram" }, "topic", "compare", [], {});
  check("disabled multi-model research refuses with an honest message",
    refused.ok === false && /disabled/.test(refused.message), JSON.stringify(refused.message).slice(0, 100));

  await setMultiModelConfig(env, { enabled: true, maxModels: 1 }, "test");
  const oneModel = await multiModelResearch(env, { userId: "u1", platform: "telegram" }, "topic", "compare", [], {});
  check("maxModels below 2 refuses (comparison needs two models)",
    oneModel.ok === false && /fewer than 2 models|two models/i.test(oneModel.message),
    JSON.stringify(oneModel.message).slice(0, 100));
}

// ---------------------------------------------------------------------
// 7. Request logs
// ---------------------------------------------------------------------
async function testLogs() {
  section("Request logs");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:9901" });
  const token = await mintSessionToken(env, 9901, mock);

  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO ai_api_credentials (id, provider_id, name, masked_hint, encrypted_key, priority, enabled, status, created_at, updated_at)
     VALUES ('crd_l1', 'groq', 'LogKey', 'g••••logkey', 'v1:not-relevant', 10, 1, 'valid', ?, ?)`
  ).bind(now, now).run();
  await db.prepare(
    `INSERT INTO ai_usage_events (id, created_at, provider_id, credential_id, purpose, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, success, error_kind)
     VALUES ('ue_a', ?, 'groq', 'crd_l1', 'chat', 'llama-a', 10, 5, 15, 100, 1, NULL),
            ('ue_b', ?, 'groq', 'crd_l1', 'research', 'llama-b', 20, 8, 28, 250, 0, 'rate_limited')`
  ).bind(now, now).run();

  const all = await apiGet(env, "ai/logs", token);
  const d = all.body.data;
  check("logs list real events with joined key names",
    d.total === 2 && d.rows.length === 2 && d.rows[0].credentialName === "LogKey",
    JSON.stringify(d).slice(0, 140));

  const failedOnly = await apiGet(env, "ai/logs?success=failed", token);
  check("status filter returns only failures with their error kind",
    failedOnly.body.data.total === 1 && failedOnly.body.data.rows[0].errorKind === "rate_limited");

  const purposeFilter = await apiGet(env, "ai/logs?purpose=chat", token);
  check("purpose filter works", purposeFilter.body.data.total === 1 && purposeFilter.body.data.rows[0].purpose === "chat");

  const raw = JSON.stringify(all.body);
  check("no envelope or plaintext key ever appears in the log response",
    !raw.includes("v1:") && !raw.includes("encrypted_key"));
}

// ---------------------------------------------------------------------
// 8. Dashboard HTML — Control Center + mobile
// ---------------------------------------------------------------------
async function testDashboardHtml() {
  section("Dashboard HTML — Control Center + mobile");

  const html = dashboardHtml(true);

  const tabNames = ["Overview","Providers","API Keys","Model Explorer","Model Config","AI Routing",
    "Task Models","Free Models","Quotas","Usage Analytics","Request Logs","Multi-Model",
    "Provider Health","Playground","Advanced"];
  check("all 15 Control Center tabs are defined",
    tabNames.every(name => html.includes('"' + name.replace(/"/g, "") + '"')) || tabNames.every(name => html.includes(name)),
    tabNames.filter(name => !html.includes(name)).join(","));

  check("mobile bottom navigation and More sheet exist",
    html.includes('class="bottomnav"') && html.includes('id="moresh"') && html.includes("More"));
  check("viewport meta is present for mobile",
    html.includes('name="viewport" content="width=device-width, initial-scale=1"'));
  check("responsive CSS: sidebar hidden and bottom nav shown at 900px",
    /@media \(max-width:900px\)/.test(html) && /aside\{display:none\}/.test(html) &&
    /\.bottomnav\{display:grid/.test(html));
  check("safe-area padding for notched phones",
    html.includes("env(safe-area-inset-bottom)"));
  check("16px inputs on mobile (iOS zoom prevention)",
    /@media \(max-width:900px\)/.test(html) && html.includes("font-size:16px"));
  check("touch-friendly controls (min 44px) on mobile",
    html.includes("min-height:44px"));
  check("320px-class narrow screens get a tighter breakpoint",
    /@media \(max-width:400px\)/.test(html));
  check("AI sections consolidated into the Control Center (no duplicate nav entries)",
    (html.match(/\["ai","AI Control Center"\]/g) || []).length === 1 &&
    !html.includes('["keys","API Key Manager"]') && !html.includes('["provider-health","Provider Health"]'));
  check("collapsible panels available (details/summary)",
    html.includes("details.collapse") && html.includes("<details"));
  check("tabs are horizontally scrollable on mobile",
    html.includes(".tabs{display:flex;gap:.25rem;overflow-x:auto"));
  check("free-model honesty note is in the UI",
    html.includes("never guessed free"));

  // The v6-era escaping bug: a `\"` inside the backtick template served
  // a bare quote and made the WHOLE inline script a SyntaxError — the
  // dashboard rendered as dead HTML. Parse the served script exactly.
  const body = html.slice(html.indexOf("<script>") + "<script>".length, html.indexOf("</script>"));
  let parseError = null;
  try { new Function(body); } catch (error) { parseError = error; }
  check("served inline script parses (whole-dashboard SyntaxError guard)",
    parseError === null, String(parseError));
}

// ---------------------------------------------------------------------

async function main() {
  realLog("V10 — AI API Control Center");

  await testOverview();
  await testStrategies();
  await testTaskProfiles();
  await testFavorites();
  await testPlayground();
  await testMultiModel();
  await testLogs();
  await testDashboardHtml();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V10 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
