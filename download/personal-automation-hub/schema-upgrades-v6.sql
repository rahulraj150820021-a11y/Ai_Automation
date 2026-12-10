-- =====================================================================
-- PERSONAL AUTOMATION HUB — MIGRATION v6 (Phases 16–39)
--
-- Free-only AI gateway (provider metadata, key request limits), plan
-- versioning, voice settings, quiet hours, file intelligence, knowledge
-- graph, and the built-in skill registry.
--
-- Additive only. The five ALTER statements follow the exact guarded
-- pattern used by v3 (schema-upgrades.sql): they fail on re-run with
-- "duplicate column name" and are documented as such — see
-- DATABASE.md. Everything else is IF NOT EXISTS / OR IGNORE and safe
-- to re-run. No table is dropped; no existing data is modified except
-- the seeded provider free-tier labels below (INSERT ... ON CONFLICT
-- DO UPDATE), which only set free_tier labels and can be reverted:
--   UPDATE ai_providers SET free_tier = 'unknown';
--
-- Pre-flight:
--   SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
--   SELECT version FROM schema_migrations;
-- Post-flight verification SQL is in DATABASE.md.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Provider metadata: free-tier policy, remote/local kind, circuit state
-- ---------------------------------------------------------------------
ALTER TABLE ai_providers ADD COLUMN free_tier TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE ai_providers ADD COLUMN kind TEXT NOT NULL DEFAULT 'remote';
ALTER TABLE ai_providers ADD COLUMN circuit_state TEXT NOT NULL DEFAULT 'closed';
ALTER TABLE ai_providers ADD COLUMN circuit_opened_at TEXT;
ALTER TABLE ai_providers ADD COLUMN consecutive_provider_failures INTEGER NOT NULL DEFAULT 0;

-- Seed verified free-tier labels for the built-in providers. Groq has a
-- documented free tier (rate limited, no card required at signup —
-- re-verify current terms before relying on it; see PROVIDERS.md).
-- OpenAI's chat API requires payment information, so it stays 'unknown'
-- and strict free-only mode will not auto-select it until you verify
-- and label it yourself.
INSERT INTO ai_providers (id, display_name, base_url, status, created_at, free_tier, kind)
VALUES ('groq', 'Groq', 'https://api.groq.com/openai/v1', 'unknown', datetime('now'), 'free', 'remote')
ON CONFLICT(id) DO UPDATE SET free_tier = 'free', kind = 'remote';
INSERT INTO ai_providers (id, display_name, base_url, status, created_at, free_tier, kind)
VALUES ('openai', 'OpenAI', 'https://api.openai.com/v1', 'unknown', datetime('now'), 'unknown', 'remote')
ON CONFLICT(id) DO UPDATE SET free_tier = 'unknown', kind = 'remote';

-- Per-credential daily request limits (free-quota-aware routing).
ALTER TABLE ai_api_credentials ADD COLUMN daily_request_limit INTEGER;

-- Model capability registry (task-aware routing: text|vision|audio).
ALTER TABLE ai_model_catalog ADD COLUMN capabilities TEXT NOT NULL DEFAULT 'text';

-- Plan versioning (advanced automation builder).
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

-- ---------------------------------------------------------------------
-- Voice settings and quiet hours (per user)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS voice_settings (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  voice_replies INTEGER NOT NULL DEFAULT 0,   -- auto voice replies when TTS is available
  language TEXT NOT NULL DEFAULT 'auto',
  speed REAL NOT NULL DEFAULT 1.0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id)
);

CREATE TABLE IF NOT EXISTS user_notification_settings (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  quiet_start TEXT,                            -- HH:MM local, NULL = none
  quiet_end TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id)
);

-- ---------------------------------------------------------------------
-- File intelligence (uploaded file metadata + extracted chunks)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS uploaded_files (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  title TEXT,
  status TEXT NOT NULL,                       -- extracted | no_text | too_large | unsupported | failed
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

-- ---------------------------------------------------------------------
-- Personal knowledge graph (all rows traceable to their source)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS knowledge_entities (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                        -- person | project | topic | decision | event
  name TEXT NOT NULL,
  source_type TEXT NOT NULL,                 -- kb_document | memory | research | file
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

-- ---------------------------------------------------------------------
-- Built-in skill registry (trusted, code-registered skills only —
-- no arbitrary code is ever executed)
-- ---------------------------------------------------------------------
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

-- Seed the built-in skills (idempotent; enable/disable is preserved on
-- re-runs because the seed never overwrites the enabled flag).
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

-- ---------------------------------------------------------------------
-- Record this migration (OR IGNORE keeps re-runs harmless)
-- ---------------------------------------------------------------------
INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES ('v6-free-ai-os', 'free-only gateway, key request limits, circuit breakers, model capabilities, plan versioning, voice settings, quiet hours, file intelligence, knowledge graph, built-in skills', datetime('now'));
