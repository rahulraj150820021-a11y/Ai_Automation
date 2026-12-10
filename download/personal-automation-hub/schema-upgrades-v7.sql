-- =====================================================================
-- PERSONAL AUTOMATION HUB — MIGRATION v7 (Production hardening)
--
-- Provider quota hard stops (₹0 policy), multi-model research modes,
-- file duplicate detection (content hash), and website change monitors.
--
-- Additive only. The four ALTER statements follow the documented v3/v6
-- guarded pattern: they fail on re-run with "duplicate column name" and
-- are documented in DATABASE.md. Everything else is IF NOT EXISTS and
-- safe to re-run. No table is dropped; no existing data is modified.
--
-- Pre-flight:
--   SELECT version FROM schema_migrations;
--   SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
-- Post-flight verification SQL is in DATABASE.md.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Provider quota hard stops (cost policy: never exceed free allowances)
-- daily_request_limit / daily_token_limit are NULL = unlimited (the
-- operator sets them per provider in the dashboard). quota_state pauses
-- a provider once its limit is reached; quota_resets_at auto-resumes it
-- at the next UTC day boundary.
-- ---------------------------------------------------------------------
ALTER TABLE ai_providers ADD COLUMN daily_request_limit INTEGER;
ALTER TABLE ai_providers ADD COLUMN daily_token_limit INTEGER;
ALTER TABLE ai_providers ADD COLUMN quota_state TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE ai_providers ADD COLUMN quota_resets_at TEXT;

-- ---------------------------------------------------------------------
-- Multi-model research modes (fast | compare | consensus | deep)
-- ---------------------------------------------------------------------
ALTER TABLE research_reports ADD COLUMN mode TEXT NOT NULL DEFAULT 'fast';
ALTER TABLE research_reports ADD COLUMN models_output_json TEXT;

-- ---------------------------------------------------------------------
-- File duplicate detection
-- ---------------------------------------------------------------------
ALTER TABLE uploaded_files ADD COLUMN content_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_uploaded_files_hash
  ON uploaded_files (platform, platform_user_id, content_hash);

-- ---------------------------------------------------------------------
-- Website change monitors
-- ---------------------------------------------------------------------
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

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES ('v7-production-hardening',
  'provider quota hard stops, multi-model research modes, file content hashes, website change monitors',
  datetime('now'));
