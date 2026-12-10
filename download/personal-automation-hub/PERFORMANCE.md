# Performance

Measured with `npm run benchmark` (real worker code, real SQLite via
the D1 adapter, all network APIs mocked — production adds Telegram /
Groq RTT on top). Results from the v6 run (Node v24):

| Operation | ms/op |
| --- | --- |
| Telegram webhook → chat reply (full pipeline: auth, idempotency, context, model call, reply) | **1.34** |
| Telegram command dispatch (/menu) | 0.26 |
| /health (full subsystem check) | 0.32 |
| Dashboard overview API (all stats) | 0.52 |
| Dashboard files section | 0.09 |
| DOCX extraction, 300 KB incompressible (own DEFLATE decoder) | 16.11 |
| AES-256-GCM credential encrypt+decrypt | 0.07 |

## Where the speed comes from

- One atomic `UPDATE … RETURNING` claim per AI request (no
  read-modify-write), env-scoped 5s config caches with correct
  invalidation, `Promise.all` for independent queries, D1 batches,
  prepared statements, bounded pagination, event delegation and
  lazy-loaded dashboard sections, background queue for long jobs
  (research), bounded loops and timeouts everywhere.

## Limits that keep it fast

Conversation context (recent window + rolling summaries — full history
is never loaded per request), relevant-memory retrieval only, research
sources capped, model output capped, 3 credential attempts per request,
agent model budgets, ≤5 condition-branch steps (no nested conditions).

## Bundle

Single worker.js, zero npm dependencies (ZIP/DEFLATE implemented
in-repo). Run `node --check worker.js` after any edit.
