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

-- =====================================================================
-- v4 platform tables (mirrors schema-upgrades-v4.sql; see that file for
-- the authoritative production migration).
-- =====================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_plans (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL,
  trigger_config_json TEXT NOT NULL,
  actions_json TEXT NOT NULL,
  required_integrations_json TEXT NOT NULL DEFAULT '[]',
  missing_info_json TEXT NOT NULL DEFAULT '[]',
  risk_level TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'awaiting_approval',
  approval_token TEXT,
  approval_expires_at TEXT,
  notify_on_success INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_plans_owner
  ON automation_plans (platform, platform_user_id, status, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_automation_plans_token
  ON automation_plans (approval_token) WHERE approval_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS automation_plan_events (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_plan_events_plan
  ON automation_plan_events (plan_id, created_at);

CREATE TABLE IF NOT EXISTS automation_runtime_schedules (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  schedule_kind TEXT NOT NULL,
  schedule_config_json TEXT NOT NULL,
  timezone TEXT NOT NULL,
  next_run_at TEXT,
  last_run_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runtime_schedules_due
  ON automation_runtime_schedules (status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_runtime_schedules_owner
  ON automation_runtime_schedules (platform, platform_user_id, status);

CREATE TABLE IF NOT EXISTS automation_execution_runs (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  schedule_id TEXT,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  action_type TEXT NOT NULL,
  action_payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  available_at TEXT NOT NULL,
  lease_expires_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  last_error TEXT,
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_execution_runs_idem
  ON automation_execution_runs (idempotency_key);
CREATE INDEX IF NOT EXISTS idx_execution_runs_dispatch
  ON automation_execution_runs (status, available_at);
CREATE INDEX IF NOT EXISTS idx_execution_runs_owner
  ON automation_execution_runs (platform, platform_user_id, created_at);

CREATE TABLE IF NOT EXISTS automation_execution_events (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_execution_events_run
  ON automation_execution_events (execution_id, created_at);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  target_date TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  progress INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goals_owner
  ON goals (platform, platform_user_id, status, updated_at);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  goal_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  due_at TEXT,
  importance INTEGER NOT NULL DEFAULT 3,
  urgency INTEGER NOT NULL DEFAULT 3,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_owner
  ON tasks (platform, platform_user_id, status, due_at);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'note',
  source_ref TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_owner
  ON knowledge_documents (platform, platform_user_id, active, updated_at);

CREATE TABLE IF NOT EXISTS research_reports (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  providers_used_json TEXT NOT NULL DEFAULT '[]',
  sources_json TEXT NOT NULL DEFAULT '[]',
  report TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_owner
  ON research_reports (platform, platform_user_id, created_at);

CREATE TABLE IF NOT EXISTS agent_suggestions (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  dedupe_key TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_suggestions_dedupe
  ON agent_suggestions (platform, platform_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS dashboard_sessions (
  token_hash TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS ai_usage (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created
  ON ai_usage (created_at);
