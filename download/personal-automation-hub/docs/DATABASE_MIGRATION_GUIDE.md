# Database Migration Guide — through V16

Runtime: Cloudflare D1 (SQLite). Migrations are NEVER applied automatically.
Every migration file is executed manually, in order, by you.

## Required order (existing production)

```
schema-upgrades.sql        (base)
schema-upgrades-v4.sql
schema-upgrades-v5.sql
schema-upgrades-v6.sql
schema-upgrades-v7.sql
schema-upgrades-v8.sql
schema-upgrades-v9.sql
schema-upgrades-v9.2.sql
schema-upgrades-v9.3.sql
schema-upgrades-v10.sql
schema-upgrades-v12.sql
schema-upgrades-v16.sql    (V16: conversation titles)
```

A FRESH database does not need any of these: `local-tests/schema.sql`
already contains the full merged schema through V16 (verified by the
migration chain test, 102 checks, including data preservation across v16
and idempotent re-runs).

## V16 migration audit (Stage 17)

- **Content**: one additive table `conversation_metadata (platform,
  platform_user_id, chat_id, title, updated_at)` with PRIMARY KEY on the
  owner identity — no ALTERs, no data rewrites.
- **Compatibility**: additive-only; the Worker code treats a missing title
  as "use the chat id" — deploying the Worker BEFORE or AFTER the
  migration is safe (rename appears once the table exists).
- **Idempotency**: `CREATE TABLE IF NOT EXISTS` — re-running is a no-op
  (tested twice in the chain).
- **Existing data**: preserved untouched (tested with representative
  conversation rows; counts unchanged).
- **D1/SQLite compatibility**: plain CREATE TABLE; no unsupported
  constructs (the v12 lesson — no `DELETE ... LIMIT` — does not arise).
- **Rollback**: additive-only, so rollback is
  `DROP TABLE IF EXISTS conversation_metadata;` — this loses ONLY display
  titles, never messages or settings. There is no data-destroying
  rollback script by design.

## Pre-migration backup (production)

```
wrangler d1 export personal-automation-db --remote --output backup-$(date +%F-%H%M).sql
```

## Apply V16 (production — manual, after backup)

```
wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v16.sql
```

## Recovery

If a migration fails midway: D1 statements run in an implicit transaction
per file execution; re-run the file (idempotent). For a full restore,
import the pre-migration export into the database. Never re-apply older
migration files after a restore without re-checking order.
