-- =====================================================================
-- PERSONAL AUTOMATION HUB — MIGRATION v5 (AI provider control center,
-- monitoring, alerts, security, backup, settings)
--
-- Fully idempotent: every statement is IF NOT EXISTS / OR IGNORE /
-- parameterless seed with fixed keys. Safe to re-run, safe against a
-- partially migrated database. No table or column is dropped or
-- renamed; existing v1–v4 data is untouched.
--
-- Pre-flight:
--   SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
--   SELECT version FROM schema_migrations;
-- Post-flight verification SQL is in DATABASE.md.
-- =====================================================================

-- ---------------------------------------------------------------------
-- AI providers (catalog of chat-completion providers)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_providers (
  id TEXT PRIMARY KEY,                    -- slug, e.g. 'groq'
  display_name TEXT NOT NULL,
  base_url TEXT NOT NULL,                -- https base, e.g. https://api.groq.com/openai/v1
  status TEXT NOT NULL DEFAULT 'unknown', -- ok | degraded | down | unknown
  last_checked_at TEXT,
  created_at TEXT NOT NULL
);

-- Seed the built-in providers. OR IGNORE keeps re-runs harmless and
-- preserves any operator edits to these rows.
INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, created_at)
VALUES ('groq', 'Groq', 'https://api.groq.com/openai/v1', 'unknown', datetime('now'));
INSERT OR IGNORE INTO ai_providers (id, display_name, base_url, status, created_at)
VALUES ('openai', 'OpenAI', 'https://api.openai.com/v1', 'unknown', datetime('now'));

-- ---------------------------------------------------------------------
-- API credentials (encrypted at rest; plaintext NEVER stored)
--
-- encrypted_key format: "v1:<base64(iv)>:<base64(ciphertext+tag)>"
-- (AES-256-GCM, key derived from the AI_CREDENTIAL_ENCRYPTION_KEY
-- Worker secret — see SECURITY.md). masked_hint is computed once at
-- insert time and is the only representation ever shown anywhere.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_api_credentials (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  name TEXT NOT NULL,
  masked_hint TEXT NOT NULL,
  encrypted_key TEXT NOT NULL,
  default_model TEXT,
  priority INTEGER NOT NULL DEFAULT 100,       -- lower = preferred
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'untested',    -- valid | invalid | quarantined | untested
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

-- ---------------------------------------------------------------------
-- Routing configuration (single 'global' row; cached briefly in memory)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_routing_config (
  id TEXT PRIMARY KEY,                       -- 'global'
  auto_rotation_enabled INTEGER NOT NULL DEFAULT 1,
  strategy TEXT NOT NULL DEFAULT 'priority-rr',  -- priority-rr | strict-priority
  daily_soft_token_limit INTEGER,            -- NULL = unlimited
  daily_hard_token_limit INTEGER,            -- NULL = unlimited
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO ai_routing_config
  (id, auto_rotation_enabled, strategy, updated_at)
VALUES ('global', 1, 'priority-rr', datetime('now'));

-- ---------------------------------------------------------------------
-- Usage events with credential attribution (the legacy ai_usage table
-- from v4 keeps its role for the /usage totals; this table adds
-- per-key / per-provider attribution and success/latency tracking).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_usage_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  credential_id TEXT,                        -- NULL = legacy secret path
  provider_id TEXT,
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  success INTEGER NOT NULL DEFAULT 1,
  error_kind TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_day
  ON ai_usage_events (created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_events_cred
  ON ai_usage_events (credential_id, created_at);

-- ---------------------------------------------------------------------
-- Audit trail for credential/routing changes (no sensitive values)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_provider_audit (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  actor TEXT NOT NULL,                       -- dashboard | telegram | router | system
  action TEXT NOT NULL,                     -- key_added | key_deleted | key_tested | ...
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

-- ---------------------------------------------------------------------
-- Model catalog (populated from provider /models responses)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_model_catalog (
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (provider_id, model)
);

-- ---------------------------------------------------------------------
-- System monitoring events (sanitized: no secrets, no message content)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS system_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  level TEXT NOT NULL,                       -- error | warn | info
  scope TEXT NOT NULL,
  message TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_system_events_time ON system_events (created_at);
CREATE INDEX IF NOT EXISTS idx_system_events_level ON system_events (level, created_at);

-- ---------------------------------------------------------------------
-- Alerts with duplicate suppression (unique dedupe_key)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',    -- info | warning | critical
  message TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  dedupe_key TEXT,
  delivered_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_dedupe
  ON alerts (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_alerts_time ON alerts (created_at);

-- ---------------------------------------------------------------------
-- Per-user notification preferences
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notification_preferences (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  category TEXT NOT NULL,                   -- automation_success | automation_failure | alerts | proactive
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id, category)
);

-- ---------------------------------------------------------------------
-- Security events (dashboard logins, failed auth, session management)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,                       -- dashboard_login | dashboard_auth_failed | session_revoked | ...
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_security_events_time ON security_events (created_at);

-- ---------------------------------------------------------------------
-- Backups (verified user-data exports; never contains credentials)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'full_user_data',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  checksum TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | verified | failed
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backups_time ON backups (created_at);

-- ---------------------------------------------------------------------
-- General settings (small key/value; validated in code)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Record this migration (OR IGNORE makes re-runs harmless)
-- ---------------------------------------------------------------------
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES ('v5-ai-control-center', 'providers, encrypted credentials, routing, usage attribution, monitoring, alerts, notification preferences, security events, backups, settings', datetime('now'));
