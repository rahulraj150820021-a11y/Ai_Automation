# Operations Runbook — Personal Automation Hub v9.2

Companion to `DEPLOYMENT.md` (setup), `BACKUP-RESTORE.md` (backup detail) and
`TROUBLESHOOTING.md`. This runbook is the day-one operational checklist.

## 1. Deploy

```
npx wrangler deploy
```
Verify: `GET https://<worker>.workers.dev/health` returns `ok:true` with subsystems
verified. The /health output must show the v9 subsystem names (router, contextWindow,
actionLog) — if it does not, an older version is deployed.

## 2. Migrate the database (first v9.2 deploy on an existing DB)

```
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v4.sql
... v5, v6, v7, v8, v9, then:
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v9.2.sql
```
CREATE/INDEX statements are `IF NOT EXISTS` — safe to re-run. Files that contain ALTER
TABLE ADD COLUMN (base, v4, v6, v7, v9.2) are one-time: re-running them on an
already-migrated DB fails on that single statement with "duplicate column" — run each
file once, in order. Local sequencing is covered by `migration-tests.mjs` (93 checks).
A fresh D1 can instead use `local-tests/schema.sql`.

## 3. Secrets

```
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put ENCRYPTION_KEY        # 32-byte key for AES-256-GCM
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```
Optional per `CONFIGURATION.md`: `SEARXNG_URL`, `SCREENSHOT_API_URL` +
`SCREENSHOT_SHARED_SECRET`, `DRIVE_ADAPTER_URL`, `GOOGLE_*` OAuth client values, and
v9.2: `EVENTS_WEBHOOK_TOKEN` (≥ 32 chars — inbound event webhook; without it the
events endpoint answers 401 to everything, which is a valid fail-closed state).

## 4. Telegram wiring

```
curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<worker>.workers.dev/telegram/<secret>"
```
Verify: send `/status` from the operator account; reply within seconds proves webhook,
auth and D1 are live.

## 4b. Events webhook (v9.2, optional)

Event-triggered plans run when an external system POSTs an event:

```
curl -X POST "https://<worker>.workers.dev/events/<EVENTS_WEBHOOK_TOKEN>?event=deploy-finished" \
  -H "Content-Type: application/json" -d '{"branch":"main","eventId":"run-42"}'
```
`/events` in Telegram lists event-triggered plans and recent events. Retried deliveries
that repeat the same `eventId` never duplicate a run. Payload bodies are capped at 16 KB
and stored truncated; the token is never echoed.

## 4c. Browser actions (v9.2, optional)

`/browser <url> then type #sel <value> then click #sel then submit then extract` runs a
validated step list (≤ 12 steps) through your self-hosted renderer
(`SCREENSHOT_API_URL` + `SCREENSHOT_SHARED_SECRET`), with the same private-IP blocking
as `/screenshot`. Inside automations the same capability is the HIGH-risk,
approval-gated `browser_action` tool.

## 4d. Rotate the encryption key (v9.3, operator procedure)

When you need to change `AI_CREDENTIAL_ENCRYPTION_KEY`:

1. `npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` — the OLD secret.
2. `npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY` — the NEW secret.
3. `npx wrangler deploy`.
4. Complete the rotation — re-encrypt every stored key with the new secret:
   `/rotate_keys confirm` in Telegram, or
   `POST /dashboard/api/ai/keys/reencrypt {"confirm": true}`.
   The reply reports total / re-encrypted / already-current / failed. A row
   neither key can decrypt is reported by name and left in place — re-enter
   that one key in the dashboard, it is not deleted.
5. Verify with `/ai_test`, then `npx wrangler secret delete
   AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS`.

Until step 4, keys decrypt via the previous-key fallback; after step 4 the
PREVIOUS secret is no longer needed. The migration is idempotent and audited
(`credentials_reencrypted` in the provider audit log).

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
Rows must show router tools / plan runs / research / event_received with `success`
flags; **no email bodies or message texts may appear** (v9.1 contract). Security Center +
System Logs sections of the dashboard surface the same data.

## 7b. Live verification in one command (v9.2)

```
WORKER_URL=https://<worker>.workers.dev node scripts/live-verify.mjs
```
11 areas: Cloudflare auth, worker /health (v9.2 subsystems), D1 schema, queue + DLQ,
cron evidence, Telegram webhook, provider connectivity, Google OAuth, integrations,
dashboard auth enforcement, events endpoint (fail-closed + optional positive probe).
Exit codes: 0 all passed · 1 failures · 2 skips (not configured). Optional env for the
deeper checks: `TELEGRAM_BOT_TOKEN`, `GROQ_API_KEY`, `EVENTS_WEBHOOK_TOKEN`. Tokens are
never printed.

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
