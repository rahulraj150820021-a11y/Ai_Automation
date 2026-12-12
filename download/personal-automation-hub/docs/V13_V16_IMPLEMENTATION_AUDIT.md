# V13 / V16 Implementation Audit — Stage 17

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
