# Personal Automation Hub — Deployment Guide (v7)

The v5 upgrade adds the **AI Provider Control Center** (dashboard-managed,
encrypted API keys with automatic health-aware rotation), a 20-section
dashboard, monitoring, alerts, security center, backups and performance
work — on top of the v4 platform, preserving everything.

**Local verification already performed** (offline, no network):
`node --check` clean; **574 checks pass** (141 + 150 + 127 v82 + 74 —
see TESTING.md), plus a local benchmark (PERFORMANCE.md). Nothing
below is "verified in production" until you run the live checks in H.

## Package contents

| File | Purpose |
| --- | --- |
| `worker.js` | The complete Worker (drop-in, single file) |
| `wrangler.toml` | Configuration template — edit names/ids/queues |
| `schema-upgrades.sql` | v2/v3 migration (already applied; keep for history) |
| `schema-upgrades-v4.sql` | v4 platform migration (additive, idempotent) |
| `schema-upgrades-v5.sql` | v5 migration — AI control center, monitoring, alerts, security, backups, settings |
| `schema-upgrades-v6.sql` | **New** v6 migration — free AI OS (see DATABASE.md) |
| `local-tests/fixtures/` | real DOCX/XLSX/PDF test fixtures |
| `local-tests/` | All four test suites |
| `README.md` … `OPERATIONS.md` | Documentation set |

## A. Pre-flight (inspect, never assume)

```bash
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT version, applied_at FROM schema_migrations"
```

If `ai_api_credentials` or other v5 tables already exist from another
attempt, compare their columns against DATABASE.md before applying
anything — do not force the migration over a conflicting schema.

## B. Apply the migrations (v5 → v6 → v7 → v8)

```bash
npx wrangler d1 execute <DB_NAME> --remote --file=schema-upgrades-v5.sql
npx wrangler d1 execute <DB_NAME> --remote --file=schema-upgrades-v6.sql
npx wrangler d1 execute <DB_NAME> --remote --file=schema-upgrades-v7.sql
npx wrangler d1 execute <DB_NAME> --remote --file=schema-upgrades-v8.sql
# PowerShell: npx wrangler --% d1 execute <DB_NAME> --remote --file=schema-upgrades-v8.sql

# Verify:
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT version FROM schema_migrations"
npx wrangler d1 execute <DB_NAME> --remote \
  --command "SELECT COUNT(*) FROM ai_providers WHERE id IN ('groq','openai')"
```

The migration is fully idempotent (`IF NOT EXISTS` / `OR IGNORE` seeds)
and touches no v1–v4 data.

## C. New secrets and variables (v5)

| Name | Kind | Required for | Effect |
| --- | --- | --- | --- |
| `AI_CREDENTIAL_ENCRYPTION_KEY` | **secret** (32+ random chars) | dashboard key storage | AES-256-GCM encryption of stored API keys; without it the key manager **fails closed** (legacy `GROQ_API_KEY` keeps working) |
| `AI_OPERATOR_USER_IDS` | var | multi-user bots | comma list `"<platform>:<id>"` allowed to manage keys / run `/ai_test`, `/backup`, change routing; unset = any dashboard session (single-user default) |
| `TAVILY_API_KEY` | secret | research provider | optional |
| `GROQ_STT_MODEL` | var | voice | default `whisper-large-v3-turbo` |
| `GROQ_VISION_MODEL` | var | image analysis | required for vision (refused honestly without) |
| `VOICE_TTS_BASE_URL` / `VOICE_TTS_SHARED_SECRET` | var/secret | spoken replies | your self-hosted Kokoro/Indic-TTS (VOICE.md) |
| `FREE_ONLY_STRICT` | var | gateway | default strict; `false` opts out (not recommended) |
| `PROVIDER_QUOTA_SAFETY_MARGIN` | var | quota stops | default 0.9 (stop at 90% of a provider's daily limit) |
| `AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` | secret | key rotation | previous encryption key during rotation |
| `GROQ_STT_MODEL` / `GROQ_VISION_MODEL` | var | voice/vision | see CONFIGURATION.md |
| `GOOGLE_OAUTH_CLIENT_ID` | var | google oauth | native Google Workspace (INTEGRATIONS.md §1) |
| `GOOGLE_OAUTH_CLIENT_SECRET` | secret | google oauth | completes the OAuth token exchange |

```bash
npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY   # paste 32+ random chars
# optional:
npx wrangler secret put TAVILY_API_KEY
npx wrangler secret put AI_OPERATOR_USER_IDS  # (or set it in [vars] in wrangler.toml)
```

All v4 configuration (queue consumer, `*/5` cron, WhatsApp,
adapter gates) is unchanged.

## D. Deploy

```bash
npx wrangler deploy
curl -s https://personal-automation-hub.rahulraj150820021.workers.dev/health | python3 -m json.tool
```

`/health` now also reports `aiControlCenter`, `credentialEncryption`,
`aiRouting`, `systemMonitoring`, `alerting`, `backups` and
`operatorRestriction`. It must be `ok: true`.

## E. Staged rollout (recommended)

1. Migration (B) → secrets (C) → deploy (D) → `/health` green.
2. Verify the v4 live checks (Telegram chat, memory, an approved plan).
3. In Telegram: `/dashboard` → open the link → the dashboard loads with
   a short-lived cookie session (the link token is only the bootstrap).
4. Dashboard → AI Control Center → add your first API key (it is
   encrypted and masked immediately; test it once — one cheap
   `/models` request per test).
5. Send a chat message: the reply now runs through the managed key
   (check Provider Health → request counts). Disable the key and
   confirm the router falls back to the legacy secret.
6. Only then: set `AI_OPERATOR_USER_IDS`, budgets, notification
   preferences, backups.

## F. Encryption-key rotation (safe procedure)

1. Dashboard → API Key Manager → note the keys you will re-add (names,
   providers, priorities — the key values themselves are never shown).
2. `wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY` with the new value.
3. Old stored keys can no longer be decrypted (the router logs a
   `router.decrypt` system event and skips them; legacy secret path
   keeps serving). Delete the old entries and re-add the key values.
4. Test each re-added key once.

## G. Rollback

1. `npx wrangler rollback` (or redeploy the v4 worker file).
2. The v5 tables are additive and unused by the v4 worker — no schema
   rollback needed, **no data is lost**.
3. `/health` returns to the v4 shape. If you also want the v5 rows
   gone (not required), see DATABASE.md "Rollback notes".

## H. Live verification checklist (v5)

1. All v4 checks still pass (chat, memory, plan approval, a scheduled
   run, dashboard sections).
2. `/ai` in Telegram shows the routing overview; `/ai_keys` shows only
   masked keys.
3. Dashboard → API Key Manager: add → test (Valid) → the key never
   reappears in plaintext anywhere (Telegram, API, logs).
4. Provider Health shows request counts and latency increasing with use.
5. Break a key (revoke it at the provider): the next chat request
   fails over to the next healthy key or the legacy secret; an alert
   appears (Alerts section + Telegram if operators are configured).
6. Trigger a rate limit: the key gets a cooldown; the request is NOT
   retried on another key of the same provider.
7. Security & Audit: your session is listed; Revoke sessions works;
   failed auth attempts are recorded.
8. Voice: send a voice message → it transcribes and answers; /voice_settings
   shows the honest TTS status (text until you self-host one).
9. Files: send a DOCX/PDF → extraction summary; /files; /file <id> <question>.
10. Images: /image → configuration status; with GROQ_VISION_MODEL set,
    send a photo with a caption.
11. Emergency stop: /emergency_stop (operator) → chat must answer with
    the stop message; scheduled automations must not dispatch; then
    /resume_all restores everything. The dashboard Security Center has
    the same buttons.
12. Quota stops: set a small daily limit on a provider (dashboard AI
    section), exceed it, verify the pause + alert + auto-resume.
13. Web tools: /extract <https url> returns the page text; /monitor a
    page, edit it, verify the change alert.
14. Tools: /tools lists the registry; disable one and verify plans with
    it are refused.
9. `wrangler tail` during the above: watch `router.*`, `ai.*` events.

<!-- v4 deployment guide superseded by the v5 section above; v4 steps still apply to a v4 baseline. -->
