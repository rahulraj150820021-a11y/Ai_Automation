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
| cannot add API keys | `/health` → `credentialEncryption` | set the `AI_CREDENTIAL_ENCRYPTION_KEY` secret (key manager fails closed without it) |
| keys not rotating | AI Control Center → rotation OFF or strict-priority | enable rotation and select `priority-rr` |
| "AI provider is rate limited" | Provider Health → cooldown | cooldown clears at `rate_limit_reset_at`; other keys/providers take over automatically |
| provider circuit open | 3 consecutive provider failures | automatic re-probe after 60s; check /ai_status and /logs |
| provider marked paid | it answered 402 | free-only policy disabled it; re-verify terms, then relabel |
| transcription failed | /logs scope voice.transcription | check Groq free-tier limits; text is the fallback |
| file "no_text" | scanned PDF | OCR is not configured; the hub never fakes extraction |
| images refused | GROQ_VISION_MODEL unset | configure a verified vision model (PROVIDERS.md) |
| "EMERGENCY STOP ACTIVE" | /resume_all (operators) | release after inspecting /logs |
| provider paused (quota) | /ai_status | auto-resumes at UTC reset, or raise the limit in the dashboard |
| tool refused in plan/run | /tools | re-enable in the dashboard Tools section |
| plan awaiting approval after edit | Plans section | by design: edits invalidate approvals |
| WhatsApp 404 | secrets not set | all three `WHATSAPP_*` values required (DEPLOYMENT.md) |
| everything slow | D1-backed rate limiting adds one write per message | expected; verify with `wrangler tail` |

## v5 operations — AI provider keys, alerts, backups

### API key operations

- **Add / manage keys**: dashboard → API Key Manager (operators only
  when `AI_OPERATOR_USER_IDS` is set). Telegram never accepts keys.
- **Key stuck in cooldown**: cooldowns come from provider 429s and
  clear automatically at `rate_limit_reset_at` (visible in Provider
  Health). Never manually clear a cooldown to force a rate-limited
  provider — that bypasses quotas.
- **Key marked invalid**: the provider rejected authentication (401).
  Fix or replace the key, then Test it to re-validate.
- **Auto-quarantined key**: five consecutive transient failures.
  Investigate (`/logs`, Provider Health → last error), then Test to
  lift the quarantine.
- **Encryption secret lost/rotated**: stored keys become undecryptable
  (the router skips them and logs `router.decrypt`; the legacy secret
  keeps serving). Delete and re-add the keys.

### Budgets

Soft/hard daily token budgets live in the AI Control Center. The hard
limit refuses AI requests with a friendly message and resets at 00:00
UTC. Only provider-reported tokens count (never invented).

### Alerts

Deduplicated by design. Automation failures always create an alert
row (even when Telegram delivery is suppressed by preferences).
Deliveries go to configured operators; without operators, alerts are
dashboard-only.

### Backups

Create from the dashboard (Backup & Recovery) or `/backup confirm`.
A backup is reported "verified" only after the export was re-parsed
and its counts matched. Downloads contain no credentials. The last 10
backups are kept; older ones are cleaned automatically.
