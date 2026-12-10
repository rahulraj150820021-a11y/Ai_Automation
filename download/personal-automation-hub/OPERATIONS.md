# Operations

## Monitoring

- `GET /health` — the single source of truth for component state
  (see API.md for the full body). Check it after every deployment and
  wire an external uptime monitor to it.
- Structured JSON logs (no message content, no secrets): scopes such
  as `cron.dispatch`, `execution.retried`, `plan.callbackDenied`,
  `queue.duplicate`, `proactive.*` — each with ids and counts.
- `/usage` in chat (or the dashboard Usage tab): AI token counts per
  purpose and execution success/failure statistics for the last 7
  days. Cost figures are intentionally absent — apply current Groq
  pricing yourself rather than trusting cached numbers.

## Recovery procedures

### Stuck or crashed executions

Consumer leases expire after 10 minutes and the cron dispatcher
requeues automatically (`lease_recovered` event). Manual inspection:

```sql
SELECT id, plan_id, status, attempt_count, lease_expires_at, last_error
FROM automation_execution_runs
WHERE status = 'running' OR (status = 'queued' AND available_at < datetime('now'));
```

A queued run whose `available_at` has passed but stays unclaimed for
10+ minutes is re-dispatched by cron automatically. To force one now:
send the queue message again or run
`/retry <run id>` after marking it failed:

```sql
UPDATE automation_execution_runs
SET status = 'failed', last_error = 'manual recovery'
WHERE id = 'run-...' AND status = 'queued';
```

### Missed schedules

Recurring occurrences missed by more than 30 minutes are skipped by
design (no catch-up storms). After downtime, verify the next runs look
right:

```sql
SELECT plan_id, schedule_kind, timezone, next_run_at, status
FROM automation_runtime_schedules WHERE status = 'active';
```

`/resume <plan id>` recomputes the next occurrence for any schedule.

### Failed runs

`/runs failed` lists them with reasons; `/retry <run id>` requeues
with completed steps preserved. Terminal failures always notified you
in chat.

### Duplicate webhook deliveries

Absorbed automatically (Telegram lease + WhatsApp message-id dedupe).
No action needed.

## Backups

```bash
npx wrangler d1 export <DB_NAME> --remote --output backup-$(date +%F).sql
```

Run on a schedule (weekly is reasonable for a personal hub) and keep
an off-machine copy. Point-in-time recovery is available on D1 paid
plans. Restore into a fresh D1 and repoint the binding — the worker is
stateless apart from D1 and queues.

## Safe maintenance commands

- Prune metrics only (safe, reversible by nothing — metrics are
  diagnostics): `DELETE FROM ai_usage WHERE created_at <
  datetime('now', '-90 day');`
- Everything else is user data: the system **never** auto-deletes
  plans, runs, memories or history. Manual deletions are your
  decision and are recorded through the app's audit tables when done
  via commands (use `/cancel`, `/forget` rather than raw SQL
  whenever possible).

## Troubleshooting

| Symptom | Check | Fix |
| --- | --- | --- |
| `/health` 503 `missingV4Tables` | migration not applied | apply `schema-upgrades-v4.sql` (DATABASE.md) |
| plans never execute | `/health` → `queue`, `scheduler`; wrangler has cron + queue consumer config | deploy wrangler.toml from this repo (DEPLOYMENT.md) |
| runs stay `queued` | queue consumer missing or dead-lettered | check consumer config; queued runs self-heal via cron re-dispatch after 10 min |
| approvals "no longer valid" | token used twice or plan already processed | normal; check `/plans` for current state |
| "research not available" | no `TAVILY_API_KEY` / `RESEARCH_RSS_FEEDS` | configure one provider or accept the limitation |
| drive actions refused | `ADAPTER_ACTIONS_ENABLED` not `"true"` | verify the adapter contract (AUTOMATIONS.md), then enable |
| WhatsApp 404 | secrets not set | all three `WHATSAPP_*` values required (DEPLOYMENT.md) |
| everything slow | D1-backed rate limiting adds one write per message | expected; verify with `wrangler tail` |
