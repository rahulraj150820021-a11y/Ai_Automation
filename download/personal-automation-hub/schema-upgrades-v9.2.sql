-- v9.2 — cost-aware routing + event-triggered automations.
--
-- 1. ai_routing_config.prefer_free_models — ON by default: among keys of
--    the same priority, known-free models (operator-flagged free_tier or
--    OpenRouter "<model>:free" ids) are tried before cost-unknown ones.
--    NOTE: this file contains one ALTER TABLE ADD COLUMN (like the v6
--    upgrade) — it is a one-time change. Re-running it on an
--    already-migrated database errors on that single statement; the
--    CREATE TABLE / CREATE INDEX statements are IF NOT EXISTS and safe.
ALTER TABLE ai_routing_config ADD COLUMN prefer_free_models INTEGER NOT NULL DEFAULT 1;

-- 2. inbound_events — the audit trail for the external event webhook
--    (POST /events/<token>): one row per received event, with the number
--    of plans it dispatched. Payloads are stored capped; secrets are
--    never present by contract.
CREATE TABLE IF NOT EXISTS inbound_events (
  id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  matched_plans INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inbound_events_name ON inbound_events(event_name, received_at);
