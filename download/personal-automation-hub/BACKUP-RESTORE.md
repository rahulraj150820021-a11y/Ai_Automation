# Backup and restore

## What is backed up (real, verified)

Every backup is a JSON export of the user's data — plans, schedules,
memory, knowledge, goals, tasks, files metadata, research reports —
plus a per-table SHA-256 checksum. A backup is marked **verified** only
after the archive is re-read and the checksums match (Phase 19).

## Create

- Telegram (operators): `/backup`
- Dashboard: Backup and Recovery → Create (shows size + verification
  status) → Download

## Restore procedure (tested)

Restoring re-inserts every row with ownership checks; **plans always
come back as `awaiting_approval`** — restored automations never resume
automatically. Review them in the Plans section and re-approve what
you want. (Tested in the v6 suite: restore-capable-backup.)

## Retention and safety

- The scheduler rotates old backups automatically (keeps the newest
  per settings).
- Database migrations are ALWAYS additive — no table is ever dropped —
  so a restore cannot lose schema state.
- Emergency stop does not block backups; you can inspect and restore
  while stopped.

## Before risky operations

`/backup` takes seconds: run it before provider changes, quota
changes, or migrations (v5→v8). The DLQ (dead-letter queue) keeps
failing executions for inspection — nothing silently disappears.
