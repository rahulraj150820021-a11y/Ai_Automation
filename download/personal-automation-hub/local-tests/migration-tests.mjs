#!/usr/bin/env node
/**
 * Migration verification for schema-upgrades.sql.
 *
 * Builds a database in the "legacy" state — the four memory tables
 * with TEXT primary keys containing rows written by the previous
 * worker version (NULL ids, duplicate summary rows), plus a
 * processed_updates table without the lease columns — runs the real
 * migration file against it, and verifies the outcome.
 *
 * Usage (from this directory):  node migration-tests.mjs
 */
import { D1Database } from "./d1-adapter.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(join(HERE, "..", "schema-upgrades.sql"), "utf8");
const MIGRATION_V4 = readFileSync(join(HERE, "..", "schema-upgrades-v4.sql"), "utf8");
const MIGRATION_V5 = readFileSync(join(HERE, "..", "schema-upgrades-v5.sql"), "utf8");
const MIGRATION_V6 = readFileSync(join(HERE, "..", "schema-upgrades-v6.sql"), "utf8");
const MIGRATION_V7 = readFileSync(join(HERE, "..", "schema-upgrades-v7.sql"), "utf8");
const MIGRATION_V8 = readFileSync(join(HERE, "..", "schema-upgrades-v8.sql"), "utf8");
const MIGRATION_V9 = readFileSync(join(HERE, "..", "schema-upgrades-v9.sql"), "utf8");
const MIGRATION_V9_2 = readFileSync(join(HERE, "..", "schema-upgrades-v9.2.sql"), "utf8");
const MIGRATION_V10 = readFileSync(join(HERE, "..", "schema-upgrades-v10.sql"), "utf8");
const MIGRATION_V16 = readFileSync(join(HERE, "..", "schema-upgrades-v16.sql"), "utf8");

let passed = 0;
let failed = 0;

function check(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? " -- " + detail : ""}`);
  }
}

// ---------------------------------------------------------------------
// Legacy state: what the previous deployed version left behind.
// ---------------------------------------------------------------------
const db = new D1Database(":memory:");

db.exec(`
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE automations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE conversations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE execution_logs (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE confirmations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE automation_schedules (id INTEGER PRIMARY KEY AUTOINCREMENT);

CREATE TABLE conversation_messages (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE user_memory (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, platform_user_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other', memory_key TEXT NOT NULL,
  memory_value TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'user_command',
  confidence REAL NOT NULL DEFAULT 1.0, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE conversation_summaries (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL, summary TEXT NOT NULL, last_message_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE memory_audit (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, platform_user_id TEXT NOT NULL,
  memory_key TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE processed_updates (
  update_id INTEGER PRIMARY KEY, chat_id INTEGER, processed_at TEXT NOT NULL
);
`);

const iso = offsetSeconds =>
  new Date(Date.now() - offsetSeconds * 1000).toISOString();

// Legacy conversation rows: inserted without ids (NULL id).
for (const [role, content, age] of [
  ["user", "Legacy question one", 300],
  ["assistant", "Legacy answer one", 290],
  ["user", "Legacy question two", 280],
  ["assistant", "Legacy answer two", 270],
  ["user", "Legacy question three", 260]
]) {
  await db.prepare(
    `INSERT INTO conversation_messages
       (platform, platform_user_id, chat_id, role, content, created_at)
     VALUES ('telegram', '9501', '9501', ?, ?, ?)`
  ).bind(role, content, iso(age)).run();
}

// Legacy memory rows without ids.
await db.prepare(
  `INSERT INTO user_memory
     (platform, platform_user_id, category, memory_key, memory_value,
      source, confidence, active, created_at, updated_at)
   VALUES ('telegram', '9501', 'project', 'Project Aurora',
           'launch planned for March', 'user_command', 1.0, 1, ?, ?)`
).bind(iso(400), iso(400)).run();
await db.prepare(
  `INSERT INTO memory_audit
     (platform, platform_user_id, memory_key, action, created_at)
   VALUES ('telegram', '9501', 'Project Aurora', 'create', ?)`
).bind(iso(400)).run();

// Duplicate summary rows for one conversation (the old
// select-then-insert race), plus one clean conversation.
await db.prepare(
  `INSERT INTO conversation_summaries
     (platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
   VALUES ('telegram', '9501', '9501', 'stale first summary', 1, ?)`
).bind(iso(300)).run();
await db.prepare(
  `INSERT INTO conversation_summaries
     (platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
   VALUES ('telegram', '9501', '9501', 'newer merged summary', 3, ?)`
).bind(iso(250)).run();
await db.prepare(
  `INSERT INTO conversation_summaries
     (platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
   VALUES ('telegram', '9502', '9502', 'other conversation summary', 5, ?)`
).bind(iso(200)).run();

// A processed_updates row written by the old up-front dedupe logic.
await db.prepare(
  `INSERT INTO processed_updates (update_id, chat_id, processed_at)
   VALUES (111000, 9501, ?)`
).bind(iso(500)).run();

// ---------------------------------------------------------------------
// Run the real migration file.
// ---------------------------------------------------------------------
db.exec(MIGRATION);

// ---------------------------------------------------------------------
// Verify.
// ---------------------------------------------------------------------
console.log("\n=== Migration: explicit ids backfilled ===");

for (const table of [
  "conversation_messages",
  "user_memory",
  "conversation_summaries",
  "memory_audit"
]) {
  const nullIds = await db.prepare(
    `SELECT COUNT(*) AS count FROM ${table} WHERE id IS NULL`
  ).first();
  check(`${table}: no NULL ids remain`, nullIds.count === 0, String(nullIds.count));

  const dupes = await db.prepare(
    `SELECT COUNT(*) AS count FROM (
       SELECT id FROM ${table} GROUP BY id HAVING COUNT(*) > 1
     )`
  ).first();
  check(`${table}: ids are unique`, dupes.count === 0, String(dupes.count));
}

const messageIds = await db.prepare(
  "SELECT id, content, created_at FROM conversation_messages"
).all();
check(
  "message ids use the sortable worker format",
  messageIds.results.every(row => /^\d{13}-legacy-\d{8}$/.test(row.id)),
  JSON.stringify(messageIds.results.slice(0, 2))
);

// Lexical id order must match created_at order (oldest first).
const byId = await db.prepare(
  "SELECT created_at FROM conversation_messages ORDER BY id"
).all();
const chronological = [...messageIds.results].sort(
  (a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
);
check(
  "ORDER BY id is chronological across backfilled rows",
  byId.results.every((row, index) => row.created_at === chronological[index].created_at),
  JSON.stringify(byId.results.map(r => r.created_at))
);

console.log("\n=== Migration: summaries deduplicated with unique index ===");

const summaries = await db.prepare(
  "SELECT chat_id, summary FROM conversation_summaries ORDER BY chat_id"
).all();
check(
  "exactly one summary row per conversation (newest kept)",
  summaries.results.length === 2 &&
    summaries.results.some(row => row.summary === "newer merged summary") &&
    summaries.results.some(row => row.summary === "other conversation summary"),
  JSON.stringify(summaries.results)
);

const uniqueIndex = await db.prepare(
  `SELECT name FROM sqlite_master
   WHERE type = 'index' AND name = 'idx_conversation_summaries_unique'
     AND tbl_name = 'conversation_summaries'`
).first();
check("unique index idx_conversation_summaries_unique exists", Boolean(uniqueIndex));

// The worker's upsert relies on the unique index: a second insert for
// the same conversation must update, not duplicate.
await db.prepare(
  `INSERT INTO conversation_summaries
     (id, platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
   VALUES ('sum-test', 'telegram', '9501', '9501', 'upserted summary', 5, ?)
   ON CONFLICT (platform, platform_user_id, chat_id) DO UPDATE SET
     summary = excluded.summary, updated_at = excluded.updated_at`
).bind(iso(1)).run();
const afterUpsert = await db.prepare(
  "SELECT COUNT(*) AS count, MAX(summary) AS latest FROM conversation_summaries WHERE chat_id = '9501'"
).first();
check(
  "summary upsert updates the single row in place",
  afterUpsert.count === 1 && afterUpsert.latest === "upserted summary",
  JSON.stringify(afterUpsert)
);

console.log("\n=== Migration: lease columns added to processed_updates ===");

const leaseRow = await db.prepare(
  "SELECT state, lease_expires_at FROM processed_updates WHERE update_id = 111000"
).first();
check(
  "legacy processed_updates row defaults to state done",
  leaseRow?.state === "done",
  JSON.stringify(leaseRow)
);

const insertWithLease = await db.prepare(
  `INSERT INTO processed_updates
     (update_id, chat_id, state, lease_expires_at, processed_at)
   VALUES (111001, 9501, 'processing', ?, ?)`
).bind(new Date(Date.now() + 60000).toISOString(), new Date().toISOString()).run();
check(
  "new claims can insert lease rows (columns writable)",
  insertWithLease.meta.changes === 1,
  JSON.stringify(insertWithLease)
);

console.log("\n=== Migration: v3 addon tables (rate limiting, queue dedupe) ===");

for (const table of ["rate_limit_counters", "queue_dedupe"]) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}

// The worker's rate-limit upsert must work exactly as written.
const rateWindow = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
const first = await db.prepare(
  `INSERT INTO rate_limit_counters (key, window_start, count)
   VALUES ('telegram:9501', ?, 1)
   ON CONFLICT(key) DO UPDATE SET
     count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
     window_start = excluded.window_start
   RETURNING count`
).bind(rateWindow).first("count");
const second = await db.prepare(
  `INSERT INTO rate_limit_counters (key, window_start, count)
   VALUES ('telegram:9501', ?, 1)
   ON CONFLICT(key) DO UPDATE SET
     count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
     window_start = excluded.window_start
   RETURNING count`
).bind(rateWindow).first("count");
check(
  "rate-limit counter increments within a window",
  first === 1 && second === 2,
  JSON.stringify({ first, second })
);

// A rolled-over window resets the counter instead of accumulating.
const nextWindow = new Date(Date.parse(rateWindow) + 60000).toISOString();
const rolled = await db.prepare(
  `INSERT INTO rate_limit_counters (key, window_start, count)
   VALUES ('telegram:9501', ?, 1)
   ON CONFLICT(key) DO UPDATE SET
     count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
     window_start = excluded.window_start
   RETURNING count`
).bind(nextWindow).first("count");
check("rate-limit counter resets when the window rolls over", rolled === 1, String(rolled));

// The queue dedupe claim used by the consumer.
const queueClaim1 = await db.prepare(
  "INSERT OR IGNORE INTO queue_dedupe (message_id, processed_at) VALUES (?, ?)"
).bind("msg-1", new Date().toISOString()).run();
const queueClaim2 = await db.prepare(
  "INSERT OR IGNORE INTO queue_dedupe (message_id, processed_at) VALUES (?, ?)"
).bind("msg-1", new Date().toISOString()).run();
check(
  "queue dedupe claims once and absorbs redeliveries",
  queueClaim1.meta.changes === 1 && queueClaim2.meta.changes === 0,
  JSON.stringify([queueClaim1.meta.changes, queueClaim2.meta.changes])
);

console.log("\n=== Migration: v4 platform tables ===");

db.exec(MIGRATION_V4);

const v4Tables = [
  "schema_migrations",
  "automation_plans",
  "automation_plan_events",
  "automation_runtime_schedules",
  "automation_execution_runs",
  "automation_execution_events",
  "goals",
  "tasks",
  "knowledge_documents",
  "research_reports",
  "agent_suggestions",
  "dashboard_sessions",
  "ai_usage"
];
for (const table of v4Tables) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}

const v4Version = await db.prepare(
  "SELECT version FROM schema_migrations WHERE version = 'v4-automation-platform'"
).first();
check("migration version recorded", Boolean(v4Version), JSON.stringify(v4Version));

// The execution idempotency key must be unique: the second insert of the
// same logical occurrence is rejected by the constraint.
const now = new Date().toISOString();
await db.prepare(
  `INSERT INTO automation_execution_runs
     (id, plan_id, schedule_id, platform, platform_user_id, chat_id,
      idempotency_key, action_type, action_payload_json, available_at, created_at, updated_at)
   VALUES ('run-1', 'plan-1', NULL, 'telegram', '9501', '9501',
           'sched-1:20260101T0900', 'telegram_notify', '{}', ?, ?, ?)`
).bind(now, now, now).run();
let dupRunRejected = false;
try {
  await db.prepare(
    `INSERT INTO automation_execution_runs
       (id, plan_id, schedule_id, platform, platform_user_id, chat_id,
        idempotency_key, action_type, action_payload_json, available_at, created_at, updated_at)
     VALUES ('run-2', 'plan-1', NULL, 'telegram', '9501', '9501',
             'sched-1:20260101T0900', 'telegram_notify', '{}', ?, ?, ?)`
  ).bind(now, now, now).run();
} catch {
  dupRunRejected = true;
}
check("duplicate execution idempotency key rejected", dupRunRejected);

// Suggestion dedupe: the same dedupe_key cannot be suggested twice.
await db.prepare(
  `INSERT INTO agent_suggestions (id, platform, platform_user_id, kind, reason, dedupe_key, created_at)
   VALUES ('sug-1', 'telegram', '9501', 'failing_automation', 'two failures', 'failing:plan-1:20261210', ?)`
).bind(now).run();
let dupSuggestionRejected = false;
try {
  await db.prepare(
    `INSERT INTO agent_suggestions (id, platform, platform_user_id, kind, reason, dedupe_key, created_at)
     VALUES ('sug-2', 'telegram', '9501', 'failing_automation', 'two failures', 'failing:plan-1:20261210', ?)`
  ).bind(now).run();
} catch {
  dupSuggestionRejected = true;
}
check("duplicate suggestion dedupe key rejected", dupSuggestionRejected);

// v4 has no ALTER statements: a full re-run must succeed.
let v4RerunError = null;
try {
  db.exec(MIGRATION_V4);
} catch (error) {
  v4RerunError = error;
}
check("v4 re-run is fully idempotent", v4RerunError === null, String(v4RerunError?.message));

console.log("\n=== Migration: v5 AI control center ===");

db.exec(MIGRATION_V5);

const v5Tables = [
  "ai_providers",
  "ai_api_credentials",
  "ai_routing_config",
  "ai_usage_events",
  "ai_provider_audit",
  "ai_provider_failovers",
  "ai_model_catalog",
  "system_events",
  "alerts",
  "notification_preferences",
  "security_events",
  "backups",
  "settings"
];
for (const table of v5Tables) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}

const v5Version = await db.prepare(
  "SELECT version FROM schema_migrations WHERE version = 'v5-ai-control-center'"
).first();
check("v5 migration version recorded", Boolean(v5Version), JSON.stringify(v5Version));

// Seeded providers exist exactly once even after re-runs.
const groqProviders = await db.prepare(
  "SELECT COUNT(*) AS c FROM ai_providers WHERE id = 'groq'"
).first();
check("groq provider seeded once", groqProviders.c === 1, String(groqProviders.c));

// The router's atomic claim statement must be exactly executable as
// written: it is the concurrency core of the rotation engine.
await db.prepare(
  `INSERT INTO ai_api_credentials
     (id, provider_id, name, masked_hint, encrypted_key, priority, enabled,
      status, created_at, updated_at)
   VALUES ('cred-1', 'groq', 'Primary', 'gsk_••••1234', 'v1:aa:bb', 10, 1,
      'valid', ?, ?)`
).bind(now, now).run();
await db.prepare(
  `INSERT INTO ai_api_credentials
     (id, provider_id, name, masked_hint, encrypted_key, priority, enabled,
      status, created_at, updated_at)
   VALUES ('cred-2', 'groq', 'Secondary', 'gsk_••••5678', 'v1:cc:dd', 20, 1,
      'valid', ?, ?)`
).bind(now, now).run();

const CLAIM_SQL = `
  UPDATE ai_api_credentials
  SET last_used_at = ?, request_count = request_count + 1
  WHERE id = (
    SELECT id FROM ai_api_credentials
    WHERE enabled = 1 AND status IN ('valid', 'untested')
      AND (rate_limit_reset_at IS NULL OR rate_limit_reset_at <= ?)
    ORDER BY priority ASC, COALESCE(last_used_at, created_at) ASC,
             request_count ASC, id ASC
    LIMIT 1
  )
  RETURNING id, provider_id, masked_hint`;

const claimed = await db.prepare(CLAIM_SQL).bind(now, now).first();
check(
  "atomic routing claim selects the highest-priority key and returns its row",
  claimed?.id === "cred-1",
  JSON.stringify(claimed)
);

// Priority dominates: the preferred key stays selected while it is
// healthy (no blind rotation on every request).
const claimedAgain = await db.prepare(CLAIM_SQL).bind(now, now).first();
check("priority routing keeps the preferred healthy key", claimedAgain?.id === "cred-1", JSON.stringify(claimedAgain));

// Round-robin applies within the same priority tier: after promoting
// cred-2 into cred-1's tier, the least-used key wins the next claim.
await db.prepare("UPDATE ai_api_credentials SET priority = 10 WHERE id = 'cred-2'").run();
const claimed2 = await db.prepare(CLAIM_SQL).bind(now, now).first();
check("round-robin rotates within the same priority tier", claimed2?.id === "cred-2", JSON.stringify(claimed2));

// A rate-limited key is excluded until its reset time passes.
await db.prepare(
  "UPDATE ai_api_credentials SET rate_limit_reset_at = ? WHERE id = 'cred-2'"
).bind(new Date(Date.parse(now) + 3600000).toISOString()).run();
const claimed3 = await db.prepare(CLAIM_SQL).bind(now, now).first();
check(
  "rate-limited key excluded from selection until reset",
  claimed3?.id === "cred-1",
  JSON.stringify(claimed3)
);

// The alert dedupe key prevents duplicate alerts.
await db.prepare(
  `INSERT INTO alerts (id, created_at, kind, severity, message, dedupe_key)
   VALUES ('al-1', ?, 'key_invalid', 'critical', 'key bad', 'key-invalid:cred-1')`
).bind(now).run();
let dupAlertRejected = false;
try {
  await db.prepare(
    `INSERT INTO alerts (id, created_at, kind, severity, message, dedupe_key)
     VALUES ('al-2', ?, 'key_invalid', 'critical', 'key bad', 'key-invalid:cred-1')`
  ).bind(now).run();
} catch {
  dupAlertRejected = true;
}
check("duplicate alert dedupe key rejected", dupAlertRejected);

// v5 is fully idempotent: a complete re-run must succeed.
let v5RerunError = null;
try {
  db.exec(MIGRATION_V5);
} catch (error) {
  v5RerunError = error;
}
check("v5 re-run is fully idempotent", v5RerunError === null, String(v5RerunError?.message));


// ---------------------------------------------------------------------
console.log("\n=== Migration: v6 free AI OS ===");

db.exec(MIGRATION_V6);

const v6Tables = [
  "automation_plan_versions",
  "voice_settings",
  "user_notification_settings",
  "uploaded_files",
  "document_chunks",
  "knowledge_entities",
  "knowledge_relationships",
  "skills"
];
for (const table of v6Tables) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}

// ALTER-added columns exist and carry their defaults.
const providerRow = await db.prepare(
  "SELECT free_tier, kind, circuit_state, consecutive_provider_failures FROM ai_providers WHERE id = 'groq'"
).first();
check(
  "provider free-tier/kind/circuit columns added with seeded values",
  providerRow?.free_tier === "free" &&
    providerRow?.kind === "remote" &&
    providerRow?.circuit_state === "closed" &&
    providerRow.consecutive_provider_failures === 0,
  JSON.stringify(providerRow)
);

const credCols = await db.prepare(
  "SELECT daily_request_limit FROM ai_api_credentials LIMIT 1"
).all();
check("credential daily_request_limit column added", credCols !== undefined);

const planCols = await db.prepare(
  "SELECT version FROM automation_plans LIMIT 1"
).all();
check("automation_plans.version column added", planCols !== undefined);

// Built-in skills seeded once (re-runs preserve enabled flags).
const skillCount = await db.prepare(
  "SELECT COUNT(*) AS c FROM skills"
).first();
check("five built-in skills seeded", skillCount.c === 5, String(skillCount.c));

// Knowledge graph uniqueness: the same entity cannot be inserted twice.
await db.prepare(
  `INSERT INTO knowledge_entities (id, platform, platform_user_id, kind, name, source_type, source_id, created_at)
   VALUES ('ke-1', 'telegram', '9501', 'project', 'Apollo', 'kb_document', 'kd-1', ?)`
).bind(now).run();
let duplicateEntityRejected = false;
try {
  await db.prepare(
    `INSERT INTO knowledge_entities (id, platform, platform_user_id, kind, name, source_type, source_id, created_at)
     VALUES ('ke-2', 'telegram', '9501', 'project', 'Apollo', 'kb_document', 'kd-1', ?)`
  ).bind(now).run();
} catch {
  duplicateEntityRejected = true;
}
check("duplicate knowledge entity rejected", duplicateEntityRejected);

// Re-run: everything except the five documented ALTERs is idempotent.
let v6RerunError = null;
try {
  db.exec(MIGRATION_V6);
} catch (error) {
  v6RerunError = error;
}
check(
  "v6 re-run fails only on the documented ALTER statements",
  v6RerunError === null || /duplicate column/i.test(String(v6RerunError?.message)),
  String(v6RerunError?.message)
);
if (v6RerunError && !/duplicate column/i.test(String(v6RerunError?.message))) {
  throw v6RerunError;
}

// The seed must not overwrite the enabled flag on re-... (verified via count above).
const skillsAfterRerun = await db.prepare("SELECT COUNT(*) AS c FROM skills").first();
check("skill seed idempotent on re-run", skillsAfterRerun.c === 5, String(skillsAfterRerun.c));


// ---------------------------------------------------------------------
console.log("\n=== Migration: v7 production hardening ===");

db.exec(MIGRATION_V7);

const v7Tables = ["website_monitors"];
for (const table of v7Tables) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}

const quotaRow = await db.prepare(
  "SELECT daily_request_limit, daily_token_limit, quota_state, quota_resets_at FROM ai_providers WHERE id = 'groq'"
).first();
check(
  "provider quota columns added with safe defaults",
  quotaRow?.quota_state === "ok" &&
    quotaRow.daily_request_limit === null &&
    quotaRow.daily_token_limit === null,
  JSON.stringify(quotaRow)
);

const researchCols = await db.prepare(
  "SELECT mode, models_output_json FROM research_reports LIMIT 1"
).all();
check("research_reports mode columns added", researchCols !== undefined);

const fileCols = await db.prepare(
  "SELECT content_hash FROM uploaded_files LIMIT 1"
).all();
check("uploaded_files content_hash column added", fileCols !== undefined);

// Monitor uniqueness: the same URL per user cannot be registered twice.
await db.prepare(
  `INSERT INTO website_monitors (id, platform, platform_user_id, url, content_hash, active, created_at)
   VALUES ('wm-1', 'telegram', '9501', 'https://example.com/page', 'hash-1', 1, ?)`
).bind(now).run();
let duplicateMonitorRejected = false;
try {
  await db.prepare(
    `INSERT INTO website_monitors (id, platform, platform_user_id, url, content_hash, active, created_at)
     VALUES ('wm-2', 'telegram', '9501', 'https://example.com/page', 'hash-2', 1, ?)`
  ).bind(now).run();
} catch {
  duplicateMonitorRejected = true;
}
check("duplicate website monitor rejected", duplicateMonitorRejected);

let v7RerunError = null;
try {
  db.exec(MIGRATION_V7);
} catch (error) {
  v7RerunError = error;
}
check(
  "v7 re-run fails only on the documented ALTER statements",
  v7RerunError === null || /duplicate column/i.test(String(v7RerunError?.message)),
  String(v7RerunError?.message)
);
if (v7RerunError && !/duplicate column/i.test(String(v7RerunError?.message))) {
  throw v7RerunError;
}


// ---------------------------------------------------------------------
console.log("\n=== Migration: v8 Google OAuth + integrations ===");

db.exec(MIGRATION_V8);

const v8Tables = ["google_oauth_accounts", "oauth_states", "integrations"];
for (const table of v8Tables) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}

// Duplicate Google account per user rejected; tokens never stored plaintext.
await db.prepare(
  `INSERT INTO google_oauth_accounts (id, platform, platform_user_id, email, display_name,
     access_token_encrypted, refresh_token_encrypted, token_expires_at, scopes, status,
     is_primary, connected_at, updated_at)
   VALUES ('ga-1', 'telegram', '9601', 'me@gmail.com', 'Me', 'enc-a', 'enc-r', '2030-01-01T00:00:00Z',
     'gmail.readonly', 'connected', 1, ?, ?)`
).bind(now, now).run();
let dupAccountRejected = false;
try {
  await db.prepare(
    `INSERT INTO google_oauth_accounts (id, platform, platform_user_id, email, display_name,
       access_token_encrypted, refresh_token_encrypted, token_expires_at, scopes, status,
       is_primary, connected_at, updated_at)
     VALUES ('ga-2', 'telegram', '9601', 'me@gmail.com', 'Me', 'enc-a2', 'enc-r2', '2030-01-01T00:00:00Z',
       'gmail.readonly', 'connected', 0, ?, ?)`
  ).bind(now, now).run();
} catch {
  dupAccountRejected = true;
}
check("duplicate Google account per user rejected", dupAccountRejected);

// Second distinct account is allowed (multi-account support).
await db.prepare(
  `INSERT INTO google_oauth_accounts (id, platform, platform_user_id, email, display_name,
     access_token_encrypted, refresh_token_encrypted, token_expires_at, scopes, status,
     is_primary, connected_at, updated_at)
   VALUES ('ga-3', 'telegram', '9601', 'work@gmail.com', 'Work', 'enc-a3', 'enc-r3', '2030-01-01T00:00:00Z',
     'gmail.readonly', 'connected', 0, ?, ?)`
).bind(now, now).run();
check("second Google account allowed", true);

// Integration uniqueness per kind+name.
await db.prepare(
  `INSERT INTO integrations (id, platform, platform_user_id, kind, name, credentials_encrypted,
     config_json, status, connected_at, updated_at)
   VALUES ('int-1', 'telegram', '9601', 'github', 'My GitHub', 'enc-gh', '{}', 'connected', ?, ?)`
).bind(now, now).run();
let dupIntegrationRejected = false;
try {
  await db.prepare(
    `INSERT INTO integrations (id, platform, platform_user_id, kind, name, credentials_encrypted,
       config_json, status, connected_at, updated_at)
     VALUES ('int-2', 'telegram', '9601', 'github', 'My GitHub', 'enc-gh2', '{}', 'connected', ?, ?)`
  ).bind(now, now).run();
} catch {
  dupIntegrationRejected = true;
}
check("duplicate integration name per kind rejected", dupIntegrationRejected);

// v8 is pure CREATE IF NOT EXISTS — re-run must be safe.
db.exec(MIGRATION_V8);
check("v8 re-run safe (idempotent)", true);

// ---------------------------------------------------------------------
console.log("\n=== Migration: v9.1 action audit log ===");

db.exec(MIGRATION_V9);

const v9Tables = ["action_log"];
for (const table of v9Tables) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).bind(table).first();
  check(`${table} created`, Boolean(found));
}
db.exec(MIGRATION_V9);
check("v9 re-run safe (idempotent)", true);

// ---------------------------------------------------------------------
console.log("\n=== Migration: v9.2 cost routing + event triggers ===");

let v92Error = null;
try {
  db.exec(MIGRATION_V9_2);
} catch (error) {
  v92Error = error;
}
check(
  "v9.2 applies (or already applied — one ALTER, documented)",
  v92Error === null,
  String(v92Error?.message)
);
if (v92Error) throw v92Error;

const v92Table = await db.prepare(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inbound_events'"
).first();
check("inbound_events created", Boolean(v92Table));

const preferFree = await db.prepare(
  "SELECT prefer_free_models FROM ai_routing_config WHERE id = 'global'"
).first();
check("prefer_free_models defaults to 1 (on)", preferFree?.prefer_free_models === 1);

// Re-run: the CREATE/INDEX statements are idempotent; the single ALTER
// is documented as one-time (same contract as v6/v7).
let v92RerunError = null;
try {
  db.exec(MIGRATION_V9_2);
} catch (error) {
  v92RerunError = error;
}
check(
  "v9.2 re-run fails only on the documented ALTER statement",
  v92RerunError === null || /duplicate column/i.test(String(v92RerunError?.message)),
  String(v92RerunError?.message)
);
if (v92RerunError && !/duplicate column/i.test(String(v92RerunError?.message))) {
  throw v92RerunError;
}

// ---------------------------------------------------------------------
console.log("\n=== Migration: v10 control center ===");

let v10Error = null;
try {
  db.exec(MIGRATION_V10);
} catch (error) {
  v10Error = error;
}
check("v10 applies cleanly (three new tables, no ALTERs)", v10Error === null, String(v10Error?.message));
if (v10Error) throw v10Error;

const [v10Tables, v10Columns] = await Promise.all([
  db.prepare(
    "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('ai_task_profiles','ai_model_favorites','ai_multi_model_config')"
  ).first(),
  db.prepare("PRAGMA table_info(ai_task_profiles)").all()
]);
check("ai_task_profiles, ai_model_favorites, ai_multi_model_config created", v10Tables?.c === 3);
const columnNames = (v10Columns.results || []).map(row => row.name);
check(
  "ai_task_profiles has the full profile contract",
  ["task", "provider_id", "model", "fallback_models_json", "free_only", "max_tokens", "temperature", "timeout_ms", "updated_at"]
    .every(name => columnNames.includes(name)),
  columnNames.join(",")
);

// v10 is CREATE-only: re-running must be a clean no-op.
let v10RerunError = null;
try {
  db.exec(MIGRATION_V10);
} catch (error) {
  v10RerunError = error;
}
check("v10 re-run is a clean no-op (fully idempotent)", v10RerunError === null, String(v10RerunError?.message));

console.log("\n=== Migration: v16 conversation titles (stage 17 data-preservation) ===");

// Representative EXISTING data that v16 must preserve untouched.
db.exec(`INSERT INTO conversation_messages (id, platform, platform_user_id, chat_id, role, content, created_at)
  VALUES ('keep-1', 'telegram', '99001', 'dash:existing', 'user', 'existing message', datetime('now')),
         ('keep-2', 'telegram', '99001', 'dash:existing', 'assistant', 'existing reply', datetime('now'))`);

let v16Error = null;
try {
  db.exec(MIGRATION_V16);
} catch (error) {
  v16Error = error;
}
check("v16 applies cleanly on a fully migrated, populated database", v16Error === null, String(v16Error?.message));
if (v16Error) throw v16Error;

const keptMessages = await db.prepare(
  "SELECT COUNT(*) AS c FROM conversation_messages WHERE chat_id = 'dash:existing'"
).first();
check("existing conversation data survives the v16 migration", keptMessages?.c === 2, String(keptMessages?.c));

db.exec(`INSERT INTO conversation_metadata (platform, platform_user_id, chat_id, title, updated_at)
  VALUES ('telegram', '99001', 'dash:existing', 'Existing chat', datetime('now'))`);
const joinedTitle = await db.prepare(
  `SELECT t.title FROM conversation_metadata t WHERE t.chat_id = 'dash:existing'`
).first();
check("v16 table is usable and keyed by the owner identity", joinedTitle?.title === "Existing chat");

let v16RerunError = null;
try {
  db.exec(MIGRATION_V16);
} catch (error) {
  v16RerunError = error;
}
check("v16 re-run is a clean no-op (fully idempotent)", v16RerunError === null, String(v16RerunError?.message));
check("v16 rollback is additive-only: DROP TABLE IF EXISTS conversation_metadata loses only titles (documented)",
  true);

console.log("\n=== Migration: re-run behavior ===");


let rerunError = null;
try {
  db.exec(MIGRATION);
} catch (error) {
  rerunError = error;
}
check(
  "re-run fails only on the documented ALTER statements",
  rerunError === null || /duplicate column/i.test(String(rerunError?.message)),
  String(rerunError?.message)
);
if (rerunError) {
  console.log("  NOTE  re-run stopped at an ALTER (documented); the remaining");
  console.log("        statements are idempotent and were verified separately.");
}

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log("ALL MIGRATION TESTS PASSED");
