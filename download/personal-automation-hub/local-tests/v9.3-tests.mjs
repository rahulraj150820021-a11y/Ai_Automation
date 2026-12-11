#!/usr/bin/env node
/**
 * V9.3 test suite — encryption-key rotation completion.
 *
 * v9.3 closes the API-key rotation gap found in the v9.2 audit:
 * decryptSecretWithKey ignored its encryptionKey argument, so the
 * documented rotation procedure (AI_CREDENTIAL_ENCRYPTION_KEY +
 * AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS, SECURITY.md) could never
 * decrypt stored keys after a rotation — the whole AI gateway would
 * break until every key was re-entered by hand. v9.3 fixes the
 * fallback and adds the missing re-encryption migration
 * (reencryptAllCredentials) plus its surfaces: the dashboard endpoint
 * ai/keys/reencrypt and the /rotate_keys operator command.
 *
 * Covers:
 *  1. The fixed previous-key fallback (the defect's regression test).
 *  2. Bulk re-encryption migration: old-key rows migrate, plaintexts
 *     are preserved, the audit row is written.
 *  3. Idempotency (second run migrates nothing).
 *  4. Failure isolation: a corrupt envelope is reported, never
 *     deleted, and never blocks the other rows.
 *  5. Dashboard endpoint auth (operator gate, CSRF, confirm).
 *  6. /rotate_keys Telegram command auth and honest reporting.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import { addCredential, decryptSecret, decryptSecretWithKey, encryptSecret, reencryptAllCredentials } from "../src/gateway.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const OLD_KEY = "test-encryption-secret-0123456789";
const NEW_KEY = "rotated-encryption-secret-9876543210";
const PLAINTEXT_A = "gsk_v93_first_secret_key_abcdef123456";
const PLAINTEXT_B = "gsk_v93_second_secret_key_abcdef654321";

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

let updateIdCounter = 930000;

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

/** Creates a dashboard session link by running the real /dashboard command. */
async function mintSessionToken(env, userId, mock) {
  await sendTelegramMessage(env, { chatId: userId, userId, text: "/dashboard" });
  const match = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/);
  return match ? match[1] : null;
}

const CSRF = { "Content-Type": "application/json", "X-Hub-CSRF": "1" };

async function apiPost(env, path, token, payload, extraHeaders = {}) {
  const response = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/${path}?t=${token}`, {
      method: "POST",
      headers: { ...CSRF, ...extraHeaders },
      body: JSON.stringify(payload)
    }), env
  );
  return { response, body: await response.json().catch(() => ({})) };
}

function lastTelegramText(mock) {
  return mock.state.telegramCalls.at(-1)?.body?.text || "";
}

// ---------------------------------------------------------------------
// 1. The fixed previous-key fallback (regression test for the defect)
// ---------------------------------------------------------------------
async function testKeyRotationFallback() {
  section("Key-rotation fallback (the v9.2 defect, fixed)");

  const oldEnv = { AI_CREDENTIAL_ENCRYPTION_KEY: OLD_KEY };
  const envelope = await encryptSecret(oldEnv, PLAINTEXT_A);

  check("sanity: current-key encrypt/decrypt round-trips", await decryptSecret(oldEnv, envelope) === PLAINTEXT_A);

  // THE DEFECT: decryptSecretWithKey ignored its encryptionKey argument
  // and always derived the key from env.AI_CREDENTIAL_ENCRYPTION_KEY, so
  // the PREVIOUS-key fallback was dead code. It must honor its argument.
  const rotatedEnv = { AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY };
  const decryptedWithOldKeyParam = await decryptSecretWithKey(rotatedEnv, envelope, OLD_KEY).catch(() => null);
  check("decryptSecretWithKey honors its explicit key argument (was the defect)", decryptedWithOldKeyParam === PLAINTEXT_A);

  const withPrevious = { AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY, AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: OLD_KEY };
  check("decryptSecret falls back to PREVIOUS after rotation", await decryptSecret(withPrevious, envelope) === PLAINTEXT_A);

  const withoutPrevious = { AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY };
  const noFallback = await decryptSecret(withoutPrevious, envelope).then(() => "no-error", error => error.message);
  check("without PREVIOUS the rotated env fails closed", noFallback !== "no-error");

  const wrongPrevious = { AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY, AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS: "wrong-previous-secret-abcdefgh" };
  const wrongResult = await decryptSecret(wrongPrevious, envelope).then(() => "no-error", error => error.message);
  check("a wrong PREVIOUS secret does not decrypt either", wrongResult !== "no-error");
}

// ---------------------------------------------------------------------
// 2. Bulk re-encryption migration
// ---------------------------------------------------------------------
async function testReencryptMigration() {
  section("reencryptAllCredentials — migration");

  const db = freshDb();
  const env = makeEnv(db);

  const first = await addCredential(env, { providerId: "groq", name: "Main key", apiKey: PLAINTEXT_A, priority: 10 }, "test");
  const second = await addCredential(env, { providerId: "groq", name: "Backup key", apiKey: PLAINTEXT_B, priority: 20 }, "test");
  check("two credentials stored under the old key", first.ok === true && second.ok === true);

  // Rotate the secret: NEW key active, OLD key as PREVIOUS.
  env.AI_CREDENTIAL_ENCRYPTION_KEY = NEW_KEY;
  env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = OLD_KEY;

  const result = await reencryptAllCredentials(env, "test");
  check("migration reports ok with both keys migrated",
    result.ok === true && result.total === 2 && result.migrated === 2 && result.unchanged === 0,
    JSON.stringify(result));

  const rows = await db.prepare("SELECT encrypted_key FROM ai_api_credentials ORDER BY priority").all();
  const newOnlyEnv = { AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY };
  const firstPlain = await decryptSecretWithKey(newOnlyEnv, rows.results[0].encrypted_key, NEW_KEY).catch(() => null);
  const secondPlain = await decryptSecretWithKey(newOnlyEnv, rows.results[1].encrypted_key, NEW_KEY).catch(() => null);
  check("after migration both rows decrypt with the NEW key alone",
    firstPlain === PLAINTEXT_A && secondPlain === PLAINTEXT_B);

  const audit = await db.prepare(
    "SELECT details_json FROM ai_provider_audit WHERE action = 'credentials_reencrypted' ORDER BY created_at DESC LIMIT 1"
  ).first();
  const details = audit ? JSON.parse(audit.details_json) : null;
  check("audit row records the migration counts",
    details !== null && details.total === 2 && details.migrated === 2 && details.failed === 0,
    audit ? audit.details_json : "no audit row");

  // Idempotency: nothing left to migrate.
  const again = await reencryptAllCredentials(env, "test");
  check("second run is a no-op (idempotent)",
    again.ok === true && again.migrated === 0 && again.unchanged === 2,
    JSON.stringify(again));
}

// ---------------------------------------------------------------------
// 3. Failure isolation: corrupt envelopes are reported, not deleted
// ---------------------------------------------------------------------
async function testReencryptFailureIsolation() {
  section("reencryptAllCredentials — failure isolation");

  const db = freshDb();
  const env = makeEnv(db);
  await addCredential(env, { providerId: "groq", name: "Good key", apiKey: PLAINTEXT_A, priority: 10 }, "test");

  // A row no key can decrypt (corrupt envelope planted directly).
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, default_model,
        priority, enabled, status, created_at, updated_at)
     VALUES ('crd_corrupt', 'groq', 'Corrupt key', 'gsk_••••••••dead', 'v1:AAAA:BBBB',
             NULL, 30, 1, 'untested', ?, ?)`
  ).bind(new Date().toISOString(), new Date().toISOString()).run();

  env.AI_CREDENTIAL_ENCRYPTION_KEY = NEW_KEY;
  env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = OLD_KEY;

  const result = await reencryptAllCredentials(env, "test");
  check("corrupt row: ok=false, good row migrated, corrupt row failed",
    result.ok === false && result.total === 2 && result.migrated === 1 && result.unchanged === 0 && result.failed.length === 1,
    JSON.stringify(result));
  check("the failure names the row without deleting it",
    result.failed[0]?.id === "crd_corrupt" && result.failed[0]?.name === "Corrupt key" && typeof result.failed[0]?.reason === "string");

  const untouched = await db.prepare("SELECT encrypted_key FROM ai_api_credentials WHERE id = 'crd_corrupt'").first();
  check("corrupt envelope left exactly as it was", untouched.encrypted_key === "v1:AAAA:BBBB");

  const rows = await db.prepare("SELECT encrypted_key FROM ai_api_credentials WHERE id != 'crd_corrupt'").all();
  const plain = await decryptSecretWithKey({ AI_CREDENTIAL_ENCRYPTION_KEY: NEW_KEY }, rows.results[0].encrypted_key, NEW_KEY).catch(() => null);
  check("the good row still decrypted to the right plaintext", plain === PLAINTEXT_A);
}

// ---------------------------------------------------------------------
// 4. Dashboard endpoint ai/keys/reencrypt
// ---------------------------------------------------------------------
async function testReencryptEndpoint() {
  section("Dashboard endpoint ai/keys/reencrypt");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:9301" });
  await addCredential(env, { providerId: "groq", name: "Rotating key", apiKey: PLAINTEXT_A, priority: 10 }, "test");

  const operatorToken = await mintSessionToken(env, 9301, mock);
  check("operator session minted", typeof operatorToken === "string" && operatorToken.length === 64);

  // Non-operator session is refused.
  const outsiderToken = await mintSessionToken(env, 9399, mock);
  const outsider = await apiPost(env, "ai/keys/reencrypt", outsiderToken, { confirm: true });
  check("non-operator gets 403", outsider.response.status === 403 && outsider.body.ok === false);

  // Missing CSRF header is refused.
  const noCsrf = await apiPost(env, "ai/keys/reencrypt", operatorToken, { confirm: true }, { "X-Hub-CSRF": "" });
  check("missing CSRF header is refused", noCsrf.response.status === 403 || noCsrf.response.status === 400);

  // Operator without confirm gets instructions, nothing runs.
  const unconfirmed = await apiPost(env, "ai/keys/reencrypt", operatorToken, {});
  check("confirm: true is required before anything runs",
    unconfirmed.response.status === 400 && unconfirmed.body.ok === false && /confirm/.test(unconfirmed.body.error?.message || unconfirmed.body.error || ""));

  // Rotate the secret, then run the migration through the endpoint.
  env.AI_CREDENTIAL_ENCRYPTION_KEY = NEW_KEY;
  env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = OLD_KEY;
  const confirmed = await apiPost(env, "ai/keys/reencrypt", operatorToken, { confirm: true });
  check("operator + confirm migrates the key",
    confirmed.response.status === 200 && confirmed.body.ok === true && confirmed.body.migrated === 1 && confirmed.body.total === 1,
    JSON.stringify(confirmed.body));
}

// ---------------------------------------------------------------------
// 5. Telegram command /rotate_keys
// ---------------------------------------------------------------------
async function testRotateKeysCommand() {
  section("Telegram command /rotate_keys");

  const db = freshDb();
  const mock = installFetchMock();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:9401" });
  await addCredential(env, { providerId: "groq", name: "Chat key", apiKey: PLAINTEXT_A, priority: 10 }, "test");

  await sendTelegramMessage(env, { chatId: 9499, userId: 9499, text: "/rotate_keys confirm" });
  check("non-operator is refused",
    /Only configured operators/.test(lastTelegramText(mock)), "got: " + JSON.stringify(lastTelegramText(mock)).slice(0, 140));

  await sendTelegramMessage(env, { chatId: 9401, userId: 9401, text: "/rotate_keys" });
  const usage = lastTelegramText(mock);
  check("operator without confirm gets usage instructions only",
    /ROTATE KEYS/.test(usage) && /To proceed, send/.test(usage) && !/KEY ROTATION COMPLETE/.test(usage));

  env.AI_CREDENTIAL_ENCRYPTION_KEY = NEW_KEY;
  env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = OLD_KEY;

  await sendTelegramMessage(env, { chatId: 9401, userId: 9401, text: "/rotate_keys confirm" });
  const done = lastTelegramText(mock);
  check("operator + confirm reports completion with counts",
    /KEY ROTATION COMPLETE/.test(done) && /Re-encrypted: 1/.test(done) && /Total keys: 1/.test(done), "got: " + JSON.stringify(done).slice(0, 140));
  check("success message tells the operator the PREVIOUS secret can be removed",
    /You can now remove/.test(done));

  // A corrupt row is reported honestly, never as success.
  await db.prepare(
    `INSERT INTO ai_api_credentials
       (id, provider_id, name, masked_hint, encrypted_key, default_model,
        priority, enabled, status, created_at, updated_at)
     VALUES ('crd_chatbad', 'groq', 'Broken chat key', 'gsk_••••••••badf', 'v1:CCCC:DDDD',
             NULL, 40, 1, 'untested', ?, ?)`
  ).bind(new Date().toISOString(), new Date().toISOString()).run();
  env.AI_CREDENTIAL_ENCRYPTION_KEY = "third-rotation-secret-0000000000111111";
  env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = NEW_KEY;

  await sendTelegramMessage(env, { chatId: 9401, userId: 9401, text: "/rotate_keys confirm" });
  const partial = lastTelegramText(mock);
  check("corrupt row is reported honestly, not claimed as success",
    /could not be re-encrypted/.test(partial) && /Broken chat key/.test(partial) && !/You can now remove/.test(partial));

  const stillThere = await db.prepare("SELECT encrypted_key FROM ai_api_credentials WHERE id = 'crd_chatbad'").first();
  check("corrupt row untouched by the chat command too", stillThere.encrypted_key === "v1:CCCC:DDDD");
}

// ---------------------------------------------------------------------

async function main() {
  realLog("V9.3 — encryption-key rotation completion");

  await testKeyRotationFallback();
  await testReencryptMigration();
  await testReencryptFailureIsolation();
  await testReencryptEndpoint();
  await testRotateKeysCommand();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V9.3 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
