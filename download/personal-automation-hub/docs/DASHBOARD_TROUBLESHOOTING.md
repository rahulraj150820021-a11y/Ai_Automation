# Dashboard Troubleshooting — the permanent Loading-screen class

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
