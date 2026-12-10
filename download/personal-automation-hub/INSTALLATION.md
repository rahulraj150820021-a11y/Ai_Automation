# Installation (from scratch)

Two paths: cloud (recommended, free) or local development. Windows
PowerShell commands included — macOS/Linux users: the same commands work
without `--%` and with forward slashes.

## Prerequisites

- Node.js 20+ (only for the local test suite; the Worker itself needs no
  build step)
- A Cloudflare account (free Workers plan)
- A Telegram bot token (talk to @BotFather, /newbot)

## 1. Cloud deployment (production)

```powershell
# install Wrangler once
npm install -g wrangler
wrangler login

# clone/copy the project
cd personal-automation-hub

# create the D1 database (names: personal-automation-db / personal-automation-db)
wrangler d1 create personal-automation-db
```

Put the returned `database_id` into `wrangler.toml` (the `database_name`
too if you chose a different name), then:

```powershell
# create the queue and its dead-letter queue
wrangler queues create personal-automation-hub-jobs
wrangler queues create personal-automation-hub-jobs-dlq

# apply the schema + all migrations IN ORDER (fresh database:
# schema.sql creates everything; migrations are for existing installs)
wrangler d1 execute personal-automation-db --remote --file=local-tests/schema.sql

# configure secrets (NEVER paste real values in chat; Wrangler prompts)
wrangler secret put TELEGRAM_BOT_TOKEN
wrangler secret put TELEGRAM_WEBHOOK_SECRET
wrangler secret put GROQ_API_KEY
wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY   # 32+ random chars

# deploy
npm run check
wrangler deploy
```

Then register the Telegram webhook (see DEPLOYMENT.md §C — including the
PowerShell one-liner), and run the live checklist in DEPLOYMENT.md §H.

## 2. Local development

```powershell
npm install          # dev-only: nothing to build
npm test             # 652 offline checks
npm run benchmark    # local performance numbers
npm run check        # syntax check of all sources
```

The tests run the real worker code against a real SQLite database with
mocked Telegram/Groq/adapter APIs — no network, no Cloudflare account,
no API quotas consumed.

## Upgrading an existing deployment

Apply migrations in order (v2→v7), see DATABASE.md. Every migration is
additive; nothing is dropped. Post-deploy, open `/health` and compare
against the checklist in DEPLOYMENT.md §H.
