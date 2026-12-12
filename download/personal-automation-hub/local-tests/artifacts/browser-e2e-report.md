# Dashboard Browser E2E Report — Stage 18

Date: 2026-12-12T10:08:43.845Z · Environment: wrangler dev --local (port 8791) + headless Chrome (agent-browser)
Session: real token minted into local D1 (platform telegram:77001).

| # | Scenario | Status | Detail |
|---|---|---|---|
| 1 | Dashboard opens with the correct title | PASS | Personal Automation Hub — Control Center |
| 2 | The loading screen disappears and content renders | PASS |  |
| 3 | Overview renders real data (System health card) | PASS |  |
| 4 | All 31 navigation sections switch and render | PASS | failed:  |
| 5 | AI Control Center opens | PASS |  |
| 6 | All 15 AI tabs render content | PASS | tabs=15, empty: , current=ai |
| 7 | Command palette opens via Ctrl+K | PASS |  |
| 8 | Palette filters commands while typing | PASS |  |
| 9 | Palette Enter navigates to the selected command | PASS |  |
| 10 | Theme toggles dark↔light with the correct label | PASS | light -> dark, label="☀ Light mode" |
| 11 | Theme persists across reload | PASS | expected dark, got dark |
| 15 | Global search runs and renders the search section | PASS |  |
| 16 | Chat section opens | PASS |  |
| 17 | New conversation creation works | PASS |  |
| 18 | Seeded conversation history renders (real D1 data) | PASS | hello seeded conversationseeded reply from stage 18⧉↻ |
| 19 | Send flows to the pipeline; with no real provider it surfaces an HONEST error (no fake reply) | PASS |  |
| 19.5 | Send with a mocked AI provider (success reply) — NOT TESTED in the browser | NOT TESTED | the SSRF guard intentionally blocks local mock provider URLs; success path covered by v13/v17 unit s |
| 20 | Error state visible in chat (loading observed during send, honest error after) | PASS |  |
| 21 | Offline produces a 'Network problem' state; Retry recovers once back online | PASS | netErr=true retry=true |
| 22 | Chat Stop control exists; server-side cancellation of the provider fetch is proven by the v17 suite (mock observes the abort); in-browser a fast local failure ends the turn first | PASS |  |
| 23 | Expired session shows the dedicated relink state | PASS |  |
| 24 | Unknown endpoint returns the honest 404 envelope | PASS | true |
| 24.5 | API 500 response state — NOT TESTED in the browser | NOT TESTED | no production endpoint can be forced to 500 externally; the state machine is covered by the v18 unit |
| 25 | Network timeout — NOT TESTED in the browser (requires a hanging endpoint) | NOT TESTED | bounded 30s navigation timeout + 'Request timed out' state verified in the v18 unit suite |
| 26 | Rapid section switching lands on the final section (stale responses discarded) | PASS | landed=true stable=true |
| 27 | Concurrent Promise.all API requests complete without cancelling each other | PASS | true |
| 28 | Browser reload boots the dashboard cleanly to Overview | PASS |  |
| 29 | No horizontal overflow at 1440×900 | PASS | 1440px vs 1440px |
| 29 | No horizontal overflow at 1280×800 | PASS | 1280px vs 1280px |
| 29 | No horizontal overflow at 1024×768 | PASS | 1024px vs 1024px |
| 29 | No horizontal overflow at 375×720 | PASS | 375px vs 375px |
| 12 | Mobile more sheet opens at 375px | PASS |  |
| 13 | Mobile more sheet closes at 375px | PASS |  |
| 14 | Mobile bottom-nav section switching works at 375px (bottom nav visible: true) | PASS |  |
| 29 | No horizontal overflow at 390×844 | PASS | 390px vs 390px |
| 12 | Mobile more sheet opens at 390px | PASS |  |
| 13 | Mobile more sheet closes at 390px | PASS |  |
| 14 | Mobile bottom-nav section switching works at 390px (bottom nav visible: true) | PASS |  |
| 29 | No horizontal overflow at 430×932 | PASS | 430px vs 430px |
| 12 | Mobile more sheet opens at 430px | PASS |  |
| 13 | Mobile more sheet closes at 430px | PASS |  |
| 14 | Mobile bottom-nav section switching works at 430px (bottom nav visible: true) | PASS |  |
| 30 | Screenshots captured for all 6 viewports | PASS |  |

**RESULT: 40 passed, 0 failed, 3 not tested (honest exclusions documented above).**
