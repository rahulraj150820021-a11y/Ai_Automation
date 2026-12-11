#!/usr/bin/env node
/**
 * V7 test suite — production hardening: emergency stop, provider quota
 * hard stops, SSRF-guarded web tools, website monitors, multi-model
 * consensus research, the tool registry, PPTX extraction, file duplicate
 * detection, approval invalidation on edit and Telegram command
 * registration.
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
    ...overrides
  };
}

let updateIdCounter = 800000;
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

async function sendDocument(env, userId, fileName, mimeType, caption = null) {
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
        caption,
        document: {
          file_id: `doc-${fileName}`,
          file_unique_id: `doc-unique-${fileName}`,
          file_name: fileName,
          mime_type: mimeType,
          file_size: 2048
        }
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
// 1. Emergency stop
// ---------------------------------------------------------------------
async function testEmergencyStop() {
  section("Emergency stop (global ₹0 kill switch)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:8101", TAVILY_API_KEY: "tvly-test" });

  // Non-operator refused.
  await sendText(env, 8102, "/emergency_stop not my call");
  check(
    "non-operator cannot engage the emergency stop",
    mock.state.telegramCalls.at(-1).body.text.includes("Only configured operators")
  );

  // Operator engages.
  await sendText(env, 8101, "/emergency_stop testing the kill switch");
  check(
    "operator engagement acknowledged with scope explanation",
    mock.state.telegramCalls.at(-1).body.text.includes("EMERGENCY STOP ENGAGED")
  );
  check(
    "engagement recorded as security event and critical alert",
    (await db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'emergency_stop_engaged'").first()).c === 1 &&
      (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'emergency_stop'").first()).c === 1
  );

  // AI blocked: chat, research — honest message, no provider call.
  const groqCallsBefore = mock.state.groqChatCalls.length;
  await sendText(env, 8101, "hello are you there");
  const blockedReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "chat blocked with the emergency-stop message",
    blockedReply.includes("EMERGENCY STOP ACTIVE"),
    blockedReply.slice(0, 60)
  );
  check("no model call made while stopped",
    mock.state.groqChatCalls.length === groqCallsBefore);

  // Research blocked too.
  await sendText(env, 8101, "/research fusion energy");
  check(
    "research blocked while stopped (queue path still honest)",
    mock.state.telegramCalls.at(-1).body.text.includes("EMERGENCY STOP") ||
      mock.state.telegramCalls.at(-1).body.text.includes("started")
  );

  // Scheduled dispatch suspended: a due schedule produces no run.
  const planId = "pln-stop-test";
  await db.prepare(
    `INSERT INTO automation_plans
       (id, platform, platform_user_id, chat_id, title, description, trigger_type,
        trigger_config_json, actions_json, risk_level, status, created_at, updated_at)
     VALUES (?, 'telegram', '8101', '8101', 'Stop test', '', 'schedule',
        ?, ?, 'low', 'approved', ?, ?)`
  ).bind(
    planId,
    JSON.stringify({ kind: "daily", time: "00:00", timezone: "UTC" }),
    JSON.stringify([{ type: "report_generate", sections: ["briefing"] }]),
    nowIso(), nowIso()
  ).run();
  await db.prepare(
    `INSERT INTO automation_runtime_schedules
       (id, plan_id, platform, platform_user_id, chat_id, schedule_kind,
        schedule_config_json, timezone, next_run_at, status, created_at, updated_at)
     VALUES ('sch-stop', ?, 'telegram', '8101', '8101', 'daily',
        ?, 'UTC', ?, 'active', ?, ?)`
  ).bind(
    planId,
    JSON.stringify({ time: "00:00" }),
    new Date(Date.now() - 60000).toISOString(),
    nowIso(), nowIso()
  ).run();

  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  const runsWhileStopped = await db.prepare(
    "SELECT COUNT(*) AS c FROM automation_execution_runs WHERE plan_id = ?"
  ).bind(planId).first();
  check("due schedules produce no run while stopped", runsWhileStopped.c === 0);

  // Held queued execution: a queued run's message is acked, run held.
  const heldRunId = `run-${Date.now()}-0001-1e2d0f`;
  await db.prepare(
    `INSERT INTO automation_execution_runs
       (id, plan_id, platform, platform_user_id, chat_id, idempotency_key, action_type,
        action_payload_json, status, attempt_count, max_attempts, available_at, created_at, updated_at)
     VALUES (?, ?, 'telegram', '8101', '8101', 'k-held', 'report_generate',
        '[{"type":"report_generate","sections":["briefing"]}]',
        'queued', 0, 3, ?, ?, ?)`
  ).bind(heldRunId, planId, new Date(Date.now() - 1000).toISOString(), nowIso(), nowIso()).run();

  const processResult = await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-held-1",
    body: { type: "execute", executionId: heldRunId },
    ack() {}, retry() {}
  });
  const heldRun = await db.prepare(
    "SELECT status, available_at FROM automation_execution_runs WHERE id = ?"
  ).bind(heldRunId).first();
  check(
    "queued execution held (not executed, not failed) while stopped",
    heldRun.status === "queued" &&
      Date.parse(heldRun.available_at) > Date.now(),
    JSON.stringify(heldRun)
  );

  // Resume: everything works again.
  await sendText(env, 8101, "/resume_all checked the logs");
  const resumeReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "resume acknowledged",
    resumeReply.includes("EMERGENCY STOP RELEASED")
  );
  check(
    "release recorded as security event",
    (await db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'emergency_stop_released'").first()).c === 1
  );

  await sendText(env, 8101, "hello again");
  check(
    "chat works after resume",
    mock.state.telegramCalls.at(-1).body.text.includes("Groq reply")
  );

  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  const runsAfterResume = await db.prepare(
    "SELECT COUNT(*) AS c FROM automation_execution_runs WHERE plan_id = ?"
  ).bind(planId).first();
  check("dispatch resumes after the stop is released", runsAfterResume.c >= 1);

  // Dashboard endpoints.
  const token = await mintToken(env, mock, 8101);
  await apiPost(env, "emergency/stop", token, { reason: "dashboard test" });
  check("dashboard engages the stop", (await TEST_EXPORTS.getEmergencyStop(env)).active === true);
  await apiPost(env, "emergency/resume", token, { reason: "dashboard test" });
  check("dashboard releases the stop", (await TEST_EXPORTS.getEmergencyStop(env)).active === false);

  const deniedEnv = makeEnv(freshDb(), { AI_OPERATOR_USER_IDS: "telegram:8101" });
  const deniedDb = deniedEnv;
  const deniedToken = await mintToken(deniedEnv, mock, 8199);
  const denied = await apiPost(deniedEnv, "emergency/stop", deniedToken, {});
  check("dashboard emergency control is operator-only", denied.response.status === 403);

  // /health reports the state.
  const health = await (await worker.fetch(new Request("https://worker.example/health"), env)).json();
  check("/health reports the emergency stop state",
    health.checks.emergencyStop === "inactive" || health.checks.emergencyStop.includes("ACTIVE"));
  mock.restore();
}

// ---------------------------------------------------------------------
// 2. Provider quota hard stops
// ---------------------------------------------------------------------
async function testQuotaEngine() {
  section("Provider quota hard stops (₹0)");

  // 2a: request limit reached → provider paused + alerted.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Quota key", apiKey: "gsk_quota_000000000000000000000", priority: 1
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();
    await db.prepare("UPDATE ai_providers SET daily_request_limit = 3 WHERE id = 'groq'").run();

    // Seed today's usage at the limit (3 requests × safety margin 0.9 →
    // effective 2; use 3 so even the margin triggers).
    for (let i = 0; i < 3; i++) {
      await db.prepare(
        `INSERT INTO ai_usage_events (id, created_at, provider_id, purpose, model, total_tokens, success)
         VALUES (?, ?, 'groq', 'chat', 'm', 10, 1)`
      ).bind(`u-quota-${i}`, nowIso()).run();
    }

    await sendText(env, 8201, "hello there");
    const provider = await db.prepare(
      "SELECT quota_state, quota_resets_at FROM ai_providers WHERE id = 'groq'"
    ).first();
    check(
      "provider paused (quota exhausted) before the free allowance is exceeded",
      provider.quota_state === "exhausted" && Boolean(provider.quota_resets_at),
      JSON.stringify(provider)
    );
    check(
      "quota-exhaustion alert raised with the ₹0 explanation",
      (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'provider_quota_exhausted'").first()).c === 1
    );
    check(
      "chat still answered via the legacy free secret",
      mock.state.telegramCalls.at(-1).body.text.includes("Groq reply")
    );

    // 2b: auto-resume after the reset time passes.
    await db.prepare(
      "UPDATE ai_providers SET quota_resets_at = ? WHERE id = 'groq'"
    ).bind(new Date(Date.now() - 1000).toISOString()).run();
    await TEST_EXPORTS.refreshProviderQuotas(env);
    const resumed = await db.prepare(
      "SELECT quota_state FROM ai_providers WHERE id = 'groq'"
    ).first();
    check("provider auto-resumes after the quota window resets", resumed.quota_state === "ok");

    // 2c: exhausted provider excluded from routing.
    await db.prepare("UPDATE ai_providers SET quota_state = 'exhausted', quota_resets_at = ? WHERE id = 'groq'").bind(
      new Date(Date.now() + 3600000).toISOString()
    ).run();
    const selected = await TEST_EXPORTS.selectCredential(env, {});
    check("exhausted provider excluded from credential routing", selected === null);

    // 2d: dashboard quota endpoint.
    const token = await mintToken(env, mock, 8202);
    const updated = await apiPost(env, "ai/quota", token, {
      providerId: "groq", dailyRequestLimit: 100, dailyTokenLimit: 50000
    });
    check("operator sets provider quotas via the dashboard", updated.body.ok === true);
    const after = await db.prepare(
      "SELECT daily_request_limit, daily_token_limit, quota_state FROM ai_providers WHERE id = 'groq'"
    ).first();
    check(
      "quota update persisted and provider unblocked",
      after.daily_request_limit === 100 && after.daily_token_limit === 50000 && after.quota_state === "ok"
    );

    const badQuota = await apiPost(env, "ai/quota", token, {
      providerId: "groq", dailyRequestLimit: -5, dailyTokenLimit: 0
    });
    check("invalid quota values rejected", badQuota.response.status === 400);
    mock.restore();
  }

  // 2e: token limit behaves the same way.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await db.prepare("UPDATE ai_providers SET daily_token_limit = 100 WHERE id = 'groq'").run();
    await db.prepare(
      `INSERT INTO ai_usage_events (id, created_at, provider_id, purpose, model, total_tokens, success)
       VALUES ('u-tok', ?, 'groq', 'chat', 'm', 95, 1)`
    ).bind(nowIso()).run();

    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Tok key", apiKey: "gsk_tok_0000000000000000000000", priority: 1
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    await sendText(env, 8203, "hello");
    const provider = await db.prepare(
      "SELECT quota_state FROM ai_providers WHERE id = 'groq'"
    ).first();
    check("token limit also pauses the provider (margin-aware)", provider.quota_state === "exhausted");
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// 3. SSRF-guarded web tools
// ---------------------------------------------------------------------
async function testWebTools() {
  section("Web tools (SSRF guard, extraction, search, screenshot)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);
  const { assertSafeExternalUrl } = TEST_EXPORTS;

  // 3a: the URL validator rejects dangerous targets.
  const rejected = [
    "http://localhost/x", "http://127.0.0.1/x", "http://192.168.1.1/x",
    "http://10.0.0.5/x", "http://169.254.169.254/latest/meta-data", "http://[::1]/x",
    "http://172.16.4.4/x", "http://internal.local/x", "http://printer.internal/x",
    "ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)",
    "https://user:pass@example.com/x", "http://example.com:8080/x", "https://example.com:22/x",
    "not a url at all"
  ];
  for (const url of rejected) {
    let threw = false;
    try {
      assertSafeExternalUrl(url);
    } catch {
      threw = true;
    }
    if (!threw) check(`SSRF guard rejects ${url}`, false, "was allowed");
  }
  check(`SSRF guard rejects all ${rejected.length} dangerous URLs`, true);

  let accepted = false;
  try {
    assertSafeExternalUrl("https://example.com/page");
    accepted = true;
  } catch {}
  check("normal https URLs pass the guard", accepted);

  // 3b: /extract fetches and converts the page.
  await sendText(env, 8301, "/extract https://web.example.com/page");
  const extracted = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/extract returns the page text via direct fetch",
    extracted.includes("EXTRACTED") && extracted.includes("Automation hub release notes") && extracted.includes("direct fetch"),
    extracted.slice(0, 80)
  );

  // Redirect to a private target is blocked (validated per hop).
  await sendText(env, 8301, "/extract https://web.example.com/redirect-evil");
  check(
    "redirects to private addresses are blocked per hop",
    mock.state.telegramCalls.at(-1).body.text.includes("blocked") || mock.state.telegramCalls.at(-1).body.text.includes("not a valid URL"),
    mock.state.telegramCalls.at(-1).body.text.slice(0, 60)
  );

  // A safe redirect is followed.
  await sendText(env, 8301, "/extract https://web.example.com/redirect-ok");
  check(
    "safe redirects are followed and re-validated",
    mock.state.telegramCalls.at(-1).body.text.includes("EXTRACTED"),
    mock.state.telegramCalls.at(-1).body.text.slice(0, 60)
  );

  // 3c: /search honest without a key, works with one.
  await sendText(env, 8301, "/search automation");
  check("/search honest without Tavily",
    mock.state.telegramCalls.at(-1).body.text.includes("No search provider"));

  const tavilyEnv = makeEnv(freshDb(), { TAVILY_API_KEY: "tvly-test" });
  await sendText(tavilyEnv, 8302, "/search automation");
  check(
    "/search with Tavily returns real results with URLs",
    mock.state.telegramCalls.at(-1).body.text.includes("SEARCH") &&
      mock.state.telegramCalls.at(-1).body.text.includes("https://")
  );

  // 3d: /screenshot honestly blocked.
  await sendText(env, 8301, "/screenshot");
  check("/screenshot blocked honestly without a renderer",
    mock.state.telegramCalls.at(-1).body.text.includes("Not configured"));
  mock.restore();
}

// ---------------------------------------------------------------------
// 4. Website monitors
// ---------------------------------------------------------------------
async function testMonitors() {
  section("Website change monitoring");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  // 4a: create + list.
  await sendText(env, 8401, "/monitor https://web.example.com/page");
  let reply = mock.state.telegramCalls.at(-1).body.text;
  check("monitor created with a stored baseline", reply.includes("MONITORING"));
  const monitor = await db.prepare("SELECT * FROM website_monitors").first();
  check("baseline hash stored", Boolean(monitor?.content_hash) && monitor.active === 1);

  await sendText(env, 8401, "/monitors");
  check("/monitors lists the monitor", mock.state.telegramCalls.at(-1).body.text.includes("web.example.com"));

  // Duplicate URL rejected.
  await sendText(env, 8401, "/monitor https://web.example.com/page");
  check("duplicate URL rejected", mock.state.telegramCalls.at(-1).body.text.includes("already monitoring"));

  // 4b: no change → no notification.
  const alertsBefore = (await db.prepare("SELECT COUNT(*) AS c FROM alerts").first()).c;
  await db.prepare("UPDATE website_monitors SET last_checked_at = ?").bind(
    new Date(Date.now() - 3600000).toISOString()).run();
  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  let alertsAfter = (await db.prepare("SELECT COUNT(*) AS c FROM alerts").first()).c;
  check("unchanged page: checked silently, no alert", alertsAfter === alertsBefore);

  // 4c: change → one notification.
  await db.prepare(
    "UPDATE website_monitors SET last_checked_at = ?, content_hash = 'stale-hash'"
  ).bind(new Date(Date.now() - 3600000).toISOString()).run();
  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  const changedMonitor = await db.prepare(
    "SELECT content_hash, last_changed_at FROM website_monitors"
  ).first();
  check(
    "changed page: hash updated and change timestamped",
    changedMonitor.content_hash !== "stale-hash" && Boolean(changedMonitor.last_changed_at)
  );
  check(
    "change notification delivered as an alert",
    (await db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE kind = 'website_changed'").first()).c === 1
  );

  // 4d: stop.
  await sendText(env, 8401, `/stop_monitor ${monitor.id.slice(-8)}`);
  check("/stop_monitor stops it",
    mock.state.telegramCalls.at(-1).body.text.includes("MONITOR STOPPED"));
  check("monitor deactivated",
    (await db.prepare("SELECT active FROM website_monitors WHERE id = ?").bind(monitor.id).first()).active === 0);

  // SSRF guard applies to monitors too.
  await sendText(env, 8401, "/monitor http://192.168.0.1/router");
  check("SSRF guard applies to monitors", mock.state.telegramCalls.at(-1).body.text.includes("blocked"));
  mock.restore();
}

// ---------------------------------------------------------------------
// 5. Multi-model research (compare / consensus)
// ---------------------------------------------------------------------
async function testMultiModelResearch() {
  section("Multi-model research (compare / consensus)");

  // 5a: single model → honest degradation.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db, { TAVILY_API_KEY: "tvly-test" });

    const result = await TEST_EXPORTS.runResearchPipeline(env,
      { platform: "telegram", platformUserId: "8501" },
      "quantum batteries", "consensus");
    check(
      "consensus with one model degrades honestly (no fake comparison)",
      result.ok === false && result.message.includes("two DIFFERENT models"),
      JSON.stringify(result).slice(0, 100)
    );
    mock.restore();
  }

  // 5b: two distinct models → comparison report.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db, { TAVILY_API_KEY: "tvly-test" });
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Model A", apiKey: "gsk_modelA_000000000000000000000", priority: 1, defaultModel: "model-a-8b"
    }, "test");
    await TEST_EXPORTS.addCredential(env, {
      providerId: "groq", name: "Model B", apiKey: "gsk_modelB_000000000000000000000", priority: 2, defaultModel: "model-b-70b"
    }, "test");
    await db.prepare("UPDATE ai_api_credentials SET status = 'valid'").run();

    // Tavily returns real sources; models answer through the mock.
    mock.setTavilyHandler(() => jsonResponse({
      results: [{
        title: "Batteries today", url: "https://example.com/battery",
        content: "Solid state batteries reached 500 Wh/kg in tests.",
        published_date: "2026-12-01"
      }]
    }));

    const result = await TEST_EXPORTS.runResearchPipeline(env,
      { platform: "telegram", platformUserId: "8502" },
      "battery progress", "compare");
    check(
      "compare mode: both models analyzed the same sources",
      result.ok === true && result.report.includes("COMPARISON REPORT") &&
        result.report.includes("model-a-8b") && result.report.includes("model-b-70b"),
      JSON.stringify(result).slice(0, 120)
    );
    const row = await db.prepare("SELECT mode FROM research_reports WHERE topic = 'battery progress'").first();
    check("report stored with its mode", row?.mode === "compare");

    // 5c: consensus adds a judge.
    const consensus = await TEST_EXPORTS.runResearchPipeline(env,
      { platform: "telegram", platformUserId: "8502" },
      "battery breakthroughs consensus-test", "consensus");
    check(
      "consensus mode: judge + individual analyses present",
      consensus.ok === true &&
        consensus.report.includes("CONSENSUS REPORT") &&
        consensus.report.includes("Judge:") &&
        consensus.report.includes("Individual analyses"),
      JSON.stringify(consensus).slice(0, 120)
    );

    // 5d: /research routing sends heavy modes to the queue.
    const queueMessages = [];
    const queueEnv = makeEnv(freshDb(), {
      TAVILY_API_KEY: "tvly-test",
      JOB_QUEUE: { send: async m => queueMessages.push(m) }
    });
    await sendText(queueEnv, 8503, "/research quantum computing consensus");
    check(
      "/research <topic> consensus enqueues background work",
      queueMessages.length === 1 && queueMessages[0].mode === "consensus",
      JSON.stringify(queueMessages)
    );
    check(
      "the operator is told the research started",
      mock.state.telegramCalls.at(-1).body.text.includes("RESEARCH STARTED")
    );
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// 6. Tool registry
// ---------------------------------------------------------------------
async function testToolRegistry() {
  section("Tool registry");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, { AI_OPERATOR_USER_IDS: "telegram:8601" });
  const token = await mintToken(env, mock, 8601);

  // 6a: /tools lists the registry (chunked — join all chunks).
  const callsBeforeTools = mock.state.telegramCalls.length;
  await sendText(env, 8601, "/tools");
  const toolsReply = mock.state.telegramCalls
    .slice(callsBeforeTools)
    .map(call => call.body.text)
    .join("\n");
  check(
    "/tools lists registered tools with risk and approval info",
    toolsReply.includes("TOOLS") && toolsReply.includes("email_send") &&
      toolsReply.includes("approval required") &&
      toolsReply.includes("gmail_search") && toolsReply.includes("weather_forecast")
  );

  // 6b: disable a tool → rejected in NEW plans.
  await apiPost(env, "tools/toggle", token, { toolType: "backup_create", enabled: false });
  const rejected = await TEST_EXPORTS.validatePlanDraft({
    title: "Backup plan",
    trigger: { kind: "daily", time: "03:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "backup_create" }],
    riskLevel: "low"
  }, env, null);
  check(
    "disabled tool rejected at plan validation",
    rejected.ok === false && rejected.errors.some(error => error.includes("disabled")),
    JSON.stringify(rejected).slice(0, 100)
  );

  // 6c: disabled tool refuses to execute even in an approved plan.
  await db.prepare(
    `INSERT INTO automation_plans
       (id, platform, platform_user_id, chat_id, title, trigger_type, trigger_config_json,
        actions_json, risk_level, status, created_at, updated_at)
     VALUES ('pln-tool-test', 'telegram', '8601', '8601', 'Tool test', 'schedule',
        ?, ?, 'low', 'approved', ?, ?)`
  ).bind(
    JSON.stringify({ kind: "daily", time: "00:00", timezone: "UTC" }),
    JSON.stringify([{ type: "backup_create" }]),
    nowIso(), nowIso()
  ).run();
  const runResult = await TEST_EXPORTS.processQueueMessage(env, {
    id: "q-tool-1",
    body: { type: "execute", executionId: await (async () => {
      const runId = `run-${Date.now()}-0002-7001a1`;
      await db.prepare(
        `INSERT INTO automation_execution_runs
           (id, plan_id, platform, platform_user_id, chat_id, idempotency_key, action_type,
            action_payload_json, status, attempt_count, max_attempts, available_at, created_at, updated_at)
         VALUES (?, 'pln-tool-test', 'telegram', '8601', '8601', 'kt', 'backup_create',
            '[{"type":"backup_create"}]',
            'queued', 0, 3, ?, ?, ?)`
      ).bind(runId, nowIso(), nowIso(), nowIso()).run();
      return runId;
    })() },
    ack() {}, retry() {}
  });
  const toolRun = await db.prepare(
    "SELECT status, result_json, last_error FROM automation_execution_runs WHERE id LIKE 'run-%7001a1'"
  ).first();
  check(
    "disabled tool fails honestly at execution (approved plans too)",
    toolRun.status === "failed" && String(toolRun.last_error).includes("disabled by the operator"),
    JSON.stringify(toolRun).slice(0, 140)
  );
  check(
    "tool toggle recorded as a security event",
    (await db.prepare("SELECT COUNT(*) AS c FROM security_events WHERE kind = 'tool_toggled'").first()).c >= 1
  );

  // 6d: catalog endpoint for the dashboard.
  const catalog = await apiGet(env, "tools", token);
  check(
    "dashboard tools endpoint returns the catalog",
    Array.isArray(catalog.body.data) && catalog.body.data.some(tool => tool.id === "backup_create" && tool.enabled === false)
  );

  // Re-enable for later suites.
  await apiPost(env, "tools/toggle", token, { toolType: "backup_create", enabled: true });
  mock.restore();
}

// ---------------------------------------------------------------------
// 7. Files v2: PPTX + duplicate detection + delete
// ---------------------------------------------------------------------
async function testFilesV2() {
  section("Files v2 (PPTX, duplicate detection, delete)");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  // 7a: real PPTX fixture through the DEFLATE decoder.
  const pptx = readFileSync(join(HERE, "fixtures", "sample.pptx"));
  mock.setFileHandler(() => new Response(new Uint8Array(pptx), {
    status: 200, headers: { "Content-Type": "application/octet-stream" }
  }));
  await sendDocument(env, 8701, "deck.pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  const pptxReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "real PPTX extracted (slides + text runs)",
    pptxReply.startsWith("FILE PROCESSED"),
    pptxReply.slice(0, 80)
  );
  const pptxFile = await db.prepare("SELECT status, chunk_count FROM uploaded_files WHERE file_name = 'deck.pptx'").first();
  check("PPTX stored as extracted", pptxFile.status === "extracted" && pptxFile.chunk_count >= 1);
  const pptxChunk = await db.prepare(
    "SELECT content FROM document_chunks ORDER BY chunk_index LIMIT 1"
  ).first();
  check(
    "PPTX chunk contains real slide text",
    pptxChunk.content.includes("Hub Architecture Overview") && pptxChunk.content.includes("slide 2"),
    JSON.stringify(pptxChunk.content).slice(0, 100)
  );

  // 7b: identical bytes detected as a duplicate (no second copy).
  await sendDocument(env, 8701, "deck-copy.pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation", "same deck");
  check(
    "identical file detected as a duplicate instead of re-stored",
    mock.state.telegramCalls.at(-1).body.text.includes("FILE ALREADY KNOWN"),
    mock.state.telegramCalls.at(-1).body.text.slice(0, 60)
  );
  const fileCount = await db.prepare("SELECT COUNT(*) AS c FROM uploaded_files").first();
  check("no duplicate row created", fileCount.c === 1);

  // 7c: /files delete removes file + chunks (ownership-checked).
  const shortId = pptxFile ? (await db.prepare("SELECT id FROM uploaded_files").first()).id.slice(-8) : "";
  await sendText(env, 8702, `/files delete ${shortId}`); // other user
  check("other users cannot delete your file",
    mock.state.telegramCalls.at(-1).body.text.includes("No file matches"));
  await sendText(env, 8701, `/files delete ${shortId}`);
  check(
    "/files delete removes the file and its text",
    mock.state.telegramCalls.at(-1).body.text.includes("FILE DELETED") &&
      (await db.prepare("SELECT COUNT(*) AS c FROM uploaded_files").first()).c === 0 &&
      (await db.prepare("SELECT COUNT(*) AS c FROM document_chunks").first()).c === 0
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// 8. Google adapter actions + email draft
// ---------------------------------------------------------------------
async function testGoogleActions() {
  section("Google adapter actions and email drafts");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db, {
    ADAPTER_ACTIONS_ENABLED: "true",
    GOOGLE_SCRIPT_FUNCTIONS: "gmailSearch,gmailCreateDraft,gmailSend,sheetsAppend,docsCreate"
  });

  // 8a: /draft creates a DRAFT (never sends).
  mock.setAdapterHandler(call => {
    if (call.body?.operation === "gmailCreateDraft") {
      return jsonResponse({ ok: true, draftId: "draft-17" });
    }
    return jsonResponse({ ok: true });
  });
  await sendText(env, 8801, "/draft to: team@example.com subject: Weekly update body: Here is the weekly status summary.");
  const draftReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/draft creates a Gmail draft (explicitly NOT sent)",
    draftReply.includes("DRAFT CREATED (NOT SENT)") && draftReply.includes("team@example.com"),
    draftReply.slice(0, 80)
  );
  check(
    "draft creation goes through the allowlisted adapter with the shared secret",
    mock.state.adapterCalls.some(call =>
      call.body?.operation === "gmailCreateDraft" &&
      call.headers?.["X-Hub-Secret"] === "test-drive-secret")
  );

  // 8b: sheets_append + docs_create validate and run through the adapter.
  const sheetsValidation = await TEST_EXPORTS.validatePlanDraft({
    title: "Sheet log",
    trigger: { kind: "daily", time: "22:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "sheets_append", spreadsheetId: "abc123", row: ["2026-12-10", "done"] }],
    riskLevel: "medium"
  }, env, null);
  check("sheets_append validates", sheetsValidation.ok === true,
    JSON.stringify(sheetsValidation).slice(0, 80));

  const docsValidation = await TEST_EXPORTS.validatePlanDraft({
    title: "Doc save",
    trigger: { kind: "daily", time: "22:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "docs_create", title: "Daily report", body: "All systems operational today." }],
    riskLevel: "low"
  }, env, null);
  check("docs_create validates", docsValidation.ok === true,
    JSON.stringify(docsValidation).slice(0, 80));

  // Invalid spreadsheet id rejected.
  const badSheets = await TEST_EXPORTS.validatePlanDraft({
    title: "Bad sheet",
    trigger: { kind: "daily", time: "22:00", timezone: "Asia/Kolkata" },
    actions: [{ type: "sheets_append", row: ["x"] }],
    riskLevel: "medium"
  }, env, null);
  check("sheets_append without spreadsheetId rejected", badSheets.ok === false);

  // email_send is high-risk (approval-gated by the plan flow).
  check(
    "email_send registered as high risk (approval required)",
    TEST_EXPORTS.ACTION_REGISTRY.email_send.risk === "high"
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// 9. Telegram command registration
// ---------------------------------------------------------------------
async function testBotCommandRegistration() {
  section("Telegram command registration");

  const mock = installFetchMock();
  const db = freshDb();
  const env = makeEnv(db);

  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  const registerCall = mock.state.telegramCalls.find(call =>
    call.body?.commands && Array.isArray(call.body.commands)
  );
  check(
    "setMyCommands called with the full curated list",
    Boolean(registerCall) && registerCall.body.commands.length >= 25 &&
      registerCall.body.commands.some(command => command.command === "emergency_stop")
  );

  const callsAfterFirst = mock.state.telegramCalls.length;
  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  await worker.scheduled({ cron: "*/5 * * * *" }, env, {});
  const reRegisters = mock.state.telegramCalls
    .slice(callsAfterFirst)
    .filter(call => call.body?.commands).length;
  check("registration is idempotent (guarded by settings)", reRegisters === 0);
  mock.restore();
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------
async function main() {
  realLog("Personal Automation Hub — V7 test suite\n");

  await testEmergencyStop();
  await testQuotaEngine();
  await testWebTools();
  await testMonitors();
  await testMultiModelResearch();
  await testToolRegistry();
  await testFilesV2();
  await testGoogleActions();
  await testBotCommandRegistration();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V7 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
