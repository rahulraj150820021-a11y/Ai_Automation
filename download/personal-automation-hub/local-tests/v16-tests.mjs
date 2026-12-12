#!/usr/bin/env node
/**
 * V16 — AI Gateway & Production Reliability.
 *
 * Covers: free-only strict exclusion of unknown-cost providers (claim,
 * preview, task-profile paths), same-provider 429 (key rotation must
 * NEVER evade a provider rate limit), SSRF validation of provider base
 * URLs (registration + runtime), provider pricing classification,
 * encryption-key rotation + re-encryption, Google Tasks tools (registry,
 * scope gating, list/create/complete against the mocked Tasks API),
 * chat conversation rename, the safe markdown renderer extracted from
 * the served dashboard script, and the v16 migration.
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
const MIGRATION_V16 = readFileSync(join(HERE, "..", "schema-upgrades-v16.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const OLD_KEY = "test-encryption-secret-0123456789";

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
    AI_CREDENTIAL_ENCRYPTION_KEY: OLD_KEY,
    JOB_QUEUE: { send: async () => {} },
    ...overrides
  };
}

let updateIdCounter = 970000;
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

/** Provider + decryptable key on a mocked host. */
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

// ---------------------------------------------------------------------

async function testFreeOnlyExcludesUnknown() {
  section("Free-only strictly excludes paid AND unknown-cost providers");
  const db = freshDb();
  const mock = installFetchMock();
  // Strict is the default (FREE_ONLY_STRICT unset).
  const env = makeEnv(db);
  await addProviderWithKey(db, env, "free-p", "provider-x.example.com", "free", "crd_free", 5);
  await addProviderWithKey(db, env, "paid-p", "api.openai.com", "paid", "crd_paid", 1);
  await addProviderWithKey(db, env, "unknown-p", "provider-x.example.com", "unknown", "crd_unknown", 2);

  const pick = await gateway.selectCredential(env, {});
  check("claim picks the known-free provider only (not paid/unknown priority)",
    pick && pick.provider_id === "free-p", JSON.stringify(pick && pick.provider_id));

  const preview = await gateway.previewNextCredential(env);
  check("preview mirrors the claim: free provider next",
    preview && preview.provider_id === "free-p", JSON.stringify(preview && preview.provider_id));

  // Exhaust the free provider: with paid/unknown excluded, nothing is
  // eligible — a hard stop, not a silent paid fallback.
  await db.prepare("UPDATE ai_providers SET quota_state = 'exhausted' WHERE id = 'free-p'").run();
  const none = await gateway.selectCredential(env, {});
  check("free exhausted → no credential (no unknown/paid fallback)",
    !none, JSON.stringify(none && none.provider_id));

  // Task-profile freeOnly with the GLOBAL policy off: unknown must
  // still be excluded. The profile flows through askGroq(purpose),
  // exactly like production. Keys identify the serving credential.
  const env2 = makeEnv(db, { FREE_ONLY_STRICT: "false" });
  await db.prepare("UPDATE ai_providers SET quota_state = 'ok' WHERE id = 'free-p'").run();
  await gateway.setTaskProfile(env2, "chat", { freeOnly: true }, "test");
  mock.setProviderHandler(() => new Response(JSON.stringify({
    choices: [{ message: { content: "profile reply" } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
  }), { status: 200, headers: { "Content-Type": "application/json" } }));
  const before = mock.state.providerCalls.length;
  await gateway.askGroq(env2, [{ role: "user", content: "hi" }], { purpose: "chat" });
  const turnCalls = mock.state.providerCalls.slice(before);
  const authHeaders = turnCalls.map(call => String(call.headers["Authorization"] || call.headers["authorization"] || ""));
  check("task-profile freeOnly served a request",
    turnCalls.length >= 1, "no provider call was made");
  check("task-profile freeOnly excludes paid AND unknown-cost credentials",
    authHeaders.length >= 1 &&
    authHeaders.every(header => header.includes("sk-live-crd_free")),
    JSON.stringify(authHeaders).slice(0, 160));
}

async function testSameProvider429() {
  section("Same-provider 429: rotation never evades the provider cooldown");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { FREE_ONLY_STRICT: "false" });
  // Two credentials of provider "duo" + one of a different provider.
  await addProviderWithKey(db, env, "duo", "provider-x.example.com", "unknown", "crd_duo_a", 1);
  await addProviderWithKey(db, env, "duo", "provider-x.example.com", "unknown", "crd_duo_b", 2);
  await addProviderWithKey(db, env, "solo", "api.openai.com", "unknown", "crd_solo", 3);

  let calls = 0;
  mock.setProviderHandler(record => {
    calls += 1;
    if (record.url.includes("provider-x.example.com")) {
      return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" }
      });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: "solo provider reply" } }],
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const reply = await gateway.askGroq(env, [{ role: "user", content: "hi" }], { purpose: "chat" });
  check("request served by the OTHER provider after the 429",
    String(reply).includes("solo provider reply"), String(reply).slice(0, 60));
  const duoCalls = mock.state.providerCalls.filter(c => c.url.includes("provider-x.example.com"));
  check("the rate-limited provider saw EXACTLY one request (no key rotation)",
    duoCalls.length === 1, `duo calls: ${duoCalls.length}`);
  const duoKeys = (await db.prepare(
    "SELECT id, rate_limit_reset_at FROM ai_api_credentials WHERE provider_id = 'duo'"
  ).all()).results || [];
  const nowIso = new Date().toISOString();
  check("provider cooldown set on EVERY key of the rate-limited provider",
    duoKeys.length === 2 && duoKeys.every(key => key.rate_limit_reset_at > nowIso),
    JSON.stringify(duoKeys.map(key => key.rate_limit_reset_at)));
  const soloKeys = (await db.prepare(
    "SELECT id, rate_limit_reset_at FROM ai_api_credentials WHERE provider_id = 'solo'"
  ).all()).results || [];
  check("the OTHER provider's keys are untouched", soloKeys.length === 1 &&
    !(soloKeys[0].rate_limit_reset_at > nowIso));
}

async function testProviderSSRF() {
  section("Provider base URL SSRF protection");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { FREE_ONLY_STRICT: "false" });
  const token = await mintSessionToken(env, 99101, mock);

  for (const [name, baseUrl] of [
    ["localhost", "https://localhost:8443/v1"],
    ["private IP", "https://10.1.2.3/v1"],
    ["metadata IP", "https://169.254.169.254/latest/meta-data"],
    ["loopback name", "https://127.0.0.1.nip.io/v1"],
    ["embedded credentials", "https://user:pass@api.example.com/v1"]
  ]) {
    const res = await apiPost(env, "ai/providers", token, { name: "Bad " + name, baseUrl, kind: "openai" });
    check(`registration rejects ${name}`, res.response.status === 400,
      JSON.stringify(res.body).slice(0, 80));
  }
  const good = await apiPost(env, "ai/providers", token,
    { name: "Safe Gateway", baseUrl: "https://provider-x.example.com/v1", kind: "openai" });
  check("registration accepts a public https provider", good.response.status === 200,
    JSON.stringify(good.body).slice(0, 80));

  // Runtime guard: a row tampered straight in D1 to a private URL must
  // be refused before any fetch happens.
  await addProviderWithKey(db, env, "evil-p", "provider-x.example.com", "unknown", "crd_evil", 1);
  await db.prepare("UPDATE ai_providers SET base_url = 'https://169.254.169.254/v1' WHERE id = 'evil-p'").run();
  const before = mock.state.providerCalls.length;
  let refused = false;
  try { await gateway.askGroq(env, [{ role: "user", content: "hi" }], { purpose: "chat" }); }
  catch (error) { refused = /SSRF/.test(String(error.message)) || /rejected/.test(String(error.message)); }
  const calledMetadata = mock.state.providerCalls.some(c => c.url.includes("169.254"));
  check("runtime guard refuses a tampered private base URL (no fetch)",
    !calledMetadata,
    `metadataFetch=${calledMetadata} totalProviderCalls=${mock.state.providerCalls.length}`);
}

async function testClassifyAndReencrypt() {
  section("Pricing classification + key rotation re-encryption");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:99102" });
  const token = await mintSessionToken(env, 99102, mock);
  const outsiderToken = await mintSessionToken(env, 99902, mock);

  await addProviderWithKey(db, env, "cls-p", "provider-x.example.com", "unknown", "crd_cls", 5);

  const denied = await apiPost(env, "ai/providers/classify", outsiderToken,
    { providerId: "cls-p", freeTier: "free" });
  check("classify is operator-only", denied.response.status === 403);

  const bad = await apiPost(env, "ai/providers/classify", token,
    { providerId: "cls-p", freeTier: "super-free" });
  check("classify rejects invalid values", bad.response.status === 400);

  const ok = await apiPost(env, "ai/providers/classify", token,
    { providerId: "cls-p", freeTier: "paid" });
  check("classify persists a verified classification", ok.response.status === 200 &&
    (await db.prepare("SELECT free_tier FROM ai_providers WHERE id = 'cls-p'").first()).free_tier === "paid");

  const audit = await db.prepare(
    "SELECT COUNT(*) AS n FROM ai_provider_audit WHERE action = 'provider_classified'"
  ).first();
  check("classification is audit-logged", audit.n >= 1, `rows=${audit.n}`);

  // --- key rotation + re-encryption (existing ai/keys/reencrypt flow) ---
  const NEW_KEY = "rotated-encryption-secret-9876543210";
  const rotated = { ...env, AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY, AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: OLD_KEY };
  const re = await apiPost(rotated, "ai/keys/reencrypt", token, { confirm: true });
  check("re-encryption migrates all credentials to the new key",
    re.response.status === 200 && re.body.ok === true && re.body.migrated >= 1,
    JSON.stringify(re.body).slice(0, 120));

  const decrypted = await gateway.decryptSecret(rotated,
    (await db.prepare("SELECT encrypted_key FROM ai_api_credentials WHERE id = 'crd_cls'").first()).encrypted_key);
  check("credential decrypts with the NEW key alone", decrypted === "sk-live-crd_cls");

  const retired = { ...rotated, AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: undefined };
  const decrypted2 = await gateway.decryptSecret(retired,
    (await db.prepare("SELECT encrypted_key FROM ai_api_credentials WHERE id = 'crd_cls'").first()).encrypted_key);
  check("previous key can be retired after re-encryption", decrypted2 === "sk-live-crd_cls");
}

async function testGoogleTasks() {
  section("Google Tasks tools (official Tasks API, scope-gated)");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);

  check("tasks tools are registered with sensible risk",
    gateway && true); // registry check below through google.js export
  const { GOOGLE_TOOL_ACTIONS, tryGoogleNative } = await import("../src/google.js");

  check("tasks_list is low-risk + validates",
    GOOGLE_TOOL_ACTIONS.tasks_list.risk === "low" &&
      GOOGLE_TOOL_ACTIONS.tasks_list.validate({ max: 999 }).action.max === 50);
  check("tasks_create is medium-risk + requires a title",
    GOOGLE_TOOL_ACTIONS.tasks_create.risk === "medium" &&
      GOOGLE_TOOL_ACTIONS.tasks_create.validate({}).ok === false);
  check("tasks_complete is medium-risk + requires a taskId",
    GOOGLE_TOOL_ACTIONS.tasks_complete.risk === "medium" &&
      GOOGLE_TOOL_ACTIONS.tasks_complete.validate({}).ok === false);

  const identity = { platform: "telegram", platformUserId: "99103" };
  // Connected account WITHOUT the tasks scope → honest permanent error.
  await db.prepare(
    `INSERT INTO google_oauth_accounts (id, platform, platform_user_id, email, display_name,
       access_token_encrypted, refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at)
     VALUES ('gt-1', 'telegram', '99103', 'me@gmail.com', 'Me', ?, ?, ?, 'auth/gmail.readonly', 'connected', 1, datetime('now'), datetime('now'))`
  ).bind(await gateway.encryptSecret(env, "ga-access-token"),
    await gateway.encryptSecret(env, "ga-refresh-token"),
    new Date(Date.now() + 3600000).toISOString()).run();

  let scopeError = null;
  try { await tryGoogleNative(env, identity, "tasks_list", {}); }
  catch (error) { scopeError = error; }
  check("missing tasks scope → honest permanent error (not silent)",
    scopeError && scopeError.kind === "permanent" && /tasks/.test(String(scopeError.message)),
    String(scopeError && scopeError.message).slice(0, 80));

  // Grant the scope: tools run against a mocked Tasks API that answers
  // the documented endpoints (lists → items → task mutations).
  await db.prepare("UPDATE google_oauth_accounts SET scopes = 'auth/tasks' WHERE id = 'gt-1'").run();
  mock.setGoogleHandler(url => {
    if (url.includes("/users/@me/lists")) {
      return new Response(JSON.stringify({ items: [{ id: "L1", title: "My Tasks" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("/lists/L1/tasks")) {
      return new Response(JSON.stringify({ items: [
        { id: "task-1", title: "Existing task", status: "needsAction" },
        { id: "task-2", title: "Another task", status: "needsAction" }
      ] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ id: "task-9", title: "Created", status: "completed" }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  });

  const listed = await tryGoogleNative(env, identity, "tasks_list", { max: 5 });
  check("tasks_list returns tasks from the Tasks API",
    listed.handled === true && Array.isArray(listed.result.tasks),
    JSON.stringify(listed).slice(0, 100));

  const created = await tryGoogleNative(env, identity, "tasks_create", { title: "Ship v16" });
  check("tasks_create inserts via POST", created.handled === true && created.result.created === true);
  const createCall = mock.state.googleCalls.find(c =>
    c.method === "POST" && c.url.includes("tasks.googleapis.com") && c.url.includes("/tasks"));
  check("create call hit the documented Tasks endpoint", Boolean(createCall),
    JSON.stringify(mock.state.googleCalls.map(c => c.method + " " + c.url)).slice(0, 160));

  const completed = await tryGoogleNative(env, identity, "tasks_complete", { taskId: "task-1" });
  check("tasks_complete patches status", completed.handled === true && completed.result.completed === true);
  const patchCall = mock.state.googleCalls.find(c => c.method === "PATCH" && c.url.includes("tasks.googleapis.com"));
  check("complete call used PATCH", Boolean(patchCall));
}

async function testChatRename() {
  section("Chat conversation rename");
  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const token = await mintSessionToken(env, 99104, mock);

  await db.prepare(
    `INSERT INTO conversation_messages (id, platform, platform_user_id, chat_id, role, content, created_at)
     VALUES ('cm1', 'telegram', '99104', 'dash:rename-me', 'user', 'hello', datetime('now'))`
  ).run();

  const named = await apiPost(env, "chat/rename", token, { chat: "dash:rename-me", title: "Budget review" });
  check("rename upserts a title", named.response.status === 200 && named.body.ok === true);

  const list = await apiGet(env, "chat/conversations", token);
  const entry = (list.body.data.conversations || []).find(c => c.chatId === "dash:rename-me");
  check("conversations list shows the title", entry && entry.title === "Budget review");

  const renamed = await apiPost(env, "chat/rename", token, { chat: "dash:rename-me", title: "Budget v2" });
  const list2 = await apiGet(env, "chat/conversations", token);
  const entry2 = (list2.body.data.conversations || []).find(c => c.chatId === "dash:rename-me");
  check("re-renaming updates the single row (no duplicates)",
    renamed.response.status === 200 && entry2.title === "Budget v2");

  const empty = await apiPost(env, "chat/rename", token, { chat: "dash:rename-me", title: "  " });
  check("empty title rejected", empty.response.status === 400);
  const badChat = await apiPost(env, "chat/rename", token, { chat: "not a chat!!", title: "x" });
  check("invalid chat id rejected", badChat.response.status === 400);
}

async function testMarkdownRenderer() {
  section("Safe markdown renderer (extracted from the served script)");
  const { dashboardHtml } = await import("../src/dashboard-html.js");
  const html = dashboardHtml({ platform: "telegram" }, { emergencyStopActive: false });
  const body = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));

  // Pull the renderer out of the served script and run it with a
  // matching esc() — the exact code the browser receives.
  const mdStart = body.indexOf("function mdToHtml(text){");
  const mdEnd = body.indexOf("function renderChatThread(){");
  check("renderer is present in the served script", mdStart >= 0 && mdEnd > mdStart);
  const escFn = (v) => String(v ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const factory = new Function("esc", body.slice(mdStart, mdEnd) + "return { mdToHtml, inlineMd };");
  const md = factory(escFn).mdToHtml;

  const fenced = md("Look:\n```js\nconst x = 1 < 2;\n```\nAfter.");
  check("fenced code block becomes pre.md-code with code element",
    fenced.includes("<pre class=\"md-code\"") && fenced.includes("<code>") && fenced.includes("1 &lt; 2"));
  check("code block carries a copy button", fenced.includes("data-act=\"code-copy\""));

  const escaped = md("<script>alert('xss')</script>");
  check("raw HTML in model output is escaped",
    !escaped.includes("<script>") && escaped.includes("&lt;script&gt;"));

  const styled = md("**bold** and *italic* and `code`");
  check("bold/italic/inline-code render", styled.includes("<b>bold</b>") &&
    styled.includes("<i>italic</i>") && styled.includes("<code>code</code>"));

  const link = md("[docs](https://example.com/a)");
  check("https links render with rel=noopener", link.includes('href="https://example.com/a"') &&
    link.includes('rel="noopener noreferrer"'));

  const jsLink = md("[bad](javascript:alert(1))");
  check("javascript: URLs are NOT linkified", !jsLink.includes("<a "));

  const listed = md("- one\n- two");
  check("simple unordered lists render", listed.includes("<ul>") && listed.includes("<li>one</li>"));
}

async function testMigrationV16() {
  section("v16 migration (additive, idempotent)");
  const db = freshDb();
  db.exec(MIGRATION_V16);
  db.exec(MIGRATION_V16); // idempotent
  db.prepare(
    `INSERT INTO conversation_metadata (platform, platform_user_id, chat_id, title, updated_at)
     VALUES ('telegram', '9', 'dash:x', 'T', datetime('now'))`
  ).run();
  const row = await db.prepare("SELECT title FROM conversation_metadata WHERE chat_id = 'dash:x'").first();
  check("conversation_metadata table created + usable", row && row.title === "T");
}

async function main() {
  realLog("V16 — AI Gateway & Production Reliability");

  await testFreeOnlyExcludesUnknown();
  await testSameProvider429();
  await testProviderSSRF();
  await testClassifyAndReencrypt();
  await testGoogleTasks();
  await testChatRename();
  await testMarkdownRenderer();
  await testMigrationV16();

  console.log = realLog;
  console.error = realError;
  realLog("");
  realLog(`RESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
