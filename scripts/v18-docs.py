#!/usr/bin/env python3
"""Stage 18 documentation: troubleshooting, E2E report, readiness update,
limitations update."""

BASE = "/home/z/my-project/download/personal-automation-hub/"

# ------------------------------------------------ 1. troubleshooting guide
open(BASE + "docs/DASHBOARD_TROUBLESHOOTING.md", "w").write(
"""# Dashboard Troubleshooting — the permanent Loading-screen class

## Symptom (reported against production)

The dashboard opens but stays on `Loading…` forever, sometimes with no
visible error. The browser console shows a `ReferenceError`.

## Confirmed root cause (verified in a real browser)

The served inline script DIED during top-level initialization. Every
automated suite passed because they PARSE the served script but never
EXECUTE it — a parse succeeds even when a later statement would throw at
runtime.

Two temporal-dead-zone (TDZ) defects, both shipped to production:

1. **v13 (`01849af`)**: the mobile More-sheet builder read `navBadgeCount`
   before its `let` declaration → `Cannot access 'navBadgeCount' before
   initialization` at boot → the whole script aborted → no nav, no
   listeners, no `load()`, eternal `Loading…`.
2. **v16 (`42eaa1e`)**: the command palette evaluated `AI_TABS` at boot,
   before its declaration — the same total boot failure, compounding #1.

Secondary defects found by the same browser E2E: a dead theme-toggle
button (v13: `data-act="theme-toggle"` had no dispatcher case) and a
boot-time race (the badge poll aborted the initial Overview request
through the shared single-flight controller).

## The fixes (Stage 17 `33034ed` + Stage 18)

| Fix | Where |
|---|---|
| `navBadgeCount` declared before the More-sheet builder | `src/dashboard-html.js` (Stage 17) |
| Palette items built lazily (AI_TABS access deferred to first open) | `src/dashboard-html.js` (Stage 17) |
| Theme-toggle dispatcher case wired | `src/dashboard-html.js` (Stage 17) |
| Request architecture: `api()` never aborts anything; the section load owns a controller + epoch; background polls/actions/chat are independent; late stale responses are discarded | `src/dashboard-html.js` (Stage 18) |
| Distinct user-facing error states with directly-bound Retry/Refresh (works even if click delegation failed) | `src/dashboard-html.js` (Stage 18) |
| 30s bounded navigation timeout — a hung request becomes a `Request timed out` state, never eternal loading | `src/dashboard-html.js` (Stage 18) |
| Startup watchdog (12s) + window `error` / `unhandledrejection` capture: a silent init failure renders `Unexpected dashboard error` with the preserved message | `src/dashboard-html.js` (Stage 18) |

## How to diagnose a future Loading-screen report

1. Open the browser devtools console. A TDZ/ReferenceError means a
   top-level initializer is broken — the v18 suite
   (`npm test`, `local-tests/v18-tests.mjs`) executes the real served
   script in a DOM stub and catches exactly this class.
2. No console error? Check the network tab:
   - `/dashboard/api/...` returning 401 → the Session-expired state
     should render (generate a new `/dashboard` link).
   - 429 → the Rate-limited state (wait; the limit is 20/min per user by
     default, configurable via `DASHBOARD_RATE_LIMIT_MAX` for private
     test deployments).
   - Request pending forever → the 30s navigation timeout now converts
     it to `Request timed out` + Retry.
3. Still Loading with no request in flight → the 12s watchdog renders a
   diagnostic state with the preserved error message.
4. Reproduce locally: `npm run e2e` boots `wrangler dev --local` and
   drives headless Chrome through 30 scenarios + 6 viewports.

## What NOT to do

- Do not wrap initializers in try/catch to hide ordering bugs — fix the
  order (that is what v18's execution test enforces).
- Do not remove the CSRF header, the Secure cookie or the rate limiter
  to make pages load — they never caused this class of failure.
""")

# ------------------------------------------------------- 2. E2E report
open(BASE + "docs/DASHBOARD_E2E_REPORT.md", "w").write(
"""# Dashboard E2E Report — Stage 18 (real browser)

**Environment**: `wrangler dev --local` (real Worker runtime, local D1,
local queue simulation) + headless Chrome via agent-browser. A real
session token was minted into the local D1 (telegram:77001, operator);
conversations were seeded for history tests. Re-run anytime with
`npm run e2e`.

## Results

**40 passed, 0 failed, 3 NOT TESTED** (honest exclusions, see below).
Full machine-generated table: `local-tests/artifacts/browser-e2e-report.md`;
screenshots for all six viewports: `local-tests/artifacts/e2e-*.png`.

### Verified scenarios (the 30 mandated + sub-checks)

1. Dashboard opens (title, cookie exchange through the real `/dashboard?t=` flow).
2. Loading screen disappears.
3. Overview renders real API data (System health card).
4. **All 31 navigation sections** switch and render (no error states).
5. AI Control Center opens.
6. **All 15 AI tabs** render content.
7. Command palette opens via Ctrl+K.
8. Palette filters commands while typing.
9. Palette Enter navigates to the selection.
10. Theme toggles dark↔light with the correct button label.
11. Theme persists across reload (localStorage).
12–14. Mobile (375/390/430): More sheet opens, closes, bottom-nav
   section switching works.
15. Global search runs and renders the search section.
16. Chat section opens.
17. New conversation creation works.
18. **Seeded conversation history renders from real D1 data**.
19. Send flows to the real pipeline; with the local fake provider key it
   surfaces an HONEST error bubble (never a fake reply).
20. Error state visible in chat after send.
21. Offline produces the `Network problem` state; **Retry recovers** once
   back online.
22. Chat Stop control exists (server-side cancellation proven by the v17
   unit suite: the mock provider observes the abort; locally the
   fast-failing turn ends first).
23. Expired session shows the dedicated relink state (live 401).
24. Unknown endpoint returns the honest 404 envelope.
26. Rapid section switching lands on the final section (stale responses
   discarded — the epoch guard works in a real browser).
27. Concurrent `Promise.all` API requests complete without cancelling
   each other.
28. Browser reload boots cleanly.
29. No horizontal overflow at **1440/1280/1024/375/390/430**.
30. Screenshots captured for all six viewports.

### Console & network

Zero uncaught browser exceptions and zero console errors across the
entire run (verified after every scenario group).

### NOT TESTED in the browser (honest, with reasons and coverage)

| Item | Reason | Coverage |
|---|---|---|
| Send with a mocked AI provider (success reply) | The SSRF guard intentionally blocks local/mock provider URLs; a real provider key cannot exist in the sandbox | v13/v17 unit suites (mocked provider success path) |
| API 500 state | No production endpoint can be forced to 500 externally | v18 unit suite (server/rate-limited/network/timeout/401/envelope states) |
| Network timeout | Requires a deliberately hanging endpoint | v18 unit suite (30s bounded navigation timeout → `Request timed out` + Retry) |

### A note on the rate limiter

The first full E2E run was deliberately rate-limited (429) after ~20
section requests — the per-user limiter working as designed. The E2E now
raises it in the LOCAL test env only via `DASHBOARD_RATE_LIMIT_MAX`
(appended to the gitignored `.dev.vars`); the production default (20/min
per user) is unchanged.
""")

# --------------------------------------------------- 3. readiness update
s = open(BASE + "RELEASE_READINESS_REPORT.md").read()
update = """# Release Readiness Report — Stage 18 update

**Stage 18 verdict: READY AFTER SPECIFIED ACTIONS — the dashboard
loading-screen defect is permanently fixed and browser-verified.**

## What Stage 18 established and fixed (branch feature/stage-17-release-readiness, on top of 33034ed)

- **Root cause confirmed in a real browser** (not assumed): the v13
  `navBadgeCount` TDZ and the v16 `AI_TABS` TDZ each aborted the entire
  served script at boot — the dashboard could never render in a browser
  while all parse-only checks passed. Stage 17 fixed the declarations;
  Stage 18 adds the missing safety net: the v18 suite EXECUTES the real
  served script in a DOM stub and FAILS against the defective origin/main
  (proven in the suite) — this class cannot silently return.
- **Request-cancellation architecture rebuilt**: no global single-flight
  controller; the section load owns a controller + epoch (stale
  responses discarded, rapid switching verified in a real browser);
  background badge/health polls, form actions and concurrent
  Promise.all() calls never cancel each other (browser-verified);
  30s bounded navigation timeout; chat keeps its per-turn controller
  with server-side cancellation (v17).
- **Failure-resistant startup**: distinct user-facing states (network /
  rate-limited / server / timeout / session-expired / API / unexpected
  exception), directly-bound Retry + Refresh (no inline handlers — the
  platform CSP-style rule still holds), a 12s startup watchdog and
  window error/unhandledrejection capture that surfaces silent init
  failures with the preserved message.
- **Evidence**: v18 suite 37/37 (including the defective-main regression
  proof); browser E2E 40 passed / 0 failed / 3 honest NOT TESTED across
  six viewports; full battery 17 suites all green; `npm run e2e` is now a
  committed, repeatable script.

## Deployed-version status (honest)

The sandbox has no Cloudflare authentication (`wrangler whoami`: not
authenticated), so the live Worker's version **cannot be verified from
here**. Given the reported production symptom (stuck on Loading), the
deployed Worker almost certainly predates the Stage 17 fixes. Deploying
is a two-command operation for the repository owner:

```
wrangler deploy
wrangler d1 execute personal-automation-db --remote --file=schema-upgrades-v16.sql
```

(the migration only if V16 was not applied yet; see
docs/DATABASE_MIGRATION_GUIDE.md). No secrets are required from the
sandbox to do this — it must run from an authenticated environment.

## Required actions (unchanged from Stage 17 unless noted)

1. Merge Stage 17+18 into main (approved this stage — done in Git; see
   the commit list) and push.
2. Deploy the Worker + apply the V16 migration (commands above).
3. Run the post-deploy smoke test (docs/DEPLOYMENT_GUIDE.md §4).
4. Verify Google with real credentials (docs/GOOGLE_WORKSPACE_TEST_REPORT.md).
5. Set up CI running `npm run check && npm test` (+ optionally
   `npm run e2e`) — Stage 18 proves execution beats parsing.

---

# Release Readiness Report — Stage 17 (previous, retained)

"""
assert s.startswith("# Release Readiness Report — Stage 17")
s = update + s[len("# Release Readiness Report — Stage 17"):]
open(BASE + "RELEASE_READINESS_REPORT.md", "w").write(s)

# -------------------------------------------------- 4. known limitations
s = open(BASE + "docs/KNOWN_LIMITATIONS.md").read()
addition = """
## Stage 18 additions (dashboard loading-screen repair)
- The dashboard has no URL/history routing: a reload returns to
  Overview (state is per-visit); the browser back button leaves the app.
  Adding hash routing is a future enhancement, not a repair.
- The browser E2E (`npm run e2e`) needs the agent-browser CLI and Chrome
  locally installed; three scenarios are honestly NOT TESTED in the
  browser (mocked-AI success, forced 500, hanging endpoint) — each is
  covered by unit suites (v13/v17/v18) and documented in
  docs/DASHBOARD_E2E_REPORT.md.
- `DASHBOARD_RATE_LIMIT_MAX` (new) raises the per-user dashboard rate
  limit for private test deployments only; production default stays at
  20/min per user. The global cap and the D1-failure in-memory fallback
  remain at the fixed constants.
- Server-side chat cancellation remains best-effort per-isolate (v17):
  a cancel landing on a different Worker isolate reports an honest miss.
"""
if "Stage 18 additions" not in s:
    open(BASE + "docs/KNOWN_LIMITATIONS.md", "w").write(s + addition)

print("4 DOCUMENTS WRITTEN")
