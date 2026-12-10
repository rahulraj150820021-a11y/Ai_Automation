# Persistent AI Memory — Deployment Guide

This upgrade turns the Personal Automation Hub chatbot into a persistent
personal AI assistant with conversation history, long-term memory and
rolling summaries, while preserving the existing architecture end to end.

## Package contents

| File | Purpose |
| --- | --- |
| `worker.js` | The complete updated Worker code (drop-in replacement) |
| `schema-upgrades.sql` | Additive-only D1 changes: lease columns, NULL-id backfills, summary dedupe + unique index, hot-path indexes |
| `local-tests/` | Offline test suite (no network, no Cloudflare account needed) |
| `package.json` | Only exists so Node treats `worker.js` as an ES module for the local tests; deployment does not need it |

## Changes in this revision (fix list)

1. **Explicit IDs everywhere.** The four memory tables use TEXT primary
   keys, so every `INSERT` now supplies a generated id
   (`conversation_messages`, `user_memory`, `memory_audit`,
   `conversation_summaries`).
2. **Sortable message IDs.** `conversation_messages` ids are
   `<13-digit epoch ms>-<4-digit sequence>-<6 hex random>` — timestamp
   prefixed and lexicographically sortable, so `ORDER BY id DESC` is
   chronological, `id > last_message_id` marks the unsummarized range,
   current-message exclusion works, and `/history` coverage counts are
   correct. `saveConversationMessage()` inserts the id explicitly and
   returns exactly that id.
3. **Summary upsert.** Summaries are written with a single
   `INSERT ... ON CONFLICT (platform, platform_user_id, chat_id)
   DO UPDATE` backed by a new unique index — the existing unique row is
   updated, never duplicated, even under concurrent summarization.
4. **Telegram response validation.** `telegramApi` now parses the JSON
   body and checks its actual `ok` property; HTTP 200 alone no longer
   counts as success (200 + `ok:false` and invalid JSON are failures).
5. **Lease-based webhook idempotency.** An update is claimed with a
   processing lease and only marked done after its response succeeded.
   Redeliveries during the lease answer 503 (Telegram retries later);
   redeliveries after the lease expired reclaim the update, so failed
   deliveries are never silently lost. The old logic marked updates as
   processed up front, which dropped any update whose processing failed.
6. **Legacy NULL-id rows.** Rows written by the previous version
   (inserts without an id leave NULL in a TEXT primary key) are handled
   safely by the worker (they sort as the oldest messages and are
   excluded from summary boundaries) and are backfilled by
   `schema-upgrades.sql`.
7. **`/health`** now also verifies the `state` / `lease_expires_at`
   lease columns and reports the exact migration state.

Everything else is unchanged: model, secrets, bindings, webhook
validation, formatting, chunking, retries, commands and routing.

## What is preserved from the existing worker

- Telegram webhook integration and secret validation (`X-Telegram-Bot-Api-Secret-Token`).
- Groq integration with the same model `openai/gpt-oss-120b`, same endpoint, same temperature (0.4) and `max_completion_tokens` (1200).
- The original `SYSTEM_PROMPT` is byte-for-byte unchanged and always sent first.
- Professional plain-text Telegram formatting (`cleanTelegramText`) and message chunking (`splitMessage`).
- D1 binding (`DB`), Cloudflare Queues binding (`JOB_QUEUE`) and all existing secrets.
- The `/health` endpoint (extended, see below) and all existing routes and status codes.
- All existing tables, triggers and automation infrastructure — nothing is dropped or rewritten.
- Existing behavior for unknown slash commands (passed to the AI) and over-long messages.

## What is new

- Persistent conversation history in `conversation_messages` (both sides of every exchange).
- Long-term memory in `user_memory` with an audit trail in `memory_audit`.
- Rolling conversation summaries in `conversation_summaries`.
- Commands: `/remember`, `/memory`, `/forget`, `/clear_memory`, `/history` (plus upgraded `/start` and `/help`).
- Webhook idempotency via `processed_updates` with a processing lease (never marks an update done before its response succeeded).
- Groq context assembly in the required order: system instructions, relevant memories, conversation summary, recent history (16 messages), current message.
- Timeouts, retries for transient Groq/Telegram failures, best-effort rate limiting, structured JSON logging, graceful degradation whenever D1 or memory data is unavailable.

---

## 1. D1 schema changes (required, additive only)

The four memory tables already exist and are never recreated or
modified. `schema-upgrades.sql` contains, in order:

1. `processed_updates` base table (created on first run; already exists
   if the previous worker version was deployed) plus two `ALTER TABLE`
   statements adding the lease columns `state` and `lease_expires_at`.
   Existing rows default to `state = 'done'`.
2. Backfills: every legacy row with a NULL id gets a generated id
   (message ids use the same sortable `<13-digit ms>-...` format the
   worker generates, derived from `created_at`, so ordering stays
   chronological across old and new rows).
3. Duplicate `conversation_summaries` rows are removed (the newest row
   per conversation is kept) and a unique index on
   `(platform, platform_user_id, chat_id)` enforces one summary row per
   conversation — this is what the worker's summary upsert relies on.
4. The four hot-path indexes.

```bash
# Preview what will run (optional): open schema-upgrades.sql.
# Run against your local dev database first if you use one:
npx wrangler d1 execute <YOUR_D1_NAME> --local --file=./schema-upgrades.sql

# Then against production:
npx wrangler d1 execute <YOUR_D1_NAME> --remote --file=./schema-upgrades.sql
```

Important:

- **Run the migration BEFORE deploying the new worker.** The summary
  upsert needs the unique index; without it, summarization is skipped
  (logged, not fatal) until the migration runs.
- The two `ALTER TABLE` statements fail with "duplicate column name" if
  they have already been applied. Everything else in the file is
  idempotent (`IF NOT EXISTS`, `WHERE id IS NULL`, dedupe-by-group). On
  a re-run, remove those two lines or ignore that single error.

Verify:

```bash
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT (SELECT COUNT(*) FROM conversation_messages WHERE id IS NULL) AS null_message_ids, (SELECT COUNT(*) FROM conversation_summaries) AS summary_rows, (SELECT COUNT(*) FROM sqlite_master WHERE name IN ('idx_conversation_summaries_unique','idx_conversation_messages_lookup','idx_user_memory_active','idx_memory_audit_lookup')) AS indexes_present"
```

Expected: `null_message_ids = 0`, one `summary_rows` row per
conversation, `indexes_present = 4`.

Notes:

- No existing table, trigger or view is dropped. The only data change is
  removing duplicate summary rows (the newest is kept) so the unique
  index can be created, and filling NULL ids with generated ones.
- If some legacy rows have an unparseable `created_at`, their id stays
  NULL; the worker treats such rows as the oldest messages and never
  breaks on them.

## 2. New environment variables or bindings

**None.** No new secrets, no new bindings, no new dependencies, no
`wrangler.toml` changes. The existing five secrets and the `DB` /
`JOB_QUEUE` bindings are reused as-is.

## 3. Deploy

1. Run the D1 migration first (section 1) — the worker's summary upsert
   needs the unique index it creates.
2. Replace the contents of your existing worker entry file (for example
   `src/index.js` or `worker.js` in your project) with the contents of
   `worker.js` from this package.
3. Deploy as usual:

```bash
npx wrangler deploy
```

4. The Telegram webhook URL and secret stay exactly as they are — nothing
   needs to be re-registered.

## 4. How the system works (tuning reference)

All tunable values live in the exported `LIMITS` object at the top of
`worker.js`:

| Concern | Default | Meaning |
| --- | --- | --- |
| `RECENT_HISTORY_MESSAGES` | 16 | Recent messages sent to Groq (within the required 12–20) |
| `HISTORY_MAX_TOTAL_CHARS` | 20000 | Character budget for history, oldest dropped first |
| `SUMMARY_TRIGGER_UNSUMMARIZED` | 40 | Summarize only when this many messages are unsummarized |
| `SUMMARY_KEEP_RECENT` | 16 | Newest raw messages never summarized |
| `MEMORY_MAX_PER_USER` | 200 | Active memories per user |
| `MEMORY_CONTEXT_LIMIT` | 8 | Memories injected into one Groq call |
| `RATE_LIMIT_MAX_MESSAGES` | 20 per 60s | Best-effort abuse protection (per isolate) |
| `UPDATE_LEASE_MS` | 180s | Webhook processing lease; redeliveries reclaim an update only after it expires |
| `GROQ_TIMEOUT_MS` / `GROQ_RETRY_ATTEMPTS` | 30s / 2 | Transient-failure handling (429, 5xx, timeouts) |

Behavioral rules:

- Memory is stored only on explicit `/remember` requests; nothing is auto-extracted from chats.
- Secrets are never stored: passwords, API keys, tokens, private keys, payment-card-like digits and long high-entropy strings are refused with an explanation.
- History is isolated by platform + user + chat; memories are per user and follow the user across their chats; nothing from one user is ever sent to Groq for another.
- Webhook idempotency uses a processing lease: an update is claimed on
  arrival and only marked done after its response succeeded. A retry of
  a completed update answers `{"ok":true,"duplicate":true}`; a retry
  while the update is still processing answers 503 (Telegram retries
  later); a retry after the lease expired reclaims the update and
  processes it again, so failed deliveries are never silently lost. In
  the rare case a delivery fails after the answer was already saved to
  history, a reclaimed redelivery can insert that exchange twice —
  preferable to losing the message.
- Every insert into the TEXT-primary-key memory tables supplies an
  explicit id; conversation-message ids are timestamp-prefixed and
  lexicographically sortable, so ordering and summary boundaries work
  with plain string comparison.
- Summarization runs after the reply is already delivered (via `ctx.waitUntil` when available), updates the single existing summary row via upsert, and is skipped entirely below the threshold to control API costs.
- A D1 or memory failure never breaks ordinary chat: history/memory reads degrade to empty context, commands answer with a clear error message, and the health endpoint reports 503.

## 5. Local tests (offline, already run in this package)

Requirements: Node.js 22.5+ (uses the built-in `node:sqlite`), no network
access, no Cloudflare account, no dependencies to install. Verified on
Node 24.

```bash
cd personal-automation-hub
npm test
# or directly:
node local-tests/worker-tests.mjs
node local-tests/migration-tests.mjs
```

Expected output (verified in this environment):

```
RESULT: 111 passed, 0 failed
ALL TESTS PASSED
RESULT: 16 passed, 0 failed
ALL MIGRATION TESTS PASSED
```

The worker suite runs the real worker code against a real SQLite
database (with the production shape: TEXT primary keys) through a
D1-compatible adapter with mocked Groq/Telegram APIs:

1. New Telegram user conversation.
2. Multiple consecutive messages (chronological context; explicit text
   ids are timestamp-prefixed and lexically sortable).
3. History retrieval after a Worker restart (fresh process, same database).
4. Explicit memory creation (row + audit trail).
5. Memory retrieval in a later conversation (injected as Groq context).
6. Memory update (same key, audit `update`).
7. Memory deactivation (`/forget`, removed from future context).
8. Clear-memory confirmation flow.
9. Different users, chats and group members fully isolated.
10. Long conversations: rolling summary upserted in place (never
    duplicated), boundary stored as the exact text id of the last
    summarized message, recent raw messages kept.
11. Groq API failures: 500s (retried), 429 (retried, recovers), timeouts, empty answers.
12. Webhook idempotency: duplicate deliveries absorbed; a live lease
    answers 503 without processing; an expired lease is reclaimed; a
    failed Telegram delivery is redelivered successfully (no silent
    loss); HTTP 200 with `ok:false` in the Telegram body is a failure.
13. Missing optional memory data (no memory/summary/history).
14. D1 database errors (chat still answers, commands degrade, health 503).
15. `/health` endpoint: all checks, missing table/columns/queue/secret reporting, 401/400/404 routing.
16. Legacy rows with NULL ids (previous deployment): safe ordering,
    inclusion as older history, correct `/history` counts.

Extras: secret refusal, memory limits, over-long input, unknown command
passthrough, message chunking, rate limiting, history window cap, `/start`
and `/help` content.

The migration suite verifies `schema-upgrades.sql` against a simulated
legacy database: NULL-id backfills (unique, sortable, chronological),
duplicate summary removal, the unique index and the summary upsert
behavior, lease columns added to an existing `processed_updates` table,
and the documented re-run behavior.

## 6. Post-deploy verification

Health check:

```bash
curl -s https://<your-worker>.<your-subdomain>.workers.dev/health | jq
```

Expected while everything is configured:

```json
{
  "ok": true,
  "service": "personal-automation-hub",
  "checks": {
    "database": "connected",
    "databaseTables": "verified",
    "memoryTables": "verified",
    "webhookIdempotency": "verified",
    "queue": "configured",
    "secrets": "configured"
  }
}
```

If the migration has not fully run, expect HTTP 503 with
`"webhookIdempotency": "missing"` (table absent) or
`"webhookIdempotency": "incomplete"` with
`"missingIdempotencyColumns": ["state","lease_expires_at"]` (lease
columns absent) — secret values are never exposed, only secret names.

Webhook auth still enforced:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST \
  https://<your-worker>.<your-subdomain>.workers.dev/telegram \
  -H "Content-Type: application/json" -d '{}'
# Expected: 401
```

Idempotency check with `wrangler dev` (send the same update twice):

```bash
curl -s -X POST http://localhost:8787/telegram \
  -H "Content-Type: application/json" \
  -H "X-Telegram-Bot-Api-Secret-Token: $TELEGRAM_WEBHOOK_SECRET" \
  -d '{"update_id":900001,"message":{"message_id":900001,"date":0,"chat":{"id":12345},"from":{"id":12345},"text":"Hello"}}'
# First delivery:  {"ok":true}
# Same update again: {"ok":true,"duplicate":true}
```

Note: if the same update is redelivered while the first delivery is
still being processed (for example during a slow Groq call), the worker
replies HTTP 503 `{"ok":false,"error":"update is already being
processed"}` — that is correct lease behavior; Telegram retries and the
answer is delivered once. Only completed updates are absorbed as
duplicates.

Telegram manual test script (in your bot chat) and expected replies:

| You send | Expected reply starts with |
| --- | --- |
| `/start` | "Welcome to your Personal Automation Hub!" + memory feature overview |
| `/help` | "PERSONAL AUTOMATION HUB" + all commands |
| `/remember Project Aurora: launch planned for March` | "MEMORY SAVED" with the parsed key/value and "Category: project" |
| `/memory` | "SAVED MEMORIES (1)" listing the entry |
| "What is the status of Project Aurora?" | An answer that reflects the remembered launch date |
| `/remember Project Aurora: launch moved to April` | "MEMORY UPDATED" (same key updated, no duplicate) |
| `/forget Aurora` | "MEMORIES REMOVED (1)" |
| `/clear_memory` | "CONFIRM MEMORY CLEAR" (nothing removed yet) |
| `/clear_memory confirm` | "ALL MEMORIES DEACTIVATED" |
| `/history` | "CONVERSATION HISTORY" with message counts and summary status |
| `/remember my password is hunter2` | "MEMORY NOT SAVED" (secrets are refused) |

D1 inspection:

```bash
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT role, COUNT(*) FROM conversation_messages GROUP BY role"
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT memory_key, category, active FROM user_memory ORDER BY id DESC LIMIT 10"
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT action, COUNT(*) FROM memory_audit GROUP BY action"
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT chat_id, last_message_id, length(summary) FROM conversation_summaries"
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT state, COUNT(*) FROM processed_updates GROUP BY state"
```

Expected: no NULL `id` values, exactly one summary row per
`(platform, platform_user_id, chat_id)`, and `processed_updates` rows
almost always in state `done` (a long-lived `processing` row means an
update whose delivery failed; it self-heals on Telegram's next retry
after the lease expires).

## 7. Verification status (honest)

Verified locally in this environment: the full offline worker suite
(111 checks, all 16 scenarios plus regression extras) and the migration
suite (16 checks against a simulated legacy database) run green against
the actual `worker.js` and `schema-upgrades.sql` delivered here,
including a fresh-process restart test against a persisted database.
Both suites were run repeatedly (3 consecutive runs) with identical
results.

Not verified here: an actual deployment to Cloudflare, live Groq calls
and live Telegram delivery — this environment has no access to your
Cloudflare account, D1 instance or bot token. Run the steps in sections
1–3 (migration first, then deploy), then the post-deploy checks in
section 6.
