# Local tests

Offline test suite for the audited and upgraded worker. Runs the real
`worker.js` against a real SQLite database (via a D1-compatible adapter)
with mocked Groq/Telegram APIs and mocked Cloudflare Queue batches. No
network access and no Cloudflare account required. Requires Node.js
22.5+ (built-in `node:sqlite`).

```bash
# from the personal-automation-hub directory
npm test
# or:
node local-tests/worker-tests.mjs
node local-tests/migration-tests.mjs
```

Expected results: `RESULT: 141 passed, 0 failed` for the worker suite
and `RESULT: 21 passed, 0 failed` for the migration suite, each
followed by `ALL TESTS PASSED`.

Files:

- `worker-tests.mjs` — the suite: the original 15 required scenarios
  plus scenario 16 (legacy rows with NULL ids), scenario 17 (dashboard,
  `/menu`, callback queries: unknown/malformed callbacks, callbacks
  without a message, duplicates, rate limiting), scenario 18 (queue
  consumer: notify/duplicate/invalid messages, retry on failure,
  `GROQ_MODEL` override and fallback, Groq invalid-JSON handling) and
  regression extras (privacy refusal, chunking, rate limiting, history
  window cap, HTTP 405/413/415 routing, preserved behavior).
- `migration-tests.mjs` — verifies `schema-upgrades.sql` against a
  simulated legacy database: TEXT primary keys with NULL-id rows,
  duplicate summaries, a `processed_updates` table without the lease
  columns; also verifies the rate-limit and queue-dedupe upserts and
  the documented re-run behavior.
- `run-restart-check.mjs` — scenario 3 helper; launched as a fresh Node
  process by the suite to prove history survives a Worker restart.
- `d1-adapter.mjs` — minimal D1-compatible adapter over `node:sqlite`.
- `fetch-mock.mjs` — Groq/Telegram API mock with failure injection
  (including HTTP 200 with `ok:false` Telegram bodies and invalid-JSON
  Groq responses).
- `schema.sql` — local fixture schema only; mirrors the production
  shape (TEXT primary keys, lease columns, unique summary index,
  `rate_limit_counters`, `queue_dedupe`). Do NOT run it against
  production D1; production schema changes are in
  `../schema-upgrades.sql`.
- `artifacts/` — runtime output of the restart test; recreated on each
  run, safe to delete.
