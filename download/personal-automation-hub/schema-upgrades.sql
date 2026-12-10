-- =====================================================================
-- Persistent AI Memory upgrade — ADDITIVE schema changes only (v3).
--
-- No existing table, trigger or view is dropped. The four memory tables
-- (conversation_messages, user_memory, conversation_summaries,
-- memory_audit) already exist in D1 and are NOT recreated here.
--
-- Run ONCE against your D1 database, BEFORE deploying the new worker:
--   npx wrangler d1 execute <YOUR_D1_NAME> --remote --file=./schema-upgrades.sql
--
-- Re-running: every statement below is idempotent EXCEPT the two ALTER
-- TABLE statements, which fail with "duplicate column name" if the
-- columns already exist. On a re-run, delete those two ALTER lines (or
-- ignore that single error); everything else is safe to re-run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Webhook idempotency: processed_updates
--
-- A Telegram update is claimed with a processing lease when it arrives
-- and only marked 'done' after its response succeeded. Redeliveries
-- during the lease answer 503 (Telegram retries later); redeliveries
-- after the lease expired reclaim the update, so failed deliveries are
-- never silently lost.
--
-- Base table (created here on first run; already exists if the
-- previous worker version was deployed).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  chat_id INTEGER,
  processed_at TEXT NOT NULL
);

-- Lease columns (fresh installs: added right after the CREATE above;
-- previous deployments: added to the existing table). Existing rows
-- default to 'done' — they were fully processed by the old logic.
ALTER TABLE processed_updates ADD COLUMN state TEXT NOT NULL DEFAULT 'done';
ALTER TABLE processed_updates ADD COLUMN lease_expires_at TEXT;

-- ---------------------------------------------------------------------
-- 1b. Persistent rate limiting and queue idempotency.
--
-- rate_limit_counters backs the per-user and global rate limits so
-- they hold across every Worker isolate (the worker falls back to a
-- weaker in-memory limiter while this table is unavailable). One row
-- per key; the counter resets when the window rolls over.
--
-- queue_dedupe backs the JOB_QUEUE consumer's idempotency (one row
-- per processed queue message id).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rate_limit_counters (
  key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_dedupe (
  message_id TEXT PRIMARY KEY,
  processed_at TEXT NOT NULL
);

-- ---------------------------------------------------------------------
-- 2. Backfill explicit ids for legacy rows with NULL ids.
--
-- The four memory tables have TEXT primary keys. The previous worker
-- version inserted rows without an explicit id, which SQLite accepts as
-- NULL. NULL ids break ordering and summary boundaries, so every legacy
-- row gets a generated id. Message ids use the same sortable format the
-- worker generates (13-digit epoch milliseconds + suffix), derived from
-- created_at, so ORDER BY id remains chronological across old and new
-- rows. Rows with an unparseable created_at are left NULL; the worker
-- handles them safely (they sort as the oldest messages and are
-- excluded from summary boundaries).
-- ---------------------------------------------------------------------
UPDATE conversation_messages
SET id = printf('%013d', CAST(strftime('%s', replace(replace(created_at, 'T', ' '), 'Z', '')) AS INTEGER) * 1000)
       || '-legacy-' || printf('%08d', rowid)
WHERE id IS NULL;

UPDATE user_memory
SET id = 'mem-legacy-' || printf('%08d', rowid)
WHERE id IS NULL;

UPDATE memory_audit
SET id = 'aud-legacy-' || printf('%08d', rowid)
WHERE id IS NULL;

UPDATE conversation_summaries
SET id = 'sum-legacy-' || printf('%08d', rowid)
WHERE id IS NULL;

-- ---------------------------------------------------------------------
-- 3. Conversation summaries: exactly one row per conversation.
--
-- Remove duplicate summary rows that earlier versions may have written
-- (the newest row per platform/user/chat is kept), then enforce one row
-- per conversation with a unique index. The worker's summary upsert
-- (INSERT ... ON CONFLICT DO UPDATE) relies on this index, so this must
-- run before the new worker is deployed.
-- ---------------------------------------------------------------------
DELETE FROM conversation_summaries
WHERE rowid NOT IN (
  SELECT MAX(rowid)
  FROM conversation_summaries
  GROUP BY platform, platform_user_id, chat_id
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_summaries_unique
  ON conversation_summaries (platform, platform_user_id, chat_id);

-- ---------------------------------------------------------------------
-- 4. Hot-path indexes (unchanged from v1).
-- ---------------------------------------------------------------------

-- Recent conversation history for one user in one chat
-- (WHERE platform/user/chat ... ORDER BY id DESC LIMIT n).
CREATE INDEX IF NOT EXISTS idx_conversation_messages_lookup
  ON conversation_messages (platform, platform_user_id, chat_id, id);

-- Active long-term memories for one user
-- (WHERE platform/user AND active = 1 ORDER BY updated_at DESC).
CREATE INDEX IF NOT EXISTS idx_user_memory_active
  ON user_memory (platform, platform_user_id, active, updated_at);

-- Audit trail queries (WHERE platform/user ORDER BY created_at).
CREATE INDEX IF NOT EXISTS idx_memory_audit_lookup
  ON memory_audit (platform, platform_user_id, created_at);
