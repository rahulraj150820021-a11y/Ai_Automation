#!/usr/bin/env node
/**
 * STAGE 17 — Release-readiness security & reliability suite.
 *
 * Covers: provider redirect SSRF revalidation (blocked private targets,
 * followed safe targets), SERVER-SIDE chat cancellation (turnId protocol,
 * no failover after cancel, honest second-cancel miss), Retry-After honored
 * and capped (15-min max), routing preferences cannot bypass strict
 * free-only, classification changes take effect immediately, concurrent 429
 * provider cooldown with unrelated providers unaffected.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as gateway from "../src/gateway.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const ENC_KEY = "stage17-encryption-secret-0001";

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
    AI_CREDENTIAL_ENCRYPTION_KEY: ENC_KEY,
    JOB_QUEUE: { send: async () => {} },
    FREE_ONLY_STRICT: "false",
    ...overrides
  };
}

let updateIdCounter = 760000;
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

async function addProviderWithKey(db, env, providerId, host, freeTier, credentialId, priority = 10) {
  await db.prepare(
    `INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, free_tier, kind, created_at)
     VALUES (?, ?, ?, 'unknown', ?, 'openai', datetime('now'))`
  ).bind(providerId, providerId, `https://${host}/v1`, freeTier).run();
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, default_model, priority, enabled, status, created_at, updated_at)
     VALUES (?, ?, ?, 'sk_••••••••', ?, 'm-alpha', ?, 1, 'valid', datetime('now'), datetime('now'))`
  ).bind(credentialId, providerId, credentialId, await gateway.encryptSecret(env, `sk-live-${credentialId}`), priority).run();
}

function jsonResponseAt(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json", ...headers }
  });
}

// ---------------------------------------------------------------------

async function testRedirectSsrf() {
  section("Provider redirect SSRF revalidation");
  function freshScenario() {
    const db = freshDb();
    const mock = installFetchMock();
    const env = makeEnv(db);
    return { db, mock, env };
  }
  let { db, mock, env } = freshScenario();
  await addProviderWithKey(db, env, "redir-p", "provider-x.example.com", "unknown", "crd_redir", 1);

  // The provider endpoint 302s to a cloud metadata URL — must be blocked
  // BEFORE any fetch happens to the redirect target.
  mock.setProviderHandler((record, options) => {
    if (record.method !== "GET") {
      return jsonResponseAt(302, {}, { Location: "https://169.254.169.254/latest/meta-data" });
    }
    return jsonResponseAt(200, { data: [] });
  });
  await gateway.askGroq(env, [{ role: "user", content: "hi" }], { purpose: "chat" });
  const metadataFetched = mock.state.providerCalls.some(call => call.url.includes("169.254"));
  check("302 to a metadata/private host is blocked (no fetch to the target)",
    !metadataFetched, `providerCalls=${JSON.stringify(mock.state.providerCalls.map(c => c.url))}`);

  // Fresh state (a refused attempt must not poison this one) — redirect
  // to a SAFE public host: followed and served.
  ({ db, mock, env } = freshScenario());
  await addProviderWithKey(db, env, "redir-p", "provider-x.example.com", "unknown", "crd_redir", 1);
  mock.setProviderHandler(record => {
    if (record.method === "GET") return jsonResponseAt(200, { data: [] });
    // Only the ORIGIN redirects; the target serves the real answer — a
    // genuine gateway hop (an infinite 302 loop is a different,
    // separately-blocked failure mode).
    if (record.url.includes("provider-x.example.com")) {
      return jsonResponseAt(302, {}, { Location: "https://api.openai.com/v1/chat/completions" });
    }
    return jsonResponseAt(200, {
      choices: [{ message: { content: "Custom provider reply" } }],
      usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 }
    });
  });
  const reply = await gateway.askGroq(env, [{ role: "user", content: "hi" }], { purpose: "chat" });
  const openaiHop = mock.state.providerCalls.some(call => call.url.includes("api.openai.com"));
  check("302 to a safe public host is followed and the request is served",
    String(reply).includes("Custom provider reply") && openaiHop,
    `reply=${String(reply).slice(0, 40)} hop=${openaiHop}`);

  // A redirect with credentials in the URL is refused as well.
  ({ db, mock, env } = freshScenario());
  await addProviderWithKey(db, env, "redir-p", "provider-x.example.com", "unknown", "crd_redir", 1);
  mock.setProviderHandler((record, options) => {
    if (record.method !== "GET") {
      return jsonResponseAt(302, {}, { Location: "https://user:secret@evil.example.com/v1/x" });
    }
    return jsonResponseAt(200, { data: [] });
  });
  await gateway.askGroq(env, [{ role: "user", content: "hi again" }], { purpose: "chat" });
  const credUrlFetched = mock.state.providerCalls.some(call => call.url.includes("user:secret"));
  check("302 with embedded URL credentials is blocked", !credUrlFetched);
}

async function testServerSideCancellation() {
  section("Server-side chat cancellation (turnId protocol)");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:77001" });
  const token = await mintSessionToken(env, 77001, mock);

  // Two keys of the same provider: cancellation must NOT fail over to the
  // second key.
  await addProviderWithKey(db, env, "hang-p", "provider-x.example.com", "unknown", "crd_hang_a", 1);
  await addProviderWithKey(db, env, "hang-p", "provider-x.example.com", "unknown", "crd_hang_b", 2);

  let providerSeenResolve;
  const providerSeen = new Promise(resolve => { providerSeenResolve = resolve; });
  mock.setProviderHandler((record, options) => {
    if (record.method === "GET") return jsonResponseAt(200, { data: [] });
    providerSeenResolve();
    // Hang until the (external) cancellation signal aborts the fetch.
    return new Promise((_, reject) => {
      if (!options?.signal) return; // nothing to wait on — guard below
      if (options.signal.aborted) return reject(new Error("The operation was aborted."));
      options.signal.addEventListener("abort", () => reject(new Error("The operation was aborted.")));
    });
  });

  const turnId = "stage17-turn-0001-abcd";
  const sendPromise = apiPost(env, "chat/send", token,
    { chat: "dash:cancel-test", message: "please hang", turnId });

  // Wait until the provider request is actually in flight, then cancel.
  await providerSeen;
  const cancel = await apiPost(env, "chat/cancel", token, { turnId });
  check("chat/cancel reports the turn as cancelled", cancel.body.ok === true && cancel.body.cancelled === true,
    JSON.stringify(cancel.body));

  const result = await sendPromise;
  check("cancelled turn returns an honest error (no invented reply)",
    result.response.status === 503 &&
      /stopped|cancelled/i.test(String(result.body.error?.message || result.body.error || "")),
    `${result.response.status} ${JSON.stringify(result.body).slice(0, 160)}`);

  // The pipeline legitimately makes up to two provider calls per message
  // (one route classification + one reply); "no failover" means NO further
  // attempts after cancellation — the count stays stable.
  const countPosts = () => mock.state.providerCalls.filter(call => call.method === "POST").length;
  const postsAtEnd = countPosts();
  await new Promise(resolve => setTimeout(resolve, 150));
  check("no failover after cancellation (provider POST count stays stable)",
    countPosts() === postsAtEnd && postsAtEnd <= 2,
    `at end: ${postsAtEnd}, later: ${countPosts()}`);

  // Cancelling again (or an unknown turn) is an honest miss.
  const again = await apiPost(env, "chat/cancel", token, { turnId });
  check("second cancel is an honest not-found (registry cleaned up)",
    again.body.ok === false && again.body.cancelled === false,
    JSON.stringify(again.body));

  // The user message was persisted; no assistant reply was invented.
  const saved = await db.prepare(
    "SELECT role FROM conversation_messages WHERE chat_id = 'dash:cancel-test' ORDER BY created_at"
  ).all();
  const roles = (saved.results || []).map(row => row.role);
  check("user message stored, no fabricated assistant reply",
    roles.includes("user") && !roles.includes("assistant"), JSON.stringify(roles));

  // The system event records the cancellation.
  const evt = await db.prepare(
    "SELECT COUNT(*) AS c FROM system_events WHERE scope = 'chat.cancelled' OR message LIKE '%cancelled%'"
  ).first();
  check("cancellation is recorded as a system event", evt.c >= 1, String(evt.c));

  // An invalid turnId is rejected.
  const bad = await apiPost(env, "chat/cancel", token, { turnId: "nope" });
  check("invalid turnId rejected", bad.response.status === 400);
}

async function testRetryAfterAndConcurrent429() {
  section("429 Retry-After honored + capped; concurrent behavior");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  await addProviderWithKey(db, env, "ra-p", "provider-x.example.com", "unknown", "crd_ra", 1);

  mock.setProviderHandler(record => {
    if (record.method === "GET") return jsonResponseAt(200, { data: [] });
    return jsonResponseAt(429, { error: { message: "rate limited" } }, { "Retry-After": "120" });
  });
  await gateway.askGroq(env, [{ role: "user", content: "hi" }], { purpose: "chat" });
  let row = await db.prepare("SELECT rate_limit_reset_at FROM ai_api_credentials WHERE id = 'crd_ra'").first();
  const in120 = row.rate_limit_reset_at &&
    new Date(row.rate_limit_reset_at).getTime() > Date.now() + 110 * 1000 &&
    new Date(row.rate_limit_reset_at).getTime() < Date.now() + 125 * 1000;
  check("Retry-After: 120 → provider keys cool for ~120s (honored)",
    in120 === true, row.rate_limit_reset_at);

  // A huge Retry-After is capped at 15 minutes.
  await db.prepare("UPDATE ai_api_credentials SET rate_limit_reset_at = NULL").run();
  mock.setProviderHandler(record => {
    if (record.method === "GET") return jsonResponseAt(200, { data: [] });
    return jsonResponseAt(429, { error: { message: "rate limited" } }, { "Retry-After": "86400" });
  });
  await gateway.askGroq(env, [{ role: "user", content: "hi" }], { purpose: "chat" });
  row = await db.prepare("SELECT rate_limit_reset_at FROM ai_api_credentials WHERE id = 'crd_ra'").first();
  const capped = row.rate_limit_reset_at &&
    new Date(row.rate_limit_reset_at).getTime() <= Date.now() + 15 * 60 * 1000 + 5000;
  check("Retry-After: 86400 → cooldown capped at 15 minutes", capped === true, row.rate_limit_reset_at);

  // Concurrent 429s: both requests cool the provider; an UNRELATED
  // provider stays eligible and serves afterwards.
  const db2 = freshDb();
  const mock2 = installFetchMock();
  const env2 = makeEnv(db2);
  await addProviderWithKey(db2, env2, "duo", "provider-x.example.com", "unknown", "crd_duo_a", 1);
  await addProviderWithKey(db2, env2, "duo", "provider-x.example.com", "unknown", "crd_duo_b", 2);
  await addProviderWithKey(db2, env2, "solo", "api.openai.com", "unknown", "crd_solo", 3);
  mock2.setProviderHandler(record => {
    if (record.method === "GET") return jsonResponseAt(200, { data: [] });
    if (record.url.includes("provider-x.example.com")) {
      return jsonResponseAt(429, { error: { message: "rate limited" } });
    }
    return jsonResponseAt(200, {
      choices: [{ message: { content: "solo still fine" } }],
      usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 }
    });
  });
  await Promise.all([
    gateway.askGroq(env2, [{ role: "user", content: "a" }], { purpose: "chat" }),
    gateway.askGroq(env2, [{ role: "user", content: "b" }], { purpose: "chat" })
  ]);
  const duoKeys = (await db2.prepare(
    "SELECT rate_limit_reset_at FROM ai_api_credentials WHERE provider_id = 'duo'"
  ).all()).results || [];
  const nowIso = new Date().toISOString();
  check("concurrent 429s cool BOTH keys of the provider",
    duoKeys.length === 2 && duoKeys.every(key => key.rate_limit_reset_at > nowIso),
    JSON.stringify(duoKeys.map(k => k.rate_limit_reset_at)));
  const soloKey = (await db2.prepare(
    "SELECT rate_limit_reset_at FROM ai_api_credentials WHERE provider_id = 'solo'"
  ).first());
  check("the unrelated provider is untouched by the cooldown",
    !(soloKey.rate_limit_reset_at > nowIso));
  const after = await gateway.askGroq(env2, [{ role: "user", content: "next" }], { purpose: "chat" });
  check("the unrelated provider serves the next request",
    String(after).includes("solo still fine"), String(after).slice(0, 40));
}

async function testFreeOnlyNoBypass() {
  section("Routing preferences cannot bypass strict free-only");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:77002" }); // strict default ON
  delete env.FREE_ONLY_STRICT;
  await addProviderWithKey(db, env, "free-y", "provider-x.example.com", "free", "crd_free", 5);
  await addProviderWithKey(db, env, "unknown-u", "api.openai.com", "unknown", "crd_unknown", 1);

  for (const prefs of [{ preferFree: false }, { preferFree: false, strategy: "lowest-latency" },
                       { preferFree: false, strategy: "strict-priority" }]) {
    await gateway.updateRoutingConfig(env, prefs);
    const pick = await gateway.selectCredential(env, {});
    check(`preferences ${JSON.stringify(prefs)} still serve only verified-free providers`,
      pick && pick.provider_id === "free-y", JSON.stringify(pick && pick.provider_id));
  }

  // Classification changes take effect immediately.
  await gateway.updateRoutingConfig(env, { preferFree: true, strategy: "priority-rr" });
  const token = await mintSessionToken(mockEnvForTokens(env, db), 77002, mock);
  const classified = await apiPost(env, "ai/providers/classify", token,
    { providerId: "free-y", freeTier: "paid" });
  check("re-classifying the free provider as paid succeeds (operator)",
    classified.response.status === 200, JSON.stringify(classified.body).slice(0, 80));
  const none = await gateway.selectCredential(env, {});
  check("classified-paid provider is excluded immediately (nothing eligible)",
    !none, JSON.stringify(none && none.provider_id));
}

// The classify endpoint needs a session; mint it through the worker with
// the SAME env the claims run against.
function mockEnvForTokens(env, db) {
  return env;
}

async function main() {
  realLog("STAGE 17 — Release-readiness security & reliability suite");

  await testRedirectSsrf();
  await testServerSideCancellation();
  await testRetryAfterAndConcurrent429();
  await testFreeOnlyNoBypass();

  console.log = realLog;
  console.error = realError;
  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
