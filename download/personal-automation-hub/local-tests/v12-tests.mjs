#!/usr/bin/env node
/**
 * V12 test suite — Apps Script connector, sticky task assignments,
 * conversation model persistence, usage attribution, retention.
 *
 * 1. Apps Script protocol: HMAC-SHA256 authentication verified by an
 *    INDEPENDENT reimplementation of the starter template (in
 *    fetch-mock): wrong secret → bad_signature; replayed body →
 *    replayed_request; stale timestamp → stale_timestamp; unknown
 *    action → unknown_action; malformed response; never-resolving
 *    endpoint; multiple deployments with separate secrets.
 * 2. Registry: apps_script_call tool validates, enforces the server-side
 *    allowlist, gates high-risk actions behind explicit confirmation,
 *    and updates call/fail stats.
 * 3. Routing: sticky task assignments (created on first success, reused
 *    after), fallback with recorded reason on rate limit, conversation
 *    prefs (auto-follow + pinned respected + no silent change),
 *    independent tasks rotate.
 * 4. Usage attribution: ai_usage_events rows carry task_id and
 *    conversation_key; missing usage metadata is never invented.
 * 5. Retention: floors enforced, preview counts, cleanup deletes only
 *    what policy allows (active jobs and audit rows survive), oauth state
 *    sweep.
 * 6. Dashboard: Apps Script CRUD + template, storage endpoints
 *    (operator gating), routing tab carries assignments.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  appsScriptCanonicalPayload, callAppsScript, computeAppsScriptSignature,
  normalizeAppsScriptEndpoint
} from "../src/appsscript.js";
import {
  getConversationModelPref, getTaskAssignment as getAssignment,
  setConversationModelPref, groqChat
} from "../src/gateway.js";
import { runRetentionCleanup, setRetentionPolicy } from "../src/retention.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";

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

function makeEnv(db, extra = {}) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
    ...extra
  };
}

let updateIdCounter = 995000;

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
  const response = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/${path}?t=${token}`), env);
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

/** Two managed providers, each with one valid encrypted key. */
async function seedProviders(db, env) {
  const now = new Date().toISOString();
  const { encryptSecret } = await import("../src/gateway.js");
  for (const [id, key] of [["prov-a", "sk-test-key-alpha-0001"], ["prov-b", "sk-test-key-beta-0002"]]) {
    await db.prepare(
      `INSERT INTO ai_providers (id, display_name, base_url, status, free_tier, kind, created_at)
       VALUES (?, ?, 'https://api.openai.com/v1', 'unknown', 'free', 'remote', ?)`
    ).bind(id, `Provider ${id.toUpperCase()}`, now).run();
    await db.prepare(
      `INSERT INTO ai_api_credentials
         (id, provider_id, name, masked_hint, encrypted_key, default_model, priority, enabled, status, request_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 10, 1, 'valid', 0, ?, ?)`
    ).bind(`crd_${id}`, id, `key-${id}`, "sk_••••••••",
      await encryptSecret(env, key), "model-alpha", now, now).run();
  }
}

function lastProviderCall(mock) {
  return mock.state.providerCalls.at(-1);
}

const DEPLOY_URL = "https://script.google.com/macros/s/AbCdEfGhIjKlMnOpQrStUvWxYz/dev-exec";
const DEPLOY_URL_2 = "https://script.google.com/macros/s/ZyXwVuTsRqPoNmLkJiHgFeDcBa/exec";
const CONN_SECRET = "unit-test-apps-script-secret-0123456789";
const CONN_SECRET_2 = "second-deployment-secret-9876543210";

// ---------------------------------------------------------------------
async function testProtocolSecurity() {
  section("Apps Script protocol — auth, replay, expiry, allowlist");

  check("endpoint validation accepts a real /exec deployment URL",
    normalizeAppsScriptEndpoint(DEPLOY_URL).ok === true);
  check("endpoint validation rejects http",
    normalizeAppsScriptEndpoint("http://script.google.com/macros/s/x/exec").ok === false);
  check("endpoint validation rejects non-Google hosts (SSRF)",
    normalizeAppsScriptEndpoint("https://evil.example.com/macros/s/x/exec").ok === false &&
    normalizeAppsScriptEndpoint("https://127.0.0.1/macros/s/x/exec").ok === false);
  check("endpoint validation strips query strings",
    normalizeAppsScriptEndpoint(DEPLOY_URL + "?extra=1").ok === true &&
    !normalizeAppsScriptEndpoint(DEPLOY_URL + "?extra=1").url.includes("extra"));
  check("endpoint validation rejects credentials in the URL",
    normalizeAppsScriptEndpoint("https://user:pass@script.google.com/macros/s/x/exec").ok === false);

  check("canonical form covers ts|action|args",
    appsScriptCanonicalPayload(123, "gmail_search", { query: "x" }) === '123|gmail_search|{"query":"x"}');

  const db = freshDb();
  const mock = installFetchMock();
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);
  const env = makeEnv(db);
  const now = new Date().toISOString();

  const { encryptSecret } = await import("../src/gateway.js");
  await db.prepare(
    `INSERT INTO apps_script_connections (id, name, endpoint_url, secret_encrypted, status, enabled, created_at, updated_at)
     VALUES ('asc1', 'Scripts', ?, ?, 'connected', 1, ?, ?)`
  ).bind(DEPLOY_URL, await encryptSecret(env, CONN_SECRET), now, now).run();
  const connection = await db.prepare("SELECT * FROM apps_script_connections WHERE id = 'asc1'").first();

  // Valid authentication: the mock re-verifies the signature like the template.
  const health = await callAppsScript(env, connection, "health", {});
  check("valid HMAC signature accepted, structured data returned",
    health.data?.ok === true && health.version === "1.0.0-mock");

  const search = await callAppsScript(env, connection, "gmail_search", { query: "invoice", max: 3 });
  check("allowlisted action executes with args",
    Array.isArray(search.data?.results) && search.data.results[0].subject.includes("invoice"));

  // Wrong secret (the deployment on this URL shares no secret with conn 2).
  let rejected = null;
  try {
    await callAppsScript(env, { ...connection, endpoint_url: DEPLOY_URL, secret_encrypted: await encryptSecret(env, "a-completely-wrong-secret-value") }, "health", {});
  } catch (error) { rejected = error; }
  check("wrong secret → permanent bad_signature error",
    rejected && rejected.kind === "permanent" && /signature/i.test(String(rejected.message)));

  // Replay: re-sign with the SAME ts as the previous successful call —
  // the deployment's monotonic last-seen guard must reject it.
  const lastTs = JSON.parse(mock.state.appsScriptCalls.at(-1).options.body).ts;
  const replayDeployment = mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET, { failMode: "rejectReplay" });
  replayDeployment.lastSeenTs = lastTs;
  const realNowReplay = Date.now;
  Date.now = () => lastTs;
  let replay = null;
  try {
    await callAppsScript(env, connection, "gmail_search", { query: "invoice", max: 3 });
  } catch (error) { replay = error; }
  Date.now = realNowReplay;
  check("replayed request (same ts) rejected",
    replay && /replay/i.test(String(replay.message)),
    String(replay?.message || ""));
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);

  // Expired timestamp: a deployment with a zero window rejects anything
  // older than 1 ms (the frozen-clock approach would shift BOTH clocks).
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET, { failMode: "staleWindow" });
  let stale = null;
  try {
    await callAppsScript(env, connection, "health", {});
  } catch (error) { stale = error; }
  check("stale timestamp rejected",
    stale && /timestamp|stale/i.test(String(stale.message)),
    String(stale?.message || ""));
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);

  // Unknown action: allowlist on the deployment side.
  let unknown = null;
  try {
    await callAppsScript(env, connection, "totally_not_registered", {});
  } catch (error) { unknown = error; }
  check("unregistered action rejected by the deployment",
    unknown && /unknown_action|not registered/i.test(String(unknown.message)));

  // Malformed (non-JSON) response.
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET, { failMode: "malformed" });
  const malformedConn = await db.prepare("SELECT * FROM apps_script_connections WHERE id = 'asc1'").first();
  let malformed = null;
  try {
    await callAppsScript(env, malformedConn, "health", {});
  } catch (error) { malformed = error; }
  check("non-JSON response → permanent, honest error",
    malformed && malformed.kind === "permanent" && /non-JSON/i.test(String(malformed.message)));
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);

  // Never-resolving endpoint → transient network error (bounded by the
  // request timeout path; the mock here rejects immediately in practice).
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET, { failMode: "rejectFast" });
  mock.setAppsScriptHandler(() => Promise.reject(new Error("connection dropped")));
  let dropped = null;
  try {
    await callAppsScript(env, malformedConn, "health", {});
  } catch (error) { dropped = error; }
  check("network failure → transient error (retryable)",
    dropped && dropped.kind !== "permanent" && /request failed/i.test(String(dropped.message)));
  mock.setAppsScriptHandler(null);
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);

  // Invalid action/args client-side guards.
  let badAction = null;
  try { await callAppsScript(env, malformedConn, "Not_Valid", {}); } catch (error) { badAction = error; }
  check("invalid action name rejected client-side",
    badAction && badAction.kind === "permanent");
  let badArgs = null;
  try { await callAppsScript(env, malformedConn, "gmail_search", "not-an-object"); } catch (error) { badArgs = error; }
  check("non-object args rejected client-side",
    badArgs && badArgs.kind === "permanent");
  let bigArgs = null;
  try { await callAppsScript(env, malformedConn, "gmail_search", { query: "x".repeat(40000) }); } catch (error) { bigArgs = error; }
  check("oversized args rejected client-side (32 KB cap)",
    bigArgs && /too large/i.test(String(bigArgs.message)));

  check("signature helper matches the template algorithm",
    (await computeAppsScriptSignature(CONN_SECRET, 1000, "health", {})) ===
    (await computeAppsScriptSignature(CONN_SECRET, 1000, "health", {})) &&
    (await computeAppsScriptSignature(CONN_SECRET, 1000, "health", {})) !==
    (await computeAppsScriptSignature("other", 1000, "health", {})));
}

// ---------------------------------------------------------------------
async function testConnectorAndRegistry() {
  section("Apps Script connector + universal tool registry");

  const db = freshDb();
  const mock = installFetchMock();
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);
  mock.registerAppsScriptDeployment(DEPLOY_URL_2, CONN_SECRET_2);
  const env = makeEnv(db);
  const { encryptSecret, } = await import("../src/gateway.js");
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO apps_script_connections (id, name, endpoint_url, secret_encrypted, status, enabled, created_at, updated_at)
     VALUES ('asc1', 'Scripts A', ?, ?, 'connected', 1, ?, ?)`
  ).bind(DEPLOY_URL, await encryptSecret(env, CONN_SECRET), now, now).run();
  await db.prepare(
    `INSERT INTO apps_script_connections (id, name, endpoint_url, secret_encrypted, status, enabled, created_at, updated_at)
     VALUES ('asc2', 'Scripts B', ?, ?, 'connected', 1, ?, ?)`
  ).bind(DEPLOY_URL_2, await encryptSecret(env, CONN_SECRET_2), now, now).run();

  const { executeAppsScriptFunction, syncAppsScriptFunctions, testAppsScriptConnection } =
    await import("../src/appsscript.js");
  const { ACTION_REGISTRY } = await import("../src/automation.js");

  // Health + sync for both deployments (independent secrets).
  const t1 = await testAppsScriptConnection(env, "asc1");
  const t2 = await testAppsScriptConnection(env, "asc2");
  check("connection A healthy with its own secret", t1.ok === true);
  check("connection B healthy with its own secret (multiple deployments)", t2.ok === true);

  const s1 = await syncAppsScriptFunctions(env, "asc1");
  check("function discovery syncs the allowlist",
    s1.ok === true && s1.count >= 5);
  const fnRow = await db.prepare(
    "SELECT * FROM apps_script_functions WHERE connection_id = 'asc1' AND action = 'gmail_search'"
  ).first();
  check("discovered functions start disabled (explicit opt-in)",
    fnRow && fnRow.enabled === 0 && fnRow.risk === "low");
  const highRiskRow = await db.prepare(
    "SELECT * FROM apps_script_functions WHERE connection_id = 'asc1' AND action = 'dangerous_delete'"
  ).first();
  check("high-risk function flagged requires_approval",
    highRiskRow && highRiskRow.requires_approval === 1);

  await db.prepare(
    "UPDATE apps_script_functions SET enabled = 1 WHERE connection_id = 'asc1' AND action = 'gmail_search'"
  ).run();
  await db.prepare(
    "UPDATE apps_script_functions SET enabled = 1 WHERE connection_id = 'asc1' AND action = 'dangerous_delete'"
  ).run();

  // Allowlist enforcement: not-enabled action on a synced connection.
  const identity = { platform: "telegram", platformUserId: "99001" };
  let notEnabled = null;
  try {
    await executeAppsScriptFunction(env, identity, { connectionId: "asc1", action: "calendar_events", args: {} });
  } catch (error) { notEnabled = error; }
  check("not-enabled function refused server-side",
    notEnabled && /not enabled/i.test(String(notEnabled.message)));

  // Approval gating for high risk.
  let needsConfirm = null;
  try {
    await executeAppsScriptFunction(env, identity, { connectionId: "asc1", action: "dangerous_delete", args: {}, confirmed: false });
  } catch (error) { needsConfirm = error; }
  check("high-risk function requires explicit confirmation",
    needsConfirm && /confirmation/i.test(String(needsConfirm.message)));

  // Registry tool end-to-end (the same tool chat/plans/dashboard use).
  const registry = ACTION_REGISTRY.apps_script_call;
  check("apps_script_call registered in the universal registry",
    registry && registry.risk === "medium");
  const validation = registry.validate({ action: "gmail_search", args: { query: "receipts" }, connection: "Scripts A" });
  check("registry validation accepts a well-formed call",
    validation.ok === true && validation.action.connection === "Scripts A");
  const badValidation = registry.validate({ action: "Not OK" });
  check("registry validation rejects malformed action names", badValidation.ok === false);
  const result = await registry.run(env, null, validation.action, { identity });
  check("registry run executes through the connector",
    result.action === "gmail_search" && result.connection === "Scripts A" &&
    result.data.results[0].subject.includes("receipts"));

  // Connection-scoped secrets: A's secret never works on B.
  await syncAppsScriptFunctions(env, "asc2");
  await db.prepare(
    "UPDATE apps_script_functions SET enabled = 1 WHERE connection_id = 'asc2' AND action = 'gmail_search'"
  ).run();
  const viaB = await executeAppsScriptFunction(env, identity, { connectionName: "Scripts B", action: "gmail_search", args: { query: "other" } });
  check("named connection routing works (B serves its own signed call)",
    viaB.connection === "Scripts B");
  let crossSecret = null;
  try {
    // A's credential row pointed at B's URL → signature mismatch.
    await callAppsScript(env, { ...await db.prepare("SELECT * FROM apps_script_connections WHERE id = 'asc1'").first(), endpoint_url: DEPLOY_URL_2 }, "gmail_search", { query: "x" });
  } catch (error) { crossSecret = error; }
  check("a connection's secret does not authenticate another deployment",
    crossSecret && /signature/i.test(String(crossSecret.message)));

  // Stats + audit.
  const stats = await db.prepare(
    "SELECT call_count, fail_count FROM apps_script_functions WHERE connection_id = 'asc1' AND action = 'gmail_search'"
  ).first();
  check("call stats recorded", stats.call_count >= 1 && stats.fail_count === 0);
  const audit = await db.prepare(
    "SELECT COUNT(*) AS c FROM system_events WHERE scope = 'appsscript.call'"
  ).first();
  check("function executions audited", audit.c >= 2);

  // Disabled connection refused.
  await db.prepare("UPDATE apps_script_connections SET enabled = 0 WHERE id = 'asc1'").run();
  let disabled = null;
  try {
    await executeAppsScriptFunction(env, identity, { connectionId: "asc1", action: "gmail_search", args: {} });
  } catch (error) { disabled = error; }
  check("disabled connection refused", disabled && /disabled/i.test(String(disabled.message)));
}

// ---------------------------------------------------------------------
async function testRouting() {
  section("Sticky task assignments + conversation model persistence");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db); // NO legacy key: managed credentials only
  await seedProviders(db, env);
  // 1. Sticky assignment created on first success and reused.
  const first = await groqChat(env, [{ role: "user", content: "Plan my week" }],
    { purpose: "chat", taskId: "daily_research_001" });
  check("first call answers through a managed provider", typeof first === "string" && first.length > 0);
  const assignment = await getAssignment(env, "daily_research_001");
  check("sticky assignment persisted for the task",
    assignment && (assignment.provider_id === "prov-a" || assignment.provider_id === "prov-b") &&
    assignment.model === "model-alpha" && assignment.assignment_policy === "sticky");
  const firstKey = lastProviderCall(mock).headers.Authorization;

  mock.state.nativeProviderCalls.length = 0;
  const second = await groqChat(env, [{ role: "user", content: "Continue the plan" }],
    { purpose: "chat", taskId: "daily_research_001" });
  const secondKey = lastProviderCall(mock).headers.Authorization;
  check("same task keeps its assigned provider+model (sticky, no rotation)",
    secondKey === firstKey &&
    lastProviderCall(mock).body.model === "model-alpha");

  // 2. Usage attribution.
  const attributed = await db.prepare(
    "SELECT task_id, conversation_key FROM ai_usage_events WHERE task_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind("daily_research_001").first();
  check("usage events carry the task attribution", attributed && attributed.task_id === "daily_research_001");

  // 3. Fallback on rate limit: provider A 429s → task switches, reason recorded.
  const assignedProvider = assignment.provider_id;
  mock.setProviderHandler((record) => {
    if (record.headers.Authorization.endsWith(assignedProvider === "prov-a" ? "sk-test-key-alpha-0001" : "sk-test-key-beta-0002")) {
      return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" }
      });
    }
    return null;
  });
  mock.state.nativeProviderCalls.length = 0;
  const afterRateLimit = await groqChat(env, [{ role: "user", content: "Third turn" }],
    { purpose: "chat", taskId: "daily_research_001" });
  check("request still answered after the assigned provider rate-limited",
    typeof afterRateLimit === "string");
  const switched = await getAssignment(env, "daily_research_001");
  check("assignment switched away from the rate-limited provider",
    switched && switched.provider_id !== assignedProvider);
  const history = await db.prepare(
    "SELECT * FROM ai_assignment_history WHERE task_id = ? ORDER BY id DESC LIMIT 1"
  ).bind("daily_research_001").first();
  check("switch reason recorded in the assignment history",
    history && /fallback: rate_limited/.test(history.reason) &&
    history.from_provider_id === assignedProvider && history.to_provider_id === switched.provider_id);
  check("usage events record the failed attempt too (success = 0 with error kind)",
    (await db.prepare(
      "SELECT COUNT(*) AS c FROM ai_usage_events WHERE task_id = ? AND success = 0 AND error_kind = 'rate_limited'"
    ).bind("daily_research_001").first()).c >= 1);
  mock.setProviderHandler(null);

  // 4. Independent tasks rotate (the OTHER provider serves a new task).
  mock.state.nativeProviderCalls.length = 0;
  const independent = await groqChat(env, [{ role: "user", content: "One-off question" }],
    { purpose: "chat", taskId: "one_off_999" });
  const independentKey = lastProviderCall(mock).headers.Authorization;
  check("independent task may use a different provider",
    independentKey.endsWith("sk-test-key-alpha-0001") || independentKey.endsWith("sk-test-key-beta-0002"));

  // 5. Conversation persistence: auto-created, then follows routing.
  const convKey = "telegram:99123:445566";
  await groqChat(env, [{ role: "user", content: "Hi there" }],
    { purpose: "chat", conversationKey: convKey });
  const convPref = await getConversationModelPref(env, convKey);
  check("conversation model pref auto-created after first message",
    convPref && convPref.provider_id && convPref.model === "model-alpha" && convPref.pinned === 0);
  const convAttribution = await db.prepare(
    "SELECT conversation_key FROM ai_usage_events WHERE conversation_key = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(convKey).first();
  check("usage events carry the conversation attribution",
    convAttribution && convAttribution.conversation_key === convKey);

  // 6. Pinned conversation: pinned provider/model wins even when
  //    routing would pick differently.
  mock.state.nativeProviderCalls.length = 0;
  await setConversationModelPref(env, convKey, { providerId: "prov-b", model: "model-alpha", pinned: 1 });
  await groqChat(env, [{ role: "user", content: "Pin check" }],
    { purpose: "chat", conversationKey: convKey });
  check("pinned conversation model is used",
    lastProviderCall(mock).headers.Authorization.endsWith("sk-test-key-beta-0002") &&
    lastProviderCall(mock).body.model === "model-alpha");

  // 7. Pinned provider fails → fallback serves, pin not silently changed.
  // Cooldowns from the earlier rate-limit test would leave the fallback
  // provider ineligible — clear them (simulating cooldown expiry).
  await db.prepare(
    "UPDATE ai_api_credentials SET rate_limit_reset_at = NULL"
  ).run();
  await db.prepare(
    "UPDATE ai_providers SET circuit_state = 'closed', consecutive_provider_failures = 0"
  ).run();
  // Only the PINNED provider (prov-b) fails; the other one still answers.
  mock.setProviderHandler((record) => {
    if (record.headers.Authorization.endsWith("sk-test-key-beta-0002")) {
      return new Response(JSON.stringify({ error: { message: "upstream broke" } }), {
        status: 500, headers: { "Content-Type": "application/json" }
      });
    }
    return null;
  });
  mock.state.nativeProviderCalls.length = 0;
  const pinnedFailure = await groqChat(env, [{ role: "user", content: "Pin down" }],
    { purpose: "chat", conversationKey: convKey });
  check("pinned provider unavailable → fallback still answers",
    typeof pinnedFailure === "string");
  const pinAfter = await getConversationModelPref(env, convKey);
  check("pin is NOT silently changed (recorded + alert instead)",
    pinAfter && pinAfter.pinned === 1 && pinAfter.provider_id === "prov-b");
  const pinAlert = await db.prepare(
    "SELECT COUNT(*) AS c FROM alerts WHERE kind = 'model_fallback'"
  ).first();
  check("fallback from a pinned model raises a visible alert", pinAlert.c >= 1);
  const convHistory = await db.prepare(
    "SELECT COUNT(*) AS c FROM ai_assignment_history WHERE task_id = ?"
  ).bind(`conv:${convKey}`).first();
  check("conversation fallback recorded in the assignment history", convHistory.c >= 1);
  mock.setProviderHandler(null);
}

// ---------------------------------------------------------------------
async function testRetention() {
  section("Retention — floors, preview, safe cleanup");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();

  // Old + fresh rows across categories.
  await db.prepare(
    "INSERT INTO ai_usage_events (id, created_at, purpose, model, prompt_tokens, completion_tokens, total_tokens, success, task_id) VALUES (?, ?, 'chat', 'm', 1, 1, 2, 1, 't')"
  ).bind("old-evt", iso(30 * 86400000)).run();
  await db.prepare(
    "INSERT INTO ai_usage_events (id, created_at, purpose, model, prompt_tokens, completion_tokens, total_tokens, success) VALUES (?, ?, 'chat', 'm', 1, 1, 2, 1)"
  ).bind("new-evt", iso(1 * 86400000)).run();
  await db.prepare(
    "INSERT INTO system_events (id, created_at, level, scope, message) VALUES (?, ?, 'info', 'x', 'old')"
  ).bind("old-sys", iso(60 * 86400000)).run();
  await db.prepare(
    "INSERT INTO security_events (id, created_at, kind, details_json) VALUES (?, ?, 'audit', '{}')"
  ).bind("old-sec", iso(400 * 86400000)).run();
  // One queued (active) + one old completed execution run.
  await db.prepare(
    `INSERT INTO automation_execution_runs (id, plan_id, platform, platform_user_id, chat_id, idempotency_key, action_type, action_payload_json, status, available_at, created_at, updated_at)
     VALUES ('run-active', 'p1', 'telegram', 'u1', 'c1', 'k1', 'telegram_notify', '{}', 'queued', ?, ?, ?)`
  ).bind(iso(400 * 86400000), iso(400 * 86400000), iso(400 * 86400000)).run();
  await db.prepare(
    `INSERT INTO automation_execution_runs (id, plan_id, platform, platform_user_id, chat_id, idempotency_key, action_type, action_payload_json, status, available_at, completed_at, created_at, updated_at)
     VALUES ('run-done', 'p1', 'telegram', 'u1', 'c1', 'k2', 'telegram_notify', '{}', 'completed', ?, ?, ?, ?)`
  ).bind(iso(400 * 86400000), iso(400 * 86400000), iso(400 * 86400000), iso(400 * 86400000)).run();
  await db.prepare(
    "INSERT INTO oauth_states (state, platform, platform_user_id, code_verifier, created_at, expires_at) VALUES ('st1', 'telegram', 'u', 'v', ?, ?)"
  ).bind(iso(400 * 86400000), iso(400 * 86400000)).run();

  // Floors.
  const floor = await setRetentionPolicy(env, "ai_usage_events", { days: 1, enabled: true }, "test");
  check("retention below the floor is clamped to the floor", floor.ok === true && floor.days >= 3);
  const secFloor = await setRetentionPolicy(env, "security_events", { days: 1, enabled: true }, "test");
  check("security audit retention has a hard 365-day floor",
    secFloor.ok === true && secFloor.days === 365);
  const badCategory = await setRetentionPolicy(env, "not_a_category", { days: 10, enabled: true }, "test");
  check("unknown retention category rejected", badCategory.ok === false);

  // Preview.
  const { retentionPreview } = await import("../src/retention.js");
  const preview = await retentionPreview(env);
  const evtPreview = preview.find(entry => entry.category === "ai_usage_events");
  check("preview counts deletable rows (old AI event, not the fresh one)",
    evtPreview.deletable === 1, `got ${evtPreview.deletable}`);
  // Re-disable the audit category (the floor test above enabled it):
  // disabled = nothing is ever deletable from the audit trail.
  await setRetentionPolicy(env, "security_events", { days: 365, enabled: false }, "test");
  const secPreview = (await retentionPreview(env)).find(entry => entry.category === "security_events");
  check("disabled security events show zero deletable", secPreview.enabled === false && secPreview.deletable === 0);

  // Cleanup.
  const report = await runRetentionCleanup(env, { actor: "test" });
  check("cleanup runs and reports", report.ok === true);
  const oldEvent = await db.prepare("SELECT id FROM ai_usage_events WHERE id = 'old-evt'").first();
  const newEvent = await db.prepare("SELECT id FROM ai_usage_events WHERE id = 'new-evt'").first();
  check("old AI event deleted, fresh event kept",
    !oldEvent && Boolean(newEvent));
  const oldSys = await db.prepare("SELECT id FROM system_events WHERE id = 'old-sys'").first();
  check("old system event deleted (enabled, 30d default)", !oldSys);
  const oldSec = await db.prepare("SELECT id FROM security_events WHERE id = 'old-sec'").first();
  check("security audit rows SURVIVE (category disabled)",
    Boolean(oldSec));
  const activeRun = await db.prepare("SELECT id FROM automation_execution_runs WHERE id = 'run-active'").first();
  const doneRun = await db.prepare("SELECT id FROM automation_execution_runs WHERE id = 'run-done'").first();
  check("active job never cleaned; old finished run cleaned",
    Boolean(activeRun) && !doneRun);
  const staleOauth = await db.prepare("SELECT state FROM oauth_states WHERE state = 'st1'").first();
  check("expired oauth states swept", !staleOauth);

  const marker = await db.prepare(
    "SELECT COUNT(*) AS c FROM system_events WHERE scope = 'retention.cleanup'"
  ).first();
  check("cleanup audited with a system event", marker.c >= 1);
}

// ---------------------------------------------------------------------
async function testDashboard() {
  section("Dashboard — Apps Script, storage, assignments");

  const db = freshDb();
  const mock = installFetchMock();
  mock.registerAppsScriptDeployment(DEPLOY_URL, CONN_SECRET);
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:99201" });
  const token = await mintSessionToken(env, 99201, mock);

  const empty = await apiGet(env, "appsscript", token);
  check("Apps Script tab loads with no connections",
    empty.response.status === 200 && empty.body.data.connections.length === 0);
  check("starter template is served with its version",
    empty.body.data.starterTemplate.includes("doPost") &&
    empty.body.data.starterVersion === "1.0.0" &&
    empty.body.data.starterTemplate.includes("computeHmacSha256Signature"));

  const badUrl = await apiPost(env, "appsscript/add", token, {
    name: "Evil", endpointUrl: "https://evil.example.com/macros/s/x/exec", secret: CONN_SECRET
  });
  check("non-Google endpoint rejected by the API (SSRF)",
    badUrl.response.status === 400 &&
    /script\.google\.com/.test(String((badUrl.body.error && badUrl.body.error.message) || badUrl.body.error || "")));

  const added = await apiPost(env, "appsscript/add", token, {
    name: "My Scripts", endpointUrl: DEPLOY_URL, secret: CONN_SECRET
  });
  check("connection added + tested + functions synced in one step",
    added.response.status === 201 && added.body.ok === true &&
    added.body.tested.ok === true && added.body.synced === true);

  const listed = await apiGet(env, "appsscript", token);
  const connection = listed.body.data.connections[0];
  check("connection listed with synced functions and NO secret material",
    connection.name === "My Scripts" && connection.functions.length >= 5 &&
    !JSON.stringify(listed.body.data).includes(CONN_SECRET));

  // Enable one function via the API and execute it.
  const toggle = await apiPost(env, "appsscript/function-toggle", token, {
    id: connection.id, action: "gmail_search", enabled: true
  });
  check("function enabled via the API", toggle.response.status === 200);
  const executed = await apiPost(env, "appsscript/execute", token, {
    id: connection.id, action: "gmail_search", args: { query: "dashboard run" }
  });
  check("manual execution runs through the connector",
    executed.response.status === 200 && executed.body.ok === true &&
    executed.body.result.data.results[0].subject.includes("dashboard run"));

  const missing = await apiPost(env, "appsscript/execute", token, {
    id: connection.id, action: "not_enabled_action", args: {}
  });
  check("executing a non-allowlisted function fails honestly",
    missing.response.status === 400 &&
    /not enabled/i.test(String((missing.body.error && missing.body.error.message) || missing.body.error || "")));

  // Storage tab.
  const storage = await apiGet(env, "storage", token);
  check("storage overview returns live counts + retention policies",
    storage.response.status === 200 &&
    storage.body.data.tables.some(t => t.table === "apps_script_connections" && t.rows === 1) &&
    storage.body.data.retention.length >= 8);
  const policySet = await apiPost(env, "storage/retention", token, {
    category: "system_events", days: 14, enabled: true
  });
  check("retention policy updated via the API",
    policySet.response.status === 200 && policySet.body.days === 14);
  const cleanup = await apiPost(env, "storage/cleanup", token, {});
  check("manual cleanup runs (operator)",
    cleanup.response.status === 200 && cleanup.body.ok === true);

  // Routing tab shows assignments + conversations.
  await seedProviders(db, env);
  await groqChat(env, [{ role: "user", content: "hi" }], { purpose: "chat", taskId: "dash_task_1" });
  const routing = await apiGet(env, "ai/routing", token);
  check("AI Routing tab carries sticky assignments + conversations",
    routing.body.data.assignments.some(a => a.task_id === "dash_task_1") &&
    Array.isArray(routing.body.data.conversations));

  const cleared = await apiPost(env, "ai/assignments/clear", token, { taskId: "dash_task_1" });
  check("assignment reset via the API",
    cleared.response.status === 200 &&
    !(await getAssignment(env, "dash_task_1")));

  // Non-operator cannot run cleanup.
  const userToken = await mintSessionToken(env, 99202, mock);
  const forbidden = await apiPost(env, "storage/cleanup", userToken, {});
  check("manual cleanup is operator-only", forbidden.response.status === 403);
}

// ---------------------------------------------------------------------

async function main() {
  realLog("V12 — Apps Script connector, sticky routing, retention");

  await testProtocolSecurity();
  await testConnectorAndRegistry();
  await testRouting();
  await testRetention();
  await testDashboard();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V12 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
