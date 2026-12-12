#!/usr/bin/env node
/**
 * V11 test suite — Google OAuth repair (the "cannot connect Google from
 * the dashboard" failure) plus regression tests for every confirmed bug.
 *
 *  1. PKCE root cause: the v8 code generated TWO PKCE pairs (the stored
 *     verifier could never match the code_challenge sent to Google, so
 *     every live token exchange failed with invalid_grant). Proven fixed
 *     by deriving the challenge from the stored verifier and comparing.
 *  2. Full mocked OAuth lifecycle: start → consent URL → callback →
 *     encrypted D1 persistence → account discovery → dashboard status.
 *  3. State security: single-use (replay rejected), TTL, XSS-escaped
 *     callback HTML.
 *  4. Structured, secret-free error codes for invalid_grant /
 *     redirect_uri_mismatch / invalid_client.
 *  5. Scope normalization: exact token matching, never substring.
 *  6. Token lifecycle: refresh never overwrites the stored refresh token,
 *     invalid_grant marks the account expired, concurrent refreshes are
 *     deduplicated.
 *  7. Dashboard: connect endpoint, setup checklist, no token leakage.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import {
  escapeHtmlText, getGoogleAccessToken, googleScopesGranted,
  normalizeGoogleScope, resolveGoogleAccount, startGoogleOAuth
} from "../src/google.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const CLIENT_ID = "test-google-client-id.apps.googleusercontent.com";
const CLIENT_SECRET = "test-google-client-secret";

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

function makeEnv(db) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GROQ_API_KEY: "test-groq-key",
    GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
    AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
    JOB_QUEUE: { send: async () => {} }
  };
}

let updateIdCounter = 990000;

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

/** base64url(SHA-256(verifier)) — what Google recomputes at exchange. */
async function pkceChallengeOf(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------------------------------------------------------------------
async function testPkceRootCause() {
  section("PKCE root cause — verifier/challenge must be ONE pair");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const identity = { platform: "telegram", platformUserId: "99101" };

  const start = await startGoogleOAuth(env, identity, "https://worker.example");
  check("start returns the consent URL", start.ok === true && /accounts\.google\.com/.test(start.url));

  const params = new URL(start.url).searchParams;
  const state = params.get("state");
  const challenge = params.get("code_challenge");
  const stateRow = await db.prepare("SELECT * FROM oauth_states WHERE state = ?").bind(state).first();

  check("single-use state persisted bound to the user",
    Boolean(stateRow) && stateRow.platform_user_id === "99101" &&
    Date.parse(stateRow.expires_at) > Date.now());
  check("S256 challenge method declared", params.get("code_challenge_method") === "S256");
  check("consent URL requests the full least-privilege scope set",
    params.get("scope").includes("gmail.readonly") && params.get("scope").includes("auth/calendar"));
  check("redirect URI points at the worker callback",
    params.get("redirect_uri") === "https://worker.example/dashboard/oauth/google/callback");
  check("client id passed", params.get("client_id") === CLIENT_ID);

  // THE regression: the stored verifier must reproduce the challenge
  // that was sent to Google. The v8 code generated two DIFFERENT pairs,
  // so every live exchange failed with invalid_grant.
  const derived = await pkceChallengeOf(stateRow.code_verifier);
  check("ROOT CAUSE fixed: stored verifier reproduces the sent code_challenge",
    derived === challenge,
    `stored→${derived.slice(0, 12)}… sent→${challenge.slice(0, 12)}…`);
}

// ---------------------------------------------------------------------
async function testFullLifecycle() {
  section("Full OAuth lifecycle (mocked Google)");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const userId = 99201;
  const identity = { platform: "telegram", platformUserId: String(userId) };

  const start = await startGoogleOAuth(env, identity, "https://worker.example");
  const state = new URL(start.url).searchParams.get("state");

  const callback = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=test-auth-code`), env);
  const html = await callback.text();
  check("callback completes and reports the connected account",
    callback.status === 200 && /connected/i.test(html) && html.includes("me@gmail.com"),
    `status ${callback.status}`);

  const account = await db.prepare(
    "SELECT * FROM google_oauth_accounts WHERE platform_user_id = ?"
  ).bind(String(userId)).first();
  check("account persisted with canonical scopes",
    Boolean(account) && account.status === "connected" &&
    account.scopes.includes("https://www.googleapis.com/auth/gmail.readonly"));
  check("tokens stored encrypted (never plaintext)",
    account.access_token_encrypted.startsWith("v1:") &&
    account.refresh_token_encrypted.startsWith("v1:") &&
    !account.access_token_encrypted.includes("ga-new-access"));

  const security = await db.prepare(
    "SELECT COUNT(*) AS c FROM security_events WHERE kind = 'google_connected'"
  ).first();
  check("connection audited as a security event", security.c === 1);

  const raw = JSON.stringify(account);
  check("no raw access/refresh token material in the stored row",
    !raw.includes("ga-new-access") && !raw.includes("ga-refresh"));

  // Dashboard status after connect (the "did it actually connect?" view).
  const token = await mintSessionToken(env, userId, mock);
  const status = await apiGet(env, "oauth", token);
  const d = status.body.data;
  check("dashboard sees the connected account + checklist fields",
    d.accounts.length === 1 && d.accounts[0].email === "me@gmail.com" &&
    d.configured === true && d.clientSecretConfigured === true &&
    typeof d.redirectUri === "string");
  check("dashboard response leaks no tokens",
    !JSON.stringify(d).includes("ga-new-access") && !JSON.stringify(d).includes("ga-refresh"));
}

// ---------------------------------------------------------------------
async function testStateSecurity() {
  section("State security + callback XSS");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const identity = { platform: "telegram", platformUserId: "99301" };

  const start = await startGoogleOAuth(env, identity, "https://worker.example");
  const state = new URL(start.url).searchParams.get("state");

  const first = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=c1`), env);
  await first.text();
  const replay = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=c2`), env);
  const replayHtml = await replay.text();
  check("state is single-use (replay rejected)",
    replay.status === 400 && /invalid or expired/i.test(replayHtml));

  const fresh = await startGoogleOAuth(env, identity, "https://worker.example");
  const state2 = new URL(fresh.url).searchParams.get("state");
  await db.prepare("UPDATE oauth_states SET expires_at = ? WHERE state = ?")
    .bind(new Date(Date.now() - 60000).toISOString(), state2).run();
  const expired = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state2}&code=c3`), env);
  check("expired state rejected", expired.status === 400);

  const xss = await worker.fetch(
    new Request("https://worker.example/dashboard/oauth/google/callback?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E"), env);
  const xssHtml = await xss.text();
  check("untrusted error param is HTML-escaped (no XSS)",
    xss.status === 400 && !xssHtml.includes("<script>alert(1)</script>") &&
    xssHtml.includes("&lt;script&gt;"));

  const badParams = await worker.fetch(
    new Request("https://worker.example/dashboard/oauth/google/callback?state=only"), env);
  check("missing code rejected with a clear code",
    badParams.status === 400 && (await badParams.text()).includes("GOOGLE_OAUTH_CALLBACK_INVALID"));
}

// ---------------------------------------------------------------------
async function testStructuredErrors() {
  section("Structured, secret-free OAuth errors");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);

  const noSecret = makeEnv(freshDb());
  noSecret.GOOGLE_OAUTH_CLIENT_SECRET = "";
  const refused = await startGoogleOAuth(noSecret, { platform: "telegram", platformUserId: "u" }, "https://worker.example");
  check("missing client secret is caught BEFORE the consent screen",
    refused.ok === false && /GOOGLE_OAUTH_CLIENT_SECRET/.test(refused.error));

  // invalid_grant at the exchange (e.g. revoked/expired code)
  mock.setGoogleHandler(href => {
    if (href.includes("/token")) {
      return new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400, headers: { "Content-Type": "application/json" }
      });
    }
    return null;
  });
  const start = await startGoogleOAuth(env, { platform: "telegram", platformUserId: "99401" }, "https://worker.example");
  const state = new URL(start.url).searchParams.get("state");
  const invalidGrant = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state}&code=stale`), env);
  const igHtml = await invalidGrant.text();
  check("invalid_grant → structured code + reconnection action",
    invalidGrant.status === 400 && igHtml.includes("GOOGLE_OAUTH_INVALID_GRANT") &&
    /again from the dashboard/i.test(igHtml));

  // redirect_uri_mismatch
  mock.setGoogleHandler(href => {
    if (href.includes("/token")) {
      return new Response(JSON.stringify({ error: "redirect_uri_mismatch" }), {
        status: 400, headers: { "Content-Type": "application/json" }
      });
    }
    return null;
  });
  const start2 = await startGoogleOAuth(env, { platform: "telegram", platformUserId: "99401" }, "https://worker.example");
  const state2 = new URL(start2.url).searchParams.get("state");
  const mismatch = await worker.fetch(
    new Request(`https://worker.example/dashboard/oauth/google/callback?state=${state2}&code=c`), env);
  const mmHtml = await mismatch.text();
  check("redirect mismatch → code + Google Cloud Console action",
    mmHtml.includes("GOOGLE_OAUTH_REDIRECT_MISMATCH") && /Google Cloud Console/.test(mmHtml));
  check("no client secret ever appears in error output",
    !igHtml.includes(CLIENT_SECRET) && !mmHtml.includes(CLIENT_SECRET));
}

// ---------------------------------------------------------------------
async function testScopeNormalization() {
  section("Scope normalization — exact token matching");

  check("alias normalizes to the canonical URL",
    normalizeGoogleScope("auth/gmail.readonly") === "https://www.googleapis.com/auth/gmail.readonly");
  check("canonical passes through unchanged",
    normalizeGoogleScope("https://www.googleapis.com/auth/calendar") === "https://www.googleapis.com/auth/calendar");
  check("bare openid/email kept as-is",
    normalizeGoogleScope("email") === "email");

  const canonicalSet = "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly";
  check("granted alias matches stored canonical scope",
    googleScopesGranted(canonicalSet, "auth/gmail.readonly") === true);
  check("SUBSTRING TRAP CLOSED: calendar.readonly does NOT satisfy auth/calendar",
    googleScopesGranted(canonicalSet, "auth/calendar") === false,
    "substring matching would have allowed this");
  check("comma/space separated stored scopes both parse",
    googleScopesGranted("a, b, c", "b") === true);
  check("unrelated scope rejected",
    googleScopesGranted(canonicalSet, "https://www.googleapis.com/auth/gmail.send") === false);

  // resolveGoogleAccount honors exact matching + canonical missing scope.
  const db = freshDb();
  const env = makeEnv(db);
  const identity = { platform: "telegram", platformUserId: "99501" };
  const now = new Date().toISOString();
  const { encryptSecret } = await import("../src/gateway.js");
  await db.prepare(
    `INSERT INTO google_oauth_accounts
       (id, platform, platform_user_id, email, display_name, access_token_encrypted,
        refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at)
     VALUES ('goa_t1', 'telegram', '99501', 'me@gmail.com', 'Me', ?, ?, ?, ?, 'connected', 1, ?, ?)`
  ).bind(
    await encryptSecret(env, "tok"), await encryptSecret(env, "ref"),
    new Date(Date.now() + 3600000).toISOString(), canonicalSet, now, now
  ).run();

  const okAccount = await resolveGoogleAccount(env, identity, "auth/gmail.readonly");
  check("resolveGoogleAccount returns the account when the exact scope is granted",
    okAccount && okAccount.email === "me@gmail.com");
  const missing = await resolveGoogleAccount(env, identity, "auth/gmail.send");
  check("missing scope reported canonically (no silent access)",
    missing && missing.missingScope === "https://www.googleapis.com/auth/gmail.send");
}

// ---------------------------------------------------------------------
async function testTokenLifecycle() {
  section("Token lifecycle — refresh, expiry, races");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const identity = { platform: "telegram", platformUserId: "99601" };
  const now = new Date().toISOString();
  const { encryptSecret } = await import("../src/gateway.js");

  await db.prepare(
    `INSERT INTO google_oauth_accounts
       (id, platform, platform_user_id, email, display_name, access_token_encrypted,
        refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at)
     VALUES ('goa_t2', 'telegram', '99601', 'me@gmail.com', 'Me', ?, ?, ?, 'openid email', 'connected', 1, ?, ?)`
  ).bind(
    await encryptSecret(env, "old-access"), await encryptSecret(env, "stored-refresh"),
    new Date(Date.now() - 1000).toISOString(), now, now // already expired
  ).run();

  const account = await db.prepare("SELECT * FROM google_oauth_accounts WHERE id = 'goa_t2'").first();
  const token = await getGoogleAccessToken(env, account);
  check("expired token refreshes via the mocked token endpoint",
    token === "ga-new-access");
  const refreshedRow = await db.prepare("SELECT * FROM google_oauth_accounts WHERE id = 'goa_t2'").first();
  check("refresh response WITHOUT refresh_token never clears the stored one",
    (await import("../src/gateway.js")).decryptSecret !== undefined &&
    refreshedRow.refresh_token_encrypted === account.refresh_token_encrypted &&
    (await (await import("../src/gateway.js")).decryptSecret(env, refreshedRow.refresh_token_encrypted)) === "stored-refresh");

  // In-flight dedup: two parallel refreshes hit the token endpoint once.
  await db.prepare("UPDATE google_oauth_accounts SET token_expires_at = ? WHERE id = 'goa_t2'")
    .bind(new Date(Date.now() - 1000).toISOString()).run();
  const before = mock.state.googleCalls.filter(c => c.url.includes("/token")).length;
  const account2 = await db.prepare("SELECT * FROM google_oauth_accounts WHERE id = 'goa_t2'").first();
  const [t1, t2] = await Promise.all([
    getGoogleAccessToken(env, account2),
    getGoogleAccessToken(env, account2)
  ]);
  const tokenCalls = mock.state.googleCalls.filter(c => c.url.includes("/token")).length;
  check("concurrent refreshes share one in-flight call (race guard)",
    t1 === t2 && tokenCalls - before === 1,
    `calls: ${tokenCalls - before}`);

  // invalid_grant on refresh → account marked expired + alert.
  mock.setGoogleHandler(href => {
    if (href.includes("/token")) {
      return new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400, headers: { "Content-Type": "application/json" }
      });
    }
    return null;
  });
  await db.prepare("UPDATE google_oauth_accounts SET token_expires_at = ? WHERE id = 'goa_t2'")
    .bind(new Date(Date.now() - 1000).toISOString()).run();
  const account3 = await db.prepare("SELECT * FROM google_oauth_accounts WHERE id = 'goa_t2'").first();
  let refreshError = null;
  try { await getGoogleAccessToken(env, account3); } catch (error) { refreshError = error; }
  const expiredRow = await db.prepare("SELECT status FROM google_oauth_accounts WHERE id = 'goa_t2'").first();
  check("invalid_grant marks the account expired",
    refreshError && /invalid_grant/.test(String(refreshError.message)) &&
    expiredRow.status === "expired");
  const alert = await db.prepare(
    "SELECT COUNT(*) AS c FROM alerts WHERE dedupe_key = 'google-expired:goa_t2'"
  ).first();
  check("reconnection alert raised", alert.c >= 1);
}

// ---------------------------------------------------------------------
async function testDashboardConnect() {
  section("Dashboard connect endpoint");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db);
  const token = await mintSessionToken(env, 99701, mock);

  const connect = await apiPost(env, "google/connect", token, {});
  check("POST google/connect returns the consent URL",
    connect.response.status === 200 && connect.body.ok === true &&
    connect.body.url.includes("accounts.google.com"));
  const url = new URL(connect.body.url);
  check("connect URL carries state + PKCE challenge (never the verifier)",
    url.searchParams.get("state") && url.searchParams.get("code_challenge") &&
    !connect.body.url.includes("verifier"));
  check("connect response leaks no client secret",
    !JSON.stringify(connect.body).includes(CLIENT_SECRET));
}

// ---------------------------------------------------------------------

async function main() {
  realLog("V11 — Google OAuth repair");

  await testPkceRootCause();
  await testFullLifecycle();
  await testStateSecurity();
  await testStructuredErrors();
  await testScopeNormalization();
  await testTokenLifecycle();
  await testDashboardConnect();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V11 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
