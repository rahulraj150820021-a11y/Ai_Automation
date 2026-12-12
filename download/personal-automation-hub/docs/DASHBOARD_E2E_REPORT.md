# Dashboard E2E Report — Stage 17 (real browser)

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
