# Deployment Guide — release of V13+V16+Stage 17

Branch: `feature/stage-17-release-readiness` (PR to main; merge only with
explicit approval — no one has merged it for you).

## 1. Pre-deploy checklist

1. `npm run check && npm test` — all 16 suites green (1,243+ checks).
2. `git log origin/main..HEAD --oneline` — review the exact commits.
3. Merge the PR (your approval, not ours).
4. Backup D1: `wrangler d1 export personal-automation-db --remote
   --output backup-$(date +%F-%H%M).sql`.

## 2. Apply the V16 migration (manual, never automatic)

```
wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v16.sql
```

Additive-only and idempotent; see DATABASE_MIGRATION_GUIDE.md for order,
backup and rollback. If you deployed V12+ already, v16 is the only new file.

## 3. Deploy the Worker

```
wrangler deploy
```

Secrets (names only — values live in your wrangler secret store):
TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, GROQ_API_KEY (optional legacy
fallback), AI_CREDENTIAL_ENCRYPTION_KEY, AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS
(only during key rotation), AI_OPERATOR_USER_IDS (var), GOOGLE_OAUTH_CLIENT_ID /
GOOGLE_OAUTH_CLIENT_SECRET (for Google), plus optional TAVILY_API_KEY,
SEARXNG_URL, WHATSAPP_*.

## 4. Post-deploy smoke test (production)

1. Open the dashboard via a fresh `/dashboard` link from Telegram.
2. Overview loads; System health is green.
3. AI Control Center → Providers/Keys tabs list your providers.
4. Chat: new conversation → send a message → real reply or honest error.
5. Ctrl+K palette navigates; theme toggle switches.
6. wrangler tail — no uncaught errors during the above.

## 5. Rollback

- Worker: redeploy the previous version (`wrangler deployments list`,
  then roll back in the dashboard, or `git checkout <previous tag> && wrangler deploy`).
- V16 migration rollback: `DROP TABLE IF EXISTS conversation_metadata;`
  (titles only — messages/settings are untouched).
