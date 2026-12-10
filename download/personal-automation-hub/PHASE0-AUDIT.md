# PHASE 0 — Existing System Audit and Baseline

Audit date: 2026-12-10
Audited source: `worker.js` (2,864 lines) in this workspace — the same file
delivered by the v3 revision and covered by the local test suites
(worker-tests: 141 passed; migration-tests: 21 passed; `node --check` OK).
No code was changed during this audit (per Rule 3 / Section 13).

---

## 1. Critical finding first: automation planning is NOT in this source

The roadmap states that `automation_plans` / `automation_plan_events`
tables exist in production D1, that the automation-planning migration was
already run, and that `/health` previously verified "Automation planning".
None of that is present in this workspace's source:

| Roadmap claim | Actual state in this source |
| --- | --- |
| `automation_plans` / `automation_plan_events` tables | **0 references** in `worker.js` and in `schema-upgrades.sql` (no CREATE, no SELECT, no INSERT) |
| `/plans` command | **Does not exist** — `handleCommand` handles `/start /help /menu /remember /memory /forget /clear_memory /history` only |
| Approval / rejection callbacks | **Do not exist** — the only callback allowlist is `hub:home|chat|memory|auto|sched|jobs|history|settings|help` (dashboard navigation) |
| `/health` verifies "Automation planning" | **Not in this source** — `/health` verifies tables, memory tables, indexes, lease columns, rate limiting, queue consumer, queue binding, secrets, model config |
| Cron Triggers / `scheduled()` handler | **Do not exist** — the worker exports `fetch` and `queue` only |

Conclusion: either (a) the deployed worker is a **different, newer version**
that contains planning code and is not in this workspace, or (b) the
planning phase was proposed/claimed elsewhere but never actually merged
into the deployed worker — exactly the case the roadmap's Rule 1 and
Section 11 warn about ("Never assume an earlier suggested code patch was
successfully applied").

**Required before Phase 2/3 work begins** (choose one):

1. Paste or upload the currently deployed worker source so it can be
   audited against this baseline, **or**
2. Confirm the deployed worker is exactly this workspace's `worker.js`
   (v3, has `/menu` dashboard and D1 rate limiting), in which case
   planning is confirmed missing and will be implemented fresh.

Also verify what actually exists in production D1 (names only, no data):

```bash
npx wrangler d1 execute <YOUR_D1_NAME> --remote --command \
  "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
npx wrangler d1 execute <YOUR_D1_NAME> --remote --command \
  "SELECT COUNT(*) AS plans FROM automation_plans"          -- if it exists
```

If `automation_plans` / `automation_plan_events` exist in D1 but no worker
code uses them, they are dormant tables — harmless, and a Phase 2
implementation would be built around whatever columns they actually have
(inspected first, per Rule 4 — never assume columns).

---

## 2. Architecture map (verified from source)

```
Cloudflare Worker "Personal Automation Hub"  (worker.js, single module)
│
├─ fetch(request, env, ctx)                     [line 294]
│   ├─ GET  /health  → healthCheck()             (405 for non-GET)
│   ├─ POST /telegram → handleTelegram()         (405 non-POST, 415 non-JSON,
│   │                                             413 >256 KB, 401 bad secret)
│   └─ anything else → 404
│
├─ queue(batch, env, ctx)                        [line 329]
│   └─ handleQueueBatch() → processQueueMessage()   (type "notify" only)
│
└─ (no scheduled()/cron handler — Phase 3 gap)

handleTelegram flow:
  secret check → content-type/size checks → JSON parse →
  callback_query? → handleCallbackQueryUpdate()   (dashboard: lease idempotency,
  │                                               always-answered, allowlist data)
  message? → claimUpdate() lease → processUpdate()
                ├─ checkUserAndGlobalRateLimit()  (D1-backed + fallback)
                ├─ parseCommand()/handleCommand() (9 commands)
                └─ handleAiMessage()
                     ├─ length limits
                     ├─ buildConversationContext()  (history + memory + summary)
                     ├─ askGroq()/groqChat()          (model env override, retries)
                     ├─ saveConversationMessage() ×2  (user + assistant)
                     ├─ sendTelegram()/splitMessage() (chunking)
                     └─ ctx.waitUntil(maybeSummarizeConversation())
```

External integrations (verified): Groq chat completions API, Telegram Bot
API (sendMessage / editMessageText / answerCallbackQuery), D1, Queues.
The Drive adapter is **configured (secrets validated by /health) but
never called** by this worker — all Drive logic lives in the Apps Script
side. No research providers are integrated.

## 3. Function inventory (79 functions, all defined — no dangling references)

Grouped by responsibility (line numbers from the current file):

- **Entry/routing**: `fetch` (294), `queue` (329), `healthCheck` (338)
- **Webhook pipeline**: `handleTelegram` (473), `handleCallbackQueryUpdate`
  (613), `processCallbackUpdate` (698), `processUpdate` (713)
- **Commands**: `parseCommand` (745), `handleCommand` (758),
  `withMemoryDbGuard` (793), `handleRemember` (806), `handleMemoryList`
  (892), `handleForget` (935), `handleClearMemory` (983), `handleHistory`
  (1033)
- **Dashboard**: `menuButton` (1086), `menuKeyboard` (1090),
  `renderMenuPage` (1107), page renderers (1153–1368), `sendMenuCommand`
  (1395), `presentMenu` (1406), `sendTelegramWithKeyboard` (1437),
  `answerCallbackQuerySafe` (1480), plus dynamic-row helpers
  (1186–1221)
- **AI pipeline**: `handleAiMessage` (1495), `buildConversationContext`
  (1907), `askGroq` (2130), `resolveGroqModel` (2143), `groqChat` (2159)
- **Persistence/ids**: `nextSortableId` (1573), `generateId` (1589),
  `randomHex` (1593), `saveConversationMessage` (1610),
  `getRecentConversationHistory` (1627)
- **Memory**: lookup/count helpers (1670–1698), `auditStatement` (1698),
  `parseMemoryInput` (1714), `classifyMemory` (1756),
  `containsSensitiveData` (1781), `escapeLikePattern` (1785),
  `describeMemory` (1789), `tokenizeQuery` (1811),
  `selectRelevantMemories` (1822), `buildMemoryContextMessage` (1868)
- **Summaries**: `maybeSummarizeConversation` (1983),
  `summarizeConversation` (1995), `formatTranscript` (2067),
  `generateConversationSummary` (2092)
- **Telegram delivery**: `sendTelegram` (2245), `telegramApi` (2294),
  `cleanTelegramText` (2779), `splitMessage` (2836)
- **Rate limiting**: `checkRateLimit` (2381), `checkUserAndGlobalRateLimit`
  (2406), `checkGlobalRateLimit` (2417), `maybePruneRateLimit` (2436),
  `rateLimitAllow` (2453, in-memory fallback)
- **Queue**: `handleQueueBatch` (2503), `processQueueMessage` (2525),
  `maybePruneQueueDedupe` (2589)
- **Idempotency**: `claimUpdate` (2626), `markUpdateDone` (2684),
  `maybePruneProcessedUpdates` (2700)
- **Infra**: `fetchWithTimeout` (2750), `isRetriableStatus` (2761),
  `retryDelayMs` (2766), `sleep` (2771), `logError` (2725), `logInfo`
  (2737), `nowIso` (2746)

`handleTelegram` and `telegramApi` are distinct functions with distinct
responsibilities (webhook pipeline vs Telegram HTTP wrapper) — both
preserved with their original names.

## 4. Database schema inventory

Tables used by this worker (all parameterized SQL, verified statement by
statement):

| Table | Used for | Operations |
| --- | --- | --- |
| `conversation_messages` | history | INSERT (explicit sortable id), SELECT (context, counts, dashboard) |
| `user_memory` | long-term memory | INSERT/UPDATE/SELECT (active, by key, LIKE search) |
| `conversation_summaries` | rolling summaries | upsert via unique index, SELECT |
| `memory_audit` | memory audit trail | INSERT (explicit id), SELECT |
| `processed_updates` | webhook lease idempotency | INSERT OR IGNORE / UPDATE / DELETE |
| `rate_limit_counters` | D1 rate limiting | upsert RETURNING, DELETE prune |
| `queue_dedupe` | queue idempotency | INSERT OR IGNORE / DELETE |
| `automations`, `automation_schedules`, `jobs`, `execution_logs` | dashboard read-only | `SELECT * ORDER BY rowid DESC LIMIT ?` (schema-agnostic, no columns assumed) |
| `users`, `conversations`, `confirmations` | not queried (existence verified by /health) | — |

Hot-path indexes (created by migration, verified by /health):
`idx_conversation_messages_lookup`, `idx_user_memory_active`,
`idx_conversation_summaries_unique`, `idx_memory_audit_lookup`.

Migration state: `schema-upgrades.sql` (v3) is additive-only; the two
ALTER statements are the only non-idempotent lines (documented). If the
production D1 already contains `automation_plans` tables from another
source, this migration does not touch them.

## 5. Queue message inventory

Exactly one documented message type is consumed: `notify` (chatId, text →
Telegram message, dedupe by message id, retry 30 s, ack invalid/unknown
bodies). No other producer or consumer exists in this worker. Nothing
sends to `JOB_QUEUE` from the worker itself today (the binding is
health-checked as "configured").

## 6. Feature inventory and status

| Feature | Status | Evidence |
| --- | --- | --- |
| Telegram webhook + secret auth | **Working (locally tested)** | 401/400/415/413 paths tested |
| AI chat via Groq (default `openai/gpt-oss-120b`, optional `GROQ_MODEL`) | **Working (mocked)** | tests 1, 2, 11, 18 |
| Persistent conversation history | **Working** | restart test (fresh process, persisted DB) |
| Long-term memory + audit + isolation | **Working** | tests 4–9, privacy refusal |
| Rolling summaries | **Working** | test 10 (threshold, upsert, boundary) |
| Memory commands (5) | **Working** | tests 4–8, extras |
| Webhook idempotency lease | **Working** | test 12 (duplicate/busy/reclaim/redelivery) |
| Rate limiting (D1 + fallback) | **Working** | tests 17/18, extras |
| Interactive dashboard (`/menu`) + callbacks | **Working (mocked)** | test 17 |
| `/health` deep checks | **Working** | test 15 |
| Queue consumer (`notify`) | **Working (mocked)**; **not enabled** until wrangler consumer config | test 18 |
| Message chunking / formatting | **Working** | extras |
| Google Drive adapter calls | **Configured (secrets), not called** — Apps Script side owns it | audit |
| **Automation planning (`/plans`, approvals)** | **Missing from this source — needs verification against deployed worker** | 0 references |
| `automation_plans` usage | **Dormant at best (tables may exist in prod D1); unused here** | audit |
| Cron / scheduled dispatcher | **Missing** | no `scheduled` export |
| Execution engine (runs, attempts, leases, action registry) | **Missing** | audit |
| Management commands (`/runs /status /pause /resume /cancel`) | **Missing** | `handleCommand` list |
| Research engine, providers | **Missing** | audit |
| WhatsApp | **Planned only** (platform field present in identity) | architecture |
| Cron overlap protection, circuit breakers | **Missing** (N/A until scheduler exists) | — |

## 7. Risk register

| # | Risk | Severity | Mitigation |
| --- | --- | --- | --- |
| R1 | Deployed worker differs from this workspace (planning claims unverified) | **High** | Resolve via Section 1 before any planning/execution work |
| R2 | Production D1 schema drift (automation_plans tables with unknown columns) | Medium | Inspect schema with wrangler before Phase 2 migration; build around actual columns |
| R3 | No cron handler — recurring automations cannot exist yet | High (for Phase 3) | Phase 3 adds `scheduled()` + overlap protection |
| R4 | Queue consumer not configured in wrangler — `notify` messages inert | Low | Documented; opt-in config |
| R5 | Dashboard automations/schedules/jobs pages read stub schemas in tests; production columns unknown | Medium | Schema-agnostic reads already; verify against prod after deploy |
| R6 | Rate-limit/global counters add one D1 write per message | Low | Single atomic upsert; acceptable for personal hub; documented |
| R7 | Two ALTER statements in migration are non-idempotent on re-run | Low | Documented; re-run guidance included |
| R8 | Summarization race across isolates (concurrent summarize) | Low | Atomic upsert prevents duplication; worst case one redundant summary write |

## 8. Implementation plan (proposed, one phase at a time, per Rule 3)

- **Phase 0 (this document)** — audit only; await your findings from
  Section 1 (deployed worker identity + D1 table list).
- **Phase 1 (memory)** — already implemented and tested in this baseline;
  no new work proposed. Re-verify after the Section 1 decision.
- **Phase 2 (automation planning)** — implement intent recognition,
  AI-generated structured plans (validated JSON, never executed code),
  missing-info questions, risk classification, approval callbacks
  (approve/reject/cancel with ownership + lease idempotency + audit
  events), `/plans`. Migration: only what the production D1 actually
  lacks after inspection (if `automation_plans` tables exist, adapt to
  their real columns instead of re-creating).
- **Phase 3 (execution engine)** — `scheduled()` cron dispatcher,
  execution tables (runs/attempts/leases), queue execution consumer
  (idempotent claims), allowlisted action registry
  (`telegram_notify` first; Drive actions only after the adapter contract
  is inspected), retry/backoff, execution history.
- **Phase 4 (management)** — `/runs /status /pause /resume /cancel`,
  conversational controls, ownership validation.
- **Phase 5 (Drive)** — requires your existing Apps Script source to be
  inspected first (Rule 4: do not invent adapter endpoints).
- **Phase 6+ (research, tools, security hardening pass, WhatsApp, UX,
  cost, backup, final integration)** — as per roadmap, after 3–5.

Each phase will ship: complete code, exact locations, additive migration
(if required) with verification SQL, updated local tests, syntax check,
deployment steps, and truthful status labels (implemented / configured /
tested / deployed / verified in production).

## 9. Verified baseline commands (re-run anytime)

```bash
node --check worker.js
node local-tests/worker-tests.mjs     # RESULT: 141 passed, 0 failed
node local-tests/migration-tests.mjs  # RESULT: 21 passed, 0 failed
```
