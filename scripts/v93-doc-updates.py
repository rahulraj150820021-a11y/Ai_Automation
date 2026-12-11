#!/usr/bin/env python3
"""v9.3 doc updates: counts 858->883, 9->10 suites, defect + fix notes."""
import re

BASE = "/home/z/my-project/download/personal-automation-hub/"

def patch(path, pairs):
    p = BASE + path
    s = open(p).read()
    for old, new in pairs:
        assert old in s, f"MISSING in {path}: {old[:70]!r}"
        s = s.replace(old, new)
    open(p, "w").write(s)
    print(f"patched {path}")

# ---- MASTER_PROJECT_AUDIT.md ----
patch("docs/MASTER_PROJECT_AUDIT.md", [
    ("**Codebase:** `worker.js` + 16 modules in `src/` (~19,600 lines) · **Tests:** 9 suites, 858/858 green",
     "**Codebase:** `worker.js` + 16 modules in `src/` (~19,900 lines) · **Tests:** 10 suites, 883/883 green"),
    ("| **Total** | **858 passed, 0 failed** |",
     "| **Total** | **883 passed, 0 failed** |"),
    ("""1. **No critical or high-severity defects.** The battery is 858/858 green on the v9.2 branch
   (9 suites, up from 768 across 8).""",
     """1. **One high-severity latent defect found and fixed (v9.3).** `decryptSecretWithKey`
   ignored its key argument, so the documented encryption-key rotation
   (`AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS`) was dead code — rotating the secret
   would have made every stored API key unreadable. Fixed with a regression test
   plus the missing re-encryption migration (`reencryptAllCredentials`,
   `/rotate_keys`, dashboard `ai/keys/reencrypt`). The battery is 883/883 green
   on the v9.3 branch (10 suites, up from 768 across 8 at v9.1)."""),
])

# ---- TESTING_REPORT.md ----
patch("docs/TESTING_REPORT.md", [
    ("**v9.2 branch (from `main` @ `3563cec`) · Date 2026-12-11 · Result: 858 passed, 0 failed, 0 skipped.**",
     "**v9.3 branch (from `main` @ `6db215f`) · Date 2026-12-11 · Result: 883 passed, 0 failed, 0 skipped.**"),
    ("scheduler, security, and regression categories are all covered across the 9 suites.",
     "scheduler, security, and regression categories are all covered across the 10 suites."),
])

# ---- IMPLEMENTATION_STATUS.md ----
patch("docs/IMPLEMENTATION_STATUS.md", [
    ("**Tests:** 858/858 green (9 suites) · **Date:** 2026-12-11",
     "**Tests:** 883/883 green (10 suites) · **Date:** 2026-12-11"),
    ("**v9.2 84** · migration 93 = **858 passed, 0 failed, 0 skipped**.",
     "**v9.2 84 · v9.3 25** · migration 93 = **883 passed, 0 failed, 0 skipped**."),
])

# ---- KNOWN_LIMITATIONS.md ----
patch("docs/KNOWN_LIMITATIONS.md", [
    ("All external integrations are mock-tested (858 checks);",
     "All external integrations are mock-tested (883 checks);"),
])

# ---- FINAL_PRODUCTION_AUDIT.md ----
patch("docs/FINAL_PRODUCTION_AUDIT.md", [
    ("**v9.2 branch (from `main` @ `3563cec`) · 858/858 checks green (9 suites) · Date 2026-12-11.**",
     "**v9.3 branch (from `main` @ `6db215f`) · 883/883 checks green (10 suites) · Date 2026-12-11.**"),
    ("- **Locally tested:** everything — 858/858 across 9 suites.",
     "- **Locally tested:** everything — 883/883 across 10 suites."),
])
print("ALL DOCS PATCHED")
