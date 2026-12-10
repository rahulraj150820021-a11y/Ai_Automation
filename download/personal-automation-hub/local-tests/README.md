# Local tests

Offline test suite for the upgraded worker. Runs the real `worker.js`
against a real SQLite database (via a D1-compatible adapter) with mocked
Groq and Telegram APIs. No network access and no Cloudflare account
required. Requires Node.js 22.5+ (built-in `node:sqlite`).

```bash
# from the personal-automation-hub directory
npm test
# or:
node local-tests/worker-tests.mjs
```

Expected result: `RESULT: 95 passed, 0 failed` / `ALL TESTS PASSED`.

Files:

- `worker-tests.mjs` — the suite: all 15 required scenarios plus regression extras (privacy refusal, chunking, rate limiting, history window cap, preserved routing).
- `run-restart-check.mjs` — scenario 3 helper; launched as a fresh Node process by the suite to prove history survives a Worker restart.
- `d1-adapter.mjs` — minimal D1-compatible adapter over `node:sqlite`.
- `fetch-mock.mjs` — Groq/Telegram API mock with failure injection.
- `schema.sql` — local fixture schema only. Do NOT run it against production D1; production schema changes are in `../schema-upgrades.sql`.
- `artifacts/` — runtime output of the restart test; recreated on each run, safe to delete.
