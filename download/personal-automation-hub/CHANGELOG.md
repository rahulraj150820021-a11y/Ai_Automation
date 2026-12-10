# Changelog

## v4.0.0 — complete platform (2026-12-10)

All 15 phases of the master roadmap implemented on top of the audited
v3 baseline (which remains fully functional — verified by 141
regression tests). Local verification: 329 automated tests
(141 regression + 150 platform + 38 migration), `node --check` clean.

### Phase 0 — Audit
- `PHASE0-AUDIT.md`: architecture map, function inventory, schema
  inventory, feature inventory, risk register. Established that the
  claimed "already implemented" automation planning did not exist in
  the source and was built fresh rather than assumed.

### Phase 1 — Advanced personal memory
- Preserved: history, long-term memory, summaries, audit, all memory
  commands, privacy refusal.
- Added: `/profile` (from real memories), natural-language feedback
  ("stop suggesting X" deactivates matching memories), best-effort
  `last_used_at` tracking (optional columns, guarded procedure in
  DATABASE.md), timezone preference used by the planner.

### Phase 2 — Automation intelligence
- Conservative intent detection (normal chat never hijacked — tested).
- Groq JSON planner → strict backend validation (schedule, timezone,
  action registry, integrations) → clarification questions instead of
  guesses → plan stored `awaiting_approval` with 48h single-use token.
- Approval/rejection: inline buttons + `/approve`/`/reject` +
  dashboard actions, all ownership + token + expiry + idempotency
  checked; `/plans`.

### Phase 3 — Execution engine
- IANA timezone math with tested DST edge cases (spring-forward,
  fall-back, EST/EDT boundary).
- Cron dispatcher (every 5 min): atomic schedule claims (overlap-safe),
  idempotent run creation (`scheduleId:occurrence` unique), catch-up
  policy, lease recovery, queue re-dispatch safety net.
- Queue consumer: atomic run claims, action-chain execution with
  per-step events, retries with preserved completed steps, exponential
  backoff, terminal failure classification, owner notifications.
- Allowlisted action registry (6 actions) — never AI code execution.

### Phase 4 — Management
- `/plans /approve /reject /pause /resume /cancel /runs /retry
  /schedules /status` plus natural-language management; ownership
  validation everywhere; explicit confirmation for cancellations.

### Phase 5 — Google integration (gated)
- Adapter client with a documented contract (saveDocument/searchFiles/
  runScript) + operator gates: `ADAPTER_ACTIONS_ENABLED` (blocks the
  actions at validation time) and `GOOGLE_SCRIPT_FUNCTIONS` (function
  allowlist enforced at execution time). Not enabled by default —
  the deployed Apps Script source was never provided for inspection,
  so the contract must be verified before use (AUTOMATIONS.md).

### Phase 6 — Research engine
- Tavily + RSS providers, URL dedupe, 3-agent bounded pipeline
  (planner/researcher/synthesizer), citation-preserving reports,
  honest no-provider and no-sources refusals, prompt-injection
  containment (tested), reports stored with full source JSON.

### Phase 7 — Knowledge base
- `knowledge_documents` with owner isolation, token-overlap search,
  exact-title upsert dedupe; auto-indexed reports and research.

### Phase 8 — Security & reliability
- Extended `/health` (per-subsystem, honest configured-vs-verified
  distinction), SSRF-safe outbound policy, prompt-injection markers,
  single-use callback tokens, lease recovery, queue redispatch,
  documented limitations.

### Phase 9 — WhatsApp
- Official Cloud API webhook (verify handshake, text messages, dedupe,
  graceful non-text handling), shared pipeline, platform-isolated
  identities; disabled (404) until configured.

### Phase 10 — Daily assistant
- Briefings/evening reviews/weekly reviews generated from real D1 data
  only, delivered by the execution engine; reminders are one-time
  plans with the documented late-delivery policy.

### Phase 11 — Goals & productivity
- Goals, tasks (due dates, importance/urgency, goal links), suggested
  priority ordering with user correction (`/task prio`), natural
  language creation.

### Phase 12 — Proactive agent
- Once-per-day observations (failing automations, 48h deadlines) with
  evidence, explicit commands, never auto-action; dedupe keys prevent
  repeats; `/remember proactive agent: off` disables.

### Phase 13 — Web dashboard
- `/dashboard` session links (SHA-256-hashed 256-bit tokens, 7-day
  expiry, regeneration invalidates), responsive single-page UI
  (overview/plans/schedules/runs/memory/goals/tasks/knowledge/
  research/usage), approval/pause/resume/cancel actions with
  ownership checks.

### Phase 14 — Multi-agent intelligence
- Bounded 3-call agent pipeline for research; planning/execution
  separation preserved (backend owns permissions and execution);
  per-call usage logging.

### Phase 15 — Continuous optimization
- `ai_usage` per call (purpose, model, tokens), `/usage` and dashboard
  stats, execution success rates and retry counts; cost estimates
  deliberately omitted rather than invented.

## v3.x (earlier)
- Persistent memory suite, dashboard menu, D1 rate limiting, queue
  `notify` consumer, webhook lease idempotency. See git history.
