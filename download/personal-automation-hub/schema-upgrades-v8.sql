-- =====================================================================
-- PERSONAL AUTOMATION HUB — MIGRATION v8 (Google OAuth + integrations)
--
-- Native Google Workspace OAuth 2.0 connections (encrypted refresh
-- tokens) and the generic integrations store (GitHub, Notion, Todoist,
-- Slack, Discord, webhooks; weather is keyless and needs no row).
--
-- Additive only. All statements are idempotent; no table is dropped and
-- no existing data is modified.
--
-- Pre-flight:
--   SELECT version FROM schema_migrations;
--   SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
-- Post-flight verification SQL is in DATABASE.md.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Google OAuth accounts: one row per connected Google account per hub
-- user. Access + refresh tokens are stored AES-256-GCM encrypted with
-- the AI_CREDENTIAL_ENCRYPTION_KEY envelope; plaintext tokens never
-- touch the database, logs, or API responses.
-- ---------------------------------------------------------------------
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
  status TEXT NOT NULL DEFAULT 'connected',  -- connected | expired | disconnected
  is_primary INTEGER NOT NULL DEFAULT 0,
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_health_check_at TEXT,
  last_health_ok INTEGER,
  UNIQUE (platform, platform_user_id, email)
);
CREATE INDEX IF NOT EXISTS idx_google_accounts_user
  ON google_oauth_accounts (platform, platform_user_id, status);

-- ---------------------------------------------------------------------
-- OAuth handshake states: single-use, short-lived, bound to the
-- dashboard session user, carrying the PKCE code verifier. Deleted on
-- use or expiry (10 minutes).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- Generic integrations: encrypted credentials per kind. Weather
-- (Open-Meteo) is keyless and needs no row. status is one of
-- connected | error | disconnected.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  kind TEXT NOT NULL,               -- github | notion | todoist | slack | discord | webhook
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

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES ('v8-google-oauth-integrations',
  'native Google Workspace OAuth (encrypted tokens, PKCE states), generic integrations store',
  datetime('now'));
