# Testing Report — v9.2

**Stage 18 branch `feature/stage-17-release-readiness` · Date 2026-12-12 · Result: 1,280 passed, 0 failed, 0 skipped (17 suites: +v18 suite 37 checks — serves, EXECUTES and DOM-stub-boots the real dashboard script, proves the defective origin/main fails). Plus the repeatable real-browser E2E suite (`npm run e2e`): 40 passed, 0 failed, 3 honest NOT TESTED across 6 viewports.**

| Suite | Checks | Covers |
|---|---|---|
| `worker-tests.mjs` | 141 | Worker lifecycle, webhook auth, rate limits, health, chunking, secrets validation |
| `platform-tests.mjs` | 150 | Commands, memory, research (compare/consensus), tasks/goals, files, intents |
| `v5-tests.mjs` | 130 | Provider control center, credential CRUD, encryption + masking, failover ("Fail closed"), model catalog, usage |
| `v6-tests.mjs` | 82 | Files engine: PDF/DOCX/XLSX/PPTX/CSV/JSON/TXT/MD extraction, size/type validation |
| `v7-tests.mjs` | 69 | Automation engine: schedules, retries, conditions, approval gates, queue consumer, idempotency |
| `v8-tests.mjs` | 74 | Integrations (6), Google tools, OAuth PKCE + token manager, dashboard API, backups, restart recovery, voice |
| `v9-tests.mjs` | 35 | Smart router, chat windows, memory discipline, SearXNG service, action audit log (incl. "email send audited with recipient, body never logged", "prune removes only rows older than 90 days") |
| `v9.2-tests.mjs` | 84 | Provider-native adapters (gemini_native/cloudflare_native request + response shapes + mocked end-to-end callProviderChat), cost-aware routing (price classes, prefer-free tiebreak, config toggle), fact-check pipeline (claim extraction, SUPPORTED/PARTIAL/UNSUPPORTED/UNVERIFIABLE, report block), event triggers (normalization, plan validation without timezone, endpoint security 401/405/413/400, dispatch, payloadEquals, client-id idempotency, audit rows), browser actions (step validation, SSRF blocks, service client, registry tool, honest-off) |
| `v9.3-tests.mjs` | 25 | Encryption-key rotation: previous-key fallback (the fixed v9.2 defect regression), re-encryption migration (counts, plaintext preservation, audit row), idempotency, corrupt-envelope failure isolation (reported, never deleted), dashboard endpoint auth (operator 403, CSRF, confirm), `/rotate_keys` command (operator gate, usage vs confirm, honest failure listing, corrupt row untouched) |
| `migration-tests.mjs` | 93 | v1→v9.2 upgrade sequencing, idempotency, the one-time ALTER contract (v9 + v9.2 sections added this session) |
| `benchmark.mjs` (optional) | — | latency profile (dashboard path ~0.54 ms/op at last run) |

**Command:** `npm test` (battery) · `npm run check` (syntax) · `npm run benchmark`.
**Post-deploy (NOT a test):** `node scripts/live-verify.mjs` — 11 live areas, exit 0 pass /
1 fail / 2 skip; meaningful only with deployment credentials.

## Test categories (master-prompt §29 mapping)

- Unit, integration-with-mocks, API-contract (dashboard routes), database, queue,
  scheduler, security, and regression categories are all covered across the 16 suites.
- v9.2 additions: every new feature (native adapters, cost routing, fact-check, event
  triggers, browser actions) has its own regression section in `v9.2-tests.mjs`, and the
  full battery re-run proves zero regressions in the eight existing suites.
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
