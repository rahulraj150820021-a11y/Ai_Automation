-- =====================================================================
-- LOCAL TEST FIXTURE ONLY. Do NOT run this against production D1.
--
-- Creates a schema that mirrors the production tables so the worker can
-- be exercised locally against a real SQLite database. The seven
-- "existing" automation tables are stubs: the /health endpoint only
-- verifies that they exist by name. The four memory tables mirror the
-- production shape: TEXT primary keys, which is why the worker must
-- generate every id explicitly.
-- =====================================================================

-- Existing automation tables (stubbed for /health verification; the
-- dashboard reads them generically, so the stubs carry a few typical
-- columns to exercise that path).
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  status TEXT
);
CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS conversations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS execution_logs (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS confirmations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS automation_schedules (id INTEGER PRIMARY KEY AUTOINCREMENT);

-- Existing memory tables (mirroring the D1 shape: TEXT primary keys).
CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_memory (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  memory_key TEXT NOT NULL,
  memory_value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user_command',
  confidence REAL NOT NULL DEFAULT 1.0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_summaries (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  last_message_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_audit (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Additive production table after the v2 migration (see
-- schema-upgrades.sql): processing lease for Telegram webhook
-- idempotency.
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  chat_id INTEGER,
  state TEXT NOT NULL DEFAULT 'done',
  lease_expires_at TEXT,
  processed_at TEXT NOT NULL
);

-- Additive production tables after the v3 migration: D1-backed rate
-- limiting and queue-message dedupe.
CREATE TABLE IF NOT EXISTS rate_limit_counters (
  key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_dedupe (
  message_id TEXT PRIMARY KEY,
  processed_at TEXT NOT NULL
);

-- Additive production indexes (see schema-upgrades.sql), including the
-- unique index that backs the summary upsert.
CREATE INDEX IF NOT EXISTS idx_conversation_messages_lookup
  ON conversation_messages (platform, platform_user_id, chat_id, id);
CREATE INDEX IF NOT EXISTS idx_user_memory_active
  ON user_memory (platform, platform_user_id, active, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_summaries_unique
  ON conversation_summaries (platform, platform_user_id, chat_id);
CREATE INDEX IF NOT EXISTS idx_memory_audit_lookup
  ON memory_audit (platform, platform_user_id, created_at);
