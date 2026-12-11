# Cloudflare Setup Guide — Personal Automation Hub v9.2

Step-by-step deployment of v9.2 (`main` @ `1ac0ee2`) to Cloudflare Workers.
Everything below runs from the repository root (`download/personal-automation-hub/`)
on your own machine with the repo checked out at `main`.

---

## 0. Prerequisites

- A Cloudflare account (Free plan is enough for Workers + D1 + Queues).
- Node.js 18+ (20+ recommended).
- The repo cloned and on `main` (`git log --oneline -1` should show `1ac0ee2`).

```bash
git clone https://github.com/rahulraj150820021-a11y/Ai_Automation.git
cd Ai_Automation/download/personal-automation-hub
git checkout main && git log --oneline -1   # expect 1ac0ee2
npm install                                 # if the project has dependencies
npx wrangler login                          # opens browser, authorizes your account
```

`wrangler.toml` is already committed with the real D1 binding
(`personal-automation-db`, id `814428cd-28e5-47e4-9b99-e1b351fa2d71`).
If that database is **yours and already exists**, skip §1 and go to §2.

---

## 1. One-time resources (only for a brand-new account)

The committed `wrangler.toml` already references:

| Resource | Name | Binding |
| --- | --- | --- |
| D1 database | `personal-automation-db` | `DB` |
| Queue | `personal-automation-hub-jobs` | `JOB_QUEUE` (producer + consumer) |
| Dead-letter queue | `personal-automation-hub-jobs-dlq` | consumer DLQ |

Create them only if they do not exist yet in your account:

```bash
npx wrangler d1 create personal-automation-db
npx wrangler queues create personal-automation-hub-jobs
npx wrangler queues create personal-automation-hub-jobs-dlq
```

`wrangler d1 create` prints a `database_id` — if it differs from the one in
`wrangler.toml`, replace the `database_id` value there with yours. The cron
trigger (`*/5 * * * *`) is created automatically from `[triggers]` at deploy
time; nothing to configure.

---

## 2. Database schema (migrations)

Run against the **remote** D1. Pick exactly one path.

**A. The database already has the v9 schema** (deployed with v9.1 before) —
apply only what is missing, in this order:

```bash
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v9.2.sql
```

**B. The database exists but is older than v9** — apply the upgrades you are
missing in ascending version order, ending with v9.2:

```bash
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v4.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v5.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v6.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v7.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v8.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v9.sql
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v9.2.sql
```

**C. Brand-new empty database** — the full base schema only:

```bash
npx wrangler d1 execute personal-automation-db --remote --file=schema.sql
```

`schema.sql` already contains the v9.2 objects (`inbound_events` table +
`idx_inbound_events_name`, `prefer_free_models` column), so path C needs no
upgrade files. Notes:

- All v9.2 statements are `IF NOT EXISTS` except one `ALTER TABLE … ADD
  COLUMN prefer_free_models` — re-running v9.2 on an already-migrated
  database fails on that one statement with "duplicate column", which is
  the documented idempotency contract (safe: nothing is duplicated).
- v9.2 adds no destructive statements; rollback is not required.
- Never run these with `--local` by accident — always `--remote` for
  production.

---

## 3. Secrets

Secrets are set per-Worker, never stored in the repo:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN           # required (BotFather token)
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET       # required (random string, e.g. openssl rand -hex 32)
npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY  # required (32+ random chars — AES-256-GCM key for the API Key Manager)
```

Optional v9.2-relevant secrets (all fail closed / honest-off while unset):

```bash
npx wrangler secret put EVENTS_WEBHOOK_TOKEN   # event automations webhook; >= 32 chars. While unset: /events/* answers 401 for everything
npx wrangler secret put SCREENSHOT_SHARED_SECRET  # >= 16 chars — shared with your renderer service (screenshots AND browser actions)
```

Optional legacy/integration secrets (only if you use those features):
`GROQ_API_KEY` (legacy; prefer the dashboard Key Manager), `TAVILY_API_KEY`,
`GOOGLE_OAUTH_CLIENT_SECRET`, `VOICE_TTS_SHARED_SECRET`, WhatsApp set.

Optional plain vars go in `[vars]` of `wrangler.toml` (see the comments there):
`GROQ_MODEL`, `SEARXNG_URL`, `SCREENSHOT_API_URL`, `AI_OPERATOR_USER_IDS`, etc.

Generate random secrets locally:

```bash
openssl rand -hex 32   # EVENTS_WEBHOOK_TOKEN, TELEGRAM_WEBHOOK_SECRET
openssl rand -base64 32 # AI_CREDENTIAL_ENCRYPTION_KEY
```

---

## 4. Deploy

```bash
npx wrangler deploy
```

Note the printed URL, e.g. `https://personal-automation-hub.<your-subdomain>.workers.dev`.

Smoke test:

```bash
curl -s https://<your-worker>.workers.dev/health
```

`/events/anything` must answer **401** while `EVENTS_WEBHOOK_TOKEN` is unset
(fail-closed by design):

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://<your-worker>.workers.dev/events/test?event=ping"   # expect 401
```

---

## 5. Wire the Telegram webhook (required once)

```bash
curl -s "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -d "url=https://<your-worker>.workers.dev/telegram" \
  -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
```

The worker checks the `X-Telegram-Bot-Api-Secret-Token` header on every
update and rejects anything that does not match.

---

## 6. v9.2 feature setup

### 6.1 Event-triggered automations

Set `EVENTS_WEBHOOK_TOKEN` (§3), then create a plan from chat, e.g.:

> /plan When the deploy event fires: email me a summary

approve it (`/approve`), and fire it from any machine:

```bash
curl -s -X POST "https://<your-worker>.workers.dev/events/<EVENTS_WEBHOOK_TOKEN>?event=deploy" \
  -H "Content-Type: application/json" \
  -d '{"eventId":"deploy-001","user":"rahul","status":"ok"}'
```

- URL: `POST /events/<token>?event=<name>` — the token travels in the path,
  compared in constant time; short/missing token → 401.
- Body: JSON object, ≤ 16 KB, ≤ 5 keys, string values ≤ 200 chars.
- Include a unique `eventId` for replay protection — the same
  `eventId` + plan is dispatched only once (safe under concurrent retries).
- Payload matching is exact (`==`) — plan filters match values verbatim.
- List event plans in chat with `/events`.

### 6.2 Prefer-free routing

`preferFree` defaults to **on**. Providers you mark `free_tier = free` (or
models ending in `:free`, e.g. OpenRouter free tiers) rank ahead of paid
candidates at the same priority in the smart router. Toggle and priorities
live in the dashboard → Routing, or via chat routing commands. No prices are
hard-coded anywhere; unknown models are treated as unknown-cost, never
guessed.

### 6.3 Mechanical fact-check

Automatic — every research report ends with a "Source-claim consistency
check" block (SUPPORTED / PARTIAL / UNSUPPORTED / UNVERIFIABLE per claim).
Nothing to configure; the limits (title+snippet matching, consistency not
truth) are documented in `docs/KNOWN_LIMITATIONS.md` §3.

### 6.4 Browser form filling (`/browser` chat command, `browser_action` plan step)

Uses the **same renderer service as screenshots**. In `wrangler.toml` `[vars]`
set `SCREENSHOT_API_URL = "https://<your-renderer>/render"` and set the
`SCREENSHOT_SHARED_SECRET` (§3). The worker calls `POST <renderer>/browser`
with `Authorization: Bearer <secret>` and a validated action list
(`goto/click/type/submit/extract`, ≤ 12 steps). High-risk by design:
`browser_action` never runs from free chat — only inside an approved plan.
The renderer must enforce private-IP/localhost blocking and redirect
re-validation on its side (trust boundary, see `docs/SECURITY_AUDIT.md`).

### 6.5 Provider-native models (Gemini / Cloudflare Workers AI)

Add credentials in the dashboard Key Manager: choose provider kind
`gemini_native` (Google AI Studio key) or `cloudflare_native` (Cloudflare
API token, base URL includes your account id). The gateway then speaks each
provider's native API; existing OpenAI-compatible providers keep working
unchanged.

---

## 7. Post-deploy verification

`scripts/live-verify.mjs` runs an 11-area live check (health, dashboard,
routing, research, events, browser posture, …). From your machine:

```bash
node scripts/live-verify.mjs https://<your-worker>.workers.dev
```

Some areas need your admin dashboard session/credentials — the script tells
you which and reports honestly rather than marking unverified areas green.

Queue/DLQ basics: `npx wrangler queues info personal-automation-hub-jobs`
and check the DLQ depth — messages there exceeded 8 consumer retries.
Rollback a bad deploy with `npx wrangler rollback` (D1 schema is
additive-only in v9.2, so a rollback never strands data).

---

## Quick reference — minimum viable deploy

```bash
npx wrangler login
npx wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v9.2.sql
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY
npx wrangler deploy
# then setWebhook (§5) and /health check (§4)
```

Detailed background: `DEPLOYMENT.md`, `CONFIGURATION.md`,
`docs/OPERATIONS_RUNBOOK.md` (deploy order), `docs/SECURITY_AUDIT.md`
(v9.2 sections), `CHANGELOG.md` (v9.2 entry).
