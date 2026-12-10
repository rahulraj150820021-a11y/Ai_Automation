# Local tests

Offline test suites for the Personal Automation Hub worker (v4). Runs
the real `worker.js` against a real SQLite database (via a
D1-compatible adapter) with mocked Groq, Telegram, Tavily, WhatsApp
Graph and Drive-adapter APIs and mocked Cloudflare Queue batches. No
network access and no Cloudflare account required. Requires Node.js
22.5+ (built-in `node:sqlite`).

```bash
# from the personal-automation-hub directory
npm test
# or individually:
node local-tests/worker-tests.mjs
node local-tests/platform-tests.mjs
node local-tests/migration-tests.mjs
```

Expected results:

| Suite | Result |
| --- | --- |
| `worker-tests.mjs` (v3 regression) | `RESULT: 141 passed, 0 failed` |
| `platform-tests.mjs` (v4 platform) | `RESULT: 150 passed, 0 failed` |
| `migration-tests.mjs` (v2-v4 migrations) | `RESULT: 38 passed, 0 failed` |

Files:

- `worker-tests.mjs` — the v3 regression suite: the original 15
  scenarios plus legacy-row, dashboard-menu, queue-consumer and
  safety extras. Every feature that existed before v4 must keep
  working exactly as before; this suite is the proof.
- `platform-tests.mjs` — the v4 platform suite: intent routing,
  timezone/DST schedule math, planning flow (creation, clarification,
  validation, unsafe-plan rejection, timezone fallback), approval flow
  (ownership, token forgery, expiry, idempotency, rejection),
  cron dispatcher (idempotent execution creation, schedule
  advancement, catch-up, lease recovery, one-time completion),
  execution engine (atomic claims, multi-step chains, retries with
  preserved steps, terminal failures, owner notifications),
  management commands with ownership isolation, goals/tasks/knowledge
  base, research engine (no-provider honesty, cited reports,
  prompt-injection containment, empty-source honesty), dashboard
  (sessions, API, cross-user isolation, actions, link regeneration),
  WhatsApp (handshake, message flow, dedupe, 404 when unconfigured),
  proactive agent (evidence, once-per-day, opt-out), usage metrics and
  extended `/health`, and the gated Drive adapter including the
  Apps-Script function allowlist.
- `migration-tests.mjs` — verifies `schema-upgrades.sql` and
  `schema-upgrades-v4.sql` against a simulated legacy database
  (NULL-id rows, duplicate summaries, missing lease columns), plus the
  v4 tables, version tracking, idempotency-key and suggestion-dedupe
  constraints, and full v4 re-run idempotency.
- `run-restart-check.mjs` — fresh-process restart proof used by
  scenario 3.
- `d1-adapter.mjs` — minimal D1-compatible adapter over `node:sqlite`.
- `fetch-mock.mjs` — Groq/Telegram/Tavily/WhatsApp/adapter mocks with
  failure injection.
- `schema.sql` — local fixture schema only (mirrors production shape
  including the v4 tables). Do NOT run against production D1;
  production migrations are `../schema-upgrades.sql` and
  `../schema-upgrades-v4.sql`.
- `artifacts/` — restart-test output; recreated on each run.
