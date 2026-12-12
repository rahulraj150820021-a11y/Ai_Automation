# Changelog

## Stage 18 — Emergency dashboard repair: permanent loading-screen fix, browser E2E & deployment readiness (2026-12-12)

- **Root cause confirmed in a real browser and permanently fixed**: the
  v13 mobile More-sheet builder read `navBadgeCount` before its `let`
  declaration (TDZ) and the v16 command palette evaluated `AI_TABS` at
  boot — each aborted the ENTIRE served script at startup, so the
  dashboard could never render while every parse-only automated check
  stayed green. Stage 17 fixed the declarations; Stage 18 guarantees the
  class cannot return: the new v18 suite EXECUTES the real
  `dashboardHtml(true)` script in a DOM stub and demonstrably FAILS
  against the defective origin/main (the TDZ error is caught, load()
  proven never to run).
- **Request-cancellation architecture rebuilt**: `api()` itself never
  aborts anything (concurrent `Promise.all()` requests can no longer
  cancel each other — browser-verified); the section load owns a
  controller + epoch so a late response from an old section can never
  overwrite the current one; background badge/health polls, form actions
  and chat turns are fully independent; every navigation request is
  bounded by a 30s timeout.
- **Failure-resistant startup**: distinct user-facing states (network /
  rate limited / server unavailable / timeout / session expired / API /
  unexpected exception), directly-bound Retry + Refresh buttons (no
  inline handlers — the platform CSP rule holds), a 12s startup
  watchdog, and window `error` / `unhandledrejection` capture that turns
  silent init failures into actionable states with the preserved
  message. No more eternal `Loading…`.
- **`DASHBOARD_RATE_LIMIT_MAX`** (new env var): raises the per-user
  dashboard rate limit for private test deployments only — production
  default unchanged (20/min). The browser E2E legitimately walks every
  section and tab; the first run was deliberately rate-limited (the
  limiter works).
- **`npm run e2e`** (new): repeatable real-browser E2E — boots
  `wrangler dev --local` with a real session and drives headless Chrome
  through 30 scenarios × 6 viewports (1440/1280/1024/375/390/430).
  Result this stage: **40 passed, 0 failed, 3 honest NOT TESTED**
  (mocked-AI success, forced 500, hanging endpoint — each unit-covered
  and documented). Zero console errors across the run; no horizontal
  overflow on any mobile viewport.
- **Docs**: DASHBOARD_TROUBLESHOOTING.md (root cause + diagnosis
  flow), DASHBOARD_E2E_REPORT.md rewritten with Stage 18 evidence,
  RELEASE_READINESS_REPORT.md Stage 18 update (incl. the honest
  deployed-version statement: no Cloudflare auth in the sandbox),
  KNOWN_LIMITATIONS.md.
- Battery: 17 suites, 1,280/1,280 green, exit 0.

## Stage 17 — Release readiness, remote verification & end-to-end QA (2026-12-12), remote verification & end-to-end QA (2026-12-12)

- **Pushed to GitHub (approved)**: `origin/main` = `ae31298` — V13
  (`01849af`) and V16 (`42eaa1e`) are now on the remote, both feature
  branches pushed; no force-push, no history rewrite.
- **Real-browser E2E (first ever) found 4 bugs 1,243 automated checks
  missed** and all were fixed + re-verified: (1) v13 boot TDZ crash that
  made the whole dashboard non-functional in browsers; (2) v16 palette
  AI_TABS TDZ; (3) dead theme-toggle button; (4) badge poll aborting the
  boot overview load.
- **Gateway hardening**: provider requests follow redirects manually with
  every hop re-asserted (SSRF redirect gap closed); chat Stop now cancels
  server-side (client-proposed turnId + `chat/cancel`; cancelled turns
  never fail over; per-isolate honest limitation).
- **New v17 suite (20 checks)**: redirect SSRF (blocked/followed/
  cred-URL), cancellation (honest 503, no failover, honest second cancel),
  Retry-After honored (120s) and capped (86400s → 15 min), routing
  preferences cannot bypass strict free-only, classification changes take
  effect immediately, concurrent 429 provider cooldown.
- **Migration chain**: v16 added with data-preservation + idempotency
  checks (migration suite now 102).
- **Docs**: ten release documents (readiness, V13/V16 audit table,
  security, migration, Google test, dashboard E2E, gateway test,
  deployment, limitations, this changelog) — every claim evidence-based,
  every unverified item named.
- Battery: 16 suites, 1,243 checks, 0 failed.

## v16.0 — AI Gateway, Provider Management & Production Reliability (2026-12-12) — AI Gateway, Provider Management & Production Reliability (2026-12-12)

**Audit-first phase**: every claim verified against code before changing it.
Verified existing: same-provider 429 exclusion in-request, 5 routing strategies,
AES-256-GCM envelopes with unique IVs + current/previous-key decryption and the
`ai/keys/reencrypt` rotation tool (v9.3), Gemini + Cloudflare Workers AI native
adapters (v9.2, tested), Google Workspace tool breadth (Gmail/Drive/Sheets/Docs/
Calendar). Found and fixed real gaps:

- **Free-only mode excluded only paid providers** — cost-UNKNOWN providers were
  silently treated as free and served under the strict policy. Fixed in all
  three enforcement paths (global claim, preview, task-profile): strict
  free-only now serves ONLY verified-free providers (`free_tier = 'free'`).
  Unknown pricing stays unknown, never zero.
- **A provider 429 cooled only the one key that saw it** — a later request
  could rotate to a sibling key of the same provider and evade the
  provider's rate limit. Fixed: a 429 now cools EVERY key of that provider
  (bounded to 15 minutes or the Retry-After, whichever is shorter) with a
  system event — key rotation can no longer bypass provider limits.
- **Provider base URLs had no SSRF validation** — registration checked only
  `https://`. Fixed: `assertSafeExternalUrl` (IP literals, private/reserved
  hosts, non-standard ports, URL credentials) runs at registration AND at
  request time (defense in depth against DB tampering).
- **Provider pricing classification**: operator-only `ai/providers/classify`
  (free/paid/unknown) with audit log + a per-provider select in the AI Control
  Center, so free-only routing follows verified pricing.
- **Google Tasks** tools on the official Tasks API v1: `tasks_list` (low risk),
  `tasks_create` / `tasks_complete` (medium) — scope-gated with an honest
  reconnect message for accounts granted before the new `auth/tasks` scope.
- **Dashboard chat**: safe markdown rendering (escape-first; fenced code
  blocks with copy buttons, bold/italic/inline code, https-only links,
  lists/headings — model output is never trusted as HTML), conversation
  rename (title store, additive migration `schema-upgrades-v16.sql`, idempotent
  + rollback documented), stop generation (per-turn AbortController),
  regenerate last reply, per-code-block copy.
- **Command palette** (Ctrl/Cmd+K + header button): keyboard-navigable quick
  jump to every section and AI tab.
- **Verified providers research**: Kilo AI Gateway is real and documented
  (OpenAI-compatible `https://ai-gateway.kilo.ai/api/v1`, API key, per-use
  billing) → documented as a custom-provider recipe, classified paid/unknown
  (never free). "Free.ai" and "FreeAPI.pro" have no verifiable official API
  contracts → NOT integrated, documented honestly (FreeAPI.pro is not to be
  confused with freeapi.app, a separate practice-data service).

Test suites updated to the new contracts (v5 PROOF 7: provider-wide cooldown
= 2 keys; v9.2 cost-clause block and v10 strategy/profile/playground blocks:
run with the free-only gate off since they verify ordering, not the gate).
**New v16 suite: 47 checks** (free-only unknown exclusion incl. profile path,
same-provider 429 with provider-wide cooldown proof, SSRF registration +
runtime, classification + audit, key rotation + re-encryption + previous-key
retirement, Google Tasks incl. scope gating, chat rename, markdown renderer
XSS/code-fence/list safety, v16 migration idempotence).

## v13.0 — Dashboard stabilization, chat, search, health (2026-12-12) — Dashboard stabilization, chat, search, health (2026-12-12)

**1,171 automated checks** across fourteen suites (new: v13-dashboard-tests, 114 checks). Branch `feature/v13-dashboard-stabilization` — NOT merged/pushed (awaiting explicit approval).

- **Full dashboard audit**: every one of the 30 sections + 8 AI Control
  Center endpoints + error states + zero-data states loads and is
  regression-tested. Root causes found and fixed:
  - Unknown dashboard API paths returned **500 "internal_error"** — now
    an honest **404 not_found** (a stale link is a client mistake, not a
    server failure).
  - A chat-failure string in the new chat UI used raw `\n` inside the
    backtick page template, serving a **broken inline script** (the v6
    class of escaping bug) — caught by the served-script guard, fixed,
    and now continuously guarded.
- **AI Chat is a first-class dashboard feature** (new Chat section, also
  on mobile bottom nav): conversation list (Telegram + dashboard threads —
  one history, two clients), message thread with bubbles, model info per
  conversation, model pin/unpin from the recorded catalog, per-reply copy,
  new conversation, delete with confirmation, real thinking state, honest
  error + retry affordance. The send endpoint reuses the EXACT Telegram
  pipeline: stored history, rolling summaries, memory, router
  (tools/search grounding, standalone-question rules) and the v12 sticky
  conversation model assignment. Streaming is documented as not
  implemented (single request/response adapters) — no fake progress.
- **System Health rollup** on Overview: database latency, AI provider
  circuits, Google + Apps Script connection health, queue backlog,
  recent failures and last successful automation — each check
  failure-tolerant (one broken subsystem never blanks the page).
- **Global search** (header box, works on mobile): conversations,
  automations, tasks, registered tools and activity logs; identity-bound,
  LIKE-escaped, small limits.
- **Dark / light theme**: persisted choice + `prefers-color-scheme`
  default, applied before first paint (no flash); toggle in the sidebar
  and the mobile More sheet.
- **Nav attention badge**: pending approvals + recent failed runs — one
  30s-micro-cached request per dashboard load, never per section switch.
- **Failed-run retry** (Runs page): re-queues a failed/cancelled run for
  the next scheduler tick — only terminal runs, only your own.
- **Apps Script tab**: per-connection inline edit (name/URL/secret) and a
  function runner (enabled functions only, JSON args, confirmation
  before running, result shown inline).
- **Loading skeleton** replaces the plain "Loading…" text.

## v12.0 — Apps Script connector, sticky model routing, retention (2026-12-12) — Apps Script connector, sticky model routing, retention (2026-12-12)

**1,057 automated checks** across thirteen suites (new: v12-tests, 76 checks).

- **Google Apps Script as a first-class integration.** Dashboard-managed
  connections to your deployed Apps Script Web Apps: per-connection
  secrets (AES-256-GCM at rest), HMAC-SHA256-signed requests over
  `timestamp|action|args` with a ±5 min window and monotonic replay
  guard (the signature travels in the JSON body — Apps Script Web Apps
  cannot read custom headers), action allowlist synced from each
  deployment's `list_functions`, health checks, per-function enable /
  disable, call/fail stats, explicit confirmation for high-risk
  functions, SSRF-safe endpoint validation (https +
  script.google.com/macros/s/*/exec only), 25 s timeout / 32 KB args /
  512 KB response bounds. One universal `apps_script_call` tool serves
  chat router, agent plans and the dashboard. Ready-to-copy starter
  template served in the dashboard (health, list_functions, gmail_search,
  calendar_events, drive_search, sheets_read, sheets_write + your own
  functions; no eval). The legacy env-var adapter still works.
- **Sticky task assignments (§3.3).** Recurring tasks keep their
  assigned provider+model (`ai_task_assignments`); fallback conditions
  switch the assignment and record WHY in `ai_assignment_history`.
- **Conversation-level model persistence (§3.4).** Chats remember their
  selected model; pinned models are respected first and never changed
  silently — an unavailable pin falls back with a recorded switch +
  alert.
- **Usage attribution.** `ai_usage_events` rows carry `task_id` and
  `conversation_key`; failed attempts record their error kind.
- **Retention (§7).** Configurable per-category retention with hard
  floors (security audit events disabled by default with a 365-day
  floor; conversations disabled by default), a live "deletable now"
  preview, bounded batched cleanup (portable rowid-subquery deletes —
  the first `DELETE … LIMIT` draft never runs on stock SQLite and was
  fixed), daily cron wiring with a self-guarding marker, and a new
  Storage dashboard tab with honest table counts.
- **New dashboard tabs**: Apps Script (connect, test, enable functions,
  manual runs, starter template) and Storage (counts, policies,
  cleanup). Sticky assignments + conversation models visible in
  AI Control Center → Advanced.
- **D1-down resilience fix**: preference lookups that could throw when
  D1 is unavailable now degrade to un-pinned routing (regression-caught
  by the existing "chat answers when D1 is down" test).
- **Docs**: new `docs/APPS_SCRIPT_SETUP.md` and `docs/STORAGE.md`;
  `docs/AI_ROUTING.md` gains the sticky-routing section.

## v11.0 — Google OAuth repair (2026-12-12) — Google OAuth repair (2026-12-12)

**981 automated checks** across twelve suites (new: v11-tests, 39 checks).
**Root cause of "cannot connect Google from the dashboard" found and
fixed** — plus four more confirmed bugs, each with a regression test.

- **PKCE pair mismatch (FATAL — the login failure).**
  `startGoogleOAuth` generated TWO PKCE pairs: the verifier persisted in
  `oauth_states` came from pair #1 while the `code_challenge` sent to
  Google came from pair #2. Every live token exchange therefore failed
  with `invalid_grant` — the consent screen worked, the connection never
  completed. Mocked tests never caught it because the mocked token
  endpoint accepted any verifier. Fixed: verifier and challenge now come
  from the SAME pair (`code_challenge_method=S256` declared); regression
  test derives the challenge from the stored verifier and compares it to
  the sent one (this test fails against the v8 code).
- **Callback HTML XSS**: the untrusted `error` query parameter was
  interpolated into the callback page unescaped. All dynamic values are
  now escaped at a single point; regression test posts
  `<script>alert(1)</script>` and asserts the escaped form.
- **Unsafe substring scope matching**: `account.scopes.includes(...)`
  let e.g. a granted `calendar.readonly` satisfy a tool requiring
  `auth/calendar`. Replaced with exact token matching after normalization
  (alias map + canonical URLs; space/comma separated stored scopes);
  missing scopes are reported canonically. Regression test asserts the
  substring trap is closed.
- **No refresh-race protection**: concurrent calls could fire parallel
  token refreshes. In-flight refresh is now deduplicated per account.
  Regression test runs two parallel refreshes and counts token-endpoint
  calls (exactly one). Refresh responses without a `refresh_token` still
  never overwrite the stored one (tested).
- **Structured, secret-free OAuth errors**: stage-based codes
  (`GOOGLE_OAUTH_INVALID_GRANT`, `GOOGLE_OAUTH_REDIRECT_MISMATCH`,
  `GOOGLE_OAUTH_CLIENT_CONFIG`, …) with actionable messages and no
  provider payloads or secrets; connect attempts are audited
  (`google_connected` / `google_connect_failed`).
- **Setup precheck**: missing `GOOGLE_OAUTH_CLIENT_SECRET` is now
  reported BEFORE the consent screen (previously it surfaced as an
  exchange failure). The OAuth Connections page gained a live setup
  checklist (client ID, client secret, redirect URI to register, account
  connected, scopes granted).
- **Full mocked lifecycle covered end-to-end**: start → consent URL →
  callback → encrypted D1 persistence → account discovery → dashboard
  status → token refresh — plus replayed-state rejection, expired-state
  rejection, and no-token-leak assertions on every response.
- **Docs**: new `docs/GOOGLE_OAUTH_SETUP.md` (console setup, redirect
  URI, scope matching, error-code table, troubleshooting).

## v10.0 — AI API Control Center + mobile dashboard (2026-12-12) — AI API Control Center + mobile dashboard (2026-12-12)

**942 automated checks** across eleven suites (new: v10-tests, 55 checks;
migration 93 → 97). **Mobile-verified** in a real browser at 320/375/390/430/
768/1280 px: no horizontal overflow, bottom navigation, grouped More sheet,
44px touch targets, 16px inputs (no iOS zoom), collapsible panels.

- **Fixed a HIGH-severity pre-existing defect**: the served dashboard's inline
  script has been a SyntaxError since v6 (a `\"` escape inside the backtick
  template served a bare quote) — the whole dashboard rendered as static,
  non-interactive HTML. Fixed, and a regression test now parses the served
  script on every run.
- **AI Control Center** (dashboard → AI Control Center): 15 tabs — Overview,
  Providers, API Keys, Model Explorer, Model Config, AI Routing, Task Models,
  Free Models, Quotas, Usage Analytics, Request Logs, Multi-Model, Provider
  Health, Playground, Advanced. Every tab is backed by real endpoints; the
  former AI Routing / Key Manager / Provider Health / Model Manager sections
  are consolidated into it (no duplicates, no removed functionality).
- **Routing strategies** (runtime): `free-first` (cost split before priority,
  implies free preference even with Prefer-free OFF), `lowest-latency`
  (recorded average, untested keys last), `lowest-cost`, beside the existing
  `priority-rr` and `strict-priority`. The read-only next-key preview now uses
  the exact eligibility + ordering of the real claim.
- **Task model profiles** (new table `ai_task_profiles`, 18 tasks): per-task
  preferred provider/model, task-scoped free-only, max tokens, temperature —
  CONSUMED by the real router (bias on first claim, never an override;
  falls back to normal routing when ineligible; audits every change).
- **Testing playground** (`POST ai/playground`, operator-only): one capped
  real call (300 tokens, temperature 0.2, prompt ≤ 2000 chars) through the
  same gateway — quotas, free-only policy and circuit breakers apply; no
  tools are executed; latency, tokens, provider, model and cost class
  reported; usage recorded.
- **Request logs** (`GET ai/logs`): filterable (provider, model, task,
  status), paginated, joined key names — tested to never expose envelopes.
- **Model favorites** (`ai_model_favorites`, audited, UI-only).
- **Multi-model config** (`ai_multi_model_config`): enable + caps for the
  compare/consensus research modes, clamped to hard ceilings and consumed at
  runtime (disabled or <2 models refuses honestly).
- **Overview aggregate** (`GET ai/overview`): real-record metrics with
  honestly-null cost ("Not available", never invented).
- **Mobile overhaul**: bottom navigation (Overview, AI Center, Automations,
  Tasks, Activity, More), grouped full-section sheet, responsive cards,
  collapsible `<details>` panels, 320px-safe layout, safe-area insets.
- **Docs**: 7 new AI docs (`AI_API_CONTROL_CENTER`, `AI_PROVIDER_SETUP`,
  `AI_ROUTING`, `AI_MODEL_MANAGEMENT`, `AI_QUOTA_MANAGEMENT`, `AI_SECURITY`,
  `AI_TROUBLESHOOTING`).
- **Migration** `schema-upgrades-v10.sql` (three CREATE-only tables, fully
  idempotent; no ALTERs, no data touched).

## v9.3 — encryption-key rotation, completed (2026-12-11) — encryption-key rotation, completed (2026-12-11)

**883 automated checks** across ten suites (new: v9.3-tests, 25 checks).

- **Fixed a latent defect that broke the documented encryption-key
  rotation**: `decryptSecretWithKey` ignored its `encryptionKey`
  argument and always derived the AES key from
  `env.AI_CREDENTIAL_ENCRYPTION_KEY` — the
  `AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` fallback was dead code, so
  following the SECURITY.md rotation procedure would have made every
  stored API key unreadable (whole AI gateway down until each key was
  re-entered). The fallback now honors its argument (per-secret key
  cache), with a regression test reproducing the exact defect.
- **Re-encryption migration** (`src/gateway.js`
  `reencryptAllCredentials`): completes a rotation by decrypting every
  stored key via current-or-previous and rewriting it with the current
  key, so `AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` can be dropped.
  Operator-only, audited (`credentials_reencrypted` with
  total/migrated/unchanged/failed counts), idempotent (rows already on
  the current key are untouched); rows neither key can decrypt are
  reported honestly and left in place — never guessed at, never
  deleted.
- **Two trigger surfaces**: `/rotate_keys confirm` Telegram command
  (operator-gated, confirmation-required, registered in the bot menu)
  and `POST /dashboard/api/ai/keys/reencrypt { "confirm": true }`
  (operator + CSRF gated).
- SECURITY.md rotation procedure rewritten to the actually-working
  steps; audit docs updated (defect entry + checklist re-tally).

## v9.2 — the six PARTIAL requirements, closed (2026-12-11)

**858 automated checks** across nine suites (new: v9.2-tests, 84 checks;
migration-tests 87 → 93). Every formerly-PARTIAL implementation item from
the master audit is now implemented with dedicated tests:

- **Provider-native adapters** (`src/gateway.js`): per-protocol request
  builders and response normalizers — `gemini_native` (generateContent,
  systemInstruction, usageMetadata mapping) and `cloudflare_native`
  (Workers AI `/run/<model>`) beside the OpenAI-compatible default.
  Provider `kind` is chosen at registration (dashboard).
- **Cost-aware routing**: `preferFree` toggle (default ON, AI Routing
  section) — same-priority keys with KNOWN-free models (operator-flagged
  free_tier or OpenRouter `:free` ids) are preferred over cost-unknown
  ones. `modelPriceClass` never guesses a price.
- **Fact-checking pipeline** (`src/research.js`): every research report
  (all modes) now gets a mechanical FACT CHECK block — each cited claim
  is matched against its cited source's stored text and marked
  SUPPORTED / PARTIAL / UNSUPPORTED / UNVERIFIABLE. No extra model
  calls.
- **Event-triggered automations**: `POST /events/<token>` webhook
  (constant-time token check, fail-closed, 16 KB payload cap, never
  echoes the token); `trigger_type='event'` plans with optional
  `payloadEquals` filters; `inbound_events` audit table; idempotent
  dispatch (client `eventId` retries never duplicate a run); `/events`
  command. New `EVENTS_WEBHOOK_TOKEN` secret (optional).
- **Browser form filling** (`src/hardening.js`): `/browser <url> then
  type #sel <value> then click #sel then submit then extract` — validated
  step lists (≤ 12) through the self-hosted renderer, SSRF-guarded, plus
  the HIGH-risk approval-gated `browser_action` automation tool.
- **Live verification**: `scripts/live-verify.mjs` — 11 post-deploy
  checks (auth, health, D1, queue/DLQ, cron, Telegram, provider, OAuth,
  integrations, dashboard auth, events) with exit 0/1/2 and no secrets
  printed.
- **Config**: `wrangler.toml` now carries the real D1 binding
  (`personal-automation-db` / `814428cd-…`) instead of placeholders.
- **Schema**: `schema-upgrades-v9.2.sql` (one-time `prefer_free_models`
  column + `inbound_events` table); migration-tests cover v1→v9.2.

## v9.1 — unified action audit log (2026-12-11)

**768 automated checks** across eight suites. Closes the audit gap
identified in the pipeline review: every executed action now leaves one
row in a single `action_log` table.

- **`action_log`** (schema-upgrades-v9.sql): who, what action type,
  target (an email recipient, a research topic), success, minimal
  metadata and when — for router tool executions, every plan step
  (plus per-run success/failure rows), email sends on BOTH paths
  (native Google OAuth and the Apps Script adapter) and research runs.
  Payloads (email bodies, message texts) are NEVER logged — verified
  by test.
- **Retention**: the cron prunes rows older than 90 days, keeping the
  audit trail bounded on D1 free tier.
- **Review items verified already present in v9** (they applied to the
  user's fork, not this codebase): router-based intent classification,
  chat-window lifecycle with raw-message deletion, PKCE S256 Google
  OAuth, email sends gated behind plan approval (recipient, subject and
  body are fixed at approval time), D1 dashboard sessions, and all AI
  calls routed through the credential/quota gateway.

## v9.0.0 — the smart router, chat windows and your self-hosted services (2026-12-11)

**764 automated checks** across eight suites (all previous suites still
green). Based on the user's fork: SearXNG search and the screenshot
service are ported in (SSRF-hardened); the fork's KV-based OAuth attempt
is superseded by v8's PKCE-tested native Google OAuth.

- **Smart router**: the model decides — plain answer, registered tool,
  web search or deep research — and whether the question needs previous
  context. Deterministic fast paths cost nothing; AI-level failures
  propagate honestly instead of double-retrying.
- **Chat windows (the explicit rules)**: >1 h pause closes the window —
  2-3 line summary stored, raw messages deleted, audited. Standalone
  questions skip history entirely. The cron sweep closes orphaned
  windows. `/context` shows the live window state.
- **Memory discipline**: memories are short (≤200 chars) and important
  only; longer input is refused with guidance.
- **SearXNG** (`SEARXNG_URL`): self-hosted meta-search as first-class
  provider for `/search`, research and router answers.
- **Screenshot service**: `/screenshot <url>` via your self-hosted
  renderer (secret-authenticated, magic-byte checked).
- Chat pipeline 1.72 ms/op with the router active (free-tier safe).

## v8.0.0 — Google Workspace, integrations, modular architecture (2026-12-10)

**733 automated checks** (141 + 150 + 130 + 82 + 69 + 74 + 87) across
seven suites — all green, including every earlier suite unchanged.
See RELEASE_NOTES.md for the full story.

- **Native Google OAuth 2.0 + PKCE**: encrypted refresh tokens,
  automatic refresh, invalid_grant handling, health checks, disconnect
  with revocation, multi-account, per-tool scope enforcement.
- **31 Google tools** (Gmail 10 / Drive 10 / Sheets 7 / Docs 6 /
  Calendar 7) — native-first, Apps Script adapter fallback.
- **Integrations platform**: GitHub, Notion, Todoist, Slack, Discord,
  generic webhooks — encrypted credentials, health checks, 9 tools.
- **Weather**: keyless Open-Meteo — /weather + morning briefing.
- **Modular architecture**: 514-line entry + 14 modules, fidelity-
  checked split, zero npm dependencies.
- **12-step mocked E2E** (§19) + reliability scenarios; four real bugs
  found and fixed by the new tests.
- Dashboard: Integrations, OAuth Connections, Agent Activity, tool
  testing (read-only). 31 sections.
- Commands: /weather /integrations /history /run /ask /compare
  /consensus; /email /calendar /draft native-first.

## v7.0.0 — Production hardening (Ultimate Edition, 2026-12-10)

**652 automated checks** (141 + 150 + 130 + 82 + 69 + 80) — all six
suites green, including the four earlier ones unchanged. First modular
release: `src/files-engine.js` and `src/dashboard-html.js` extracted
(worker.js remains the single deployment entry point).

### ₹0 cost guarantees (hard, tested)
- **Provider quota engine**: per-provider daily request/token limits with
  a 0.9 safety margin (configurable) — a provider is paused BEFORE the
  free allowance can be exceeded, alerted with the reason, and
  auto-resumed at the UTC reset. No key rotation can bypass a paused
  provider.
- **Emergency stop**: `/emergency_stop` (operators) + dashboard Security
  Center — instantly pauses ALL AI requests, schedule dispatch and queued
  execution; held runs re-dispatch automatically after `/resume_all`.
  Every engage/release is a security event + alert; /health shows state.

### Web intelligence
- SSRF-guarded page extraction (IP-literal/private-range/port/scheme
  blocking, per-hop redirect re-validation, size + timeout caps) with
  direct fetch first and Jina Reader (free, keyless) as fallback.
- `/search` (Tavily) — `/extract`/`/browse` — `/screenshot` (honestly
  blocked without a renderer you own).
- **Website change monitoring**: `/monitor`, `/monitors`, `/stop_monitor`
  — hash-based, scheduler-checked, one alert per change, capped per user.

### Research: multi-model modes
- `compare` (2 models side-by-side) and `consensus` (3 analysts + judge,
  majority ≠ proof) over the SAME sources; queue-executed; honest
  degradation with fewer than two distinct models.

### Security fixes found in audit
- **Editing an approved plan now invalidates the approval** and removes
  its schedules (previously the new actions could run under the old
  approval) — security event + test.
- Encryption-key rotation support (AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS
  fallback during rotation).

### Tools, files, Google
- **Tool registry** (/tools + dashboard section): every ACTION_REGISTRY
  entry with category/risk/approval metadata; disabling a tool refuses
  it in new plans AND fails honestly in already-approved ones.
- PPTX extraction; content-hash duplicate detection; `/files delete`;
  configurable retention.
- New adapter actions: `sheets_append`, `docs_create`, `email_send`
  (approval-gated); `/draft` creates Gmail drafts — never sends.
- Telegram command menu auto-registration (setMyCommands, idempotent).
- New commands: /emergency_stop /resume_all /search /extract /browse
  /screenshot /monitor /monitors /stop_monitor /tools /inbox /draft
  /status /models /providers /provider_test /usage.
- Dashboard: Tools + Page Monitors sections, emergency controls in the
  Security Center, per-provider quota editing in the AI section.

### Documentation
- New: INSTALLATION, CONFIGURATION, API_PROVIDERS, INTEGRATIONS,
  TROUBLESHOOTING, FREE_TIER_LIMITS. Updated: everything else + PowerShell
  deployment commands.

## v6.0.0 — Free AI operating system (Phases 16–39, 2026-12-10)

Built on v5 with zero regressions (all four earlier suites still pass).
**574 automated checks** (141 + 150 + 127 + 82 + 74) across five suites,
plus a local benchmark (PERFORMANCE.md).

### Free-only gateway (Rule 1)
- Provider free-tier labels (`free|paid|unknown`, Groq seeded `free`),
  strict mode by default (`FREE_ONLY_STRICT=false` opts out), **402 →
  provider marked paid + auto-disabled + alert** — paid fallback is
  impossible in strict mode.
- Provider **circuit breakers** (3 failures → 60s open, half-open
  probes), per-key **daily request limits** (cooldown to UTC midnight).
- **Task-aware model routing** + capability registry: images only ever
  go to a configured vision model (refused honestly otherwise — tested),
  audio only to the Whisper STT endpoint; unknown models are
  conservatively text-only.

### Voice assistant (Phase 25)
- Voice/audio messages: bounded download → **Groq Whisper** (free tier)
  transcription through the managed-key gateway → normal conversation
  pipeline (`[voice]` history marker).
- Per-user voice settings (language, speed, auto voice replies);
  spoken replies through a **self-hosted** TTS endpoint (Kokoro-82M /
  Indic-TTS — open source, your machine); **text always kept as the
  fallback; no paid TTS ever used**. `/voice`, `/voice_settings`.

### File intelligence (Phase 26)
- **Zero-dependency** ZIP parser + full DEFLATE decoder in the Worker:
  DOCX and XLSX extraction, best-effort PDF (scanned PDFs honestly
  reported as `no_text`), native TXT/MD/JSON/CSV. Chunking, per-file
  ownership, 5 MB cap, zip-bomb guards, grounded QA with chunk
  citations (`/files`, `/file <id> <question>`). Tested against real
  archives including a 300 KB incompressible stream.

### Image intelligence (Phase 27)
- Photo messages → vision-capable model only (multimodal content
  parts, untrusted-data framing against prompt injection); honest
  refusal without `GROQ_VISION_MODEL`. `/image`.

### Builder v2 + platform (Phases 21/33/34/38)
- `condition` actions (then/else branches, bounded, no nesting),
  plan **versioning + history**, **skills** registry (5 seeded built-ins,
  enable/disable, `/skills create <name>` → awaiting-approval plan),
  8-agent registry with budgets (`/agents`).
- **Knowledge graph**: LLM extraction with traceable sources on KB
  saves, research reports and files; `/graph` search; dashboard section.
- Backup **restore** (preview + confirmed merge, plans → awaiting
  approval), `backup_create` automation action, **quiet hours**
  (critical alerts bypass), research **source quality scoring**,
  **analytics** endpoint, email/calendar through the user's Google
  adapter (`/email`, `/calendar`, `/reminders`) — honest
  not-configured guidance; browser automation documented as blocked.
- API envelope `{ok, data, error:{code,message}}`; dashboard grown to
  26 sections; `/health` v6 subsystem checks; `/ai_status`, `/ai_failovers`.

## v5.0.0 — AI provider control center + platform hardening (2026-12-10)

Built on the v4 platform with zero feature regressions (the entire v4
regression suite still passes). Local verification: **477 tests**
(141 regression + 150 platform + 127 v5 + 59 migration), `node --check`
clean.

### Phase 16 — AI provider control center (new)
- `ai_providers` (groq + openai seeded, custom providers addable),
  `ai_api_credentials` (AES-256-GCM encrypted at rest via the
  `AI_CREDENTIAL_ENCRYPTION_KEY` secret — fails closed without it),
  `ai_routing_config`, `ai_usage_events` (credential attribution),
  `ai_provider_audit`, `ai_provider_failovers`, `ai_model_catalog`.
- Dashboard API Key Manager: add / test / rename / reprioritize /
  enable / disable / quarantine / delete keys — no redeploys, masked
  display only (`gsk_••••••••7x2p`), the key is never shown again.
- Key testing = one cheap GET /models per key (never a generation
  call): Valid / Invalid / Rate limited / Provider unavailable /
  Model unavailable / Timeout / Unknown, with latency recording and
  model-catalog discovery.
- Automatic health-aware rotation inside `groqChat`: atomic
  UPDATE…RETURNING claim (priority first, round-robin within a tier
  when enabled), 401 → key invalid + alert + failover, 429 → cooldown
  honoring Retry-After with **no same-provider bypass** (only a
  genuinely separate provider takes over), bounded to 3 credentials
  per request, legacy `GROQ_API_KEY` secret preserved as fallback.
- Configurable daily soft/hard token budgets (soft = one alert/day,
  hard = friendly refusal; provider-reported tokens only).
- Telegram: `/ai`, `/ai_keys`, `/ai_health`, `/ai_models`, `/ai_route`,
  `/ai_test confirm` (operator-gated). Keys are never accepted or
  displayed via Telegram.

### Phase 17 — Advanced dashboard (20 sections)
Overview, AI Control Center, API Key Manager, Provider Health, Model
Manager, Automations (builder), Plans, Schedules, Execution History,
Memory, Knowledge Base, Goals, Tasks, Research Center, Usage Analytics,
Alerts & Notifications, Security & Audit, Backup & Recovery, Settings,
System Monitoring. Responsive sidebar/tabs, lazy loading, loading and
error states, confirm dialogs for destructive actions, pagination,
manual refresh, event delegation (no inline handlers).

### Phase 18 — System monitoring
`system_events` recorded at real failure points (provider, Telegram
delivery, executions, router), aggregated `monitoringSummary`,
`/system` + `/logs` commands, dashboard Monitoring section. Event-driven
only — no polling, no quota-eating monitors.

### Phase 19 — Backup and recovery
Verified user-data exports (`backups` table: size, checksum,
verified flag) — a backup is only reported successful after parse +
count verification. Downloads via the dashboard. Never contains
credentials or sessions. `/backup confirm` + `/backup_status` (operators).

### Phase 20 — Notification center
`alerts` with unique dedupe keys (duplicate suppression),
`notification_preferences` per category (automation_success /
automation_failure / alerts / proactive), operator delivery, dashboard
Alerts section with preference toggles.

### Phase 21 — Automation builder
Dashboard create / edit (incl. schedule changes with next-run
recomputation) / duplicate plans, all validated server-side against
the action registry; approvals still required for everything.

### Phase 22 — Security center
Short-lived HttpOnly SameSite=Strict session cookies exchanged from
the 7-day link (link tokens remain valid as bootstrap/API fallback),
CSRF protection (custom header + origin check) on all POSTs,
dashboard auth rate limiting, `security_events` (logins, failed auth,
revocations), active session list + revoke-all, configuration
validation checklist. Operator restriction (`AI_OPERATOR_USER_IDS`) for
key management.

### Phase 23 — AI optimization
Per-call usage attribution, research result caching (12h per exact
topic), async research via the queue (never blocks chat responses),
token budgets, deterministic-first design (schedule math, status
commands, reports from real data), env-scoped micro-caches, batched
and parallelized queries.

### Phase 24 — Intelligence center
The dashboard Overview + Alerts sections surface suggestions with
evidence; every proactive suggestion names the exact command to run;
nothing consequential is ever performed silently.

### Performance
Promise.all for independent queries, single-statement atomic claims,
D1 batches for related writes, 5s env-scoped config caches with
correct invalidation, pagination, bounded loops everywhere, event
delegation + section lazy-loading in the dashboard, no frameworks.

### Verification
The v5 suite includes all ten required proofs (plaintext-never-in-D1,
never-in-API-responses, never-in-logs/Telegram, deleted/disabled/
invalid keys never selected, rate-limit cooldowns respected,
cross-user isolation, duplicate-queue dedupe, v4 features intact).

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
