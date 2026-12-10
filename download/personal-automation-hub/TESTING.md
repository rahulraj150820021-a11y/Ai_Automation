# Testing

`npm test` runs six suites (652 checks at v7.0.0), all offline — no
network, no Cloudflare account:

| Suite | Covers | Result |
| --- | --- | --- |
| `worker-tests.mjs` | v3 regression: webhook, auth, memory, research, adapter, queue, model config | 141 |
| `platform-tests.mjs` | v4 platform: planning, approval, execution, scheduling, goals/tasks/KB, dashboards, cross-user | 150 |
| `v5-tests.mjs` | AI control center: encryption, key CRUD/testing, routing/failover/rate-limits, sessions/CSRF, commands, alerts, budgets, backups, async research | 127 |
| `v6-tests.mjs` | Free-only + circuits + key limits, voice (STT/TTS/settings), files (real DOCX/XLSX/PDF fixtures), vision, conditions, versioning, skills, restore, quiet hours, graph, email/calendar, analytics, envelope, health | 82 |
| `v7-tests.mjs` | Emergency stop (AI/schedule/queue gates + resume), quota hard stops + auto-resume + dashboard quota API, SSRF guard (16 attack URLs), page extraction + redirects, website monitors, multi-model compare/consensus, tool registry enforcement, PPTX + duplicate detection + delete, Gmail drafts + adapter actions, setMyCommands registration | 69 |
| `migration-tests.mjs` | All migrations v2→v7 against a simulated legacy DB, idempotency, constraints | 80 |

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
