-- v12 — Apps Script connector, sticky task assignments, conversation
-- model persistence, usage attribution, retention policies.
--
-- NOTE: statements 1 and 2 are one-time ALTER TABLE ADD COLUMNs (like the
-- v6/v9.2 upgrades). Re-running this file on an already-migrated database
-- errors on those two statements only; every CREATE below is IF NOT EXISTS
-- and safe to re-run.

-- 1. Usage attribution: which task / conversation made each AI request.
ALTER TABLE ai_usage_events ADD COLUMN task_id TEXT;
ALTER TABLE ai_usage_events ADD COLUMN conversation_key TEXT;
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_task ON ai_usage_events(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_conversation ON ai_usage_events(conversation_key, created_at);

-- 2. Sticky task assignments (v12 §3.3): each task keeps its assigned
--    provider+model until it completes, the user changes it, or a
--    fallback condition fires. Every switch is recorded in 3.
CREATE TABLE IF NOT EXISTS ai_task_assignments (
  task_id TEXT PRIMARY KEY,
  provider_id TEXT,
  model TEXT,
  assignment_policy TEXT NOT NULL DEFAULT 'sticky',
  fallback_allowed INTEGER NOT NULL DEFAULT 1,
  reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 3. Assignment history: every provider/model switch and WHY.
CREATE TABLE IF NOT EXISTS ai_assignment_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  from_provider_id TEXT,
  from_model TEXT,
  to_provider_id TEXT,
  to_model TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_assignment_history_task ON ai_assignment_history(task_id, created_at);

-- 4. Conversation-level model persistence (v12 §3.4): the selected
--    provider+model for each chat, optionally pinned by the user.
CREATE TABLE IF NOT EXISTS conversation_model_prefs (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id, chat_id)
);

-- 5. Apps Script connections: user-deployed Web Apps callable as tools.
--    The per-connection secret is AES-256-GCM encrypted at rest like every
--    other credential; the endpoint must be a verified Google Apps Script
--    URL (enforced in code, not just here).
CREATE TABLE IF NOT EXISTS apps_script_connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  endpoint_url TEXT NOT NULL,
  secret_encrypted TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected',
  enabled INTEGER NOT NULL DEFAULT 1,
  deployment_version TEXT,
  last_check_at TEXT,
  last_check_ok INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_apps_script_connections_name ON apps_script_connections(name);

-- 6. Apps Script function allowlist per connection (synced from the
--    deployment's list_functions action; enabled = callable as a tool).
CREATE TABLE IF NOT EXISTS apps_script_functions (
  connection_id TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  risk TEXT NOT NULL DEFAULT 'medium',
  requires_approval INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  call_count INTEGER NOT NULL DEFAULT 0,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_executed_at TEXT,
  last_error TEXT,
  PRIMARY KEY (connection_id, action)
);

-- 7. Retention policies (v12 §7.2). Categories map to tables in
--    src/retention.js; disabled = never cleaned. Active jobs, pending
--    approvals, credentials and essential audit records are NOT
--    managed here and are never deleted by the cleanup.
CREATE TABLE IF NOT EXISTS retention_policies (
  category TEXT PRIMARY KEY,
  days INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO retention_policies (category, days, enabled, updated_at) VALUES
  ('ai_usage_events', 14, 1, datetime('now')),
  ('ai_usage', 90, 1, datetime('now')),
  ('ai_request_failures', 30, 1, datetime('now')),
  ('inbound_events', 30, 1, datetime('now')),
  ('system_events', 30, 1, datetime('now')),
  ('alerts_delivered', 30, 1, datetime('now')),
  ('automation_executions', 90, 1, datetime('now')),
  ('security_events', 0, 0, datetime('now')),
  ('conversations', 0, 0, datetime('now'));
