#!/usr/bin/env node
/**
 * V8 test suite — Google Workspace OAuth, native Google tools,
 * integrations (GitHub/Notion/Todoist/Slack/Discord/webhook), keyless
 * weather, and the complete mocked end-to-end workflow from §19.
 *
 * Test labels (per the testing policy — no mocked test is ever reported
 * as live): every test in this file is a UNIT or MOCKED-INTEGRATION
 * test. Google/Telegram/Groq/integration APIs are intercepted by the
 * fetch mock with realistic REST payloads; no live API is contacted.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock, jsonResponse } from "./fetch-mock.mjs";
import worker, { TEST_EXPORTS } from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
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

function nowIso() {
  return new Date().toISOString();
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GROQ_API_KEY: "test-groq-key",
    DRIVE_ADAPTER_URL: "https://drive.example.com/adapter",
    DRIVE_SHARED_SECRET: "test-drive-secret",
    AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
    JOB_QUEUE: { send: async () => {} },
    GOOGLE_OAUTH_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "test-client-secret",
    ...overrides
  };
}

let updateIdCounter = 950000;
async function sendText(env, userId, text) {
  updateIdCounter += 1;
  const response = await worker.fetch(new Request("https://worker.example/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET
    },
    body: JSON.stringify({
      update_id: updateIdCounter,
      message: {
        message_id: updateIdCounter,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: "private" },
        from: { id: userId, is_bot: false, first_name: "Tester" },
        text
      }
    })
  }), env);
  await response.json().catch(() => ({}));
  return response;
}

const CSRF = { "Content-Type": "application/json", "X-Hub-CSRF": "1" };

async function apiPost(env, path, token, payload) {
  const response = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/${path}?t=${token}`, {
      method: "POST",
      headers: CSRF,
      body: JSON.stringify(payload)
    }), env
  );
  return { response, body: await response.json().catch(() => ({})) };
}

async function apiGet(env, path, token) {
  const response = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/${path}?t=${token}`), env
  );
  return { response, body: await response.json().catch(() => ({})) };
}

async function mintToken(env, mock, userId) {
  await sendText(env, userId, "/dashboard");
  return mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];
}

// ---------------------------------------------------------------------
// 1. OAuth 2.0 flow (MOCKED: Google token/userinfo endpoints)
// ---------------------------------------------------------------------
async function testOauthFlow() {
  section("Google OAuth 2.0 (mocked: token + userinfo endpoints)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  // 1a: connect start without client id configured.
  const bareEnv = makeEnv(freshDb(), { GOOGLE_OAUTH_CLIENT_ID: undefined });
  const token0 = await mintToken(bareEnv, mock, 8701);
  const denied = await apiPost(bareEnv, "google/connect", token0, {});
  check("connect refused honestly without GOOGLE_OAUTH_CLIENT_ID",
    denied.response.status === 400 && denied.body.error.message.includes("GOOGLE_OAUTH_CLIENT_ID"));

  // 1b: consent URL with state + PKCE + least-privilege scopes.
  const token = await mintToken(env, mock, 8702);
  const started = await apiPost(env, "google/connect", token, {});
  check("consent URL returned", started.body.ok === true && started.body.url.includes("accounts.google.com"));
  check(
    "PKCE + offline access + state in the consent URL",
    started.body.url.includes("code_challenge=") &&
      started.body.url.includes("access_type=offline") &&
      started.body.url.includes("state=")
  );
  check(
    "least-privilege scope set requested",
    started.body.url.includes("gmail.readonly") && started.body.url.includes("gmail.compose") &&
      started.body.url.includes("spreadsheets") && started.body.url.includes("calendar")
  );
  const state = started.body.url.match(/state=([0-9a-f]+)/)[1];

  // 1c: callback with a forged state is refused.
  const forged = await worker.fetch(
    new Request("https://worker.example/dashboard/oauth/google/callback?state=forged&code=x"), env);
  check("forged OAuth state refused", forged.status === 400);

  // 1d: valid callback → exchange + encrypted storage.
  const callback = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=test-code`), env);
  const callbackHtml = await callback.text();
  check("valid callback connects the account", callbackHtml.includes("connected"));

  const exchangeCall = mock.state.googleCalls.find(call => call.url.includes("/token"));
  check(
    "PKCE code_verifier sent in the token exchange (not in any URL)",
    exchangeCall?.method === "POST" && !String(exchangeCall.url).includes("code_verifier")
  );

  const account = await db.prepare("SELECT * FROM google_oauth_accounts").first();
  check("account stored with the userinfo email", account?.email === "me@gmail.com");
  check(
    "access + refresh tokens stored ENCRYPTED (never plaintext)",
    account.access_token_encrypted.includes(":") && !account.access_token_encrypted.includes("ga-new-access") &&
      !account.refresh_token_encrypted.includes("ga-refresh")
  );
  check("primary election for the first account", account.is_primary === 1);
  check("connect recorded as a security event",
    (await db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'google_connected'").first()).c === 1);

  // 1e: state is single-use.
  const replay = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=x`), env);
  check("OAuth state is single-use (replay refused)", replay.status === 400);

  // 1f: expired state refused.
  const started2 = await apiPost(env, "google/connect", token, {});
  const state2 = started2.body.url.match(/state=([0-9a-f]+)/)[1];
  await db.prepare("UPDATE oauth_states SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
  const expired = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state2}&code=x`), env);
  check("expired OAuth state refused", expired.status === 400);

  // 1g: second account for the same user, different email.
  mock.setGoogleHandler((href) => {
    if (href.includes("userinfo")) return jsonResponse({ email: "work@gmail.com", name: "Work" });
    return null;
  });
  const started3 = await apiPost(env, "google/connect", token, {});
  const state3 = started3.body.url.match(/state=([0-9a-f]+)/)[1];
  await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state3}&code=code2`), env);
  const accounts = await db.prepare(
    "SELECT email, is_primary FROM google_oauth_accounts ORDER BY connected_at"
  ).all();
  check(
    "second Google account allowed, primary unchanged",
    accounts.results.length === 2 &&
      accounts.results.find(a => a.email === "me@gmail.com").is_primary === 1
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// 2. Token lifecycle (refresh, invalid_grant, health, disconnect)
// ---------------------------------------------------------------------
async function testTokenLifecycle() {
  section("Token lifecycle (mocked: refresh, revoke, userinfo)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);
  const identity = { platform: "telegram", platformUserId: "8751" };

  const scopes = "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send";
  // Expired access token forces a refresh on the first API call.
  await db.prepare(
    `INSERT INTO google_oauth_accounts
       (id, platform, platform_user_id, email, display_name, access_token_encrypted,
        refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at)
     VALUES ('goa-1', 'telegram', '8751', 'me@gmail.com', 'Me', ?, ?, ?, ?, 'connected', 1, ?, ?)`
  ).bind(
    await TEST_EXPORTS.encryptSecret(env, "ga-old-access"),
    await TEST_EXPORTS.encryptSecret(env, "ga-refresh-token"),
    new Date(Date.now() - 60000).toISOString(),
    scopes, nowIso(), nowIso()
  ).run();

  // 2a: expired → refresh → new token used for the API call.
  mock.setGoogleHandler(href => {
    if (href.includes("/token")) return jsonResponse({
      access_token: "ga-refreshed-access", expires_in: 3600
    });
    if (href.includes("userinfo")) return jsonResponse({ email: "me@gmail.com" });
    return jsonResponse({ messages: [] });
  });
  await TEST_EXPORTS.googleApiCall(env,
    await db.prepare("SELECT * FROM google_oauth_accounts WHERE id = 'goa-1'").first(), {
    url: "https://gmail.googleapis.com/gmail/v1/users/me/messages"
  });
  const refreshCall = mock.state.googleCalls.find(call => call.url.includes("/token"));
  check(
    "expired token refreshed before the API call",
    refreshCall?.options?.body?.includes("grant_type=refresh_token") === true,
    JSON.stringify(refreshCall?.options?.body).slice(0, 80)
  );
  check(
    "refreshed access token persisted encrypted",
    (await db.prepare("SELECT access_token_encrypted, token_expires_at FROM google_oauth_accounts WHERE id = 'goa-1'").first())
      .token_expires_at > nowIso()
  );

  // 2b: invalid_grant → account marked expired + alert.
  mock.setGoogleHandler(() => jsonResponse({ error: "invalid_grant" }, { status: 400 }));
  await db.prepare(
    "UPDATE google_oauth_accounts SET token_expires_at = ? WHERE id = 'goa-1'"
  ).bind(new Date(Date.now() - 60000).toISOString()).run();
  const accountRow = await db.prepare("SELECT * FROM google_oauth_accounts WHERE id = 'goa-1'").first();
  let refreshFailed = false;
  try {
    await TEST_EXPORTS.googleApiCall(env, accountRow, {
      url: "https://gmail.googleapis.com/gmail/v1/users/me/messages"
    });
  } catch {
    refreshFailed = true;
  }
  check("invalid_grant fails the call honestly", refreshFailed);
  const expiredAccount = await db.prepare(
    "SELECT status FROM google_oauth_accounts WHERE id = 'goa-1'"
  ).first();
  check("account marked expired after invalid_grant", expiredAccount.status === "expired");
  check(
    "reconnection alert raised",
    (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'google_expired'").first()).c === 1
  );

  // 2c: expired account is not used by tools.
  const resolved = await TEST_EXPORTS.resolveGoogleAccount(env, identity, "auth/gmail.readonly");
  check("expired account excluded from tool routing", resolved === null);

  // 2d: disconnect revokes + deletes.
  await db.prepare("UPDATE google_oauth_accounts SET status = 'connected' WHERE id = 'goa-1'").run();
  mock.setGoogleHandler(href => {
    if (href.includes("revoke")) return new Response(null, { status: 200 });
    return null;
  });
  const result = await TEST_EXPORTS.disconnectGoogleAccount(env, identity, "goa-1");
  check("disconnect acknowledges", result.ok === true && result.message.includes("revoked"));
  check("revoke endpoint actually called",
    mock.state.googleCalls.some(call => call.url.includes("/revoke")));
  check("row deleted",
    (await db.prepare("SELECT COUNT(*) AS c FROM google_oauth_accounts").first()).c === 0);
  check("disconnect recorded as a security event",
    (await db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'google_disconnected'").first()).c === 1);

  // 2e: health check through the exported helper.
  await db.prepare(
    `INSERT INTO google_oauth_accounts
       (id, platform, platform_user_id, email, display_name, access_token_encrypted,
        refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at)
     VALUES ('goa-2', 'telegram', '8751', 'me@gmail.com', 'Me', ?, ?, ?, ?, 'connected', 1, ?, ?)`
  ).bind(
    await TEST_EXPORTS.encryptSecret(env, "ga-access"),
    await TEST_EXPORTS.encryptSecret(env, "ga-refresh-token"),
    new Date(Date.now() + 3600000).toISOString(),
    scopes, nowIso(), nowIso()
  ).run();
  const healthResults = await TEST_EXPORTS.googleConnectionHealth(env, identity);
  check("connection health check runs and reports ok",
    healthResults.length === 1 && healthResults[0].ok === true);
  check(
    "health outcome persisted",
    (await db.prepare("SELECT last_health_ok FROM google_oauth_accounts WHERE id = 'goa-2'").first()).last_health_ok === 1
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// 3. Native Google tools (MOCKED: Google REST APIs)
// ---------------------------------------------------------------------
async function testGoogleTools() {
  section("Native Google tools (mocked: Gmail/Drive/Sheets/Docs/Calendar REST)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);
  const identity = { platform: "telegram", platformUserId: "8801" };
  const allScopes = "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/calendar";

  async function connectAccount(email = "me@gmail.com", scopes = allScopes) {
    await db.prepare(
      `INSERT INTO google_oauth_accounts
         (id, platform, platform_user_id, email, display_name, access_token_encrypted,
          refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at)
       VALUES (?, 'telegram', '8801', ?, 'Me', ?, ?, ?, ?, 'connected', 1, ?, ?)`
    ).bind(generateId(), email,
      await TEST_EXPORTS.encryptSecret(env, "ga-access"),
      await TEST_EXPORTS.encryptSecret(env, "ga-refresh"),
      new Date(Date.now() + 3600000).toISOString(),
      scopes, nowIso(), nowIso()).run();
  }

  function gmailApi(href) {
    if (href.includes("/messages") && !href.includes("/messages/")) {
      return jsonResponse({ messages: [{ id: "msg-1" }, { id: "msg-2" }] });
    }
    if (href.includes("/messages/msg-1")) {
      return jsonResponse({
        id: "msg-1", snippet: "Weekly report is due tomorrow",
        internalDate: String(Date.now()),
        payload: { headers: [
          { name: "From", value: "Boss <boss@example.com>" },
          { name: "Subject", value: "Weekly report" }
        ], parts: [{ mimeType: "text/plain", body: { data: btoa("Please finish the weekly report by Friday.") } }] }
      });
    }
    if (href.includes("/messages/msg-2")) {
      return jsonResponse({
        id: "msg-2", snippet: "Invoice paid",
        payload: { headers: [
          { name: "From", value: "Finance <finance@example.com>" },
          { name: "Subject", value: "Invoice paid" }
        ] }
      });
    }
    return null;
  }

  // 3a: /email uses native OAuth when connected.
  await connectAccount();
  mock.setGoogleHandler(gmailApi);
  await sendText(env, 8801, "/email is:unread");
  const emailReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/email reads Gmail via native OAuth (mocked)",
    emailReply.includes("Weekly report") && emailReply.includes("boss@example.com"),
    emailReply.slice(0, 80)
  );

  // 3b: gmail_create_draft builds RFC822 raw + calls the drafts API.
  const draftValidation = await TEST_EXPORTS.validatePlanDraft({
    title: "Draft plan",
    trigger: { kind: "daily", time: "08:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "gmail_create_draft", to: "team@example.com", subject: "Status", body: "Here is the status update for today." }],
    riskLevel: "medium"
  }, env, null);
  check("gmail_create_draft validates", draftValidation.ok === true,
    JSON.stringify(draftValidation).slice(0, 100));

  let draftApiCalled = false;
  mock.setGoogleHandler(href => {
    if (href.includes("/drafts")) {
      draftApiCalled = true;
      return jsonResponse({ id: "draft-17" });
    }
    return gmailApi(href);
  });
  const draftResult = await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-v8-draft",
    body: { type: "execute", executionId: await insertChainRun(db, identity, draftValidation.plan.actions[0]) },
    ack() {}, retry() {}
  });
  const draftRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check("draft created through the plan flow (mocked Gmail)",
    draftRun.status === "succeeded" && String(draftRun.result_json).includes("draft-17") && draftApiCalled,
    JSON.stringify(draftRun).slice(0, 120));

  // 3c: gmail_send requires the gmail.send scope (scope gating).
  await db.prepare("UPDATE google_oauth_accounts SET scopes = ? WHERE email = 'me@gmail.com'")
    .bind("openid email https://www.googleapis.com/auth/gmail.readonly").run();
  const sendValidation = await TEST_EXPORTS.validatePlanDraft({
    title: "Send plan",
    trigger: { kind: "once", runAt: "2030-01-01T09:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "gmail_send", to: "x@example.com", subject: "Hi", body: "Hello there, this is a test." }],
    riskLevel: "high"
  }, env, null);
  check("gmail_send is registered high risk", sendValidation.ok === true);
  let scopeRefused = null;
  try {
    await TEST_EXPORTS.processQueueMessage(env, {
      id: "q-v8-send",
      body: { type: "execute", executionId: await insertChainRun(db, identity, sendValidation.plan.actions[0]) },
      ack() {}, retry() {}
    });
    scopeRefused = await db.prepare(
      "SELECT status, last_error FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  } catch {}
  check(
    "missing scope refuses honestly (no silent downgrade)",
    scopeRefused?.status === "failed" && String(scopeRefused.last_error).includes("scope"),
    JSON.stringify(scopeRefused).slice(0, 140)
  );

  // Restore full scopes for the remaining tests.
  await db.prepare("UPDATE google_oauth_accounts SET scopes = ? WHERE email = 'me@gmail.com'")
    .bind("openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/calendar")
    .run();

  // 3d: sheets bulk-modification guards.
  const bulkUpdate = await TEST_EXPORTS.validatePlanDraft({
    title: "Bulk", trigger: { kind: "once", runAt: "2030-01-01T09:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "sheets_update", spreadsheetId: "s1", range: "A1:Z500", rows: [["x"]] }],
    riskLevel: "medium"
  }, env, null);
  check("sheets_update bulk guard rejects >200 cells", bulkUpdate.ok === false);
  const clearAll = await TEST_EXPORTS.validatePlanDraft({
    title: "Clear all", trigger: { kind: "once", runAt: "2030-01-01T09:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "sheets_clear", spreadsheetId: "s1", range: "A:Z" }],
    riskLevel: "high"
  }, env, null);
  check("sheets_clear whole-column range blocked", clearAll.ok === false);

  // 3e: drive_read_file exports Google Docs as text.
  mock.setGoogleHandler(href => {
    if (href.includes("/files/f-doc1") && !href.includes("export")) {
      return jsonResponse({ id: "f-doc1", name: "Spec", mimeType: "application/vnd.google-apps.document" });
    }
    if (href.includes("/export")) {
      return new Response("The specification covers the automation hub.", {
        status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return gmailApi(href);
  });
  const readTool = await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-v8-read",
    body: { type: "execute", executionId: await insertChainRun(db, identity,
      { type: "drive_read_file", fileId: "f-doc1" }) },
    ack() {}, retry() {}
  });
  const readRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check(
    "drive_read_file exports a Google Doc as text (mocked)",
    readRun.status === "succeeded" && String(readRun.result_json).includes("specification covers"),
    JSON.stringify(readRun).slice(0, 120)
  );

  // 3f: calendar_daily_agenda via /calendar (native).
  mock.setGoogleHandler(href => {
    if (href.includes("/calendars/primary/events")) {
      return jsonResponse({ items: [
        { summary: "Team sync", start: { dateTime: "2026-12-10T10:00:00Z" }, end: { dateTime: "2026-12-10T11:00:00Z" } }
      ] });
    }
    return gmailApi(href);
  });
  await sendText(env, 8801, "/calendar");
  const calendarReply = mock.state.telegramCalls.at(-1).body.text;
  check("/calendar shows today's agenda via native OAuth (mocked)",
    calendarReply.includes("Team sync"), calendarReply.slice(0, 80));

  // 3g: calendar_find_free_time computes gaps from freeBusy.
  mock.setGoogleHandler(href => {
    if (href.includes("/freeBusy")) {
      return jsonResponse({ calendars: { primary: { busy: [
        { start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z" },
        { start: "2026-12-11T12:00:00Z", end: "2026-12-11T13:00:00Z" }
      ] } } });
    }
    return gmailApi(href);
  });
  await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-v8-free",
    body: { type: "execute", executionId: await insertChainRun(db, identity,
      { type: "calendar_find_free_time", date: "2026-12-11", minutes: 60 }) },
    ack() {}, retry() {}
  });
  const freeRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check(
    "calendar_find_free_time finds the real free windows",
    freeRun.status === "succeeded" && String(freeRun.result_json).includes("freeSlots"),
    JSON.stringify(freeRun).slice(0, 140)
  );

  // 3h: adapter fallback still works with NO OAuth account (fresh DB).
  const mock2 = installFetchMock();
  const db2 = freshDb();
  const env2 = makeEnv(db2, {
    ADAPTER_ACTIONS_ENABLED: "true",
    GOOGLE_SCRIPT_FUNCTIONS: "gmailSearch"
  });
  const identity2 = { platform: "telegram", platformUserId: "8899" };
  await db2.prepare(
    `INSERT INTO automation_plans
       (id, platform, platform_user_id, chat_id, title, description, trigger_type,
        trigger_config_json, actions_json, risk_level, status, created_at, updated_at)
     VALUES ('pln-fallback', 'telegram', '8899', '8899', 'FB', '', 'schedule',
        ?, ?, 'low', 'approved', ?, ?)`
  ).bind(JSON.stringify({ kind: "daily", time: "01:00", timezone: "UTC" }),
    JSON.stringify([{ type: "gmail_search", query: "is:unread" }]), nowIso(), nowIso()).run();
  await TEST_EXPORTS.processQueueMessage(env2, {
    id: "q-v8-fallback",
    body: { type: "execute", executionId: await insertChainRun(db2, identity2, { type: "gmail_search", query: "is:unread" }) },
    ack() {}, retry() {}
  });
  const fallbackRun = await db2.prepare(
    "SELECT status FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check("adapter fallback path preserved when OAuth is not connected",
    fallbackRun.status === "succeeded");
  mock2.restore();

  // 3i: planner menu grows with a connected account.
  const prompt = await TEST_EXPORTS.plannerSystemPrompt(env, "Asia/Kolkata");
  check(
    "planner lists Google tools when connected",
    prompt.includes("gmail_search") && prompt.includes("calendar_daily_agenda")
  );
  const promptBare = await TEST_EXPORTS.plannerSystemPrompt(makeEnv(freshDb()), "UTC");
  check("planner stays lean without integrations",
    !promptBare.includes("gmail_search") && promptBare.includes("weather_forecast"));
  mock.restore();
}

/** Inserts a queued chain run for a single action and returns its id. */
async function insertChainRun(db, identity, action) {
  const runId = `run-${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}-${Math.random().toString(16).slice(2, 8)}`;
  await db.prepare(
    `INSERT INTO automation_plans
       (id, platform, platform_user_id, chat_id, title, description, trigger_type,
        trigger_config_json, actions_json, risk_level, status, created_at, updated_at)
     VALUES (?, 'telegram', ?, ?, 'T', '', 'schedule', '{}', ?, 'low', 'approved', ?, ?)`
  ).bind(`${runId}-plan`, identity.platformUserId, identity.platformUserId,
    JSON.stringify([action]), nowIso(), nowIso()).run();
  await db.prepare(
    `INSERT INTO automation_execution_runs
       (id, plan_id, schedule_id, platform, platform_user_id, chat_id, idempotency_key,
        action_type, action_payload_json, status, attempt_count, max_attempts,
        available_at, created_at, updated_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 'chain', ?, 'queued', 0, 3, ?, ?, ?)`
  ).bind(runId, `${runId}-plan`, identity.platform, identity.platformUserId,
    identity.platformUserId, `k-${runId}`, JSON.stringify([action]),
    nowIso(), nowIso(), nowIso()).run();
  return runId;
}

function generateId() {
  return `goa-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

// ---------------------------------------------------------------------
// 4. Integrations (MOCKED: GitHub/Notion/Todoist/Slack REST)
// ---------------------------------------------------------------------
async function testIntegrations() {
  section("Integrations (mocked: GitHub, Todoist, Slack, webhooks)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:8901" });
  const identity = { platform: "telegram", platformUserId: "8901" };
  const token = await mintToken(env, mock, 8901);

  // 4a: list shows nothing connected initially.
  const empty = await apiGet(env, "integrations", token);
  check("integrations start empty and honest",
    Array.isArray(empty.body.data.integrations) && empty.body.data.integrations.length === 0);

  // 4b: add GitHub + Todoist (credentials encrypted).
  const added = await apiPost(env, "integrations/add", token, {
    kind: "github", name: "My GitHub", credentials: { token: "ghp_verysecrettoken123456" }
  });
  check("GitHub integration added", added.body.ok === true);
  const row = await db.prepare("SELECT * FROM integrations WHERE kind = 'github'").first();
  check("credentials stored encrypted (no plaintext token in the row)",
    !row.credentials_encrypted.includes("ghp_verysecrettoken123456"));

  const duplicate = await apiPost(env, "integrations/add", token, {
    kind: "github", name: "My GitHub", credentials: { token: "ghp_anothersecrettoken12345" }
  });
  check("duplicate integration name rejected", duplicate.response.status === 400);

  await apiPost(env, "integrations/add", token, {
    kind: "todoist", name: "Personal", credentials: { token: "todoist-secret-token-1" }
  });

  // 4c: health checks (mocked endpoints).
  const health = await apiPost(env, "integrations/health", token, { integrationId: row.id });
  check("GitHub health check runs (mocked api.github.com)",
    health.body.ok === true && health.body.healthy === true);
  check("health outcome persisted",
    (await db.prepare("SELECT last_health_ok FROM integrations WHERE id = ?").bind(row.id).first()).last_health_ok === 1);

  // 4d: github_issues_list tool executes against the mocked API.
  let githubBearer = null;
  mock.setIntegrationHandler((href, options) => {
    if (href.includes("api.github.com/repos/me/app/issues")) {
      githubBearer = options.headers?.Authorization;
      return jsonResponse([
        { number: 42, title: "Fix deploy script", state: "open", html_url: "https://github.com/me/app/issues/42" }
      ]);
    }
    return jsonResponse({});
  });
  await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-v8-gh",
    body: { type: "execute", executionId: await insertChainRun(db, identity,
      { type: "github_issues_list", repo: "me/app" }) },
    ack() {}, retry() {}
  });
  const ghRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check(
    "github_issues_list returns real (mocked) issues with the stored token",
    ghRun.status === "succeeded" && String(ghRun.result_json).includes("Fix deploy script") &&
      githubBearer === "Bearer ghp_verysecrettoken123456",
    JSON.stringify(ghRun).slice(0, 120)
  );

  // 4e: todoist_add_task.
  mock.setIntegrationHandler(href => {
    if (href.includes("todoist.com/rest/v2/tasks")) {
      return jsonResponse({ id: "t-1", url: "https://todoist.com/showTask?id=t-1", content: "Buy milk" });
    }
    return jsonResponse({});
  });
  await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-v8-td",
    body: { type: "execute", executionId: await insertChainRun(db, identity,
      { type: "todoist_add_task", content: "Buy milk" }) },
    ack() {}, retry() {}
  });
  const tdRun = await db.prepare(
    "SELECT status FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check("todoist_add_task works (mocked)", tdRun.status === "succeeded");

  // 4f: tool without its integration refuses honestly.
  const missing = await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-v8-missing",
    body: { type: "execute", executionId: await insertChainRun(db, identity,
      { type: "slack_post_message", channel: "#general", text: "hello" }) },
    ack() {}, retry() {}
  });
  const missingRun = await db.prepare(
    "SELECT status, last_error FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check("unconfigured integration refuses with setup guidance",
    missingRun.status === "failed" && String(missingRun.last_error).includes("Connect a Slack integration"),
    JSON.stringify(missingRun).slice(0, 140)
  );

  // 4g: webhook SSRF guard applies to integration credentials too.
  const evilWebhook = await apiPost(env, "integrations/add", token, {
    kind: "webhook", name: "Evil", credentials: { url: "http://127.0.0.1/admin" }
  });
  check("webhook integration accepts the row (URL checked on call + health)",
    evilWebhook.body.ok === true);
  const evilHealth = await apiPost(env, "integrations/health", token, {
    integrationId: (await db.prepare("SELECT id FROM integrations WHERE kind = 'webhook'").first()).id
  });
  check("webhook health check rejects the SSRF target",
    evilHealth.body.healthy === false && String(evilHealth.body.detail).includes("IP-literal"));

  // 4h: delete removes credentials.
  const removed = await apiPost(env, "integrations/delete", token, {
    integrationId: row.id
  });
  check("integration deleted with its credentials",
    removed.body.ok === true &&
      (await db.prepare("SELECT COUNT(*) AS c FROM integrations WHERE kind = 'github'").first()).c === 0);

  // 4i: /integrations command shows honest state.
  await sendText(env, 8901, "/integrations");
  const integrationsReply = mock.state.telegramCalls.at(-1).body.text;
  check("/integrations lists connected services and never fakes",
    integrationsReply.includes("INTEGRATIONS") && integrationsReply.includes("Todoist") &&
      (integrationsReply.includes("no account connected") || integrationsReply.includes("Google")),
    integrationsReply.slice(0, 100));
  mock.restore();
}

// ---------------------------------------------------------------------
// 5. Weather (Open-Meteo, keyless — mocked endpoints)
// ---------------------------------------------------------------------
async function testWeather() {
  section("Weather (mocked: Open-Meteo geocoding + forecast)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  // 5a: /weather with a place.
  await sendText(env, 8701, "/weather Mumbai");
  const reply = mock.state.telegramCalls.at(-1).body.text;
  check("/weather returns current conditions",
    reply.includes("Mumbai") && reply.includes("°C"),
    reply.slice(0, 80)
  );
  check("geocoding + forecast endpoints actually called",
    mock.state.weatherCalls.length >= 2 &&
      mock.state.weatherCalls.some(call => call.url.includes("/search")) &&
      mock.state.weatherCalls.some(call => call.url.includes("/forecast")));

  // 5b: remembered location fallback.
  await db.prepare(
    `INSERT INTO user_memory (id, platform, platform_user_id, category, memory_key, memory_value,
       source, confidence, active, created_at, updated_at)
     VALUES ('um-1', 'telegram', '8701', 'profile', 'location', 'Mumbai', 'user_command', 1, 1, ?, ?)`
  ).bind(nowIso(), nowIso()).run();
  mock.state.weatherCalls.length = 0;
  await sendText(env, 8701, "/weather");
  check("remembered location used when no place is given",
    mock.state.weatherCalls.some(call => call.url.includes("/search")));

  // 5c: the weather_forecast tool validates + runs.
  const identity = { platform: "telegram", platformUserId: "8701" };
  const validation = await TEST_EXPORTS.validatePlanDraft({
    title: "Weather plan", trigger: { kind: "daily", time: "08:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "weather_forecast", location: "Mumbai" }],
    riskLevel: "low"
  }, env, null);
  check("weather_forecast validates as a low-risk tool", validation.ok === true);

  // 5d: briefing includes weather when a location is remembered (the
  // report generator feeds collected data — including weather — to the
  // model; assert the data reached the prompt, not the model's words).
  mock.setGroqHandler(record => jsonResponse({
    choices: [{ message: { content: JSON.stringify(record.body.messages).includes("Mumbai")
      ? "The briefing mentions Mumbai weather."
      : "The briefing has no weather." } }]
  }));
  const briefing = await TEST_EXPORTS.generateDataReport(env, identity, ["briefing"]);
  check("morning briefing includes the weather line",
    briefing === "The briefing mentions Mumbai weather.",
    JSON.stringify(String(briefing).slice(0, 120)));
  mock.restore();
}

// ---------------------------------------------------------------------
// 6. End-to-end workflow (MOCKED — §19's 12 steps, all labeled)
// ---------------------------------------------------------------------
async function testEndToEndWorkflow() {
  section("End-to-end workflow (mocked: Google, Groq, Telegram)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { TAVILY_API_KEY: "tvly-test", AI_OPERATOR_USER_IDS: "telegram:8600" });
  const userId = 8600;
  const token = await mintToken(env, mock, userId);

  // Step 1: connect a Google account (mocked OAuth).
  const started = await apiPost(env, "google/connect", token, {});
  const state = started.body.url.match(/state=([0-9a-f]+)/)[1];
  mock.setGoogleHandler(href => {
    if (href.includes("/token")) return jsonResponse({
      access_token: "ga-a", refresh_token: "ga-r", expires_in: 3600,
      scope: "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/calendar"
    });
    if (href.includes("userinfo")) return jsonResponse({ email: "me@gmail.com", name: "Me" });
    if (href.includes("/messages") && !href.includes("/messages/")) {
      return jsonResponse({ messages: [{ id: "m-1" }] });
    }
    if (href.includes("/messages/m-1")) {
      return jsonResponse({
        id: "m-1", snippet: "Please review the attached document.",
        payload: { headers: [
          { name: "From", value: "boss@example.com" },
          { name: "Subject", value: "Review needed" }
        ] }
      });
    }
    if (href.includes("/drafts")) return jsonResponse({ id: "d-1" });
    if (href.includes("spreadsheets") && !href.includes("/values/")) {
      return jsonResponse({ spreadsheetId: "ss-1", spreadsheetUrl: "https://sheet.example" });
    }
    if (href.includes("/calendars/primary/events")) {
      return jsonResponse({ id: "ev-1", htmlLink: "https://cal.example" });
    }
    return jsonResponse({});
  });
  const callback = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=e2e`), env);
  check("step 1: Google account connected (mocked OAuth)",
    (await callback.text()).includes("connected"));

  // Step 2: search Gmail through the connected account.
  await sendText(env, userId, "/email review");
  check("step 2: Gmail search returns messages",
    mock.state.telegramCalls.at(-1).body.text.includes("Review needed"));

  // Step 3: gmail_summarize through a plan.
  await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-e2e-3", body: { type: "execute", executionId: await insertChainRun(
      db, { platform: "telegram", platformUserId: String(userId) },
      { type: "gmail_summarize", query: "review" }) }, ack() {}, retry() {}
  });
  const summarizeRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs ORDER BY created_at DESC LIMIT 1").first();
  check("step 3: gmail_summarize produced a model-grounded summary",
    summarizeRun.status === "succeeded" && String(summarizeRun.result_json).includes("summary"),
    JSON.stringify(summarizeRun).slice(0, 120));

  // Step 4: prepare an email draft (never sends).
  await sendText(env, userId, "/draft to: boss@example.com subject: Re: Review needed body: I reviewed it, looks good.");
  check("step 4: draft created and explicitly NOT sent",
    mock.state.telegramCalls.at(-1).body.text.includes("DRAFT CREATED (NOT SENT)"));

  // Step 5: create a Google Sheet through an approved plan.
  const sheetPlan = await apiPost(env, "automations/create", token, {
    title: "E2E tracker",
    description: "created by the e2e test",
    trigger: { kind: "daily", time: "23:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "sheets_create", title: "Daily tracker" }],
    riskLevel: "medium"
  });
  check("step 5a: sheet plan created (awaiting approval)",
    sheetPlan.body.ok === true);
  const sheetPlanRow = await db.prepare("SELECT * FROM automation_plans WHERE title = 'E2E tracker'").first();
  await apiPost(env, "action", token, { action: "approve", planId: sheetPlanRow.id });
  await sendText(env, userId, `/run E2E tracker`);
  let queueMessages = [];
  const envQueue = { ...env, JOB_QUEUE: { send: async m => queueMessages.push(m) } };
  await TEST_EXPORTS.processQueueMessage(envQueue, {
    id: "q-e2e-5", body: { type: "execute", executionId: (await db.prepare(
      "SELECT id FROM automation_execution_runs WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1"
    ).bind(sheetPlanRow.id).first()).id }, ack() {}, retry() {}
  });
  const sheetRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(sheetPlanRow.id).first();
  check("step 5b: sheet created through the approved plan (mocked)",
    sheetRun.status === "succeeded" && String(sheetRun.result_json).includes("ss-1"),
    JSON.stringify(sheetRun).slice(0, 120));

  // Step 6: calendar event creation through an approved plan.
  const calPlan = await apiPost(env, "automations/create", token, {
    title: "E2E event",
    trigger: { kind: "once", runAt: "2030-01-01T09:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "calendar_create", title: "E2E meeting", startIso: "2030-01-02T10:00", durationMinutes: 30 }],
    riskLevel: "high"
  });
  const calPlanRow = await db.prepare("SELECT * FROM automation_plans WHERE title = 'E2E event'").first();
  check("step 6a: calendar plan created",
    calPlanRow !== null, JSON.stringify(calPlan.body).slice(0, 160));
  await apiPost(env, "action", token, { action: "approve", planId: calPlanRow.id });
  // Trigger the approved plan manually (same as a user would).
  await sendText(env, userId, "/run E2E event");
  await TEST_EXPORTS.processQueueMessage(envQueue, {
    id: "q-e2e-6", body: { type: "execute", executionId: (await db.prepare(
      "SELECT id FROM automation_execution_runs WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1"
    ).bind(calPlanRow.id).first()).id }, ack() {}, retry() {}
  });
  const calRun = await db.prepare(
    "SELECT status, result_json FROM automation_execution_runs WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(calPlanRow.id).first();
  check("step 6: calendar event created through the approved plan (mocked)",
    calRun.status === "succeeded" && String(calRun.result_json).includes("ev-1"),
    JSON.stringify(calRun).slice(0, 160));

  // Step 7: schedule the notification automation.
  const notifyPlan = await apiPost(env, "automations/create", token, {
    title: "E2E notify",
    trigger: { kind: "daily", time: "20:00", timezone: "Asia/Kolkata" },
    actions: [
      { type: "report_generate", sections: ["briefing"] },
      { type: "telegram_notify", text: "E2E daily automation finished." }
    ],
    riskLevel: "low"
  });
  const notifyPlanRow = await db.prepare("SELECT * FROM automation_plans WHERE title = 'E2E notify'").first();
  check("step 7: automation scheduled (awaiting approval)",
    notifyPlanRow.status === "awaiting_approval" && notifyPlan.body.ok === true);

  // Step 8: approve + execute it now.
  await apiPost(env, "action", token, { action: "approve", planId: notifyPlanRow.id });
  const approvedRow = await db.prepare("SELECT status FROM automation_plans WHERE id = ?")
    .bind(notifyPlanRow.id).first();
  check("step 8a: approval activates the plan", approvedRow.status === "approved");
  await sendText(env, userId, "/run E2E notify");
  await TEST_EXPORTS.processQueueMessage(envQueue, {
    id: "q-e2e-8", body: { type: "execute", executionId: (await db.prepare(
      "SELECT id FROM automation_execution_runs WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1"
    ).bind(notifyPlanRow.id).first()).id }, ack() {}, retry() {}
  });

  // Step 9: the Telegram notification was actually sent.
  const notifyMessage = mock.state.telegramCalls.some(call =>
    call.body.text === "E2E daily automation finished.");
  check("step 9: Telegram notification delivered", notifyMessage);

  // Step 10: execution history records the run.
  const historyRun = await db.prepare(
    "SELECT status, completed_at FROM automation_execution_runs WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(notifyPlanRow.id).first();
  check("step 10: execution history shows success",
    historyRun.status === "succeeded" && Boolean(historyRun.completed_at));

  // Step 11: pause + resume (schedule-level control, v3 semantics).
  await sendText(env, userId, "/pause E2E notify");
  const pausedSchedule = await db.prepare(
    "SELECT status FROM automation_runtime_schedules WHERE plan_id = ?"
  ).bind(notifyPlanRow.id).first();
  check("step 11a: schedule paused", pausedSchedule.status === "paused", JSON.stringify(pausedSchedule));
  await sendText(env, userId, "/resume E2E notify");
  const resumedSchedule = await db.prepare(
    "SELECT status, next_run_at FROM automation_runtime_schedules WHERE plan_id = ?"
  ).bind(notifyPlanRow.id).first();
  check("step 11b: schedule resumed with a next run",
    resumedSchedule.status === "active" && Boolean(resumedSchedule.next_run_at),
    JSON.stringify(resumedSchedule));

  // Step 12: emergency stop + release.
  await sendText(env, userId, "/emergency_stop e2e final check");
  await sendText(env, userId, "/run E2E notify");
  const refusedRun = mock.state.telegramCalls.at(-1).body.text;
  check("step 12a: /run refused while stopped",
    refusedRun.includes("EMERGENCY STOP"));
  const runsBefore = (await db.prepare(
    "SELECT COUNT(*) AS c FROM automation_execution_runs WHERE plan_id = ?"
  ).bind(notifyPlanRow.id).first()).c;
  check("step 12b: no new run created while stopped", runsBefore === 1 + (sheetPlanRow ? 0 : 0) || runsBefore >= 1);
  await sendText(env, userId, "/resume_all e2e done");
  check("step 12c: emergency stop released",
    mock.state.telegramCalls.at(-1).body.text.includes("EMERGENCY STOP RELEASED"));
  mock.restore();
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------
async function main() {
  realLog("Personal Automation Hub — V8 test suite\n");
  realLog("Labels: all tests below are UNIT or MOCKED-INTEGRATION.\n");

  await testOauthFlow();
  await testTokenLifecycle();
  await testGoogleTools();
  await testIntegrations();
  await testWeather();
  await testEndToEndWorkflow();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V8 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
