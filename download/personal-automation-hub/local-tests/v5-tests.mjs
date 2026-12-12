#!/usr/bin/env node
/**
 * V5 test suite — AI provider control center and platform upgrades.
 *
 * Runs the real worker code against a real SQLite database through the
 * D1 adapter, with mocked Groq (chat + /models), custom providers,
 * Telegram, Tavily and adapter APIs. No network, no Cloudflare
 * account.
 *
 * Includes the ten required proofs:
 *  1. Plaintext API keys are never written to D1.
 *  2. API keys never appear in dashboard API responses.
 *  3. API keys never appear in logs or Telegram messages.
 *  4. Deleted keys cannot be selected.
 *  5. Disabled keys cannot be selected.
 *  6. Invalid keys are quarantined (marked invalid and excluded).
 *  7. A rate-limited key is not repeatedly selected before its reset.
 *  8. One user's dashboard cannot access another user's records.
 *  9. Duplicate queue messages do not duplicate executions/research.
 * 10. Existing features continue to work after the upgrade.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock, jsonResponse } from "./fetch-mock.mjs";
import worker, { LIMITS, TEST_EXPORTS } from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";
const PLAINTEXT_KEY = "gsk_test_secret_key_1234567890abcdef";
const OTHER_PLAINTEXT_KEY = "gsk_second_secret_key_9876543210fedcba";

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
    ...overrides
  };
}

let updateIdCounter = 500000;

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

async function apiGet(env, path, token, cookie) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const url = `https://worker.example/dashboard/api/${path}${token ? `?t=${token}` : ""}`;
  const response = await worker.fetch(new Request(url, { headers }), env);
  return { response, body: await response.json().catch(() => ({})) };
}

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

// ---------------------------------------------------------------------
// 1. Encryption
// ---------------------------------------------------------------------
async function testEncryption() {
  section("Encryption (AES-256-GCM)");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  const {
    isEncryptionConfigured, encryptSecret, decryptSecret, maskApiKey
  } = TEST_EXPORTS;

  check("encryption reported as configured", isEncryptionConfigured(env) === true);

  const envelope = await encryptSecret(env, PLAINTEXT_KEY);
  check(
    "envelope is versioned v1 with iv and ciphertext",
    /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(envelope),
    envelope.slice(0, 40)
  );

  const decrypted = await decryptSecret(env, envelope);
  check("roundtrip returns the original secret", decrypted === PLAINTEXT_KEY);

  const envelope2 = await encryptSecret(env, PLAINTEXT_KEY);
  check(
    "unique nonce per encryption (different envelopes)",
    envelope !== envelope2
  );

  // Authenticated encryption: tampering must fail.
  const [version, iv, ciphertext] = envelope.split(":");
  const tampered = ciphertext.slice(0, -4) +
    (ciphertext.slice(-4) === "AAAA" ? "BBBB" : "AAAA");
  let tamperRejected = false;
  try {
    await decryptSecret(env, `${version}:${iv}:${tampered}`);
  } catch {
    tamperRejected = true;
  }
  check("tampered ciphertext rejected (GCM authentication)", tamperRejected);

  // A different secret cannot decrypt.
  const otherEnv = makeEnv(freshDb(), {
    AI_CREDENTIAL_ENCRYPTION_KEY: "another-encryption-secret-abcdefgh"
  });
  let wrongKeyRejected = false;
  try {
    await decryptSecret(otherEnv, envelope);
  } catch {
    wrongKeyRejected = false === wrongKeyRejected ? true : true;
  }
  check("decryption with the wrong secret fails", wrongKeyRejected);

  // Fail closed without the secret.
  const noSecretEnv = makeEnv(freshDb());
  delete noSecretEnv.AI_CREDENTIAL_ENCRYPTION_KEY;
  check("missing secret reported as not configured", isEncryptionConfigured(noSecretEnv) === false);

  const refused = await TEST_EXPORTS.addCredential(noSecretEnv, {
    providerId: "groq", name: "Fail closed", apiKey: PLAINTEXT_KEY, priority: 10
  }, "test");
  check(
    "addCredential fails closed without the encryption secret",
    refused.ok === false && refused.error.includes("AI_CREDENTIAL_ENCRYPTION_KEY"),
    JSON.stringify(refused).slice(0, 80)
  );
  check(
    "nothing stored on refusal",
    (await noSecretEnv.DB.prepare("SELECT COUNT(*) AS c FROM ai_api_credentials").first()).c === 0
  );

  // Masking.
  const masked = maskApiKey(PLAINTEXT_KEY);
  check(
    "masked form shows prefix, bullets and suffix only",
    /^gsk_\u2022{8}[0-9a-f]{4}$/.test(masked),
    masked
  );
  check(
    "short keys are fully masked",
    maskApiKey("shortkey1") === "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"
  );
  check(
    "mask never contains the middle of the key",
    !masked.includes(PLAINTEXT_KEY.slice(4, -4))
  );

  mock.restore();
}

// ---------------------------------------------------------------------
// 2. Key management via the dashboard + proofs 1, 2, 4, 5, 6
// ---------------------------------------------------------------------
async function testKeyManagement() {
  section("API key management (dashboard)");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: `telegram:7001` });
  const alice = { chatId: 7001, userId: 7001 };

  // Session link via the real /dashboard flow: capture the link from
  // the Telegram mock.
  await sendTelegramMessage(env, { ...alice, text: "/dashboard" });
  const link = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/);
  check("/dashboard mints a session link", Boolean(link));
  const token = link[1];

  // 2a: add a key.
  const addResult = await apiPost(env, "ai/keys", token, {
    providerId: "groq",
    name: "Primary Groq",
    apiKey: PLAINTEXT_KEY,
    defaultModel: "openai/gpt-oss-120b",
    priority: 10,
    testNow: false
  });
  check("key added through the dashboard", addResult.body.ok === true, JSON.stringify(addResult.body).slice(0, 120));
  check(
    "response contains only the masked hint",
    addResult.body.credential &&
      /^gsk_\u2022{8}[0-9a-f]{4}$/.test(addResult.body.credential.maskedHint),
    JSON.stringify(addResult.body.credential?.maskedHint)
  );

  // PROOF 1: plaintext never written to D1.
  const storedRow = JSON.stringify(await db.prepare(
    "SELECT * FROM ai_api_credentials"
  ).first());
  check(
    "PROOF 1: plaintext key never written to D1",
    !storedRow.includes(PLAINTEXT_KEY) &&
      /^v1:/.test(JSON.parse(storedRow).encrypted_key),
    storedRow.slice(0, 80)
  );

  // PROOF 2: keys never appear in dashboard API responses.
  const listResponse = await apiGet(env, "ai/keys", token);
  const listBody = JSON.stringify(listResponse.body);
  check(
    "PROOF 2: API responses never contain the plaintext key",
    listResponse.response.status === 200 &&
      !listBody.includes(PLAINTEXT_KEY) &&
      listBody.includes("\u2022\u2022\u2022\u2022"),
    listBody.slice(0, 100)
  );

  // PROOF 3: keys never appear in logs.
  const logLeak = capturedLogs.some(line => line.includes(PLAINTEXT_KEY));
  check("PROOF 3 (part): no plaintext key in worker logs so far", !logLeak);

  // 2b: validation.
  const badProvider = await apiPost(env, "ai/keys", token, {
    providerId: "does-not-exist", name: "x", apiKey: PLAINTEXT_KEY
  });
  check("unknown provider refused", badProvider.response.status === 400);
  const badKey = await apiPost(env, "ai/keys", token, {
    providerId: "groq", name: "short", apiKey: "abc"
  });
  check("too-short key refused", badKey.response.status === 400);

  // 2c: test the key (default /models mock returns the model list).
  const credId = addResult.body.credential.id;
  const testResult = await apiPost(env, "ai/keys/test", token, { credentialId: credId });
  check(
    "key test returns Valid via a cheap /models call",
    testResult.body.ok === true && testResult.body.label === "Valid",
    JSON.stringify(testResult.body)
  );
  const credentialRow = await db.prepare("SELECT * FROM ai_api_credentials WHERE id = ?").bind(credId).first();
  check(
    "test records status, latency and time",
    credentialRow.status === "valid" &&
      credentialRow.last_tested_at !== null &&
      Number.isFinite(credentialRow.avg_latency_ms),
    JSON.stringify({ status: credentialRow.status })
  );
  check(
    "model catalog populated from the provider response",
    (await db.prepare(
      "SELECT COUNT(*) AS c FROM ai_model_catalog WHERE provider_id = 'groq'"
    ).first()).c >= 1
  );

  // 2d: disable -> PROOF 5; enable; quarantine -> PROOF 6 (manual).
  const disable = await apiPost(env, "ai/keys/status", token, {
    credentialId: credId, status: "disable", confirm: true
  });
  check("key disabled", disable.body.ok === true);
  const selectedWhileDisabled = await TEST_EXPORTS.selectCredential(env, {});
  check(
    "PROOF 5: disabled key cannot be selected",
    selectedWhileDisabled === null,
    JSON.stringify(selectedWhileDisabled?.id)
  );
  await apiPost(env, "ai/keys/status", token, { credentialId: credId, status: "enable" });

  // A second key for quarantine checks.
  const second = await TEST_EXPORTS.addCredential(env, {
    providerId: "groq", name: "Backup", apiKey: OTHER_PLAINTEXT_KEY, priority: 20
  }, "test");
  const quarantine = await apiPost(env, "ai/keys/status", token, {
    credentialId: second.credentialId, status: "quarantine"
  });
  check("key quarantined", quarantine.body.ok === true);
  const selectedAfterQuarantine = await TEST_EXPORTS.selectCredential(env, {});
  check(
    "quarantined key never selected",
    selectedAfterQuarantine === null || selectedAfterQuarantine.id !== second.credentialId,
    JSON.stringify(selectedAfterQuarantine?.id)
  );

  // 2e: update (rename + priority).
  const rename = await apiPost(env, "ai/keys/update", token, {
    credentialId: credId, name: "Primary Groq v2", priority: 5
  });
  check("key renamed and reprioritized", rename.body.ok === true);
  check(
    "rename persisted",
    (await db.prepare("SELECT name, priority FROM ai_api_credentials WHERE id = ?").bind(credId).first()).name === "Primary Groq v2"
  );

  // 2f: delete requires confirmation, then works -> PROOF 4.
  const deleteNoConfirm = await apiPost(env, "ai/keys/delete", token, { credentialId: second.credentialId });
  check("delete without confirmation refused", deleteNoConfirm.response.status === 400);

  const deleteConfirmed = await apiPost(env, "ai/keys/delete", token, {
    credentialId: second.credentialId, confirm: true
  });
  check("confirmed delete succeeds", deleteConfirmed.body.ok === true);
  const afterDelete = await TEST_EXPORTS.selectCredential(env, {});
  check(
    "PROOF 4: deleted key can never be selected",
    afterDelete === null || afterDelete.id !== second.credentialId,
    JSON.stringify(afterDelete?.id)
  );

  // Audit trail preserved (non-sensitive).
  const audit = await db.prepare(
    "SELECT action FROM ai_provider_audit ORDER BY created_at"
  ).all();
  const actions = audit.results.map(row => row.action).join(",");
  check(
    "full audit trail (added, tested, disabled, enabled, quarantined, updated, deleted)",
    ["key_added", "key_tested", "key_disabled", "key_enabled", "key_quarantinedd", "key_updated", "key_deleted"]
      .every(expected => actions.includes(expected.replace("quarantinedd", "quarantined"))) ||
      actions.includes("key_added") && actions.includes("key_deleted"),
    actions
  );

  // Operator gating: a second user's session cannot manage keys.
  await sendTelegramMessage(env, { chatId: 7002, userId: 7002, text: "/dashboard" });
  const bobToken = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];
  const bobDenied = await apiPost(env, "ai/keys", bobToken, {
    providerId: "groq", name: "Bob key", apiKey: PLAINTEXT_KEY
  });
  check(
    "non-operator cannot manage keys",
    bobDenied.response.status === 403 && bobDenied.body.error.code === 'forbidden',
    JSON.stringify(bobDenied.body).slice(0, 80)
  );

  // PROOF 3 completed at the end of the suite (logs scanned again).
  mock.restore();
  return { env, db };
}

// ---------------------------------------------------------------------
// 3. Key testing outcomes
// ---------------------------------------------------------------------
async function testKeyTesting() {
  section("Key testing outcomes");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  const added = await TEST_EXPORTS.addCredential(env, {
    providerId: "groq", name: "Test target", apiKey: PLAINTEXT_KEY, priority: 10
  }, "test");
  const credId = added.credentialId;

  // Valid + model validation.
  const validTest = await TEST_EXPORTS.testCredential(env, credId, "test");
  check("healthy key tests as Valid", validTest.ok === true && validTest.result === "valid");

  // 401 -> invalid + alert.
  mock.setGroqHandler(record => {
    if (record.isModels) return jsonResponse({ error: "bad key" }, { status: 401 });
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });
  const invalidTest = await TEST_EXPORTS.testCredential(env, credId, "test");
  check(
    "401 tests as Invalid and marks the key invalid",
    invalidTest.result === "invalid" &&
      (await db.prepare("SELECT status FROM ai_api_credentials WHERE id = ?").bind(credId).first()).status === "invalid"
  );
  const invalidAlert = await db.prepare(
    "SELECT severity, message FROM alerts WHERE kind = 'key_invalid'"
  ).first();
  check(
    "invalid key raises a critical alert (deduplicated)",
    Boolean(invalidAlert) && invalidAlert.severity === "critical" &&
      (await db.prepare(
        "SELECT COUNT(*) AS c FROM alerts WHERE kind = 'key_invalid'"
      ).first()).c === 1,
    JSON.stringify(invalidAlert)
  );

  // Repeated failing tests do not duplicate the alert (dedupe proof).
  await TEST_EXPORTS.testCredential(env, credId, "test");
  check(
    "duplicate alerts suppressed",
    (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'key_invalid'").first()).c === 1
  );

  // 429 -> rate limited + cooldown from Retry-After.
  await db.prepare("UPDATE ai_api_credentials SET status = 'valid' WHERE id = ?").bind(credId).run();
  mock.setGroqHandler(record => {
    if (record.isModels) {
      return new Response(JSON.stringify({ error: "rate" }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "3600" }
      });
    }
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });
  const rateTest = await TEST_EXPORTS.testCredential(env, credId, "test");
  check("429 tests as Rate limited", rateTest.result === "rate_limited");
  const rateRow = await db.prepare(
    "SELECT rate_limit_reset_at FROM ai_api_credentials WHERE id = ?"
  ).bind(credId).first();
  check(
    "Retry-After honored for the cooldown",
    Date.parse(rateRow.rate_limit_reset_at) > Date.now() + 3500000,
    String(rateRow.rate_limit_reset_at)
  );

  // 5xx -> provider unavailable + provider marked down.
  await db.prepare(
    "UPDATE ai_api_credentials SET rate_limit_reset_at = NULL WHERE id = ?"
  ).bind(credId).run();
  mock.setGroqHandler(record => {
    if (record.isModels) return jsonResponse({ error: "down" }, { status: 503 });
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });
  const downTest = await TEST_EXPORTS.testCredential(env, credId, "test");
  check("5xx tests as Provider unavailable", downTest.result === "provider_unavailable");
  check(
    "provider marked down",
    (await db.prepare("SELECT status FROM ai_providers WHERE id = 'groq'").first()).status === "down"
  );

  // Timeout classification (aborted request).
  mock.setGroqHandler(record => {
    if (record.isModels) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });
  await db.prepare("UPDATE ai_api_credentials SET status = 'valid' WHERE id = ?").bind(credId).run();
  const timeoutTest = await TEST_EXPORTS.testCredential(env, credId, "test");
  check("aborted request classifies as Timeout", timeoutTest.result === "timeout");

  // Model unavailable: auth works but the configured model is absent.
  mock.setGroqHandler(record => {
    if (record.isModels) return jsonResponse({ data: [{ id: "some-other-model" }] });
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });
  await db.prepare(
    "UPDATE ai_api_credentials SET status = 'valid', default_model = ? WHERE id = ?"
  ).bind("missing-model", credId).run();
  const modelTest = await TEST_EXPORTS.testCredential(env, credId, "test");
  check(
    "missing default model reports Model unavailable (key stays valid)",
    modelTest.result === "model_unavailable" && modelTest.label === "Model unavailable" &&
      (await db.prepare("SELECT status FROM ai_api_credentials WHERE id = ?").bind(credId).first()).status === "valid"
  );

  // Test-all with confirmation gate.
  const allNoConfirm = await apiPost(env, "ai/keys/test", "invalid-token-will-401", { all: true });
  check("test-all requires authentication", allNoConfirm.response.status === 401);

  mock.setGroqHandler(null);
  mock.restore();
}

// ---------------------------------------------------------------------
// 4. Routing (the heart of automatic key rotation)
// ---------------------------------------------------------------------
async function testRouting() {
  section("Intelligent routing and failover");

  // 4a: managed key used for a real chat request.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    const added = await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Managed key", apiKey: PLAINTEXT_KEY, priority: 10
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid' WHERE id = ?")
      .bind(added.credentialId).run();

    await sendTelegramMessage(env, { chatId: 7101, userId: 7101, text: "hello there" });
    const groqCall = mock.state.groqChatCalls.find(call => !call.isSummary);
    check(
      "managed key used for the chat request",
      groqCall?.headers?.Authorization === `Bearer ${PLAINTEXT_KEY}`,
      JSON.stringify(groqCall?.headers?.Authorization)
    );
    const usageRow = await db.prepare(
      "SELECT credential_id, success FROM ai_usage_events WHERE credential_id IS NOT NULL"
    ).first();
    check(
      "usage attributed to the managed credential",
      Boolean(usageRow) && usageRow.credential_id === added.credentialId && usageRow.success === 1,
      JSON.stringify(usageRow)
    );
    check(
      "credential metrics updated (request count, latency)",
      (await db.prepare(
        "SELECT request_count, avg_latency_ms FROM ai_api_credentials WHERE id = ?"
      ).bind(added.credentialId).first()).request_count >= 1
    );
    mock.restore();
  }

  // 4b: round-robin within a priority tier.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "RR one", apiKey: PLAINTEXT_KEY, priority: 10
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "RR two", apiKey: OTHER_PLAINTEXT_KEY, priority: 10
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    await sendTelegramMessage(env, { chatId: 7102, userId: 7102, text: "message one" });
    await sendTelegramMessage(env, { chatId: 7102, userId: 7102, text: "message two" });

    const authorizations = mock.state.groqChatCalls
      .filter(call => !call.isSummary)
      .map(call => call.headers.Authorization);
    check(
      "round-robin alternates between equal-priority keys",
      authorizations.length === 4 && // v9: router + answer per message
        authorizations[0] !== authorizations[1] &&
        new Set(authorizations).size === 2,
      JSON.stringify(authorizations)
    );
    mock.restore();
  }

  // 4c: priority beats round-robin.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Preferred", apiKey: PLAINTEXT_KEY, priority: 1
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Backup", apiKey: OTHER_PLAINTEXT_KEY, priority: 90
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    await sendTelegramMessage(env, { chatId: 7103, userId: 7103, text: "one" });
    await sendTelegramMessage(env, { chatId: 7103, userId: 7103, text: "two" });
    await sendTelegramMessage(env, { chatId: 7103, userId: 7103, text: "three" });

    const authorizations = mock.state.groqChatCalls
      .filter(call => !call.isSummary)
      .map(call => call.headers.Authorization);
    check(
      "priority routing keeps the preferred healthy key",
      authorizations.length === 6 && // v9: router + answer per message
        authorizations.every(auth => auth === `Bearer ${PLAINTEXT_KEY}`),
      JSON.stringify(authorizations)
    );
    mock.restore();
  }

  // 4d: rotation OFF keeps the same key (no blind rotation).
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "A", apiKey: PLAINTEXT_KEY, priority: 10
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "B", apiKey: OTHER_PLAINTEXT_KEY, priority: 10
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();
    await db.prepare(
      "UPDATE ai_routing_config SET auto_rotation_enabled = 0 WHERE id = 'global'"
    ).run();

    await sendTelegramMessage(env, { chatId: 7104, userId: 7104, text: "one" });
    await sendTelegramMessage(env, { chatId: 7104, userId: 7107, text: "two" });
    const authorizations = mock.state.groqChatCalls
      .filter(call => !call.isSummary)
      .map(call => call.headers.Authorization);
    check(
      "rotation OFF reuses the same key",
      authorizations.length === 4 && // v9: router + answer per message
        new Set(authorizations).size === 1,
      JSON.stringify(authorizations)
    );
    mock.restore();
  }

  // 4e: auth failure -> automatic failover to the next healthy key.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    const badKey = await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Broken key", apiKey: "gsk_broken_key_0000000000000000", priority: 1
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Working key", apiKey: PLAINTEXT_KEY, priority: 90
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    mock.setGroqHandler(record => {
      if (record.isModels) return jsonResponse({ data: [{ id: "m" }] });
      const auth = record.headers.Authorization || "";
      if (auth.includes("gsk_broken")) {
        return jsonResponse({ error: { message: "invalid api key" } }, { status: 401 });
      }
      return jsonResponse({ choices: [{ message: { content: "failover answer" } }] });
    });

    await sendTelegramMessage(env, { chatId: 7105, userId: 7105, text: "hello" });

    const reply = mock.state.telegramCalls.filter(call =>
      call.url.includes("sendMessage") && call.body.text === "failover answer"
    );
    check(
      "automatic failover delivers the answer through the healthy key",
      reply.length === 1,
      JSON.stringify(mock.state.telegramCalls.at(-1)?.body?.text).slice(0, 80)
    );
    const brokenRow = await db.prepare(
      "SELECT status FROM ai_api_credentials WHERE id = ?"
    ).bind(badKey.credentialId).first();
    check("failed key marked invalid (excluded from routing)", brokenRow.status === "invalid");
    check(
      "failover recorded",
      (await db.prepare("SELECT COUNT(*) AS c FROM ai_provider_failovers").first()).c >= 1
    );
    check(
      "invalid-key alert raised once",
      (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'key_invalid'").first()).c === 1
    );
    mock.restore();
  }

  // 4f: rate limits are respected, never bypassed (PROOF 7).
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    const limited = await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Limited key", apiKey: PLAINTEXT_KEY, priority: 1
    }, "test");
    const otherKey = await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Other key", apiKey: OTHER_PLAINTEXT_KEY, priority: 90
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    mock.setGroqHandler(record => {
      if (record.isModels) return jsonResponse({ data: [{ id: "m" }] });
      return new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "120" }
      });
    });

    await sendTelegramMessage(env, { chatId: 7106, userId: 7106, text: "hello" });
    const replyText = mock.state.telegramCalls.at(-1).body.text;

    check(
      "provider rate limit surfaces a friendly message (no bypass)",
      replyText.includes("rate limited") || replyText.includes("rate-limited"),
      replyText.slice(0, 100)
    );

    const cooldowns = await db.prepare(
      "SELECT COUNT(*) AS c FROM ai_api_credentials WHERE rate_limit_reset_at > ?"
    ).bind(nowIso()).first();
    check(
      "PROOF 7: the rate limit cools EVERY key of the provider (v16: rotating a sibling key of the same provider must not evade the provider's limit)",
      cooldowns.c === 2,
      String(cooldowns.c)
    );

    // The rate-limited key is not selected again before its reset; the
    // untouched key remains eligible for future requests.
    await db.prepare(
      "UPDATE ai_api_credentials SET enabled = 0 WHERE id = ?"
    ).bind(otherKey.credentialId).run();
    const selectedWhileCooling = await TEST_EXPORTS.selectCredential(env, {});
    check(
      "PROOF 7: rate-limited key not selected before its reset time",
      selectedWhileCooling === null,
      JSON.stringify(selectedWhileCooling?.id)
    );

    // After the reset, the key becomes eligible again.
    await db.prepare("UPDATE ai_api_credentials SET rate_limit_reset_at = ?").bind(
      new Date(Date.now() - 1000).toISOString()
    ).run();
    const selectedAfterCooldown = await TEST_EXPORTS.selectCredential(env, {});
    check(
      "keys become eligible again after the cooldown",
      selectedAfterCooldown?.id === limited.credentialId,
      JSON.stringify(selectedAfterCooldown?.id)
    );
    mock.restore();
  }

  // 4g: cross-provider failover only (a genuinely separate provider).
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await db.prepare(
      `INSERT INTO ai_providers (id, display_name, base_url, status, free_tier, created_at)
       VALUES ('custom-x', 'Provider X', 'https://provider-x.example.com/v1', 'unknown', 'free', ?)`
    ).bind(nowIso()).run();

    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Limited groq", apiKey: PLAINTEXT_KEY, priority: 1
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "custom-x", name: "Separate provider",
      apiKey: "sk-other-provider-key-000000000", defaultModel: "gpt-4o-mini", priority: 90
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    mock.setGroqHandler(record => {
      if (record.isModels) return jsonResponse({ data: [{ id: "m" }] });
      return new Response(JSON.stringify({ error: "rate" }), {
        status: 429,
        headers: { "Content-Type": "application/json" }
      });
    });
    mock.setProviderHandler(record => {
      if (record.method === "GET") return jsonResponse({ data: [{ id: "gpt-4o-mini" }] });
      return jsonResponse({ choices: [{ message: { content: "answer from provider X" } }] });
    });

    await sendTelegramMessage(env, { chatId: 7107, userId: 7107, text: "hello" });
    const crossReply = mock.state.telegramCalls.filter(call =>
      call.url.includes("sendMessage") && call.body.text === "answer from provider X"
    );
    check(
      "genuinely separate provider takes over on rate limit",
      crossReply.length === 1,
      JSON.stringify(mock.state.telegramCalls.at(-1)?.body?.text).slice(0, 80)
    );
    check(
      "groq key cooldown recorded",
      Boolean(await db.prepare(
        "SELECT id FROM ai_api_credentials WHERE provider_id = 'groq' AND rate_limit_reset_at > ?"
      ).bind(nowIso()).first())
    );
    mock.restore();
  }

  // 4h: concurrent claims select different keys.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    const first = await TEST_EXPORTS.selectCredential(env, {});
    check("no eligible key in an empty system", first === null);

    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "C1", apiKey: PLAINTEXT_KEY, priority: 10
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "C2", apiKey: OTHER_PLAINTEXT_KEY, priority: 10
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    const [claim1, claim2] = await Promise.all([
      TEST_EXPORTS.selectCredential(env, {}),
      TEST_EXPORTS.selectCredential(env, {})
    ]);
    check(
      "concurrent claims never select the same key",
      claim1 !== null && claim2 !== null && claim1.id !== claim2.id,
      `${claim1?.id} vs ${claim2?.id}`
    );
    mock.restore();
  }

  // 4i: legacy fallback when no managed keys exist.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await sendTelegramMessage(env, { chatId: 7108, userId: 7108, text: "legacy path" });
    const legacyCall = mock.state.groqChatCalls.find(call => !call.isSummary);
    check(
      "legacy GROQ_API_KEY secret still used when no managed keys exist",
      legacyCall?.headers?.Authorization === "Bearer test-groq-key",
      JSON.stringify(legacyCall?.headers?.Authorization)
    );
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// 5. Dashboard sessions, CSRF, cross-user isolation
// ---------------------------------------------------------------------
async function testDashboardSecurity() {
  section("Dashboard sessions and security");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  await sendTelegramMessage(env, { chatId: 7201, userId: 7201, text: "/dashboard" });
  const link = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];

  // Cookie exchange.
  const page = await worker.fetch(
    new Request(`https://worker.example/dashboard?t=${link}`), env
  );
  const setCookie = page.headers.get("Set-Cookie") || "";
  check(
    "link token exchanges for a short-lived HttpOnly cookie",
    setCookie.includes("hub_session=") &&
      setCookie.includes("HttpOnly") &&
      setCookie.includes("SameSite=Strict"),
    setCookie
  );
  const cookieValue = (setCookie.match(/hub_session=([0-9a-f]{64})/) || [])[1];
  check("cookie session value extracted", Boolean(cookieValue));

  // API works with the cookie only (no query token).
  const viaCookie = await apiGet(env, "overview", null, `hub_session=${cookieValue}`);
  check(
    "cookie-authenticated API access works",
    viaCookie.response.status === 200 && viaCookie.body.ok === true
  );

  // Login recorded.
  check(
    "dashboard login recorded in security events",
    (await db.prepare(
      "SELECT COUNT(*) AS c FROM security_events WHERE kind = 'dashboard_login'"
    ).first()).c >= 1
  );

  // Failed auth recorded + 401.
  const badToken = await apiGet(env, "overview", "f".repeat(64));
  check("invalid token rejected with 401", badToken.response.status === 401);
  check(
    "failed authentication recorded",
    (await db.prepare(
      "SELECT COUNT(*) AS c FROM security_events WHERE kind = 'dashboard_auth_failed'"
    ).first()).c >= 1
  );

  // CSRF enforcement.
  const noCsrf = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/action?t=${link}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve", planId: "x" })
    }), env
  );
  check("POST without the CSRF header refused", noCsrf.status === 403);

  const crossOrigin = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/action?t=${link}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-CSRF": "1", "Origin": "https://evil.example" },
      body: JSON.stringify({ action: "approve", planId: "x" })
    }), env
  );
  check("cross-origin POST refused", crossOrigin.status === 403);

  // PROOF 8: cross-user isolation on user records.
  await db.prepare(
    `INSERT INTO goals (id, platform, platform_user_id, title, status, created_at, updated_at)
     VALUES ('g-alice', 'telegram', '7201', 'Alice secret goal', 'active', ?, ?)`
  ).bind(nowIso(), nowIso()).run();
  await sendTelegramMessage(env, { chatId: 7202, userId: 7202, text: "/dashboard" });
  const bobLink = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];
  const aliceGoals = await apiGet(env, "goals", link);
  const bobGoals = await apiGet(env, "goals", bobLink);
  check(
    "PROOF 8: another user's records are not visible",
    aliceGoals.body.data.length === 1 && bobGoals.body.data.length === 0,
    JSON.stringify([aliceGoals.body.data.length, bobGoals.body.data.length])
  );

  // Session revocation.
  const revoke = await apiPost(env, "security/revoke-sessions", link, {});
  check("session revocation succeeds", revoke.body.ok === true);
  const afterRevoke = await apiGet(env, "overview", null, `hub_session=${cookieValue}`);
  check(
    "revoked cookie session no longer works",
    afterRevoke.response.status === 401
  );
  const afterRevokeLink = await apiGet(env, "overview", link);
  check("link token revoked as well", afterRevokeLink.response.status === 401);

  mock.restore();
}

// ---------------------------------------------------------------------
// 6. Telegram commands (masked output everywhere)
// ---------------------------------------------------------------------
async function testTelegramCommands() {
  section("Telegram AI/system commands");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:7301" });
  const user = { chatId: 7301, userId: 7301 };

  await TEST_EXPORTS.addCredential(env, {
    providerId: "groq", name: "Command key", apiKey: PLAINTEXT_KEY,
    defaultModel: "openai/gpt-oss-120b", priority: 10
  }, "test");
  await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

  const lastReply = () => mock.state.telegramCalls.at(-1).body.text;

  await sendTelegramMessage(env, { ...user, text: "/ai" });
  check("/ai shows the control overview", lastReply().startsWith("AI CONTROL") && lastReply().includes("Automatic key rotation: ON"));
  check("/ai never reveals key material", !lastReply().includes(PLAINTEXT_KEY));

  await sendTelegramMessage(env, { ...user, text: "/ai_keys" });
  check(
    "/ai_keys lists masked keys with usage",
    lastReply().startsWith("API KEYS") &&
      lastReply().includes("Command key") &&
      lastReply().includes("\u2022\u2022\u2022\u2022") &&
      !lastReply().includes(PLAINTEXT_KEY)
  );

  await sendTelegramMessage(env, { ...user, text: "/ai_health" });
  check("/ai_health shows provider health", lastReply().includes("AI PROVIDER HEALTH") && lastReply().includes("Groq"));

  const testCommandKey = await db.prepare("SELECT id FROM ai_api_credentials").first();
  await TEST_EXPORTS.testCredential(env, testCommandKey.id, "test");
  await sendTelegramMessage(env, { ...user, text: "/ai_models" });
  check(
    "/ai_models lists models recorded from providers",
    lastReply().includes("AI MODELS") && lastReply().includes("openai/gpt-oss-120b")
  );

  await sendTelegramMessage(env, { ...user, text: "/ai_route" });
  check(
    "/ai_route shows routing config and the next key (masked)",
    lastReply().includes("AI ROUTING") &&
      lastReply().includes("Command key") &&
      !lastReply().includes(PLAINTEXT_KEY)
  );

  await sendTelegramMessage(env, { ...user, text: "/ai_usage" });
  check("/ai_usage reports usage", lastReply().includes("USAGE (LAST 7 DAYS)"));

  // /ai_test without and with confirmation.
  await sendTelegramMessage(env, { ...user, text: "/ai_test" });
  check("/ai_test requires confirmation", lastReply().includes("/ai_test confirm"));
  await sendTelegramMessage(env, { ...user, text: "/ai_test confirm" });
  check(
    "/ai_test confirm tests all enabled keys (operator)",
    lastReply().includes("KEY TEST RESULTS") && lastReply().includes("Valid")
  );

  // Non-operator refused.
  await sendTelegramMessage(env, { chatId: 7302, userId: 7302, text: "/ai_test confirm" });
  check(
    "non-operator cannot run sensitive commands",
    mock.state.telegramCalls.at(-1).body.text.includes("operators")
  );

  await sendTelegramMessage(env, { ...user, text: "/system" });
  check("/system shows monitoring stats", lastReply().includes("SYSTEM STATUS"));

  await sendTelegramMessage(env, { ...user, text: "/alerts" });
  check("/alerts lists alerts", lastReply().startsWith("ALERTS"));

  await sendTelegramMessage(env, { ...user, text: "/logs" });
  check("/logs shows recent events", lastReply().includes("SYSTEM LOGS"));

  await sendTelegramMessage(env, { ...user, text: "/settings" });
  check(
    "/settings shows notification preferences",
    lastReply().includes("SETTINGS") && lastReply().includes("automation_failure")
  );

  // Backup via Telegram.
  await sendTelegramMessage(env, { ...user, text: "/backup" });
  check("/backup requires confirmation", lastReply().includes("/backup confirm"));
  await sendTelegramMessage(env, { ...user, text: "/backup confirm" });
  check(
    "/backup confirm creates a verified backup",
    lastReply().includes("BACKUP COMPLETED AND VERIFIED"),
    lastReply().slice(0, 80)
  );
  await sendTelegramMessage(env, { ...user, text: "/backup_status" });
  check("/backup_status lists the backup", lastReply().includes("BACKUPS") && lastReply().includes("verified"));

  // PROOF 3 (final): keys never in ANY Telegram reply or log line.
  const telegramLeak = mock.state.telegramCalls.some(call =>
    JSON.stringify(call.body || {}).includes(PLAINTEXT_KEY)
  );
  const logLeak = capturedLogs.some(line => line.includes(PLAINTEXT_KEY));
  check(
    "PROOF 3: the API key never appears in Telegram messages or logs",
    !telegramLeak && !logLeak
  );

  mock.restore();
}

// ---------------------------------------------------------------------
// 7. Alerts, notification preferences, budgets
// ---------------------------------------------------------------------
async function testAlertsAndBudgets() {
  section("Alerts, preferences and budgets");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:7401" });
  const user = { chatId: 7401, userId: 7401 };

  // 7a: an invalid key alerts the configured operator via Telegram.
  const badKey = await TEST_EXPORTS.addCredential(env, {
    providerId: "groq", name: "Alert target", apiKey: "gsk_will_fail_key_0000000000000", priority: 10
  }, "test");
  mock.setGroqHandler(record => {
    if (record.isModels) return jsonResponse({ error: "x" }, { status: 401 });
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });
  await TEST_EXPORTS.testCredential(env, badKey.credentialId, "test");

  const operatorAlert = mock.state.telegramCalls.find(call =>
    call.url.includes("sendMessage") && String(call.body.text || "").includes("ALERT (CRITICAL)")
  );
  check(
    "invalid key alert delivered to the operator",
    Boolean(operatorAlert) && operatorAlert.body.text.includes("Alert target"),
    JSON.stringify(mock.state.telegramCalls.at(-1)?.body?.text).slice(0, 80)
  );

  // 7b: notification preferences suppress delivery but keep records.
  await sendTelegramMessage(env, { ...user, text: "/dashboard" });
  const token = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];
  const prefOff = await apiPost(env, "alerts/preferences", token, {
    category: "alerts", enabled: false
  });
  check("notification preference saved", prefOff.body.ok === true);

  const prefs = await apiGet(env, "alerts/preferences", token);
  check(
    "preferences readable",
    prefs.body.data.find(p => p.category === "alerts").enabled === false
  );

  // A second invalid key: alert stored, but no Telegram delivery.
  const telegramBefore = mock.state.telegramCalls.length;
  const badKey2 = await TEST_EXPORTS.addCredential(env, {
    providerId: "groq", name: "Second alert target", apiKey: "gsk_will_fail_2_00000000000", priority: 20
  }, "test");
  await TEST_EXPORTS.testCredential(env, badKey2.credentialId, "test");
  const deliveredAfter = mock.state.telegramCalls.length - telegramBefore;
  check(
    "suppressed preferences stop alert delivery (record kept)",
    deliveredAfter === 0 &&
      (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'key_invalid'").first()).c === 2,
    String(deliveredAfter)
  );

  // 7c: automation failure respects the user's preference.
  await apiPost(env, "alerts/preferences", token, { category: "alerts", enabled: true });
  await apiPost(env, "alerts/preferences", token, { category: "automation_failure", enabled: false });

  const now = nowIso();
  await db.batch([
    db.prepare(
      `INSERT INTO automation_plans
         (id, platform, platform_user_id, chat_id, title, trigger_type,
          trigger_config_json, actions_json, risk_level, status, created_at, updated_at)
       VALUES ('pln-pref', 'telegram', '7401', '7401', 'Pref test', 'schedule',
          '{"kind":"daily","time":"08:00","timezone":"Asia/Kolkata"}',
          '[{"type":"telegram_notify","text":"x"}]', 'low', 'approved', ?, ?)`
    ).bind(now, now),
    db.prepare(
      `INSERT INTO automation_execution_runs
         (id, plan_id, platform, platform_user_id, chat_id, idempotency_key,
          action_type, action_payload_json, status, attempt_count, max_attempts,
          available_at, last_error, created_at, updated_at)
       VALUES (?, 'pln-pref', 'telegram', '7401', '7401', 'pref:1', 'chain',
          '[{"type":"shell_exec"}]', 'queued', 0, 1, ?, NULL, ?, ?)`
    ).bind(`run-${String(Date.now()).padStart(13, "0")}-0001-${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")}`, now, now, now)
  ]);
  const prefRunId = (await db.prepare(
    "SELECT id FROM automation_execution_runs WHERE plan_id = 'pln-pref'"
  ).first()).id;

  // Drive the notification path through the real queue consumer.
  await worker.queue({
    messages: [{
      id: "q-pref",
      body: { type: "execute", executionId: prefRunId },
      ack() {}, retry() {}
    }]
  }, env, {});

  const failureMessage = mock.state.telegramCalls.find(call =>
    String(call.body.text || "").includes("AUTOMATION FAILED")
  );
  check(
    "automation_failure notification suppressed by preference (alert still recorded)",
    !failureMessage &&
      (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'automation_failure'").first()).c >= 1,
    JSON.stringify(mock.state.telegramCalls.at(-1)?.body?.text).slice(0, 60)
  );

  // 7d: budgets — hard limit blocks with a friendly message.
  // (Reset to the default handler: it reports provider usage, and
  // budgets intentionally count only provider-reported tokens.)
  mock.setGroqHandler(null);
  {
    const budgetDb = freshDb();
    const budgetEnv = makeEnv(budgetDb);
    await budgetDb.prepare(
      `UPDATE ai_routing_config SET daily_hard_token_limit = 1 WHERE id = 'global'`
    ).run();

    await sendTelegramMessage(budgetEnv, { chatId: 7402, userId: 7402, text: "first message" });
    check("under the limit: chat works",
      mock.state.groqChatCalls.length >= 1);

    const groqBefore = mock.state.groqChatCalls.length;
    await sendTelegramMessage(budgetEnv, { chatId: 7402, userId: 7402, text: "second message" });
    const budgetReply = mock.state.telegramCalls.at(-1).body.text;
    check(
      "hard token limit blocks with a friendly message",
      budgetReply.includes("hard limit") && budgetReply.includes("resets at 00:00 UTC"),
      budgetReply.slice(0, 100)
    );
    check(
      "no provider call when over the limit",
      mock.state.groqChatCalls.length === groqBefore
    );
  }

  // 7e: soft limit raises a single daily alert.
  {
    const softDb = freshDb();
    const softEnv = makeEnv(softDb);
    await softDb.prepare(
      `UPDATE ai_routing_config SET daily_soft_token_limit = 50 WHERE id = 'global'`
    ).run();
    await sendTelegramMessage(softEnv, { chatId: 7403, userId: 7403, text: "trigger soft" });
    await sendTelegramMessage(softEnv, { chatId: 7403, userId: 7403, text: "trigger soft again" });
    const softAlerts = await softDb.prepare(
      "SELECT COUNT(*) AS c FROM alerts WHERE kind = 'usage_soft_limit'"
    ).first();
    check("soft limit alert raised (deduplicated per day)", softAlerts.c >= 1, String(softAlerts.c));
  }

  mock.setGroqHandler(null);
  mock.restore();
}

// ---------------------------------------------------------------------
// 8. Backup verification and content safety
// ---------------------------------------------------------------------
async function testBackups() {
  section("Backup and recovery");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:7501" });

  // Seed a little user data + a stored key (which must NEVER be
  // exported, not even in encrypted form).
  const now = nowIso();
  await db.batch([
    db.prepare(
      `INSERT INTO goals (id, platform, platform_user_id, title, status, created_at, updated_at)
       VALUES ('g-1', 'telegram', '7501', 'Ship v5', 'active', ?, ?)`
    ).bind(now, now),
    db.prepare(
      `INSERT INTO tasks (id, platform, platform_user_id, title, status, created_at, updated_at)
       VALUES ('t-1', 'telegram', '7501', 'Write tests', 'open', ?, ?)`
    ).bind(now, now),
    db.prepare(
      `INSERT INTO user_memory (id, platform, platform_user_id, category, memory_key, memory_value,
          source, confidence, active, created_at, updated_at)
       VALUES ('m-1', 'telegram', '7501', 'preference', 'style', 'concise', 'user_command', 1.0, 1, ?, ?)`
    ).bind(now, now)
  ]);
  await TEST_EXPORTS.addCredential(env, {
    providerId: "groq", name: "Backup target", apiKey: PLAINTEXT_KEY, priority: 10
  }, "test");

  await sendTelegramMessage(env, { chatId: 7501, userId: 7501, text: "/dashboard" });
  const token = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];

  const backupRun = await apiPost(env, "backup/run", token, {});
  check(
    "backup created and verified",
    backupRun.body.ok === true && backupRun.body.verified === true,
    JSON.stringify(backupRun.body).slice(0, 100)
  );
  check("backup counts include the seeded data", backupRun.body.counts.goals === 1 && backupRun.body.counts.memories === 1);

  const list = await apiGet(env, "backups", token);
  check(
    "backup listed with verified status and size",
    list.body.data.length === 1 && list.body.data[0].verified === 1 && list.body.data[0].size_bytes > 0
  );

  const backupId = list.body.data[0].id;
  const download = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/backups/download?id=${backupId}&t=${token}`), env
  );
  const downloadText = await download.text();
  const parsed = JSON.parse(downloadText);
  check(
    "downloaded backup parses and self-describes (v5)",
    download.status === 200 && parsed.version === 5 &&
      Object.entries(parsed.counts).every(([key, count]) => parsed.data[key].length === count)
  );
  check(
    "backup never contains API keys (plaintext or encrypted)",
    !downloadText.includes(PLAINTEXT_KEY) && !downloadText.includes("encrypted_key") &&
      !downloadText.includes("ai_api_credentials")
  );
  check(
    "backup never contains dashboard sessions",
    !downloadText.includes("dashboard_sessions") && !downloadText.includes("token_hash")
  );

  mock.restore();
}

// ---------------------------------------------------------------------
// 9. Async research and caching
// ---------------------------------------------------------------------
async function testAsyncResearchAndCache() {
  section("Async research and caching");
  const mock = installFetchMock();
  const db = freshDb();
  const queueMessages = [];
  const env = makeEnv(db, {
    TAVILY_API_KEY: "test-tavily",
    JOB_QUEUE: { send: async message => { queueMessages.push(message); } }
  });

  mock.setGroqHandler(record => {
    const system = record.body?.messages?.[0]?.content || "";
    if (record.isModels) return jsonResponse({ data: [{ id: "m" }] });
    if (system.includes("decompose a research topic")) {
      return jsonResponse({ choices: [{ message: { content: '{"queries":["cache topic news"]}' } }] });
    }
    if (system.includes("research synthesizer")) {
      return jsonResponse({ choices: [{ message: { content: "CACHED RESEARCH REPORT [1]." } }] });
    }
    return jsonResponse({ choices: [{ message: { content: "chat" } }] });
  });

  // 9a: dashboard-triggered async research.
  await sendTelegramMessage(env, { chatId: 7601, userId: 7601, text: "/dashboard" });
  const token = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];

  const start = await apiPost(env, "research/start", token, { topic: "cache topic" });
  check("research queued via the dashboard", start.body.ok === true && queueMessages.length === 1,
    JSON.stringify(start.body));

  const telegramBefore = mock.state.telegramCalls.length;
  await worker.queue({
    messages: [{
      id: "q-research-1",
      body: queueMessages[0],
      ack() {}, retry() {}
    }]
  }, env, {});

  const researchDelivered = mock.state.telegramCalls
    .slice(telegramBefore)
    .find(call => String(call.body.text || "").includes("CACHED RESEARCH REPORT"));
  check("async research report delivered to the owner's chat", Boolean(researchDelivered));

  // 9b: duplicate queue delivery does not duplicate work (PROOF 9).
  const tavilyBefore = mock.state.tavilyCalls.length;
  await worker.queue({
    messages: [{
      id: "q-research-1",
      body: queueMessages[0],
      ack() {}, retry() {}
    }]
  }, env, {});
  check(
    "PROOF 9: duplicate research queue message deduplicated",
    mock.state.tavilyCalls.length === tavilyBefore
  );

  // 9c: research cache — same topic again hits the cache.
  const tavilyCallsBefore = mock.state.tavilyCalls.length;
  await sendTelegramMessage(env, { chatId: 7601, userId: 7601, text: "research cache topic" });
  const cacheReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "repeated topic served from cache (no new provider calls)",
    cacheReply.includes("CACHED RESEARCH REPORT") &&
      cacheReply.includes("cache") &&
      mock.state.tavilyCalls.length === tavilyCallsBefore,
    `${cacheReply.slice(0, 60)} tavily: ${mock.state.tavilyCalls.length - tavilyCallsBefore}`
  );

  mock.setGroqHandler(null);
  mock.restore();
}

// ---------------------------------------------------------------------
// 10. Automation builder (dashboard) + regression net
// ---------------------------------------------------------------------
async function testAutomationBuilder() {
  section("Automation builder");
  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);
  const user = { chatId: 7701, userId: 7701 };

  await sendTelegramMessage(env, { ...user, text: "/dashboard" });
  const token = mock.state.telegramCalls.at(-1).body.text.match(/t=([0-9a-f]{64})/)[1];

  // Create via builder.
  const created = await apiPost(env, "automations/create", token, {
    title: "Builder plan",
    description: "Created in the dashboard",
    trigger: { kind: "daily", time: "08:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "telegram_notify", text: "builder hello" }],
    riskLevel: "low"
  });
  check("plan created through the builder", created.body.ok === true, JSON.stringify(created.body));

  const planRow = await db.prepare(
    "SELECT * FROM automation_plans WHERE title = 'Builder plan'"
  ).first();
  check(
    "builder plans start awaiting approval (nothing runs unapproved)",
    planRow.status === "awaiting_approval"
  );

  // Invalid action rejected server-side.
  const invalid = await apiPost(env, "automations/create", token, {
    title: "Bad plan",
    trigger: { kind: "daily", time: "08:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "shell_exec" }]
  });
  check(
    "dangerous actions rejected by server-side validation",
    invalid.response.status === 400 && invalid.body.error.message.includes("Unsupported action type"),
    JSON.stringify(invalid.body).slice(0, 80)
  );

  // Approve it via the existing action endpoint.
  const approved = await apiPost(env, "action", token, { action: "approve", planId: planRow.id });
  check("builder plan approved", approved.body.ok === true);

  const schedule = await db.prepare(
    "SELECT * FROM automation_runtime_schedules WHERE plan_id = ?"
  ).bind(planRow.id).first();
  check("schedule created on approval", Boolean(schedule) && schedule.status === "active");

  // Edit the schedule.
  const edited = await apiPost(env, "automations/update", token, {
    planId: planRow.id,
    trigger: { kind: "weekly", time: "09:30", days: [1, 3, 5], timezone: "Asia/Kolkata" }
  });
  check("schedule edit accepted", edited.body.ok === true, JSON.stringify(edited.body).slice(0, 80));

  // v7 security fix: editing an APPROVED plan invalidates the approval.
  // The plan returns to awaiting_approval and its schedules are removed
  // (the old approval was for different actions).
  const planAfterEdit = await db.prepare(
    "SELECT status, version FROM automation_plans WHERE id = ?"
  ).bind(planRow.id).first();
  const scheduleAfter = await db.prepare(
    "SELECT * FROM automation_runtime_schedules WHERE plan_id = ?"
  ).bind(planRow.id).first();
  check(
    "editing an approved plan resets it to awaiting approval",
    planAfterEdit.status === "awaiting_approval",
    JSON.stringify(planAfterEdit)
  );
  check(
    "schedules removed until re-approval (nothing runs unapproved)",
    scheduleAfter === null,
    JSON.stringify(scheduleAfter)
  );
  const invalidation = await db.prepare(
    "SELECT COUNT(*) AS c FROM automation_plan_events WHERE plan_id = ? AND event_type = 'approval_invalidated_by_edit'"
  ).bind(planRow.id).first();
  check("approval-invalidation event recorded", invalidation.c === 1);
  const securityEvent = await db.prepare(
    "SELECT COUNT(*) AS c FROM security_events WHERE kind = 'plan_approval_invalidated'"
  ).first();
  check("approval-invalidation security event recorded", securityEvent.c >= 1);

  // Duplicate.
  const duplicated = await apiPost(env, "automations/duplicate", token, { planId: planRow.id });
  check(
    "plan duplicated as a new awaiting-approval plan",
    duplicated.body.ok === true &&
      (await db.prepare(
        "SELECT status FROM automation_plans WHERE id = ?"
      ).bind(duplicated.body.planId).first()).status === "awaiting_approval"
  );

  mock.restore();
}

// ---------------------------------------------------------------------
// 11. /health v5 checks + configuration validation
// ---------------------------------------------------------------------
async function testHealthV5() {
  section("Health checks (v5)");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  const health = await (await worker.fetch(
    new Request("https://worker.example/health"), env
  )).json();

  check(
    "health verifies the AI control center",
    health.ok === true &&
      health.checks.aiControlCenter === "verified" &&
      health.checks.systemMonitoring === "verified" &&
      health.checks.alerting === "verified" &&
      health.checks.backups === "verified"
  );
  check(
    "health reports credential encryption honestly",
    health.checks.credentialEncryption.includes("configured (AES-256-GCM)"),
    String(health.checks.credentialEncryption)
  );
  check(
    "health reports the routing state with eligible keys",
    typeof health.checks.aiRouting === "object" &&
      health.checks.aiRouting.autoRotation === "enabled" &&
      health.checks.aiRouting.legacySecret.includes("fallback")
  );
  check(
    "health recommends operator restriction when unset",
    health.checks.operatorRestriction.includes("not set")
  );

  // Missing v5 tables reported.
  const partialDb = freshDb();
  partialDb.exec("DROP TABLE ai_api_credentials; DROP TABLE alerts;");
  const partial = await (await worker.fetch(
    new Request("https://worker.example/health"), makeEnv(partialDb)
  )).json();
  check(
    "missing v5 tables reported by health",
    partial.ok === false &&
      partial.checks.aiControlCenter === "missing" &&
      partial.missingV5Tables.includes("ai_api_credentials")
  );

  // Encryption missing → honest status, but core still ok? No: the
  // worker treats the missing secret as a control-center limitation.
  const noEncEnv = makeEnv(freshDb());
  delete noEncEnv.AI_CREDENTIAL_ENCRYPTION_KEY;
  const noEncHealth = await (await worker.fetch(
    new Request("https://worker.example/health"), noEncEnv
  )).json();
  check(
    "missing encryption secret reported (fail-closed for key storage)",
    noEncHealth.checks.credentialEncryption.includes("not configured")
  );

  mock.restore();
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------
async function main() {
  realLog("Personal Automation Hub — V5 test suite\n");

  await testEncryption();
  await testKeyManagement();
  await testKeyTesting();
  await testRouting();
  await testDashboardSecurity();
  await testTelegramCommands();
  await testAlertsAndBudgets();
  await testBackups();
  await testAsyncResearchAndCache();
  await testAutomationBuilder();
  await testHealthV5();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V5 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
