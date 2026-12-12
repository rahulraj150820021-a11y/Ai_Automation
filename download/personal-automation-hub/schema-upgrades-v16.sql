-- =====================================================================
-- v16 schema upgrades — AI Gateway phase
-- SAFE + IDEMPOTENT. Apply with wrangler d1 execute (production:
-- only after a backup and never automatically). Rollback for this
-- migration is a no-op by design: the only new object is an additive
-- table; `DROP TABLE IF EXISTS conversation_metadata` removes it
-- (titles are cosmetic — deleting the table loses only display names).
-- =====================================================================

-- Conversation display titles for the dashboard chat (rename support).
-- Rows exist only after a user renames a conversation; absence falls
-- back to the raw chat id. Bound to the owner identity.
CREATE TABLE IF NOT EXISTS conversation_metadata (
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, platform_user_id, chat_id)
);
