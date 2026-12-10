-- =====================================================================
-- Persistent AI Memory upgrade — ADDITIVE schema changes only.
--
-- No existing tables, triggers, views or data are modified or dropped.
-- The four memory tables (conversation_messages, user_memory,
-- conversation_summaries, memory_audit) already exist in D1 and are NOT
-- recreated here.
--
-- Run once against your D1 database:
--   npx wrangler d1 execute <YOUR_D1_NAME> --remote --file=./schema-upgrades.sql
-- =====================================================================

-- 1. Webhook idempotency: stores Telegram update ids that were already
--    processed, so retried webhook deliveries are absorbed safely
--    (no duplicate messages, no duplicate AI answers).
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  chat_id INTEGER,
  processed_at TEXT NOT NULL
);

-- 2. Hot path: recent conversation history for one user in one chat
--    (WHERE platform/user/chat ... ORDER BY id DESC LIMIT n).
CREATE INDEX IF NOT EXISTS idx_conversation_messages_lookup
  ON conversation_messages (platform, platform_user_id, chat_id, id);

-- 3. Hot path: active long-term memories for one user
--    (WHERE platform/user AND active = 1 ORDER BY updated_at DESC).
CREATE INDEX IF NOT EXISTS idx_user_memory_active
  ON user_memory (platform, platform_user_id, active, updated_at);

-- 4. Hot path: rolling summary lookup per conversation.
CREATE INDEX IF NOT EXISTS idx_conversation_summaries_lookup
  ON conversation_summaries (platform, platform_user_id, chat_id);

-- 5. Audit trail queries (WHERE platform/user ORDER BY created_at).
CREATE INDEX IF NOT EXISTS idx_memory_audit_lookup
  ON memory_audit (platform, platform_user_id, created_at);
