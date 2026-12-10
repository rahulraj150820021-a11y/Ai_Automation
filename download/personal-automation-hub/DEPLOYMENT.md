# Personal Automation Hub — Deployment Guide (v4)

The complete platform: persistent memory, automation planning with
approvals, timezone-aware scheduled execution, management commands,
goals/tasks, knowledge base, research pipeline, proactive agent, web
dashboard and an optional WhatsApp channel — on your existing
Cloudflare Worker, D1 database, queue and secrets.

**Local verification already performed** (no network needed):
`node --check` clean; 141 regression + 150 platform + 38 migration
tests pass. Nothing below is "verified in production" until you run
the live checks in section H.

## Package contents

| File | Purpose |
| --- | --- |
| `worker.js` | The complete Worker (drop-in, single file) |
| `wrangler.toml` | Configuration template — edit names/ids/queues |
| `schema-upgrades.sql` | v2/v3 migration (already applied; keep for history) |
| `schema-upgrades-v4.sql` | **New** v4 migration — additive, idempotent |
| `local-tests/` | Regression, platform and migration test suites |
| `README.md` … `OPERATIONS.md` | Documentation set (see README) |

## A. Pre-flight (inspect, never assume)

```bash
# What tables exist in production right now?
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"

# If automation_plans/automation_execution_runs etc. already exist from
# another attempt, compare their columns before applying anything:
npx wrangler d1 execute <DB_NAME> --remote \
  --command "PRAGMA table_info(automation_plans)"
```

The v4 migration only uses `CREATE TABLE IF NOT EXISTS`, so existing
tables are left untouched. If a pre-existing `automation_plans` has
different columns than DATABASE.md, stop and reconcile manually
first — do not force the migration over a conflicting schema.

## B. Apply the v4 migration

```bash
npx wrangler d1 execute <DB_NAME> --remote --file=schema-upgrades-v4.sql

# Verify:
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT version, applied_at FROM schema_migrations"
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_runtime_schedules_due','idx_execution_runs_idem','idx_agent_suggestions_dedupe')"

# Optional (memory last-used tracking; check PRAGMA first — DATABASE.md):
npx wrangler d1 execute <DB_NAME> --remote \
  --command "PRAGMA table_info(user_memory)"
```

## C. Configure wrangler

Copy the provided `wrangler.toml` and adjust:

1. `database_name` / `database_id` — your existing D1.
2. Queue names — keep your existing queue for the producer binding
   `JOB_QUEUE`, and **add the consumer** (it was previously optional):

   ```toml
   [[queues.consumers]]
   queue = "<your-job-queue>"
   max_batch_size = 10
   max_batch_timeout = 5
   max_retries = 8
   dead_letter_queue = "<your-job-queue>-dlq"   # create it if missing
   ```

3. **Cron trigger** (new, required for scheduled automations):

   ```toml
   [triggers]
   crons = ["*/5 * * * *"]
   ```

   Create the dead-letter queue if it does not exist:
   `npx wrangler queues create <your-job-queue>-dlq`

## D. Secrets and optional variables

Existing secrets are unchanged and sufficient for the core platform:
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `GROQ_API_KEY`,
`DRIVE_ADAPTER_URL`, `DRIVE_SHARED_SECRET`.

Optional additions (each enables a specific feature):

| Name | Kind | Effect |
| --- | --- | --- |
| `GROQ_MODEL` | var/secret | override `openai/gpt-oss-120b` |
| `TAVILY_API_KEY` | secret | enables the Tavily research provider |
| `RESEARCH_RSS_FEEDS` | var | comma-separated https RSS feeds for research |
| `ADAPTER_ACTIONS_ENABLED` | var `"true"` | enables Google-backed actions (only after verifying the adapter contract in AUTOMATIONS.md) |
| `GOOGLE_SCRIPT_FUNCTIONS` | var | comma-separated allowlist of Apps Script functions |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` | secrets | enables the WhatsApp webhook |

Never paste secret values into chat; use
`npx wrangler secret put <NAME>`.

## E. Deploy

```bash
npx wrangler deploy
```

Then verify `/health` (it must be `ok: true` with `queue: configured`):

```bash
curl -s https://personal-automation-hub.rahulraj150820021.workers.dev/health | python3 -m json.tool
```

The Telegram webhook URL is unchanged
(`/telegram`), so Telegram keeps working without any action.
WhatsApp (optional) requires the Meta webhook subscription in
section G.

## F. Staged rollout (recommended)

1. Apply schema (B) → deploy (E) → check `/health`.
2. Exercise read-only surfaces: `/plans` (empty), `/status`, `/menu`,
   `/history`.
3. Create a test automation and approve it (section H).
4. Only then enable the optional gates (adapter actions, WhatsApp).

## G. WhatsApp setup (optional, when you have Meta credentials)

1. Set the three secrets (D).
2. In Meta's WhatsApp Business settings, subscribe a webhook to
   `https://<your-worker>/whatsapp` with your verify token.
3. Test the handshake (it echoes the challenge) and send a text
   message; replies arrive through the Graph API. Non-text messages are
   ignored gracefully. Statuses are acknowledged only.

## H. Live verification checklist (do these in Telegram)

1. `/start` → welcome message (regression).
2. `/remember Timezone: Asia/Kolkata` → saved; `/memory` shows it.
3. "Send me a daily briefing every morning at 8" → plan summary with
   Approve/Reject buttons → press Approve → "PLAN APPROVED … next
   run: …".
4. `/plans` shows it active; `/schedules` shows the next run time.
5. Wait for the scheduled run (or temporarily test with a `once` plan
   a few minutes out) → you receive the briefing → `/runs` shows
   `succeeded` → the dashboard Runs tab shows it too.
6. `/dashboard` → open the link → overview shows 1 active automation.
7. "pause my daily briefing" → paused; `/resume` → active again.
8. `/cancel <plan id> confirm` → cancelled, schedule stops.
9. `/research <topic>` (with a provider configured) → cited report.
10. `wrangler tail` while doing the above: watch
    `cron.dispatch`/`execution.*` events at the scheduled time — the
    cron trigger is the one component `/health` cannot verify.

## I. Rollback

1. Deploy the previous worker version:
   `npx wrangler deployments list` →
   `npx wrangler rollback` (or redeploy the v3 file).
2. The v4 tables are additive and unused by the v3 worker — no schema
   rollback is required and **no user data is lost**.
3. Optionally remove the cron trigger from wrangler.toml before
   redeploying v3 (v3 has no `scheduled` handler; an extra trigger is
   harmless but noisy).
4. `/health` returns to the v3 shape. The migration version rows are
   informational only.
