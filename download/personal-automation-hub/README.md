# Personal Automation Hub

A personal AI operating system running on Cloudflare Workers with D1,
Queues and Cron Triggers. You talk to it in natural language on
Telegram (WhatsApp optional); it remembers, plans, asks for approval,
executes on schedule and reports honestly. Since v5 it manages its own
AI providers (dashboard-managed, AES-256-GCM-encrypted API keys with
health-aware rotation); since v6 a free-only personal AI OS (voice, file and image intelligence,
knowledge graph, skills, agents, analytics, restore-capable backups),
and since v7 production-hardened: provider **quota hard stops** before
any free allowance is exceeded, a global **emergency stop**, SSRF-guarded
**web tools** with **website change monitoring**, **multi-model
consensus research**, a **tool registry**, and **approval invalidation**
on plan edits — a 31-section dashboard, still ₹0. v8 adds **native Google Workspace
OAuth 2.0** (31 Gmail/Drive/Sheets/Docs/Calendar tools), the
**integrations platform** (GitHub, Notion, Todoist, Slack, Discord,
webhooks + keyless weather), and a **fully modular architecture** —
a 514-line entry point over 14 src/ modules.

## What it does

- **Conversational AI** (Groq, `openai/gpt-oss-120b` by default) with
  persistent history, rolling summaries and explicit long-term memory.
- **Natural-language automations**: "Send me a daily briefing every
  morning at 8" becomes a structured plan with an Approve/Reject
  keyboard. Nothing runs until you approve.
- **Timezone-aware scheduler** (IANA names, DST-safe) driving an
  idempotent execution engine on Cloudflare Queues — with retries,
  leases, recovery and full audit history.
- **Conversational management**: `/plans`, `/runs`, `/pause`,
  `/resume`, `/cancel`, `/status`, plus natural language
  ("pause my daily briefing").
- **Goals, tasks, knowledge base** with a personal profile.
- **Research engine**: real, cited sources only (Tavily and/or
  configured RSS feeds); it refuses to fabricate when no provider is
  configured.
- **Proactive agent**: observes failing automations and approaching
  deadlines and suggests actions — never acts on its own.
- **Web dashboard** (20 sections) at `/dashboard`: session-cookie
  login via a private link you generate from chat.
- **AI provider control center**: add/test/enable/disable/quarantine/
  delete API keys from the dashboard (encrypted at rest, never shown
  again), automatic priority + round-robin rotation, quota-respecting
  failover, provider health, model catalog, token budgets.
- **Monitoring, alerts, backups**: system events, deduplicated alerts
  with per-category preferences + quiet hours, verified data exports
  **with preview + confirmed restore**, security center with session
  revocation.
- **Free-only AI gateway** (Rule 1): provider free-tier labels,
  strict mode, 402 auto-disable, circuit breakers, per-key daily limits,
  task-aware model routing with a capability registry.
- **Voice assistant**: Whisper transcription of voice messages;
  spoken replies via a self-hosted open-source TTS (text always kept).
- **File intelligence**: PDF/DOCX/XLSX/TXT/CSV/JSON/MD extracted
  locally in the Worker (own DEFLATE engine, no dependencies) with
  grounded Q&A.
- **Image intelligence**: photos answered only by a vision-capable
  model (honest refusal otherwise).
- **Knowledge graph, skills, agents, analytics** and email/calendar
  through your own Google adapter.
- **WhatsApp channel** (official WhatsApp Business Cloud API,
  config-gated) sharing the same engine and per-platform memory.

## Documentation

| Document | Contents |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Modules, data flow, safety sequence |
| [DATABASE.md](DATABASE.md) | Tables, migrations, verification SQL, backups |
| [API.md](API.md) | HTTP endpoints, webhook and queue schemas |
| [AUTOMATIONS.md](AUTOMATIONS.md) | Plan lifecycle, action registry, scheduling semantics, Apps Script adapter contract |
| [MEMORY.md](MEMORY.md) | Memory architecture, retrieval, privacy |
| [SECURITY.md](SECURITY.md) | Threat model, controls, known limitations |
| [OPERATIONS.md](OPERATIONS.md) | Monitoring, recovery, troubleshooting |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Deployment, staged rollout, rollback |
| [CHANGELOG.md](CHANGELOG.md) | Phase-by-phase history |

## Commands

Memory: `/remember`, `/memory`, `/forget`, `/clear_memory`,
`/history`, `/profile`
Automation: `/plans`, `/approve <id>`, `/reject <id>`, `/pause <id>`,
`/resume <id>`, `/cancel <id> confirm`, `/runs [failed|succeeded]`,
`/retry <run id>`, `/schedules`, `/status`
Productivity: `/goal add|done|drop|list`, `/task add|done|drop|prio|list`
Knowledge and research: `/kb save|search|list|del`, `/research <topic>`
AI control: `/ai`, `/ai_keys`, `/ai_health`, `/ai_usage`,
`/ai_models`, `/ai_route`, `/ai_test confirm` (operators)
System: `/menu`, `/system`, `/alerts`, `/logs`, `/settings`,
`/backup confirm` (operators), `/backup_status`, `/dashboard`,
`/start`, `/help`

Everything also works conversationally: "remind me every evening at 6
to review my tasks", "research the latest on fusion energy", "add task
finish the deck --due 2026-12-20 18:00".

## Local tests

```bash
npm test          # 141 + 150 + 130 + 82 + 69 + 80 = 652 checks
npm run check
npm run benchmark  # local performance numbers
```

No network access, Cloudflare account or real secrets are required —
external APIs are mocked and the database is a real SQLite instance
exposed through a D1-compatible adapter.

## Status labels used everywhere

`implemented` → code exists · `tested` → covered by the local suite ·
`configured` → secrets/bindings set, service not yet verified live ·
`deployed` → on Cloudflare · `verified in production` → confirmed with
real traffic. Nothing is ever marked done ahead of its actual state.
