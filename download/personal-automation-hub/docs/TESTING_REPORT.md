# Testing Report — v9.1

**Commit `0844ae5` · Date 2026-12-11 · Result: 768 passed, 0 failed, 0 skipped.**

| Suite | Checks | Covers |
|---|---|---|
| `worker-tests.mjs` | 141 | Worker lifecycle, webhook auth, rate limits, health, chunking, secrets validation |
| `platform-tests.mjs` | 150 | Commands, memory, research (compare/consensus), tasks/goals, files, intents |
| `v5-tests.mjs` | 130 | Provider control center, credential CRUD, encryption + masking, failover ("Fail closed"), model catalog, usage |
| `v6-tests.mjs` | 82 | Files engine: PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD extraction, size/type validation |
| `v7-tests.mjs` | 69 | Automation engine: schedules, retries, conditions, approval gates, queue consumer, idempotency |
| `v8-tests.mjs` | 74 | Integrations (6), Google tools, OAuth PKCE + token manager, dashboard API, backups, restart recovery, voice |
| `v9-tests.mjs` | 35 | Smart router, chat windows, memory discipline, SearXNG service, action audit log (incl. "email send audited with recipient, body never logged", "prune removes only rows older than 90 days") |
| `migration-tests.mjs` | 87 | v1→v9 schema upgrade sequencing and idempotency |
| `benchmark.mjs` (optional) | — | latency profile (dashboard path ~0.54 ms/op at last run) |

**Command:** `npm test` (battery) · `npm run check` (syntax) · `npm run benchmark`.

## Test categories (master-prompt §29 mapping)

- Unit, integration-with-mocks, API-contract (dashboard routes), database, queue,
  scheduler, security, and regression categories are all covered across the 8 suites.
- Frontend rendering: dashboard HTML/JS is a single inline script asserted by v8-tests
  (sections, session flow, esc() escaping).
- Responsive UI: asserted at source level (viewport meta, `@media` rules); pixel testing
  requires the deployed dashboard.
- Live integration: **not yet run** — requires deployment credentials. Nothing local is
  counted as a live test; live checks are listed in `docs/OPERATIONS_RUNBOOK.md`.

## Scenario coverage highlights

Invalid credentials (v5 "Fail closed"), expired OAuth state (v8), provider failure
isolation (v5), queue retries + duplicate delivery (v7 lease/idempotency), invalid tool
inputs (v7 validators), permission denial (worker-tests operator gate), long tasks
(queue offload, v7), network timeouts (`withTimeout`/`fetchWithTimeout`, v7), dashboard
API errors + empty datasets (v8), unauthorized requests (worker/v8 tests), concurrent
requests (rate limit + lease races, worker/v7).

## Known test limitations

- Live third-party behaviour (Google, Telegram, Slack/Discord/Notion/Todoist/GitHub,
  SearXNG) is exercised through recorded-style mocks, not real accounts.
- Voice TTS is an optional self-hosted endpoint; only its absence path is tested.
