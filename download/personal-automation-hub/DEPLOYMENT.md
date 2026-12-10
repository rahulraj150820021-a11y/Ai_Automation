# Persistent AI Memory — Deployment Guide

This upgrade turns the Personal Automation Hub chatbot into a persistent
personal AI assistant with conversation history, long-term memory and
rolling summaries, while preserving the existing architecture end to end.

## Package contents

| File | Purpose |
| --- | --- |
| `worker.js` | The complete updated Worker code (drop-in replacement) |
| `schema-upgrades.sql` | Additive-only D1 changes: one new table + four indexes |
| `local-tests/` | Offline test suite (no network, no Cloudflare account needed) |
| `package.json` | Only exists so Node treats `worker.js` as an ES module for the local tests; deployment does not need it |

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
- Webhook idempotency via the new `processed_updates` table.
- Groq context assembly in the required order: system instructions, relevant memories, conversation summary, recent history (16 messages), current message.
- Timeouts, retries for transient Groq/Telegram failures, best-effort rate limiting, structured JSON logging, graceful degradation whenever D1 or memory data is unavailable.

---

## 1. D1 schema changes (required, additive only)

The four memory tables already exist and are never recreated or modified.
The only schema change is one new table plus hot-path indexes:

```bash
# Preview what will run (optional): open schema-upgrades.sql.
# Run against your local dev database first if you use one:
npx wrangler d1 execute <YOUR_D1_NAME> --local --file=./schema-upgrades.sql

# Then against production:
npx wrangler d1 execute <YOUR_D1_NAME> --remote --file=./schema-upgrades.sql
```

Verify:

```bash
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' AND name='processed_updates' OR type='index' AND name LIKE 'idx_%'"
```

Expected: `processed_updates` plus the four `idx_...` indexes, and no errors.
All statements use `IF NOT EXISTS`, so the script is safe to re-run.

Notes:

- No existing table, trigger or row is touched; there are no destructive migrations.
- The code assumes `id` columns are integer autoincrement primary keys (the D1 default). If your memory tables use TEXT UUID ids instead, stop and report back — ordering would need to switch to `created_at` cursors.

## 2. New environment variables or bindings

**None.** No new secrets, no new bindings, no new dependencies, no
`wrangler.toml` changes. The existing five secrets and the `DB` /
`JOB_QUEUE` bindings are reused as-is.

## 3. Deploy

1. Replace the contents of your existing worker entry file (for example
   `src/index.js` or `worker.js` in your project) with the contents of
   `worker.js` from this package.
2. Deploy as usual:

```bash
npx wrangler deploy
```

3. The Telegram webhook URL and secret stay exactly as they are — nothing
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
| `GROQ_TIMEOUT_MS` / `GROQ_RETRY_ATTEMPTS` | 30s / 2 | Transient-failure handling (429, 5xx, timeouts) |

Behavioral rules:

- Memory is stored only on explicit `/remember` requests; nothing is auto-extracted from chats.
- Secrets are never stored: passwords, API keys, tokens, private keys, payment-card-like digits and long high-entropy strings are refused with an explanation.
- History is isolated by platform + user + chat; memories are per user and follow the user across their chats; nothing from one user is ever sent to Groq for another.
- Telegram webhook retries are absorbed via `processed_updates` (`{"ok":true,"duplicate":true}`), so retried updates never double-store messages or double-send answers.
- Summarization runs after the reply is already delivered (via `ctx.waitUntil` when available), updates the single existing summary row, and is skipped entirely below the threshold to control API costs.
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
```

Expected output (verified in this environment):

```
RESULT: 95 passed, 0 failed
ALL TESTS PASSED
```

The suite runs the real worker code against a real SQLite database through
a D1-compatible adapter with mocked Groq/Telegram APIs, and covers all 15
required scenarios plus regression checks:

1. New Telegram user conversation.
2. Multiple consecutive messages (chronological context).
3. History retrieval after a Worker restart (fresh process, same database).
4. Explicit memory creation (row + audit trail).
5. Memory retrieval in a later conversation (injected as Groq context).
6. Memory update (same key, audit `update`).
7. Memory deactivation (`/forget`, removed from future context).
8. Clear-memory confirmation flow.
9. Different users, chats and group members fully isolated.
10. Long conversations: rolling summary created, then updated in place (never duplicated), recent raw messages kept.
11. Groq API failures: 500s (retried), 429 (retried, recovers), timeouts, empty answers.
12. Telegram webhook duplicate deliveries (no double storage, no double answer).
13. Missing optional memory data (no memory/summary/history).
14. D1 database errors (chat still answers, commands degrade, health 503).
15. `/health` endpoint: all checks, missing table/queue/secret reporting, 401/400/404 routing.

Extras: secret refusal, memory limits, over-long input, unknown command
passthrough, message chunking, rate limiting, history window cap, `/start`
and `/help` content.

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

If `schema-upgrades.sql` has not been run yet, expect HTTP 503 with
`"checks": { ..., "webhookIdempotency": "missing" }` and
`"missingIdempotencyTables": ["processed_updates"]` — secret values are
never exposed, only secret names.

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
  --command "SELECT COUNT(*) FROM processed_updates"
```

## 7. Verification status (honest)

Verified locally in this environment: the full offline suite above
(95 checks, all 15 required scenarios plus regression extras) runs green
against the actual `worker.js` delivered here, including a fresh-process
restart test against a persisted database.

Not verified here: an actual deployment to Cloudflare, live Groq calls and
live Telegram delivery — this environment has no access to your
Cloudflare account, D1 instance or bot token. Run the steps in sections
1–3, then the post-deploy checks in section 6.
