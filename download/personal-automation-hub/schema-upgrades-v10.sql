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
