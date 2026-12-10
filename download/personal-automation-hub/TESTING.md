# Testing

`npm test` runs seven suites (733 checks at v8.0.0), all offline — no
network, no Cloudflare account:

| Suite | Covers | Result |
| --- | --- | --- |
| `worker-tests.mjs` | v3 regression: webhook, auth, memory, research, adapter, queue, model config | 141 |
| `platform-tests.mjs` | v4 platform: planning, approval, execution, scheduling, goals/tasks/KB, dashboards, cross-user | 150 |
| `v5-tests.mjs` | AI control center: encryption, key CRUD/testing, routing/failover/rate-limits, sessions/CSRF, commands, alerts, budgets, backups, async research | 127 |
| `v6-tests.mjs` | Free-only + circuits + key limits, voice (STT/TTS/settings), files (real DOCX/XLSX/PDF fixtures), vision, conditions, versioning, skills, restore, quiet hours, graph, email/calendar, analytics, envelope, health | 82 |
| `v8-tests.mjs` | Google OAuth flow (state/PKCE/replay/expiry/encryption), token lifecycle (refresh, invalid_grant, health, revoke), 31 native Google tools (mocked REST), scope gating, sheets bulk guards, integrations CRUD + health + tools, weather, the 12-step §19 end-to-end workflow (all mocked, labeled) | 74 |
| `v7-tests.mjs` | Emergency stop (AI/schedule/queue gates + resume), quota hard stops + auto-resume + dashboard quota API, SSRF guard (16 attack URLs), page extraction + redirects, website monitors, multi-model compare/consensus, tool registry enforcement, PPTX + duplicate detection + delete, Gmail drafts + adapter actions, setMyCommands registration | 69 |
| `migration-tests.mjs` | All migrations v2→v7 against a simulated legacy DB, idempotency, constraints | 87 |

The voice tests mock multipart FormData (Groq audio, Telegram
sendVoice), Telegram file downloads and the self-hosted TTS endpoint.
The file tests use **real** DOCX/XLSX archives (Python `zipfile`) and a
real hand-built PDF, pushed through the in-Worker DEFLATE decoder.

Failure classification is tested for: invalid key, disabled key,
expired credential (cooldown), 402 payment (provider auto-disabled),
429 rate limit, provider outage (circuit breaker), transcription
failure, TTS failure, oversized/invalid files, scanned PDFs, DB
failure, duplicate webhook, unauthorized user, expired dashboard
session, cross-user access.

Run after every change; never claim an untested feature works.
