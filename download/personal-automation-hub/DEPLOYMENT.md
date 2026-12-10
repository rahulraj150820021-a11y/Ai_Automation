# Personal Automation Hub — Deployment Guide (v3)

This revision delivers the audited, repaired worker with the interactive
Telegram dashboard, D1-backed rate limiting, improved Groq reliability, a
defensive queue consumer, and hardened webhook handling — while preserving
every existing feature. Nothing in your architecture, bindings, secrets or
table structure is renamed or removed.

## Package contents

| File | Purpose |
| --- | --- |
| `worker.js` | The complete, drop-in replacement Worker (one file, deployable as-is) |
| `schema-upgrades.sql` | Additive-only D1 migration: lease columns, NULL-id backfills, summary dedupe + unique index, hot-path indexes, `rate_limit_counters`, `queue_dedupe` |
| `local-tests/` | Offline test suite (no network, no Cloudflare account needed) |
| `package.json` | Only exists so Node treats `worker.js` as an ES module for the local tests; deployment does not need it |

---

## E. Change report

### Problems discovered and fixed (verified against the actual source)

1. **Rate limiting existed only in Worker memory** (a per-isolate `Map`).
   Workers run in multiple isolates, so the limit was effectively
   `N per isolate`, trivially bypassed across concurrent requests.
   *Fix:* limits are now backed by the `rate_limit_counters` D1 table
   (single atomic upsert per message, `RETURNING count`), per user and
   global; the in-memory limiter remains only as a fallback while D1
   is unavailable.
2. **Callback queries were silently ignored.** A dashboard button tap
   produced no response and Telegram's loading indicator stayed active.
   *Fix:* full `callback_query` handling with validation, always-answered
   callbacks, and the same lease-based idempotency as messages.
3. **`/menu` did not exist.** *Fix:* implemented with inline keyboards.
4. **Model was hardcoded** (`GROQ_MODEL` constant). *Fix:* optional
   `GROQ_MODEL` environment variable (validated against a strict
   pattern; malformed values fall back to the default and are
   reported by `/health`). Default remains `openai/gpt-oss-120b`.
5. **Groq did not honor `Retry-After` on 429** and treated an invalid
   JSON body as a generic network error. *Fix:* short `Retry-After`
   values are respected (bounded to 3 s so the request cannot stall),
   invalid JSON is retried explicitly and reported cleanly, and a
   missing API key fails fast with a clear error instead of sending
   `Bearer undefined`.
6. **Wrong HTTP method returned 404** instead of 405 (for example
   `POST /health`). *Fix:* known paths answer 405 with an `Allow`
   header.
7. **No content-type or payload-size validation** on the webhook.
   *Fix:* `/telegram` requires `application/json` (415 otherwise) and
   rejects bodies over 256 KB (413) before parsing.
8. **Chat/user identifiers were not type-validated** before being
   written to `processed_updates`. *Fix:* both `chat.id` and `from.id`
   must be safe integers; malformed updates are ignored.
9. **`/health` did not verify indexes or the migration state** of the
   new tables. *Fix:* it now verifies all four hot-path indexes, the
   `rate_limit_counters`/`queue_dedupe` tables, the lease columns and
   the optional model, and reports the resolved model name.
10. **Queue binding was unused** (only checked for presence). *Fix:* an
    idempotent, defensive queue consumer with a documented message
    schema (see section 5) — inert until a consumer is configured in
    wrangler, so nothing changes unless you opt in.

### New functionality

- **Interactive dashboard** (`/menu` + callback buttons): Home, AI Chat,
  Memory, Automations, Schedules, Jobs, History, Settings, Help. Every
  subpage offers a Home button. Menus render by editing the tapped
  message (fresh-message fallback), and every callback is answered so
  no loading indicator is left hanging.
- **Honest dashboard data**: Automations, Schedules and Jobs pages read
  real rows from D1 with schema-agnostic queries (no column is
  assumed); empty/unavailable states are labeled clearly, and the pages
  state explicitly that nothing is executed from the menu.
- **D1-backed rate limiting** (per user 20/min default, global 120/min
  default, window-rolled counters, probabilistic cleanup).
- **Queue consumer** for `JOB_QUEUE` (documented schema below).
- **Configurable model** via optional `GROQ_MODEL`.
- `/start` and `/help` now mention `/menu`.

### Security improvements

- Webhook: secret check (unchanged), JSON-only content type, payload
  size cap, update-shape validation, integer validation for chat/user
  ids.
- Callback data is matched against a constant allowlist
  (`hub:home|chat|memory|auto|sched|jobs|history|settings|help`) — no
  user-controlled string ever reaches SQL or a template.
- Wrong-method responses use 405 with `Allow`; oversized/malformed
  payloads are rejected before parsing.
- All SQL uses prepared statements with bound parameters (audited
  statement by statement; the only string interpolation in SQL is a
  table name from an internal constant list).
- No secrets are logged or returned by `/health` (names only), no
  stack traces reach users, internal errors answer with a generic
  message. The Settings page shows only safe runtime facts.
- Groq model values are pattern-validated before use.

### Database changes (all additive — see `schema-upgrades.sql`)

| Change | Why |
| --- | --- |
| `rate_limit_counters` table (new) | Persistent cross-isolate rate limiting |
| `queue_dedupe` table (new) | Idempotent queue-message processing |
| `processed_updates` lease columns (v2, included) | `state`, `lease_expires_at` |
| NULL-id backfills (v2, included) | Text-PK rows previously inserted without ids |
| Duplicate-summary removal + unique index (v2, included) | Enables the atomic summary upsert |
| Four hot-path indexes (v2, included) | Verified by `/health` |

No existing table, trigger, view or row (beyond documented backfills
and duplicate-summary cleanup) is touched.

### Known limitations / under development

- **Automation execution** remains with your Apps Script flows; the
  dashboard only displays data. The in-chat execution engine is still
  under development, and the worker never claims an execution happened.
- **WhatsApp is planned, not connected.** Platform-specific handling is
  isolated (identity carries a `platform` field; all memory/history/
  AI logic is platform-agnostic), but there are no WhatsApp API calls
  and no new credentials are required.
- **Drive adapter:** this worker makes no HTTP calls to the Drive
  adapter — the integration lives in your Apps Script, which is
  untouched. `DRIVE_ADAPTER_URL` / `DRIVE_SHARED_SECRET` remain required
  and verified by `/health`, ready for future worker-side use.
- Queue notifications are at-least-once if D1 is unavailable when a
  message is redelivered (documented trade-off in the code).
- Rate limiting during a D1 outage degrades to per-isolate (weaker but
  still present).

---

## D. Environment configuration

### Bindings (unchanged)

| Binding | Type | Required |
| --- | --- | --- |
| `DB` | D1 database | yes |
| `JOB_QUEUE` | Cloudflare Queue | yes (producer health check; consumer optional, see section 5) |

### Secrets (unchanged names, never printed by this guide or the worker)

| Secret | Required |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | yes |
| `TELEGRAM_WEBHOOK_SECRET` | yes |
| `GROQ_API_KEY` | yes |
| `DRIVE_ADAPTER_URL` | yes |
| `DRIVE_SHARED_SECRET` | yes |

### Optional variables (new, all safe defaults)

| Variable | Default | Effect |
| --- | --- | --- |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Model id override; validated, malformed values fall back to the default and are reported by `/health` |

No other variables, bindings, or dependencies are required. Nothing was
renamed. Verify secrets exist without revealing values:

```bash
npx wrangler secret list
```

---

## C. Deployment instructions

1. **Open the Worker**: in the Cloudflare dashboard → Workers & Pages →
   your "Personal Automation Hub" worker (or `cd` into your local
   project that deploys it).
2. **Replace the JavaScript**: paste the full contents of `worker.js`
   from this package into your worker entry file (dashboard → Quick
   edit, or replace `src/index.js`/`worker.js` in your project). It is
   one complete file — nothing needs to be merged or patched in.
3. **Apply the SQL migration first** (required before deploying):

   ```bash
   npx wrangler d1 execute <YOUR_D1_NAME> --local --file=./schema-upgrades.sql   # dev, optional
   npx wrangler d1 execute <YOUR_D1_NAME> --remote --file=./schema-upgrades.sql  # production
   ```

   The two `ALTER TABLE` statements fail with "duplicate column name" if
   already applied — on a re-run remove those two lines; everything
   else is idempotent.
4. **Verify bindings**: dashboard → your worker → Settings → Bindings
   shows `DB` (D1) and `JOB_QUEUE` (Queue); or check `wrangler.toml`.
5. **Verify secrets**: `npx wrangler secret list` must show the five
   names above (values are never displayed).
6. **Deploy**: `npx wrangler deploy` (or dashboard → Deploy).
7. **Test /health**:

   ```bash
   curl -s https://<your-worker>.<your-subdomain>.workers.dev/health | jq
   ```

   Expect `ok: true` with all checks `"verified"` and
   `"model": "openai/gpt-oss-120b"` (or your override).
8. **Test Telegram**: in your bot chat send `/start`, then `/menu`
   (dashboard with buttons appears), tap "Memory", "Automations",
   "Settings", then send "Hello" for a normal AI reply.
9. **Verify/set the webhook** (unchanged if it already works — nothing
   needs re-registering). To confirm or re-set it:

   ```bash
   curl -s "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo" | jq
   # If you ever need to re-set it:
   curl -s "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -d "url=https://<your-worker>.<your-subdomain>.workers.dev/telegram" \
     -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>" | jq
   ```

---

## How the system works (tuning reference)

All tunable values live in the exported `LIMITS` object at the top of
`worker.js`:

| Concern | Default | Meaning |
| --- | --- | --- |
| `RECENT_HISTORY_MESSAGES` | 16 | Recent messages sent to Groq (within the required 12–20) |
| `SUMMARY_TRIGGER_UNSUMMARIZED` | 40 | Summarize only when this many messages are unsummarized |
| `SUMMARY_KEEP_RECENT` | 16 | Newest raw messages never summarized |
| `MEMORY_MAX_PER_USER` | 200 | Active memories per user |
| `MEMORY_CONTEXT_LIMIT` | 8 | Memories injected into one Groq call |
| `RATE_LIMIT_MAX_MESSAGES` | 20 / 60s | Per-user limit (D1-backed) |
| `RATE_LIMIT_GLOBAL_MAX` | 120 / 60s | Global cost protection |
| `UPDATE_LEASE_MS` | 180s | Webhook processing lease |
| `GROQ_TIMEOUT_MS` / `GROQ_RETRY_ATTEMPTS` | 30s / 2 | Bounded retries, exponential backoff + jitter, short Retry-After honored |
| `MAX_WEBHOOK_BODY_BYTES` | 256 KB | Webhook payload cap |
| `DASHBOARD_LIST_LIMIT` | 8 | Rows shown on dashboard pages |

Behavioral rules (preserved and enforced):

- Memory only on explicit `/remember`; secrets/passwords/keys/tokens
  and high-entropy strings are refused.
- History isolated by platform + user + chat; memory per user;
  nothing from one user is ever sent to Groq for another.
- Webhook idempotency lease: completed updates answer
  `{"ok":true,"duplicate":true}`; in-flight ones answer 503 (Telegram
  retries later); expired-lease redeliveries reclaim the update so
  failed deliveries are never silently lost.
- Callback queries use the same lease, are always answered, and
  malformed/unknown callbacks degrade to a safe "unknown action"
  answer.
- Summaries are upserted atomically (unique index), run after the
  reply is delivered, and are skipped below the threshold.
- D1 failures never break chat: context degrades, commands answer a
  clear error, `/health` reports 503 with exact missing pieces.

---

## F. Test report

### Actually executed in this environment (real runs, repeated)

```
node local-tests/worker-tests.mjs   → RESULT: 141 passed, 0 failed / ALL TESTS PASSED
node local-tests/migration-tests.mjs → RESULT: 21 passed, 0 failed / ALL MIGRATION TESTS PASSED
node --check worker.js              → syntax OK
```

Both suites were run 3+ consecutive times with identical results. The
worker suite runs the real `worker.js` against a real SQLite database
(production shape: TEXT primary keys) through a D1-compatible adapter,
with mocked Groq/Telegram APIs and mocked Cloudflare Queue batches:

1. New user conversation; 2. consecutive messages + id format/order;
3. history after a Worker restart (fresh process, persisted DB);
4. memory creation; 5. retrieval in context; 6. update; 7. deactivation;
8. clear-memory confirmation; 9. user/chat/group isolation; 10. rolling
summaries (upsert, exact boundary id); 11. Groq 500/429/timeout/empty;
12. webhook duplicates + lease (busy 503, expired reclaim, failed
delivery redelivered, Telegram 200+`ok:false`); 13. missing optional
data; 14. D1 errors (chat survives, health 503); 15. `/health`
(checks, missing tables/columns/indexes/queue/secret, 401/400/404/405/
413/415 routing); 16. legacy NULL-id rows; **17. dashboard**: `/menu`
keyboard, all pages, real D1 rows on the automations page, settings
without secrets, unknown/malformed callbacks, callback without message,
duplicate callback absorbed, callback rate limit; **18. queue + model**:
notify send + ack, duplicate skip, invalid/unknown bodies acked, failed
delivery retried, `GROQ_MODEL` override/fallback/health reporting,
Groq invalid-JSON retry, missing addon tables degraded. Extras: secret
refusal, memory limits, over-long input, unknown commands, chunking,
rate limiting, history window cap.

The migration suite runs the real `schema-upgrades.sql` against a
simulated legacy database (NULL ids, duplicate summaries, old
`processed_updates`) and verifies every outcome, including the
rate-limit and queue-dedupe upserts.

### Reviewed but not executed here

- Real Cloudflare deployment, live D1 (remote), live Groq and Telegram
  APIs, actual Cloudflare Queues delivery/retry/dead-letter behavior.
  These require your account and credentials, which this environment
  does not have.

### Manual deployment tests still required (section C order matters)

1. Run the migration, then deploy, then hit `/health` (expect all
   `"verified"`, model reported, no secret values).
2. In the bot chat: `/start`, `/help`, `/menu`, tap every dashboard
   button, send a normal message, exercise `/remember` → `/memory` →
   `/forget` → `/history`.
3. Duplicate-webhook check with `wrangler dev` (send the same update
   twice — second answers `{"ok":true,"duplicate":true}`).
4. If you enable the queue consumer (below), send a test message and
   confirm exactly one notification.

---

## Optional: enabling the queue consumer

The `queue()` handler is deployed but **inactive until a consumer is
configured** — your current setup keeps working exactly as before.
Documented message schema (JSON objects):

```json
{ "type": "notify", "chatId": 123456, "text": "Automation report ready" }
```

To activate, add to `wrangler.toml` and redeploy:

```toml
[[queues.consumers]]
queue = "<YOUR_QUEUE_NAME>"
max_retries = 3
# Optional dead-letter queue (create it first if you want one):
# dead_letter_queue = "<YOUR_DLQ_NAME>"
```

Behavior: notify messages are delivered once (dedupe by message id),
invalid/unknown bodies are acknowledged and logged (never crash, never
retry-loop), transient failures retry after 30 s, and after
`max_retries` Cloudflare drops the message or routes it to the DLQ.

---

## Post-deploy D1 inspection

```bash
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT role, COUNT(*) FROM conversation_messages GROUP BY role"
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT state, COUNT(*) FROM processed_updates GROUP BY state"
npx wrangler d1 execute <YOUR_D1_NAME> --remote \
  --command "SELECT COUNT(*) FROM rate_limit_counters"
```

Expected: no NULL `id` values anywhere, one summary row per
conversation, `processed_updates` rows almost always `done` (a
long-lived `processing` row self-heals on the next retry after the
lease expires).
