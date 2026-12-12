# Dashboard E2E Report — Stage 18 (real browser)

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
