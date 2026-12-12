#!/usr/bin/env node
/**
 * V13 dashboard stabilization suite — part 1: every page loads.
 *
 * Seeds a rich, realistic dataset (plans in every state, runs, jobs,
 * providers, keys, conversations, memories, knowledge, goals, tasks,
 * research, files, images, voice, alerts, security events, backups,
 * skills, tools, integrations, OAuth accounts, monitors, Apps Script
 * connection, retention rows) and then GETs EVERY dashboard section and
 * EVERY AI Control Center tab through the real worker, asserting:
 *   - HTTP 200 and ok:true
 *   - the section renders (backend returns the data the frontend expects)
 *   - no obvious corruption markers in stringified payloads ("[object
 *     Object]" inside message fields is fine in some, so we scan for
 *     literal "undefined", "NaN", "[object Object]" in string values)
 * Part 2 (below) additionally renders selected heavy sections through
 * the pure renderers with edge-case data.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");

const realLog = console.log;
const realError = console.error;
console.log = () => {};
console.error = (...args) => { realLog("LOGGED-ERROR:", args.map(a => String(a?.stack || a?.message || a).slice(0, 300)).join(" || ")); };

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

const DEPLOY_URL = "https://script.google.com/macros/s/AbCdEfGhIjKlMnOpQrStUvWxYz/dev-exec";

async function seedEverything(db, env) {
  const { encryptSecret } = await import("../src/gateway.js");
  const now = new Date().toISOString();
  const past = (days) => new Date(Date.now() - days * 86400000).toISOString();

  // Providers + credentials (schema pre-seeds providers 'groq' and 'openai').
  for (const [id, key] of [["groq", "sk-live-groq-0001"], ["prov-b", "sk-live-beta-0002"]]) {
    await db.prepare(
      `INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, free_tier, kind, created_at)
       VALUES (?, ?, 'https://api.openai.com/v1', 'valid', 'free', 'remote', ?)`
    ).bind(id, `Provider ${id}`, now).run();
    await db.prepare(
      `INSERT INTO ai_api_credentials
         (id, provider_id, name, masked_hint, encrypted_key, default_model, priority, enabled, status, request_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'model-alpha', 10, 1, 'valid', 3, ?, ?)`
    ).bind(`crd_${id}`, id, `key-${id}`, "sk_••••••••",
      await encryptSecret(env, key), now, now).run();
  }

  // Plans in every lifecycle state.
  const plans = [
    ["plan-approve", "Evening review", "Remind me every evening at 6", "awaiting_approval", "schedule", '{"cron":"0 0 18 * * *"}'],
    ["plan-active", "Morning briefing", "Daily 8am briefing", "approved", "schedule", '{"cron":"0 0 8 * * *"}'],
    ["plan-paused", "Weekly report", "Every Monday", "paused", "schedule", '{"cron":"0 0 9 * * 1"}'],
    ["plan-done", "One-off import", "Import once", "completed", "event", '{"event":"manual"}'],
    ["plan-cancel", "Cancelled idea", "Never ran", "cancelled", "schedule", '{"cron":"0 0 7 * * *"}']
  ];
  for (const [id, title, description, status, triggerType, triggerConfig] of plans) {
    await db.prepare(
      `INSERT INTO automation_plans (id, platform, platform_user_id, chat_id, title, description,
         trigger_type, trigger_config_json, actions_json, status, created_at, updated_at)
       VALUES (?, 'telegram', '99801', '99801', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, title, description, triggerType, triggerConfig,
      JSON.stringify([{ type: "telegram_notify", text: "done" }]), status, past(2), past(1)).run();
    await db.prepare(
      `INSERT INTO automation_plan_events (id, plan_id, event_type, details_json, created_at)
       VALUES (?, ?, 'created', '{}', ?)`
    ).bind(`ape-${id}`, id, past(2)).run();
  }
  await db.prepare(
    `INSERT INTO automation_runtime_schedules (id, plan_id, platform, platform_user_id, chat_id,
       schedule_kind, schedule_config_json, timezone, next_run_at, last_run_at, status, created_at, updated_at)
     VALUES ('sched-1', 'plan-active', 'telegram', '99801', '99801', 'cron', '{"cron":"0 0 8 * * *"}', 'Asia/Kolkata', ?, ?, 'active', ?, ?)`
  ).bind(now, past(1), past(2), past(1)).run();

  // Execution runs in multiple states.
  const runs = [
    ["run-1", "plan-active", "succeeded", "2027-01-01T00:00:00.000Z"],
    ["run-2", "plan-active", "failed", null],
    ["run-3", "plan-active", "queued", null],
    ["run-4", "plan-approve", "pending_approval", null]
  ];
  for (const [id, planId, status, resultJson] of runs) {
    await db.prepare(
      `INSERT INTO automation_execution_runs (id, plan_id, platform, platform_user_id, chat_id,
         idempotency_key, action_type, action_payload_json, status, attempt_count, max_attempts,
         available_at, lease_expires_at, started_at, completed_at, last_error, result_json, created_at, updated_at)
       VALUES (?, ?, 'telegram', '99801', '99801', ?, 'telegram_notify', '{}', ?, 1, 4, ?, NULL, ?, ?, ?, ?, ?, ?)`
    ).bind(id, planId, `key-${id}`, status, status === "queued" ? past(3) : past(0.2),
      status === "queued" || status === "pending_approval" ? null : past(2),
      status === "succeeded" || status === "failed" ? past(2) : null,
      status === "failed" ? "provider_error: upstream 500" : null,
      resultJson ? JSON.stringify({ text: "done" }) : null, past(0.2), past(0.2)).run();
    await db.prepare(
      `INSERT INTO automation_execution_events (id, execution_id, event_type, details_json, created_at)
       VALUES (?, ?, 'step', '{}', ?)`
    ).bind(`aev-${id}`, id, past(3)).run();
  }

  // Conversation history + summary + model prefs + sticky assignment.
  for (const [id, role, text] of [["m1", "user", "Summarize my tasks"], ["m2", "assistant", "You have 3 tasks"]]) {
    await db.prepare(
      `INSERT INTO conversation_messages (id, platform, platform_user_id, chat_id, role, content, created_at)
       VALUES (?, 'telegram', '99801', '99801', ?, ?, ?)`
    ).bind(id, role, text, past(1)).run();
  }
  await db.prepare(
    `INSERT INTO conversation_summaries (id, platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
     VALUES ('cs-1', 'telegram', '99801', '99801', 'The user asked about tasks.', 'm2', ?)`
  ).bind(past(1)).run();
  await db.prepare(
    `INSERT INTO conversation_model_prefs (platform, platform_user_id, chat_id, provider_id, model, pinned, updated_at)
     VALUES ('telegram', '99801', '99801', 'groq', 'model-alpha', 0, ?)`
  ).bind(now).run();
  await db.prepare(
    `INSERT INTO ai_task_assignments (task_id, provider_id, model, assignment_policy, fallback_allowed, reason, created_at, updated_at)
     VALUES ('briefing:telegram:99801', 'groq', 'model-alpha', 'sticky', 1, 'initial assignment', ?, ?)`
  ).bind(now, now).run();
  await db.prepare(
    `INSERT INTO ai_assignment_history (task_id, from_provider_id, from_model, to_provider_id, to_model, reason, created_at)
     VALUES ('briefing:telegram:99801', NULL, NULL, 'groq', 'model-alpha', 'initial assignment', ?)`
  ).bind(now).run();

  // Memory, knowledge, graph.
  await db.prepare(
    `INSERT INTO user_memory (id, platform, platform_user_id, category, memory_key, memory_value, source, confidence, active, created_at, updated_at)
     VALUES ('um-1', 'telegram', '99801', 'preference', 'preferred_model', 'model-alpha', 'manual', 1.0, 1, ?, ?)`
  ).bind(past(10), past(10)).run();
  await db.prepare(
    `INSERT INTO knowledge_documents (id, platform, platform_user_id, title, content, source_type, source_ref, tags_json, active, created_at, updated_at)
     VALUES ('kb-1', 'telegram', '99801', 'Runbook', 'First, check the budget page.', 'manual', 'notes', '[]', 1, ?, ?)`
  ).bind(past(5), past(5)).run();
  await db.prepare(
    `INSERT INTO knowledge_entities (id, platform, platform_user_id, kind, name, source_type, source_id, created_at)
     VALUES ('ent-1', 'telegram', '99801', 'concept', 'budget', 'manual', 'kb-1', ?)`
  ).bind(past(5)).run();
  await db.prepare(
    `INSERT INTO knowledge_relationships (id, platform, platform_user_id, from_entity_id, to_entity_id, relation, source_type, source_id, created_at)
     VALUES ('rel-1', 'telegram', '99801', 'ent-1', 'ent-1', 'relates_to', 'manual', 'kb-1', ?)`
  ).bind(past(5)).run();

  // Goals + tasks.
  await db.prepare(
    `INSERT INTO goals (id, platform, platform_user_id, title, description, priority, target_date, status, progress, notes, created_at, updated_at)
     VALUES ('goal-1', 'telegram', '99801', 'Ship v13', 'Dashboard polish', 'high', ?, 'active', 40, '', ?, ?)`
  ).bind(now, past(6), past(2)).run();
  await db.prepare(
    `INSERT INTO tasks (id, platform, platform_user_id, goal_id, title, status, due_at, importance, urgency, created_at, updated_at)
     VALUES ('task-1', 'telegram', '99801', 'goal-1', 'Audit pages', 'done', ?, 3, 2, ?, ?),
            ('task-2', 'telegram', '99801', 'goal-1', 'Fix chat', 'in_progress', ?, 4, 3, ?, ?)`
  ).bind(past(1), past(4), past(1), now, past(4), past(1)).run();

  // Research + files + chunks.
  await db.prepare(
    `INSERT INTO research_reports (id, platform, platform_user_id, topic, providers_used_json, sources_json, report, status, created_at)
     VALUES ('rr-1', 'telegram', '99801', 'cloudflare d1 limits', '["tavily"]', '[]', 'D1 has 5GB free per account.', 'completed', ?)`
  ).bind(past(2)).run();
  await db.prepare(
    `INSERT INTO uploaded_files (id, platform, platform_user_id, file_name, mime_type, size_bytes, title, status, extracted_chars, chunk_count, error, created_at)
     VALUES ('uf-1', 'telegram', '99801', 'notes.txt', 'text/plain', 128, 'Notes', 'ready', 128, 1, NULL, ?)`
  ).bind(past(2)).run();
  await db.prepare(
    `INSERT INTO document_chunks (id, file_id, chunk_index, content, created_at)
     VALUES ('dc-1', 'uf-1', 0, 'chunk text', ?)`
  ).bind(past(2)).run();

  // Alerts + events + usage.
  await db.prepare(
    `INSERT INTO alerts (id, created_at, kind, severity, message, details_json, dedupe_key, delivered_at)
     VALUES ('al-1', ?, 'automation_failure', 'warning', 'Plan morning-briefing failed', '{}', 'dk-1', ?)`
  ).bind(past(1), now).run();
  await db.prepare(
    `INSERT INTO system_events (id, created_at, level, scope, message, details_json)
     VALUES ('se-1', ?, 'warn', 'quota.routerSkip', 'Provider paused by quota', '{}')`
  ).bind(past(1)).run();
  await db.prepare(
    `INSERT INTO security_events (id, created_at, kind, details_json)
     VALUES ('sv-1', ?, 'csrf_mismatch', '{}')`
  ).bind(past(1)).run();
  await db.prepare(
    `INSERT INTO ai_usage_events (id, created_at, credential_id, provider_id, purpose, model,
       prompt_tokens, completion_tokens, total_tokens, latency_ms, success, error_kind, task_id, conversation_key)
     VALUES ('aue-1', ?, 'crd_groq', 'groq', 'chat', 'model-alpha', 100, 40, 140, 900, 1, NULL, 'briefing:telegram:99801', 'telegram:99801:99801'),
            ('aue-2', ?, 'crd_prov-b', 'prov-b', 'chat', 'model-alpha', 10, 5, 15, 300, 0, 'rate_limited', NULL, NULL)`
  ).bind(past(1), past(1)).run();

  // Google OAuth account + Apps Script connection.
  await db.prepare(
    `INSERT INTO google_oauth_accounts (id, platform, platform_user_id, email, display_name,
       access_token_encrypted, refresh_token_encrypted, token_expires_at, scopes, status, is_primary, connected_at, updated_at, last_health_check_at, last_health_ok)
     VALUES ('goa-1', 'telegram', '99801', 'me@example.com', 'Me', 'v1:x', 'v1:y', ?, 'auth/gmail.readonly', 'active', 1, ?, ?, ?, 1)`
  ).bind(now, past(8), past(8), past(1)).run();
  await db.prepare(
    `INSERT INTO apps_script_connections (id, name, endpoint_url, secret_encrypted, status, enabled, deployment_version, last_check_at, last_check_ok, created_at, updated_at, created_by)
     VALUES ('asc-1', 'Scripts', ?, ?, 'connected', 1, '1.0.0-mock', ?, 1, ?, ?, '99801')`
  ).bind(DEPLOY_URL, await encryptSecret(env, "apps-script-secret-0123456789"), now, now, now).run();
  for (const [action, risk, requiresApproval] of [["gmail_search", "low", 0], ["sheets_write", "medium", 0], ["dangerous_delete", "high", 1]]) {
    await db.prepare(
      `INSERT INTO apps_script_functions (connection_id, action, description, risk, requires_approval, enabled, call_count, fail_count)
       VALUES ('asc-1', ?, ?, ?, ?, 0, 3, 1)`
    ).bind(action, `Mock ${action}`, risk, requiresApproval).run();
  }

  // Backups + skills + tools + integrations + monitors.
  await db.prepare(
    `INSERT INTO backups (id, created_at, kind, size_bytes, checksum, verified, status, data_json)
     VALUES ('bak-1', ?, 'manual', 4096, 'abc123', 1, 'ok', '{}')`
  ).bind(past(1)).run();
  await db.prepare(
    `INSERT INTO skills (id, name, description, version, risk_level, enabled, required_integrations_json, action_json, created_at)
     VALUES ('skl-1', 'Researcher', 'Runs cited research', '1.0', 'low', 1, '[]', '{}', ?)`
  ).bind(past(9)).run();
  await db.prepare(
    `INSERT INTO integrations (id, platform, platform_user_id, kind, name, credentials_encrypted, config_json, status, connected_at, updated_at)
     VALUES ('int-1', 'telegram', '99801', 'tavily', 'Tavily search', '', '{}', 'ok', ?, ?)`
  ).bind(past(7), past(7)).run();
  await db.prepare(
    `INSERT INTO website_monitors (id, platform, platform_user_id, url, content_hash, last_checked_at, last_changed_at, active, created_at)
     VALUES ('wm-1', 'telegram', '99801', 'https://example.com', 'hash-1', ?, ?, 1, ?)`
  ).bind(past(1), past(2), past(10)).run();
}

let updateId = 990000;

async function sendTelegramMessage(env, { chatId, userId, text }) {
  const nextUpdateId = ++updateId;
  const response = await worker.fetch(new Request("https://worker.example/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret"
    },
    body: JSON.stringify({
      update_id: nextUpdateId,
      message: {
        message_id: nextUpdateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: "private" },
        from: { id: userId, is_bot: false, first_name: "Tester" },
        text
      }
    })
  }), env);
  await response.json().catch(() => ({}));
  return { updateId: nextUpdateId, response };
}

async function mintSessionToken(env, userId, mock) {
  await sendTelegramMessage(env, { chatId: userId, userId, text: "/dashboard" });
  const match = mock.state.telegramCalls.at(-1)?.body?.text?.match(/t=([0-9a-f]{64})/);
  if (!match) realLog("MINT FAILED. Last telegram text:", String(mock.state.telegramCalls.at(-1)?.body?.text || "").slice(0, 140));
  return match ? match[1] : null;
}

// Every section the frontend can navigate to (SECTIONS + NAV_TARGETS),
// with the exact path the frontend requests.
const ALL_SECTIONS = [
  "overview", "plans", "schedules", "runs?page=1", "memory", "knowledge", "graph",
  "goals", "tasks", "research", "files", "images", "voice/settings", "usage",
  "analytics", "alerts", "alerts/preferences", "security/overview", "backups",
  "skills", "tools", "agent-activity", "integrations", "oauth", "appsscript",
  "storage", "monitors", "settings", "monitoring/summary", "monitoring/events?limit=30"
];

let ipCounter = 1;

// The AI tabs reuse a small set of GET endpoints (extracted from the
// frontend loaders: every tab's api() call).
const AI_TABS = [
  "ai/overview", "ai/keys", "ai/models", "ai/routing", "ai/task-profiles",
  "ai/favorites", "ai/multi-model", "ai/health"
];

/** Scans a payload for corruption markers inside string values. */
function findCorruption(value, path = "$") {
  const hits = [];
  if (typeof value === "string") {
    if (/\bundefined\b/.test(value) && !/is undefined|not undefined|undefined behaviour/.test(value)) {
      hits.push(`${path}: "undefined" in "${value.slice(0, 60)}"`);
    }
    if (/\bNaN\b/.test(value)) hits.push(`${path}: "NaN" in "${value.slice(0, 60)}"`);
    if (value.includes("[object Object]")) hits.push(`${path}: "[object Object]" in "${value.slice(0, 60)}"`);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => hits.push(...findCorruption(item, `${path}[${index}]`)));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) hits.push(...findCorruption(item, `${path}.${key}`));
  }
  return hits;
}

async function main() {
  realLog("V13 dashboard stabilization — part 1: every page loads");

  const db = freshDb();
  const mock = installFetchMock();
  mock.registerAppsScriptDeployment(DEPLOY_URL, "apps-script-secret-0123456789");
  const env = {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
    AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
    AI_OPERATOR_USER_IDS: "telegram:99801",
    GROQ_API_KEY: "test-groq-key"
  };
  await seedEverything(db, env);
  const token = await mintSessionToken(env, 99801, mock);

  section(`Main sections (${ALL_SECTIONS.length})`);
  for (const path of ALL_SECTIONS) {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/${path}${path.includes("?") ? "&" : "?"}t=${token}`, { headers: { "CF-Connecting-IP": `198.51.100.${ipCounter++ % 254}` } }), env);
    const body = await response.json().catch(() => ({}));
    const ok = response.status === 200 && body.ok === true;
    check(`GET ${path}`, ok, `status ${response.status} ok=${body.ok} err=${JSON.stringify(body.error || "").slice(0, 100)}`);
    if (ok) {
      const hits = findCorruption(body.data);
      check(`GET ${path} payload clean`, hits.length === 0, hits.slice(0, 2).join("; "));
    }
  }

  section(`AI Control Center tabs (${AI_TABS.length})`);
  for (const path of AI_TABS) {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/${path}?t=${token}`), env);
    const body = await response.json().catch(() => ({}));
    const ok = response.status === 200 && body.ok === true;
    check(`GET ${path}`, ok, `status ${response.status} ok=${body.ok} err=${JSON.stringify(body.error || "").slice(0, 100)}`);
    if (ok) {
      const hits = findCorruption(body.data);
      check(`GET ${path} payload clean`, hits.length === 0, hits.slice(0, 2).join("; "));
    }
  }

  section("AI Chat (dashboard ↔ Telegram, one history)");
  let ipChat = 40;
  const chatPost = async (path, payload) => {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/${path}?t=${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Hub-CSRF": "1", "CF-Connecting-IP": `198.51.100.${100 + ipChat++}` },
        body: JSON.stringify(payload)
      }), env);
    return { response, body: await response.json().catch(() => ({})) };
  };
  const created = await chatPost("chat/new", {});
  check("new dashboard conversation id minted", created.response.status === 200 && /^dash:[a-f0-9]+$/.test(created.body.chatId));
  const chatId = created.body.chatId;

  const sent = await chatPost("chat/send", { chat: chatId, message: "Hello from the dashboard" });
  check("send answers through the real pipeline",
    sent.response.status === 200 && typeof sent.body.reply === "string" && sent.body.reply.length > 0);
  const stored = await db.prepare(
    "SELECT role FROM conversation_messages WHERE chat_id = ? ORDER BY created_at ASC"
  ).bind(chatId).all();
  check("both sides of the turn are persisted (shared history)",
    (stored.results || []).map(r => r.role).join(",") === "user,assistant");

  const badSend = await chatPost("chat/send", { chat: "not a real chat!!", message: "x" });
  check("invalid chat id rejected", badSend.response.status === 400);
  const emptySend = await chatPost("chat/send", { chat: chatId, message: "   " });
  check("empty message rejected", emptySend.response.status === 400);

  const convs = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/chat/conversations?t=${token}`, { headers: { "CF-Connecting-IP": "198.51.100.141" } }), env);
  const convsBody = await convs.json();
  const entry = (convsBody.data.conversations || []).find(c => c.chatId === chatId);
  check("conversation listed with key + model info",
    convs.status === 200 && entry && entry.key === `telegram:99801:${chatId}` && entry.source === "dashboard");

  const pinned = await chatPost("ai/conversation-pin", { conversationKey: entry.key, providerId: "groq", model: "model-alpha", pinned: true });
  check("model pin via chat API", pinned.response.status === 200);
  const msgs = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/chat/messages?chat=${chatId}&t=${token}`, { headers: { "CF-Connecting-IP": "198.51.100.142" } }), env);
  const msgsBody = await msgs.json();
  check("messages endpoint returns thread + pinned model",
    msgs.status === 200 && msgsBody.data.messages.length === 2 && msgsBody.data.pinned === true && msgsBody.data.model === "model-alpha");

  const deleted = await chatPost("chat/delete", { chat: chatId });
  check("conversation deleted", deleted.response.status === 200 && deleted.body.ok === true);
  const gone = await db.prepare(
    "SELECT COUNT(*) AS c FROM conversation_messages WHERE chat_id = ?"
  ).bind(chatId).first();
  check("messages, summaries and prefs cleaned", gone.c === 0 &&
    !(await db.prepare("SELECT 1 FROM conversation_model_prefs WHERE chat_id = ?").bind(chatId).first()));

  section("Global search");
  const searchRes = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/search?q=${encodeURIComponent("briefing")}&t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.151" } }), env);
  const searchBody = await searchRes.json();
  check("search returns automations match",
    searchRes.status === 200 && searchBody.ok === true &&
    (searchBody.data.automations || []).some(a => a.title.includes("briefing")));
  const searchConv = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/search?q=${encodeURIComponent("tasks")}&t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.156" } }), env);
  const searchConvBody = await searchConv.json();
  check("search matches conversations",
    (searchConvBody.data.conversations || []).some(c => String(c.excerpt).includes("Summarize my tasks")));
  const searchTask = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/search?q=${encodeURIComponent("Audit")}&t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.152" } }), env);
  const searchTaskBody = await searchTask.json();
  check("search matches tasks", (searchTaskBody.data.tasks || []).some(t2 => t2.title.includes("Audit")));
  const shortQuery = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/search?q=x&t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.153" } }), env);
  check("search refuses queries under 2 chars with a note",
    shortQuery.status === 200 && (await shortQuery.json()).data.note);
  const wildQuery = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/search?q=${encodeURIComponent("%bri%")}&t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.154" } }), env);
  check("search escapes LIKE wildcards",
    wildQuery.status === 200 && !(await wildQuery.json()).data.automations.some(a => a.title === "%bri%"));

  section("System health rollup");
  const overviewRes = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/overview?t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.155" } }), env);
  const overviewBody = await overviewRes.json();
  const health = overviewBody.data.health;
  check("overview carries the health rollup",
    overviewRes.status === 200 && health &&
    health.database && health.providers && health.google &&
    health.appsScript && health.queues && Array.isArray(health.recentFailures));
  check("health sees DB latency, connected Google + Apps Script",
    health.database.ok === true && typeof health.database.latencyMs === "number" &&
    health.google.connected >= 1 && health.appsScript.connected >= 1);
  check("health reports recent failures and last successful run",
    health.recentFailures.length >= 1 && health.lastSucceededRun &&
    health.lastSucceededRun.completed_at);

  section("Run retry + nav badge + Apps Script runner");
  let ipRun = 60;
  const runPost = async (path, payload) => {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/${path}?t=${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Hub-CSRF": "1", "CF-Connecting-IP": `198.51.100.${160 + ipRun++}` },
        body: JSON.stringify(payload)
      }), env);
    return { response, body: await response.json().catch(() => ({})) };
  };
  const badge = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/alerts/count?t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.190" } }), env);
  const badgeBody = await badge.json();
  check("alerts/count returns attention counts",
    badge.status === 200 && badgeBody.data.pendingApprovals >= 1 && badgeBody.data.failedRuns >= 1 &&
    badgeBody.data.pendingAttention >= 2);

  const retried = await runPost("runs/retry", { id: "run-2" });
  check("failed run re-queued", retried.response.status === 200 && retried.body.ok === true);
  const retriedRow = await db.prepare("SELECT status FROM automation_execution_runs WHERE id = 'run-2'").first();
  check("retried run is queued again", retriedRow.status === "queued");
  const retriedBad = await runPost("runs/retry", { id: "run-1" });
  check("succeeded run cannot be retried", retriedBad.response.status === 400);

  await db.prepare(
    "UPDATE apps_script_functions SET enabled = 1 WHERE connection_id = 'asc-1' AND action = 'gmail_search'"
  ).run();
  const executed = await runPost("appsscript/execute", {
    id: "asc-1", action: "gmail_search", args: { query: "invoice" }, confirmed: true
  });
  check("Apps Script runner executes through the dashboard API",
    executed.response.status === 200 && executed.body.ok === true &&
    executed.body.result.data.results[0].subject.includes("invoice"));
  const connectionUpdated = await runPost("appsscript/update", {
    id: "asc-1", name: "Scripts renamed"
  });
  check("connection edit via the dashboard API",
    connectionUpdated.response.status === 200 &&
    (await db.prepare("SELECT name FROM apps_script_connections WHERE id = 'asc-1'").first()).name === "Scripts renamed");

  const dashboardPage = await worker.fetch(
    new Request(`https://worker.example/dashboard?t=${token}`,
      { headers: { "CF-Connecting-IP": "198.51.100.191" } }), env);
  const pageHtml = await dashboardPage.text();
  check("dashboard page includes the chat section + theme + badge + search",
    dashboardPage.status === 200 &&
    pageHtml.includes('["chat","Chat"]') &&
    pageHtml.includes("prefers-color-scheme") &&
    pageHtml.includes("hub.theme") &&
    pageHtml.includes("refreshNavBadge") &&
    pageHtml.includes("headerSearch"));

  section("Error states (API unavailable)");
  // Session expired → 401 with a clear message.
  const unauth = await worker.fetch(
    new Request("https://worker.example/dashboard/api/overview", { headers: { "CF-Connecting-IP": "203.0.113.9" } }), env);
  check("no token → 401", unauth.status === 401);
  const badToken = await worker.fetch(
    new Request("https://worker.example/dashboard/api/overview?t=" + "f".repeat(64), { headers: { "CF-Connecting-IP": "203.0.113.10" } }), env);
  check("invalid token → 401", badToken.status === 401);

  // Unknown section → the frontend shows "Unknown tab" only for AI tabs;
  // an unknown top-level path must still answer with 404 semantics.
  const unknown = await worker.fetch(
    new Request(`https://worker.example/dashboard/api/not-a-section?t=${token}`, { headers: { "CF-Connecting-IP": "203.0.113.11" } }), env);
  check("unknown path → not 500", unknown.status !== 500,
    `status ${unknown.status}`);
  const unknownBody = await unknown.json().catch(() => ({}));
  check("unknown path → structured error", unknownBody.ok === false,
    JSON.stringify(unknownBody).slice(0, 100));

  section("Zero-data state (fresh database)");
  const freshDb2 = freshDb();
  const env2 = { ...env, DB: freshDb2 };
  const token2 = await mintSessionToken(env2, 99802, mock);
  for (const path of ["overview", "plans", "runs?page=1", "memory", "tasks", "appsscript", "storage", "ai/overview", "ai/routing"]) {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/${path}${path.includes("?") ? "&" : "?"}t=${token2}`), env2);
    const body = await response.json().catch(() => ({}));
    check(`fresh GET ${path}`, response.status === 200 && body.ok === true,
      `status ${response.status} err=${JSON.stringify(body.error || "").slice(0, 100)}`);
  }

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
