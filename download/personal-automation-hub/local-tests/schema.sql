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

CREATE TABLE IF NOT EXISTS action_log (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target TEXT,
  success INTEGER NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_action_log_user ON action_log(platform, platform_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_action_log_type ON action_log(action_type, created_at);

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

-- =====================================================================
-- v5 platform tables (mirrors schema-upgrades-v5.sql).
-- =====================================================================
CREATE TABLE IF NOT EXISTS ai_providers (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_checked_at TEXT,
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, created_at)
VALUES ('groq', 'Groq', 'https://api.groq.com/openai/v1', 'unknown', datetime('now'));
INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, created_at)
VALUES ('openai', 'OpenAI', 'https://api.openai.com/v1', 'unknown', datetime('now'));

CREATE TABLE IF NOT EXISTS ai_api_credentials (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  name TEXT NOT NULL,
  masked_hint TEXT NOT NULL,
  encrypted_key TEXT NOT NULL,
  default_model TEXT,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'untested',
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  last_tested_at TEXT,
  last_error TEXT,
  request_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  avg_latency_ms INTEGER,
  rate_limit_reset_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_credentials_route
  ON ai_api_credentials (enabled, status, priority, rate_limit_reset_at);
CREATE INDEX IF NOT EXISTS idx_ai_credentials_provider
  ON ai_api_credentials (provider_id, status);

CREATE TABLE IF NOT EXISTS ai_routing_config (
  id TEXT PRIMARY KEY,
  auto_rotation_enabled INTEGER NOT NULL DEFAULT 1,
  strategy TEXT NOT NULL DEFAULT 'priority-rr',
  prefer_free_models INTEGER NOT NULL DEFAULT 1,
  daily_soft_token_limit INTEGER,
  daily_hard_token_limit INTEGER,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO ai_routing_config
  (id, auto_rotation_enabled, strategy, updated_at)
VALUES ('global', 1, 'priority-rr', datetime('now'));

CREATE TABLE IF NOT EXISTS ai_usage_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  credential_id TEXT,
  provider_id TEXT,
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  success INTEGER NOT NULL DEFAULT 1,
  error_kind TEXT,
  task_id TEXT,
  conversation_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_day
  ON ai_usage_events (created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_task
  ON ai_usage_events (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_conversation
  ON ai_usage_events (conversation_key, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_cred
  ON ai_usage_events (credential_id, created_at);

CREATE TABLE IF NOT EXISTS ai_provider_audit (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  credential_id TEXT,
  provider_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_audit_time
  ON ai_provider_audit (created_at);

CREATE TABLE IF NOT EXISTS ai_provider_failovers (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  from_credential_id TEXT,
  to_credential_id TEXT,
  provider_id TEXT,
  reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_failovers_time
  ON ai_provider_failovers (created_at);

CREATE TABLE IF NOT EXISTS ai_model_catalog (
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  capabilities TEXT NOT NULL DEFAULT 'text',
  PRIMARY KEY (provider_id, model)
);

CREATE TABLE IF NOT EXISTS system_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  level TEXT NOT NULL,
  scope TEXT NOT NULL,
  message TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_system_events_time ON system_events (created_at);
CREATE INDEX IF NOT EXISTS idx_system_events_level ON system_events (level, created_at);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  dedupe_key TEXT,
  delivered_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_dedupe
  ON alerts (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_alerts_time ON alerts (created_at);

CREATE TABLE IF NOT EXISTS notification_preferences (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  category TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id, category)
);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_security_events_time ON security_events (created_at);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'full_user_data',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  checksum TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backups_time ON backups (created_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- =====================================================================
-- v6 platform tables (mirrors schema-upgrades-v6.sql; the ALTER-only
-- columns are inlined here for fresh databases).
-- =====================================================================
ALTER TABLE ai_providers ADD COLUMN free_tier TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE ai_providers ADD COLUMN kind TEXT NOT NULL DEFAULT 'remote';
ALTER TABLE ai_providers ADD COLUMN circuit_state TEXT NOT NULL DEFAULT 'closed';
ALTER TABLE ai_providers ADD COLUMN circuit_opened_at TEXT;
ALTER TABLE ai_providers ADD COLUMN consecutive_provider_failures INTEGER NOT NULL DEFAULT 0;
UPDATE ai_providers SET free_tier = 'free' WHERE id = 'groq';

ALTER TABLE ai_api_credentials ADD COLUMN daily_request_limit INTEGER;
ALTER TABLE automation_plans ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS automation_plan_versions (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  trigger_config_json TEXT NOT NULL,
  actions_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_versions_plan
  ON automation_plan_versions (plan_id, version);

CREATE TABLE IF NOT EXISTS voice_settings (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  voice_replies INTEGER NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'auto',
  speed REAL NOT NULL DEFAULT 1.0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id)
);

CREATE TABLE IF NOT EXISTS user_notification_settings (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  quiet_start TEXT,
  quiet_end TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id)
);

CREATE TABLE IF NOT EXISTS uploaded_files (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  title TEXT,
  status TEXT NOT NULL,
  extracted_chars INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_uploaded_files_user
  ON uploaded_files (platform, platform_user_id, created_at);

CREATE TABLE IF NOT EXISTS document_chunks (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_document_chunks_file
  ON document_chunks (file_id, chunk_index);

CREATE TABLE IF NOT EXISTS knowledge_entities (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (platform, platform_user_id, kind, name)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_entities_user
  ON knowledge_entities (platform, platform_user_id, kind);

CREATE TABLE IF NOT EXISTS knowledge_relationships (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  from_entity_id TEXT NOT NULL,
  to_entity_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_relationships_from
  ON knowledge_relationships (from_entity_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_relationships_to
  ON knowledge_relationships (to_entity_id);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  version TEXT NOT NULL,
  risk_level TEXT NOT NULL DEFAULT 'low',
  enabled INTEGER NOT NULL DEFAULT 1,
  required_integrations_json TEXT NOT NULL DEFAULT '[]',
  action_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO skills (id, name, description, version, risk_level, enabled, required_integrations_json, action_json, created_at)
VALUES ('skl-morning-briefing', 'morning-briefing',
  'Daily personal briefing: open tasks, goals, upcoming schedule and research highlights.',
  '1.0.0', 'low', 1, '[]',
  '{"actions":[{"type":"report_generate","sections":["briefing"]},{"type":"telegram_notify"}]}', datetime('now'));
INSERT OR IGNORE INTO skills (id, name, description, version, risk_level, enabled, required_integrations_json, action_json, created_at)
VALUES ('skl-evening-summary', 'evening-summary',
  'Daily evening summary: what was completed, overdue tasks and tomorrow''s schedule.',
  '1.0.0', 'low', 1, '[]',
  '{"actions":[{"type":"report_generate","sections":["evening"]},{"type":"telegram_notify"}]}', datetime('now'));
INSERT OR IGNORE INTO skills (id, name, description, version, risk_level, enabled, required_integrations_json, action_json, created_at)
VALUES ('skl-tech-news-research', 'tech-news-research',
  'Daily technology research briefing from the configured free sources, with citations.',
  '1.0.0', 'low', 1, '["research_provider"]',
  '{"actions":[{"type":"research_run","topic":"latest technology news"},{"type":"telegram_notify"}]}', datetime('now'));
INSERT OR IGNORE INTO skills (id, name, description, version, risk_level, enabled, required_integrations_json, action_json, created_at)
VALUES ('skl-weekly-review', 'weekly-review',
  'Weekly productivity review: goals progress, completed tasks and statistics.',
  '1.0.0', 'low', 1, '[]',
  '{"actions":[{"type":"report_generate","sections":["weekly"]},{"type":"telegram_notify"}]}', datetime('now'));
INSERT OR IGNORE INTO skills (id, name, description, version, risk_level, enabled, required_integrations_json, action_json, created_at)
VALUES ('skl-daily-backup', 'daily-backup',
  'Creates and verifies a backup of your hub data every day.',
  '1.0.0', 'low', 1, '[]',
  '{"actions":[{"type":"backup_create"}]}', datetime('now'));

-- =====================================================================
-- v7 platform tables (mirrors schema-upgrades-v7.sql; ALTER-only columns
-- inlined for fresh databases).
-- =====================================================================
ALTER TABLE ai_providers ADD COLUMN daily_request_limit INTEGER;
ALTER TABLE ai_providers ADD COLUMN daily_token_limit INTEGER;
ALTER TABLE ai_providers ADD COLUMN quota_state TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE ai_providers ADD COLUMN quota_resets_at TEXT;
ALTER TABLE research_reports ADD COLUMN mode TEXT NOT NULL DEFAULT 'fast';
ALTER TABLE research_reports ADD COLUMN models_output_json TEXT;
ALTER TABLE uploaded_files ADD COLUMN content_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_uploaded_files_hash
  ON uploaded_files (platform, platform_user_id, content_hash);

CREATE TABLE IF NOT EXISTS website_monitors (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  url TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  last_checked_at TEXT,
  last_changed_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (platform, platform_user_id, url)
);
CREATE INDEX IF NOT EXISTS idx_website_monitors_active
  ON website_monitors (active, last_checked_at);

-- =====================================================================
-- v8 tables (mirrors schema-upgrades-v8.sql)
-- =====================================================================
CREATE TABLE IF NOT EXISTS google_oauth_accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  access_token_encrypted TEXT NOT NULL,
  refresh_token_encrypted TEXT NOT NULL,
  token_expires_at TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'connected',
  is_primary INTEGER NOT NULL DEFAULT 0,
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_health_check_at TEXT,
  last_health_ok INTEGER,
  UNIQUE (platform, platform_user_id, email)
);
CREATE INDEX IF NOT EXISTS idx_google_accounts_user
  ON google_oauth_accounts (platform, platform_user_id, status);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  credentials_encrypted TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'connected',
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_health_check_at TEXT,
  last_health_ok INTEGER,
  last_error TEXT,
  UNIQUE (platform, platform_user_id, kind, name)
);
CREATE INDEX IF NOT EXISTS idx_integrations_user
  ON integrations (platform, platform_user_id, kind, status);

-- v9.2 — external event webhook audit trail (POST /events/<token>).
CREATE TABLE IF NOT EXISTS inbound_events (
  id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  matched_plans INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbound_events_name ON inbound_events(event_name, received_at);
-- v10 — AI API Control Center (task profiles, model favorites,
-- multi-model config). Idempotent: safe to re-run; no existing table
-- is altered or dropped, no data is touched.

CREATE TABLE IF NOT EXISTS ai_task_profiles (
  task TEXT PRIMARY KEY,
  provider_id TEXT,
  model TEXT,
  fallback_models_json TEXT NOT NULL DEFAULT '[]',
  free_only INTEGER NOT NULL DEFAULT 0,
  max_tokens INTEGER,
  temperature REAL,
  timeout_ms INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_model_favorites (
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (provider_id, model)
);

CREATE TABLE IF NOT EXISTS ai_multi_model_config (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  max_models INTEGER NOT NULL DEFAULT 2,
  max_rounds INTEGER NOT NULL DEFAULT 1,
  max_tokens INTEGER NOT NULL DEFAULT 12000,
  timeout_ms INTEGER NOT NULL DEFAULT 60000,
  updated_at TEXT NOT NULL
);

-- ==== v12 ====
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
CREATE TABLE IF NOT EXISTS conversation_metadata (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id, chat_id)
);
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
