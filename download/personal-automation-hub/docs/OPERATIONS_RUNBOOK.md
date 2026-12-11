# Operations Runbook — Personal Automation Hub v9.1

Companion to `DEPLOYMENT.md` (setup), `BACKUP-RESTORE.md` (backup detail) and
`TROUBLESHOOTING.md`. This runbook is the day-one operational checklist.

## 1. Deploy

```
npx wrangler deploy
```
Verify: `GET https://<worker>.workers.dev/health` returns `ok:true` with subsystems
verified. The /health output must show the v9 subsystem names (router, contextWindow,
actionLog) — if it does not, an older version is deployed.

## 2. Migrate the database (first v9 deploy on an existing DB)

```
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v4.sql
... v5, v6, v7, v8, then:
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v9.sql
```
All statements are `IF NOT EXISTS` — safe to re-run. Local sequencing is covered by
`migration-tests.mjs` (87 checks). A fresh D1 can instead use `local-tests/schema.sql`.

## 3. Secrets

```
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put ENCRYPTION_KEY        # 32-byte key for AES-256-GCM
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```
Optional per `CONFIGURATION.md`: `SEARXNG_URL`, `BROWSER_SERVICE_URL`,
`DRIVE_ADAPTER_URL`, `GOOGLE_*` OAuth client values.

## 4. Telegram wiring

```
curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<worker>.workers.dev/telegram/<secret>"
```
Verify: send `/status` from the operator account; reply within seconds proves webhook,
auth and D1 are live.

## 5. Cron & queue verification

- Wait ≤5 minutes after a scheduled plan is due, then check `/runs` (or the dashboard
  Runs section): a `succeeded` run proves cron → queue → consumer → D1 end to end.
- DLQ: after any run exhausts retries, inspect the dead-letter queue in the Cloudflare
  dashboard; failures are also visible in Runs and the notification center.

## 6. Providers & Google OAuth live checks

- `/ai_test <credential>` (or dashboard Keys → Test) — real upstream call.
- `/auth google` → consent → `/status` shows a connected account; then `/email search`
  proves Gmail scope live. High-risk actions (sending) require an approved plan by design.

## 7. Audit & security spot checks

```
npx wrangler d1 execute personal-automation-db --remote \
  --command="SELECT action_type, target, success, created_at FROM action_log ORDER BY created_at DESC LIMIT 10;"
```
Rows must show router tools / plan runs / research with `success` flags; **no email bodies
or message texts may appear** (v9.1 contract). Security Center + System Logs sections of
the dashboard surface the same data.

## 8. Rollback

`npx wrangler deployments list` → `npx wrangler rollback` (or redeploy the previous git
tag). Database rollbacks are unnecessary — migrations are additive only. Backup before any
manual SQL: `/backup` command or dashboard Backup section (see `BACKUP-RESTORE.md`).

## 9. Emergency stop

`/emergency_stop` halts scheduled dispatch and queues (state preserved); `/resume_all`
restores operation. Use before maintenance or if an integration misbehaves.

## 10. Routine care

- Weekly: review Provider Health and Usage Analytics; rotate keys before quota walls.
- Monthly: `/backup` + verify restore per `BACKUP-RESTORE.md`; review `action_log`
  prune is keeping the table bounded (automatic at 90 days).
- After any incident: check System Logs, then `TROUBLESHOOTING.md` for the
  documented failure modes (honest-failure messages name the exact subsystem).
