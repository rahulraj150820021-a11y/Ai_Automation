# Database

Cloudflare D1 (SQLite). All access is parameterized; every table has an
explicit primary key and ownership columns.

## Migration history

| Migration | File | State |
| --- | --- | --- |
| v1 (pre-existing) | — | Original 7 tables + 4 memory tables (created before this project) |
| v2/v3 | `schema-upgrades.sql` | Lease columns, backfilled ids, unique summary index, `rate_limit_counters`, `queue_dedupe` |
| v4 | `schema-upgrades-v4.sql` | Complete platform: planning, execution, goals, tasks, knowledge, research, suggestions, dashboard sessions, AI usage, `schema_migrations` tracking |

`schema-upgrades-v4.sql` is fully idempotent (only `CREATE ... IF NOT
EXISTS` and `INSERT OR IGNORE`), so it can be re-run safely and
applied to a database that already has some of the tables.

### Optional user_memory columns (guarded, check-first)

`last_used_at` and `expires_at` are **not** in any SQL file because
`ALTER TABLE ADD COLUMN` cannot be made idempotent. The worker works
without them (tracking is best-effort) and `/health` reports
`memoryTrackingColumns`. Apply them with this check-first procedure:

```bash
# 1. Pre-check: which columns exist?
npx wrangler d1 execute <DB_NAME> --remote \
  --command "PRAGMA table_info(user_memory)"

# 2. If last_used_at is absent, add BOTH columns:
npx wrangler d1 execute <DB_NAME> --remote \
  --command "ALTER TABLE user_memory ADD COLUMN last_used_at TEXT"
npx wrangler d1 execute <DB_NAME> --remote \
  --command "ALTER TABLE user_memory ADD COLUMN expires_at TEXT"

# 3. Never repeat step 2 (it errors with "duplicate column" — harmless
#    but do not script it).
```

## Table inventory

### Pre-existing (owned by earlier versions, preserved)

`users`, `automations`, `jobs`, `conversations`, `execution_logs`,
`confirmations`, `automation_schedules` — read generically by the
dashboard; never modified by the v4 code.

### Memory (v2/v3)

- `conversation_messages(id, platform, platform_user_id, chat_id,
  role, content, created_at)` — sortable text ids.
- `user_memory(..., category, memory_key, memory_value, source,
  confidence, active, created_at, updated_at[, last_used_at,
  expires_at])` — optional columns see above.
- `conversation_summaries(..., summary, last_message_id, updated_at)`
  — one row per conversation, unique index.
- `memory_audit(..., memory_key, action, created_at)` — create /
  update / deactivate / clear trail.

### Reliability (v3)

- `processed_updates(update_id, chat_id, state, lease_expires_at,
  processed_at)` — webhook lease idempotency.
- `rate_limit_counters(key, window_start, count)` — D1-backed limiter.
- `queue_dedupe(message_id, processed_at)` — queue + WhatsApp dedupe.

### v4 platform

- `schema_migrations(version, name, applied_at)` — version tracking.
- `automation_plans` — status `awaiting_approval → approved/rejected/
  cancelled/expired`, trigger config (JSON), actions (JSON), risk
  level, single-use `approval_token` (unique partial index) and
  `approval_expires_at`.
- `automation_plan_events(plan_id, event_type, details_json,
  created_at)` — full plan audit trail.
- `automation_runtime_schedules` — `schedule_kind` (once/daily/
  weekdays/weekly/monthly), config JSON, IANA `timezone`,
  `next_run_at` (NULL once a one-time schedule completes), `status`
  (active/paused/completed/cancelled), `lease_until` for cron
  overlap protection. Indexes: `(status, next_run_at)` for dispatch,
  owner index.
- `automation_execution_runs` — unique `idempotency_key`
  (`scheduleId:occurrence`) so one logical occurrence = one run;
  `status` (queued/running/succeeded/failed/cancelled),
  `attempt_count`/`max_attempts`, `available_at` (retry backoff),
  `lease_expires_at` (consumer lease), `result_json` (per-step
  results — completed steps are never repeated on retry),
  `last_error`.
- `automation_execution_events(execution_id, event_type,
  details_json, created_at)` — created/queued/step_started/
  step_succeeded/retried/succeeded/failed/cancelled/lease_recovered.
- `goals`, `tasks` — productivity; tasks have due/importance/urgency
  and a suggested-priority score computed in code.
- `knowledge_documents` — notes, reports (source_type `report`) and
  research (source_type `research`) with owner isolation; exact-title
  upsert prevents duplicates.
- `research_reports` — topic, providers used, full sources JSON
  (title/url/published) for traceability, report text.
- `agent_suggestions` — proactive observations with evidence JSON;
  unique `(platform, platform_user_id, dedupe_key)` prevents
  repeat suggestions; scan markers (`proactive:YYYY-MM-DD`) enforce
  once-per-day.
- `dashboard_sessions` — SHA-256 token hashes only (never the token),
  7-day expiry, one active session per user.
- `ai_usage` — purpose/model/token counts per Groq call; no message
  content, no cost figures (see AUTOMATIONS.md).

## Verification SQL (after applying v4)

```sql
SELECT version, applied_at FROM schema_migrations;
SELECT COUNT(*) FROM automation_plans;
SELECT COUNT(*) FROM automation_runtime_schedules WHERE status = 'active';
-- indexes present?
SELECT name FROM sqlite_master WHERE type = 'index'
  AND name IN ('idx_runtime_schedules_due', 'idx_execution_runs_idem',
               'idx_agent_suggestions_dedupe');
```

`GET /health` performs the same checks continuously and reports any
missing table or column by name (`missingV4Tables`).

## Backups and retention

- **Backup**: `npx wrangler d1 export <DB_NAME> --remote --output
  backup-$(date +%F).sql` (run on a schedule; D1 also keeps point-in-
  time recovery for 30 days on paid plans).
- **Retention**: `processed_updates` and `queue_dedupe` rows are
  pruned automatically after 7 days. `rate_limit_counters` windows
  self-expire. Everything else is user data and is never deleted
  automatically — the roadmap's "never auto-delete important records as
  a recovery shortcut" rule is honored.
- **Growth**: `ai_usage` is the fastest-growing table; archive with
  `DELETE FROM ai_usage WHERE created_at < date('now','-90 day')` if
  needed (safe — metrics only).
