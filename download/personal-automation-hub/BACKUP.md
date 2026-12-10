# Backup and recovery (Phase 19)

## Create

- Dashboard → Backup and Recovery → *Create verified backup now*
- Telegram: `/backup confirm` (operators), status via `/backup_status`
- Scheduled: the `daily-backup` skill (an automation with the
  `backup_create` action — still requires your approval)

A backup is only reported successful after it is re-parsed and its
counts match (checksum + verified flag stored). The last 10 backups
are kept.

## Contents

Plans, schedules (metadata), runs (metadata), memories, goals, tasks,
knowledge metadata, research reports, usage aggregates, settings,
alerts, provider audit. **API keys (even encrypted), dashboard
sessions and security events are never included.**

## Restore (merge mode — safety first)

1. Preview: dashboard Backup section → *Preview restore* (counts +
   exact behavior, read-only).
2. Confirm: `{ backupId, confirm: true }` — plans return as
   **AWAITING APPROVAL** (nothing starts running silently), memories
   merge by key, goals/tasks merge by title, existing rows are never
   overwritten.
3. Every restore is recorded as a security event and an alert.

## Storage

Backups live in D1 (`backups.data_json`) and download as JSON. They
contain no credentials, so no additional key management is needed. For
off-platform copies, download and store the JSON yourself.

## D1 itself

Do not rely on in-Worker table copies for disaster recovery — the
export above is the supported mechanism; `wrangler d1 export` is the
platform-level alternative (see DEPLOYMENT.md).
