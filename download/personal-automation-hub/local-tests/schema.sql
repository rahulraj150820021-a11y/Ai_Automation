-- =====================================================================
-- LOCAL TEST FIXTURE ONLY. Do NOT run this against production D1.
--
-- Creates a schema that mirrors the production tables so the worker can
-- be exercised locally against a real SQLite database. The seven
-- "existing" automation tables are stubs: the /health endpoint only
-- verifies that they exist by name.
-- =====================================================================

-- Existing automation tables (stubbed for /health verification).
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS automations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS conversations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS execution_logs (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS confirmations (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TABLE IF NOT EXISTS automation_schedules (id INTEGER PRIMARY KEY AUTOINCREMENT);

-- Existing memory tables (mirroring the D1 field lists).
CREATE TABLE IF NOT EXISTS conversation_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  last_message_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Additive production table (see schema-upgrades.sql).
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  chat_id INTEGER,
  processed_at TEXT NOT NULL
);

-- Additive production indexes (see schema-upgrades.sql).
CREATE INDEX IF NOT EXISTS idx_conversation_messages_lookup
  ON conversation_messages (platform, platform_user_id, chat_id, id);
CREATE INDEX IF NOT EXISTS idx_user_memory_active
  ON user_memory (platform, platform_user_id, active, updated_at);
CREATE INDEX IF NOT EXISTS idx_conversation_summaries_lookup
  ON conversation_summaries (platform, platform_user_id, chat_id);
CREATE INDEX IF NOT EXISTS idx_memory_audit_lookup
  ON memory_audit (platform, platform_user_id, created_at);
