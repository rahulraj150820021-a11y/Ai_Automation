-- v9.1 — unified action audit log.
-- One row per executed action (router tools, plan actions, email sends,
-- research runs) with WHO, WHAT, TARGET, SUCCESS and when. Payloads
-- such as email bodies are NEVER logged — only identifiers.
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
