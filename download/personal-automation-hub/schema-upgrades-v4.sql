-- =====================================================================
-- PERSONAL AUTOMATION HUB — MIGRATION v4 (complete platform)
--
-- Additive, fully idempotent migration (every statement uses IF NOT
-- EXISTS or OR IGNORE): safe to re-run, safe against a database that
-- already has some of the tables. It never drops or alters existing
-- data. Optional user_memory columns (last_used_at, expires_at) are
-- NOT included here because ALTER TABLE cannot be made idempotent in
-- plain SQL; see DATABASE.md for the guarded, check-first procedure.
--
-- Pre-flight (run first and compare):
--   SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
--   SELECT version FROM schema_migrations;
-- Post-flight verification SQL is in DATABASE.md.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Migration version tracking
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Automation planning (Phase 2)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS automation_plans (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL,              -- schedule | event | manual
  trigger_config_json TEXT NOT NULL,
  actions_json TEXT NOT NULL,
  required_integrations_json TEXT NOT NULL DEFAULT '[]',
  missing_info_json TEXT NOT NULL DEFAULT '[]',
  risk_level TEXT NOT NULL DEFAULT 'medium',  -- low | medium | high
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

-- ---------------------------------------------------------------------
-- Execution engine (Phase 3)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS automation_runtime_schedules (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  schedule_kind TEXT NOT NULL,             -- once | daily | weekdays | weekly | monthly
  schedule_config_json TEXT NOT NULL,
  timezone TEXT NOT NULL,                 -- IANA name, e.g. Asia/Kolkata
  next_run_at TEXT,                       -- NULL once a one-time schedule completes
  last_run_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',   -- active | paused | completed | cancelled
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
  status TEXT NOT NULL DEFAULT 'queued',   -- queued | running | succeeded | failed | cancelled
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
  event_type TEXT NOT NULL,                -- created|queued|started|retried|succeeded|failed|cancelled|lease_recovered
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_execution_events_run
  ON automation_execution_events (execution_id, created_at);

-- ---------------------------------------------------------------------
-- Goals and productivity (Phase 11)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  target_date TEXT,
  status TEXT NOT NULL DEFAULT 'active',  -- active | done | dropped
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
  status TEXT NOT NULL DEFAULT 'open',     -- open | done | dropped
  due_at TEXT,
  importance INTEGER NOT NULL DEFAULT 3,   -- 1 (low) .. 5 (critical)
  urgency INTEGER NOT NULL DEFAULT 3,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_owner
  ON tasks (platform, platform_user_id, status, due_at);

-- ---------------------------------------------------------------------
-- Knowledge base (Phase 7)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- Research engine (Phase 6)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS research_reports (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  providers_used_json TEXT NOT NULL DEFAULT '[]',
  sources_json TEXT NOT NULL DEFAULT '[]',
  report TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed', -- completed | failed
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_owner
  ON research_reports (platform, platform_user_id, created_at);

-- ---------------------------------------------------------------------
-- Proactive agent (Phase 12)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_suggestions (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | accepted | rejected | dismissed
  dedupe_key TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_suggestions_dedupe
  ON agent_suggestions (platform, platform_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- ---------------------------------------------------------------------
-- Web dashboard sessions (Phase 13)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dashboard_sessions (
  token_hash TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT
);

-- ---------------------------------------------------------------------
-- AI usage metrics (Phase 15)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- Record this migration (OR IGNORE makes re-runs harmless)
-- ---------------------------------------------------------------------
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES ('v4-automation-platform', 'planning, execution, scheduling, goals, tasks, knowledge, research, suggestions, dashboard sessions, ai usage', datetime('now'));
