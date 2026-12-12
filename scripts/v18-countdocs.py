#!/usr/bin/env python3
"""Stage 18: update count documents + CHANGELOG."""
BASE = "/home/z/my-project/download/personal-automation-hub/"

def patch(path, pairs, required=True):
    p = BASE + path
    t = open(p).read()
    for old, new in pairs:
        if old not in t:
            if required: raise SystemExit(f"MISSING in {path}: {old[:70]!r}")
            continue
        t = t.replace(old, new)
    open(p, "w").write(t)
    print(f"patched {path}")

patch("docs/TESTING_REPORT.md", [
    ("**Stage 17 branch `feature/stage-17-release-readiness` · Date 2026-12-12 · Result: 1,243 passed, 0 failed, 0 skipped (16 suites: +v17 suite 20 checks, migration suite grew to 102 with v16 data preservation). Plus the first real-browser E2E pass (4 production bugs found and fixed — see DASHBOARD_E2E_REPORT.md).**",
     "**Stage 18 branch `feature/stage-17-release-readiness` · Date 2026-12-12 · Result: 1,280 passed, 0 failed, 0 skipped (17 suites: +v18 suite 37 checks — serves, EXECUTES and DOM-stub-boots the real dashboard script, proves the defective origin/main fails). Plus the repeatable real-browser E2E suite (`npm run e2e`): 40 passed, 0 failed, 3 honest NOT TESTED across 6 viewports.**"),
])

patch("docs/IMPLEMENTATION_STATUS.md", [
    ("**Tests:** 1,243/1,243 green (16 suites) · **Date:** 2026-12-12 · **Branch:** feature/stage-17-release-readiness",
     "**Tests:** 1,280/1,280 green (17 suites) + browser E2E 40/0/3 · **Date:** 2026-12-12 · **Branch:** feature/stage-17-release-readiness"),
    ("**v9.2 84 · v9.3 25 · v10 55 · v11 39 · v12 76 · v13 114 · v16 47 · v17 20** · migration 102 = **1,243 passed, 0 failed, 0 skipped**.",
     "**v9.2 84 · v9.3 25 · v10 55 · v11 39 · v12 76 · v13 114 · v16 47 · v17 20 · v18 37** · migration 102 = **1,280 passed, 0 failed, 0 skipped**."),
])

patch("docs/MASTER_PROJECT_AUDIT.md", [
    ("**Codebase:** `worker.js` + 18 modules in `src/` (~23,400 lines) · **Tests:** 16 suites, 1,243/1,243 green + real-browser E2E",
     "**Codebase:** `worker.js` + 18 modules in `src/` (~23,500 lines) · **Tests:** 17 suites, 1,280/1,280 green + real-browser E2E (40/0/3)"),
    ("| **Total** | **1,243 passed, 0 failed** |",
     "| **Total** | **1,280 passed, 0 failed** |"),
])

s = open(BASE + "CHANGELOG.md").read()
entry = """# Changelog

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

## Stage 17 — Release readiness, remote verification & end-to-end QA (2026-12-12)"""
assert s.startswith("# Changelog\n\n## Stage 17 — Release readiness")
s = s.replace("# Changelog\n\n## Stage 17 — Release readiness", entry, 1)
open(BASE + "CHANGELOG.md", "w").write(s)
print("CHANGELOG updated")
