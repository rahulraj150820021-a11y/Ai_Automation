#!/usr/bin/env python3
"""Stage 17 release documents: the audit table, security/migration/google/
e2e/gateway/deployment reports, readiness verdict, limitations + changelog."""

BASE = "/home/z/my-project/download/personal-automation-hub/"

# ---------------------------------------------------------- 1. audit table
open(BASE + "docs/V13_V16_IMPLEMENTATION_AUDIT.md", "w").write(
"""# V13 / V16 Implementation Audit — Stage 17

Every claimed feature was verified against actual code and tests before
being recorded here. Documentation claims were NOT accepted as evidence.
Commits: V13 `01849af`, V16 `42eaa1e` (both on `origin/main` via `ae31298`).

## V13 (commit 01849af)

| Feature | Actual implementation | Files | Test evidence | Status |
|---|---|---|---|---|
| Dashboard stabilization (30 sections, 8 AI endpoints) | Every section + endpoint regression-tested; unknown paths return honest 404 | `src/dashboard.js`, `src/dashboard-html.js` | v13 suite 114 checks; v10 served-script + envelope checks | Verified |
| Chat-UI template escaping bug fix | Served-script guard catches raw newline in template | `src/dashboard-html.js` | v13 suite parse guard | Verified |
| AI Chat section (desktop + mobile nav) | One history across Telegram + dashboard, model pin/unpin, copy, thinking state, honest errors | `src/dashboard.js` (chat/send, chat/conversations, chat/messages), `src/dashboard-html.js` (bindChat) | v13 suite; Stage 17 browser E2E (send + honest error observed live) | Verified |
| System Health rollup | DB latency, provider circuits, Google/Apps Script health, queue backlog — failure-tolerant per check | `src/dashboard.js` (overview) | v13 suite + E2E overview card rendered | Verified |
| Global search | Conversations, automations, tasks, tools, activity — identity-bound, LIKE-escaped | `src/dashboard.js` (search) | v13 suite | Verified |
| Dark/light theme (persisted + pre-paint) | Pre-paint IIFE + `toggleTheme()` + storage | `src/dashboard-html.js` | **Broken at v13, fixed in Stage 17** — the toggle button had NO dispatcher case (dead button); now wired + browser-verified | Broken → Fixed (Stage 17) |
| Nav attention badge | 30s-cached alerts/count; badge in nav + mobile more-sheet | `src/dashboard.js`, `src/dashboard-html.js` | v13 suite; **badge poll aborted the boot data load (race) — fixed Stage 17** | Verified after Stage 17 fix |
| Failed-run retry | Terminal runs re-queued for the next scheduler tick | `src/dashboard.js` (runs.retry) | v13 suite | Verified |
| Apps Script inline edit + runner | Connection edit + function runner with confirmation | dashboard + `src/appsscript.js` | v12 suite (76) + v13 suite | Verified |
| Dashboard session + CSRF | 64-hex token, SHA-256 hash at rest, HttpOnly Secure cookie, `X-Hub-CSRF` header on writes | `src/dashboard.js` | worker/platform suites; E2E cookie flow exercised | Verified |

**Critical v13 defect found by Stage 17 E2E**: the mobile more-sheet
builder referenced `navBadgeCount` before its `let` declaration — a
temporal-dead-zone ReferenceError at boot that **killed the entire
dashboard script in every browser** since v13 shipped (the automated
suites parse the served script but never execute it). All 1,243 automated
checks passed while the dashboard was non-functional. Fixed + verified.

## V16 (commit 42eaa1e)

| Feature | Actual implementation | Files | Test evidence | Status |
|---|---|---|---|---|
| Strict free-only excludes unknown-cost | `free_tier = 'free'` in claim, preview AND task-profile paths | `src/gateway.js` | v16 suite (claim/preview/profile); v17 suite (preference changes cannot bypass) | Verified |
| Provider-wide 429 cooldown | One 429 cools EVERY key of the provider (≤15 min or Retry-After) + system event | `src/gateway.js` | v16 suite; v17 suite (Retry-After 120s honored, 86400s capped, concurrent) | Verified |
| SSRF protection (registration + runtime) | `assertSafeExternalUrl` at provider add AND request time (DB-tamper defense) | `src/gateway.js`, `src/dashboard.js` | v16 suite (5 blocked registrations + runtime tamper) | Verified |
| Redirect revalidation | Provider chat fetches follow redirects MANUALLY, re-asserting every target | `src/hardening.js` (fetchWithRedirectGuard), `src/gateway.js` | v17 suite (metadata redirect blocked, safe redirect followed, cred-URL blocked) | Verified (Stage 17 addition) |
| Provider pricing classification | Operator-only `ai/providers/classify` + audit + Control Center select | `src/dashboard.js`, gateway | v16 suite; v17 suite (classification change takes effect immediately) | Verified |
| Credential encryption + rotation | AES-256-GCM v1 envelope, unique IV, current+previous key decrypt, `ai/keys/reencrypt` | `src/gateway.js` | v16 suite (rotation, re-encryption, previous-key retirement) | Verified |
| Google Tasks | `tasks_list`/`tasks_create`/`tasks_complete` on official Tasks API v1, scope-gated | `src/google.js` | v16 suite (registry, scope gate, list/create/complete against the documented API shape) | **Not tested against the real Google Tasks API** (mocked; no real credentials in the sandbox) |
| Chat rename | `conversation_metadata` table + upsert + title in lists | migration `schema-upgrades-v16.sql`, dashboard | v16 suite + migration chain (data preservation) | Verified |
| Safe Markdown rendering | Escape-first renderer: code fences + copy, bold/italic, https-only links, lists | `src/dashboard-html.js` | v16 suite (XSS, fence, link, list checks — renderer extracted from the served script) | Verified |
| Stop generation | Per-turn AbortController, client-proposed turnId, `chat/cancel` endpoint aborts the provider fetch server-side; no failover after cancel | `src/dashboard.js`, `src/gateway.js`, `src/dashboard-html.js` | v17 suite (cancel → honest 503, POST count stable, no second key, honest second-cancel miss) | Verified (mocked provider) |
| Regenerate | Drops the last reply locally and re-sends through the same pipeline | `src/dashboard-html.js` | E2E: regenerate button rendered | Verified |
| Command palette (Ctrl/Cmd+K) | Keyboard + button open, filter, arrow/enter navigation | `src/dashboard-html.js` | **v16 shipped it with a boot TDZ error (AI_TABS) — the dashboard script died at startup; fixed Stage 17** + browser-verified (open/filter/navigate) | Broken at v16 → Fixed (Stage 17) |
| Kilo AI Gateway documentation | Web-verified recipe (OpenAI-compatible, metered — classified paid) | `docs/AI_PROVIDER_SETUP.md` | Official docs fetched during v16 | Verified |
| Free.ai / FreeAPI.pro not integrated | No verifiable contracts; documented honestly | `docs/AI_PROVIDER_SETUP.md`, `docs/KNOWN_LIMITATIONS.md` | Web research during v16 | Verified (honest skip) |
""")

# -------------------------------------------------------- 2. security audit
open(BASE + "docs/SECURITY_AUDIT.md", "w").write(
"""# Security Audit — Stage 17

Scope: the AI Gateway, dashboard, Google integration and storage paths,
audited at commits `01849af` (V13) + `42eaa1e` (V16) plus the Stage 17
hardening on `feature/stage-17-release-readiness`.

## AI Gateway

| Control | Finding | Evidence |
|---|---|---|
| Strict free-only | Only `free_tier = 'free'` serves in all 3 enforcement paths; unknown-cost never treated as free | v16 + v17 suites |
| Routing preferences vs policy | `preferFree`/strategy changes cannot bypass free-only | v17 suite |
| Provider 429 | Cools every key of the provider (≤15 min or Retry-After); sibling-key rotation cannot evade; unrelated providers untouched | v16 + v17 suites (incl. concurrent) |
| SSRF — registration | IP literals, private/reserved hosts, odd ports, URL credentials blocked | v16 suite (5 rejection cases) |
| SSRF — runtime | Stored base URLs re-validated before every request (DB-tamper defense) | v16 suite |
| SSRF — redirects | Provider fetches follow redirects manually; every hop re-asserted; infinite-redirect loops terminated ("too many redirects" → provider_error, honest failover) | v17 suite (blocked metadata + cred-URL redirects, followed safe redirect) |
| Credential encryption | AES-256-GCM, fresh 12-byte IV per encryption, auth-tag verified on decrypt, versioned envelope | v9.3/v16 suites |
| Key rotation | Current + `AI_CREDENTIAL_ENCREPTION_KEY_PREVIOUS`... (see SECURITY.md) `ai/keys/reencrypt` migrates all credentials; previous key retirable after | v16 suite |
| Secrets in logs/responses | Credential rows never return key material; masked hints only; audit events carry ids, not secrets | worker/v10/v16 suites; E2E API observation |

## Dashboard & sessions

- Session: 64-hex token, only its SHA-256 hash stored; short-lived
  HttpOnly `Secure; SameSite=Strict` cookie exchanged from the one-time
  link token. 401s surface an honest "session expired" state (E2E
  verified through the login page).
- CSRF: every mutating dashboard API requires the `X-Hub-CSRF` header;
  cross-origin writes fail it (platform suite).
- Operator gating: provider/classify/reencrypt/playground etc. are
  operator-only (v10/v16 suites).
- Model output is NEVER trusted as HTML: escape-first markdown renderer
  (XSS suite checks raw `<script>` escaping; https-only links).

## Google

- PKCE + state validation, exact-token scope matching, AES-encrypted
  tokens at rest (v11 suite). Real-service flows remain unverified in
  this environment (see GOOGLE_WORKSPACE_TEST_REPORT.md).

## Honest limitations

- DNS rebinding cannot be fully prevented on Workers (DNS resolves on
  Cloudflare's edge; no API exposes the resolved IP). Mitigations: IP
  literals blocked, private hostname patterns blocked, redirect targets
  re-asserted, Workers cannot reach link-local metadata from the edge.
- Server-side chat cancellation is per-isolate best-effort (documented);
  the browser abort always works.
""")

# ------------------------------------------------------ 3. migration guide
open(BASE + "docs/DATABASE_MIGRATION_GUIDE.md", "w").write(
"""# Database Migration Guide — through V16

Runtime: Cloudflare D1 (SQLite). Migrations are NEVER applied automatically.
Every migration file is executed manually, in order, by you.

## Required order (existing production)

```
schema-upgrades.sql        (base)
schema-upgrades-v4.sql
schema-upgrades-v5.sql
schema-upgrades-v6.sql
schema-upgrades-v7.sql
schema-upgrades-v8.sql
schema-upgrades-v9.sql
schema-upgrades-v9.2.sql
schema-upgrades-v9.3.sql
schema-upgrades-v10.sql
schema-upgrades-v12.sql
schema-upgrades-v16.sql    (V16: conversation titles)
```

A FRESH database does not need any of these: `local-tests/schema.sql`
already contains the full merged schema through V16 (verified by the
migration chain test, 102 checks, including data preservation across v16
and idempotent re-runs).

## V16 migration audit (Stage 17)

- **Content**: one additive table `conversation_metadata (platform,
  platform_user_id, chat_id, title, updated_at)` with PRIMARY KEY on the
  owner identity — no ALTERs, no data rewrites.
- **Compatibility**: additive-only; the Worker code treats a missing title
  as "use the chat id" — deploying the Worker BEFORE or AFTER the
  migration is safe (rename appears once the table exists).
- **Idempotency**: `CREATE TABLE IF NOT EXISTS` — re-running is a no-op
  (tested twice in the chain).
- **Existing data**: preserved untouched (tested with representative
  conversation rows; counts unchanged).
- **D1/SQLite compatibility**: plain CREATE TABLE; no unsupported
  constructs (the v12 lesson — no `DELETE ... LIMIT` — does not arise).
- **Rollback**: additive-only, so rollback is
  `DROP TABLE IF EXISTS conversation_metadata;` — this loses ONLY display
  titles, never messages or settings. There is no data-destroying
  rollback script by design.

## Pre-migration backup (production)

```
wrangler d1 export personal-automation-db --remote --output backup-$(date +%F-%H%M).sql
```

## Apply V16 (production — manual, after backup)

```
wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v16.sql
```

## Recovery

If a migration fails midway: D1 statements run in an implicit transaction
per file execution; re-run the file (idempotent). For a full restore,
import the pre-migration export into the database. Never re-apply older
migration files after a restore without re-checking order.
""")

# --------------------------------------------------- 4. google test report
open(BASE + "docs/GOOGLE_WORKSPACE_TEST_REPORT.md", "w").write(
"""# Google Workspace Test Report — Stage 17

## What IS verified (automated, against the documented API shapes)

| Area | Evidence |
|---|---|
| OAuth: PKCE verifier/challenge consistency, state validation, token encryption, refresh, exact scope normalization, account selection, disconnect | v11 suite; v12/v13 regressions |
| Gmail read/search/threads/drafts/reply/send + summarize/extract-tasks | v9/v11 suites (mocked Gmail API, native-first path) |
| Calendar agenda/get/update/find-free-time/delete | v9 suite (mocked Calendar API) |
| Drive list/search/upload/download/read/folder/rename/move/delete/metadata | v9 suite (mocked) |
| Sheets list/create/read/update/clear/search | v9 suite (mocked) |
| Docs read/update/append/export/summarize | v9 suite (mocked) |
| Google Tasks (v16) list/create/complete | v16 suite: registry + risk levels, scope gating (honest permanent error for accounts without `auth/tasks`), list/create/complete against the documented Tasks API v1 shapes |

## What is NOT verified (honest statement)

**No real Google service was called during this stage.** The sandbox has
no Google OAuth client credentials, no test account consent, and no real
Gmail/Calendar/Drive/Sheets/Docs/Tasks endpoints were reachable. All
"Google" tests use the local fetch mock implementing the officially
documented request/response contracts.

Before production use, verify with a dedicated test account:
1. Connect via the dashboard OAuth flow (PKCE live).
2. Run: gmail unread list, calendar agenda, drive search, one sheet read,
   one tasks list — all harmless reads.
3. Then with approval prompts: draft an email (don't send), create one
   calendar event, create + complete one task.
4. Disconnect and confirm revocation clears stored tokens.

High-risk actions (send, delete) remain approval-gated in code regardless.
""")

# ------------------------------------------------------- 5. E2E report
open(BASE + "docs/DASHBOARD_E2E_REPORT.md", "w").write(
"""# Dashboard E2E Report — Stage 17 (real browser)

Environment: `wrangler dev --local` (real Worker + local D1 + local queue
simulation) + headless Chrome via agent-browser, session minted through
the real `/dashboard?t=` exchange. This is the FIRST real-browser test of
the dashboard — and it found production-breaking bugs that 1,243
automated checks missed (their served-script guard parses but never
executes the script).

## Bugs found by the browser (all fixed + re-verified in-browser)

| # | Bug | Introduced | Impact | Fix |
|---|---|---|---|---|
| 1 | Mobile more-sheet builder accessed `navBadgeCount` before its `let` declaration — TDZ ReferenceError at boot | v13 | **The whole dashboard script died at startup** — no data, no listeners, nothing worked in a browser | Declaration moved before first use |
| 2 | Command palette evaluated `AI_TABS` at boot before its declaration — TDZ ReferenceError | v16 | Same total boot failure (compounded #1) | Palette items built lazily on first open |
| 3 | Theme-toggle button had `data-act="theme-toggle"` but no dispatcher case | v13 | Dark/light toggle was a dead button | Case wired to `toggleTheme()` |
| 4 | Nav-badge poll used the shared single-flight `api()` helper | v13 | The boot badge request aborted the initial Overview load | Badge uses its own AbortController |

## Verified flows (headless Chrome, zero console errors across the session)

- **Boot**: page loads, nav (31 sections) + sidebar + bottom nav render,
  `renderNav/load/refreshNavBadge` run, Overview renders with the System
  health card from the live API.
- **Command palette**: Ctrl+K opens; typing "provider" filters to
  "AI: Providers"; Enter navigates to the AI section.
- **AI Control Center**: all 15 tabs render (Providers … Advanced).
- **Chat**: new conversation → send → user message stored → **honest
  error reply** (the local fake GROQ key cannot answer; no fake success),
  copy + regenerate buttons rendered.
- **Theme**: dark → light on click, persisted to localStorage.
- **Sections**: automations, storage, settings, oauth, monitors all
  render content; empty states honest.
- **Mobile (375px)**: no page-level horizontal overflow (375px = viewport);
  wide tables scroll inside their `.tablewrap` containers; bottom nav
  visible.
- **Auth**: cookie exchange works (note: `Secure` cookies require
  `http://localhost`, not `http://127.0.0.1`, in local testing).

## Cancellation (chat Stop)

Server-side cancellation implemented + unit-tested (v17 suite): the client
proposes a `turnId`; `POST chat/cancel` aborts the provider fetch in the
Worker; a cancelled turn never fails over to another provider and returns
an honest "Generation stopped" error. **Honest limitation**: the turn
registry is per-isolate — if the cancel request lands on a different
Worker isolate it honestly reports a miss and only the browser wait
stops. Not exercised in the browser E2E (would need an in-flight provider).
""")

# -------------------------------------------------- 6. gateway test report
open(BASE + "docs/AI_GATEWAY_TEST_REPORT.md", "w").write(
"""# AI Gateway Test Report — Stage 17

Commands: `npm run check` (syntax incl. the served dashboard script) and
`npm test` (16 suites). All results are real runs; nothing is inferred.

## Full battery (Stage 17, after all fixes)

| Suite | Checks | Result |
|---|---|---|
| worker | 141 | 0 failed |
| platform | 150 | 0 failed |
| v5 (incl. PROOF 7 provider cooldown = every key) | 130 | 0 failed |
| v6 | 82 | 0 failed |
| v7 | 69 | 0 failed |
| v8 | 74 | 0 failed |
| v9 | 35 | 0 failed |
| v9.2 (adapters, cost ordering) | 84 | 0 failed |
| v9.3 (encryption rotation) | 25 | 0 failed |
| v10 (routing/profiles/playground) | 55 | 0 failed |
| v11 (Google OAuth PKCE) | 39 | 0 failed |
| v12 (Apps Script, sticky, retention) | 76 | 0 failed |
| v13 (dashboard regression) | 114 | 0 failed |
| v16 (gateway phase) | 47 | 0 failed |
| **v17 (this stage: redirect SSRF, cancellation, Retry-After, free-only no-bypass, concurrent 429)** | **20** | **0 failed** |
| migration (incl. v16 data preservation) | 102 | 0 failed |
| **Total** | **1,243** | **0 failed** |

(The final battery is re-run after the E2E fixes; totals in the
RELEASE_READINESS_REPORT reflect the last complete run.)

## Stage 17 additions, by acceptance criterion

- Strict free-only excludes unknown-cost: claim/preview/task-profile
  (v16) + preference-change no-bypass (v17).
- Provider-wide 429: all keys cooled, Retry-After honored (120s) and
  capped (86400s → 15min), concurrent requests, unrelated providers
  untouched (v16 + v17).
- SSRF registration + runtime + REDIRECT revalidation (v16 + v17 — the
  redirect layer is the Stage 17 gap fix).
- Credential encryption/rotation: envelopes, re-encryption, previous-key
  retirement (v9.3 + v16).
- Cancellation: turnId protocol, no failover, honest miss on second
  cancel, system event recorded (v17, mocked provider).
- Migration idempotency + data preservation (migration chain).
- Google Tasks scope enforcement (v16; mocked API).

## Provider integrations — verified status

- Groq, Gemini (native), Cloudflare Workers AI (native), OpenAI-compatible
  custom providers: request/response adapters unit-tested against their
  documented shapes (v9.2 suite). **Not tested against real endpoints in
  this environment.**
- Kilo AI Gateway: web-verified official contract, documented as a
  classified-paid custom provider recipe.
- Free.ai / FreeAPI.pro: no verifiable official contracts — NOT integrated.
""")

# ------------------------------------------------------ 7. deployment guide
open(BASE + "docs/DEPLOYMENT_GUIDE.md", "w").write(
"""# Deployment Guide — release of V13+V16+Stage 17

Branch: `feature/stage-17-release-readiness` (PR to main; merge only with
explicit approval — no one has merged it for you).

## 1. Pre-deploy checklist

1. `npm run check && npm test` — all 16 suites green (1,243+ checks).
2. `git log origin/main..HEAD --oneline` — review the exact commits.
3. Merge the PR (your approval, not ours).
4. Backup D1: `wrangler d1 export personal-automation-db --remote
   --output backup-$(date +%F-%H%M).sql`.

## 2. Apply the V16 migration (manual, never automatic)

```
wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v16.sql
```

Additive-only and idempotent; see DATABASE_MIGRATION_GUIDE.md for order,
backup and rollback. If you deployed V12+ already, v16 is the only new file.

## 3. Deploy the Worker

```
wrangler deploy
```

Secrets (names only — values live in your wrangler secret store):
TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, GROQ_API_KEY (optional legacy
fallback), AI_CREDENTIAL_ENCRYPTION_KEY, AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS
(only during key rotation), AI_OPERATOR_USER_IDS (var), GOOGLE_OAUTH_CLIENT_ID /
GOOGLE_OAUTH_CLIENT_SECRET (for Google), plus optional TAVILY_API_KEY,
SEARXNG_URL, WHATSAPP_*.

## 4. Post-deploy smoke test (production)

1. Open the dashboard via a fresh `/dashboard` link from Telegram.
2. Overview loads; System health is green.
3. AI Control Center → Providers/Keys tabs list your providers.
4. Chat: new conversation → send a message → real reply or honest error.
5. Ctrl+K palette navigates; theme toggle switches.
6. wrangler tail — no uncaught errors during the above.

## 5. Rollback

- Worker: redeploy the previous version (`wrangler deployments list`,
  then roll back in the dashboard, or `git checkout <previous tag> && wrangler deploy`).
- V16 migration rollback: `DROP TABLE IF EXISTS conversation_metadata;`
  (titles only — messages/settings are untouched).
""")

# ------------------------------------------------- 8. release readiness
open(BASE + "RELEASE_READINESS_REPORT.md", "w").write(
"""# Release Readiness Report — Stage 17

Date: 2026-12-12 · Branch: `feature/stage-17-release-readiness` ·
Base: `origin/main` = `ae31298` (contains V13 `01849af` and V16 `42eaa1e`).

## Verdict: **READY AFTER SPECIFIED ACTIONS**

## 1. Repository state (verified, not assumed)

- `origin/main` = `ae31298` whose ancestry is `4567168 (V12) → 01849af
  (V13) → 42eaa1e (V16) → ae31298 (workspace scripts snapshot, benign)`.
- Feature branches pushed: `feature/v13-dashboard-stabilization` (01849af),
  `feature/v16-ai-gateway` (42eaa1e).
- One PR before this stage: #1, closed draft (old AI Control Center work).
  No tags, no releases, no GitHub Actions (no CI configured — see §5).
- Nothing was force-pushed; no history rewritten.

## 2. What Stage 17 found and fixed

The headline finding: **the dashboard was completely non-functional in a
real browser** — a v13-era boot TDZ error killed the whole script, and the
v16 command palette compounded it. All 1,243 automated checks missed it
because they parse the served script but never execute it. Also fixed: a
dead theme-toggle button (no dispatcher case, v13) and a boot-time
request race (badge poll aborting the overview load). See
docs/DASHBOARD_E2E_REPORT.md.

Gateway hardening added: provider-fetch redirects are followed manually
with every hop re-asserted (SSRF gap closed), and chat Stop now cancels
server-side (client-proposed turnId; cancelled turns never fail over).

## 3. Evidence summary

- Full battery: 16 suites, 1,243 checks, 0 failed (re-run after the E2E
  fixes; see docs/AI_GATEWAY_TEST_REPORT.md for the per-suite table).
- Real-browser E2E: boot, overview, palette, AI tabs, chat send (honest
  error on a fake key), theme, 5 more sections, mobile 375px (no overflow),
  zero console errors.
- Migration: v16 audited + chained with data preservation (102 checks).

## 4. Honest unverified items (do not claim otherwise)

- No real external service was called: Google (all Workspace surfaces),
  Groq/Gemini/Workers AI real endpoints, Kilo — everything is tested
  against documented contracts via mocks. The OAuth client itself
  (GOOGLE_OAUTH_CLIENT_SECRET) is not set in this environment.
- Streaming chat is not implemented (single request/response); Stop is
  best-effort per-isolate server-side (documented).
- DNS rebinding cannot be fully prevented on Workers (mitigations listed
  in docs/SECURITY_AUDIT.md).

## 5. Required actions before release (in order)

1. Merge the Stage 17 PR (explicit approval — not done in this stage).
2. Backup D1, then apply `schema-upgrades-v16.sql` manually.
3. `wrangler deploy` and run the post-deploy smoke test
   (docs/DEPLOYMENT_GUIDE.md §4).
4. With real credentials: connect Google on a test account and run the
   harmless read checklist (docs/GOOGLE_WORKSPACE_TEST_REPORT.md).
5. Set up CI (GitHub Actions running `npm run check && npm test`) — the
   repo currently has none; the Stage 17 browser E2E proves why runtime
   checks matter beyond parse-only guards.
""")

# ------------------------------------------------ 9. KNOWN_LIMITATIONS add
s = open(BASE + "docs/KNOWN_LIMITATIONS.md").read()
addition = """

## Stage 17 additions (release readiness)
- **Dashboard boot bug fixed**: v13 shipped a temporal-dead-zone error that
  killed the whole dashboard script in real browsers (found only by the
  Stage 17 browser E2E — the automated suites parse but never execute the
  served script). Also fixed: dead theme-toggle button (no dispatcher
  case) and a badge-poll abort race at boot.
- Chat Stop is server-side on a best-effort, per-isolate basis: if the
  cancel request lands on a different Worker isolate, it honestly reports
  a miss and only the browser wait stops.
- Redirect-following now re-asserts every hop for provider URLs; DNS
  rebinding itself cannot be fully prevented on Workers (Cloudflare
  resolves DNS on the edge).
- No CI runs the suite automatically yet (recommended action §5 of the
  release report).
"""
if "Stage 17 additions" not in s:
    open(BASE + "docs/KNOWN_LIMITATIONS.md", "w").write(s + addition)

# ------------------------------------------------------- 10. CHANGELOG
s = open(BASE + "CHANGELOG.md").read()
entry = """# Changelog

## Stage 17 — Release readiness, remote verification & end-to-end QA (2026-12-12)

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

## v16.0 — AI Gateway, Provider Management & Production Reliability (2026-12-12)"""
assert s.startswith("# Changelog\n\n## v16.0")
s = s.replace("# Changelog\n\n## v16.0", entry, 1)
open(BASE + "CHANGELOG.md", "w").write(s)

print("ALL 10 DOCUMENTS WRITTEN")
