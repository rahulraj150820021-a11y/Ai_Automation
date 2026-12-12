# Storage Management (D1 + retention)

The hub stays inside the Cloudflare free tier on purpose: D1 holds all
structured state, Queues hold in-flight work, and nothing large or binary
is stored in D1. This page documents what is stored, how long, and how to
control it.

## Where data lives

| Tier | Used for |
|---|---|
| **D1** | All persistent records: conversations, jobs, plans, usage, credentials (encrypted), audit events |
| **Queues** | Dispatch of async work only — durable state lives in D1 (`automation_execution_runs`), never only in a queue |
| **Workers KV** | Not required. Micro-caches are per-isolate with TTLs (module/env cache) — no extra binding needed |
| **R2** | Not used. Uploaded files are small structured payloads; no binary blobs are stored in D1 |

## Retention policies (dashboard → Storage)

Defaults follow the table below; every category can be changed or disabled
in the dashboard (Storage tab) or via `POST /dashboard/api/storage/retention`.

| Data | Default | Floor |
|---|---|---|
| Raw AI request events (`ai_usage_events`) | 14 days | 3 |
| Failed AI requests | 30 days | 7 |
| Daily usage aggregates (`ai_usage`) | 90 days | 30 |
| Webhook events (`inbound_events`) | 30 days | 7 |
| System events | 30 days | 7 |
| Delivered alerts | 30 days | 7 |
| Finished automation executions (+ events) | 90 days | 14 |
| **Security audit events** | **disabled** | 365 (if enabled) |
| **Conversations** | **disabled** (until you delete them) | 7 (if enabled) |

The **floor** is the minimum retention even when enabled — a typo cannot
delete this morning's audit trail.

### What is never cleaned

- Active jobs (queued/running/approval-paused executions) — regardless
  of age; only TERMINAL runs (`completed`, `failed`, `cancelled`,
  `expired`) are eligible.
- Pending approvals and credentials.
- Plan definitions, memories, goals, tasks, knowledge documents — all
  user data (nothing deletes them except you, or an explicit
  conversations policy you enable yourself).
- Expired OAuth states are always swept (worthless by definition).

### How cleanup runs

- Daily, piggy-backed on the Worker's cron trigger, self-guarded (at
  most one run per ~20 hours; double-runs are harmless because deletes
  are idempotent).
- Bounded: at most 500 rows per category per run (portable
  `DELETE … WHERE rowid IN (SELECT … LIMIT 500)`), so a first run after a
  long idle period drains gradually instead of one huge transaction.
- Manual "Run cleanup now" (dashboard, operator only) shows exactly what
  would be deleted first via the **Deletable now** column — which is a
  live count, not an estimate.

## Monitoring

The Storage tab shows live `SELECT COUNT(*)` values for the large tables
(no estimates invented), the current policies, the deletable-now counts
and the last cleanup report. If a table grows unexpectedly, check the
request logs (AI Control Center → Request Logs) and the execution runs
before changing retention.

## Storage hygiene rules (for new code)

1. Ask whether a record needs to persist at all before adding a table.
2. Cap what you store (payloads sliced, logs truncated) at write time.
3. Add the category to `src/retention.js` when you add a growing table.
4. Prefer aggregate tables over retaining raw logs longer.
5. Never store binaries or duplicate AI outputs in D1.
