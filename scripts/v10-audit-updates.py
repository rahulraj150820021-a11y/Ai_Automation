#!/usr/bin/env python3
"""v10 CHANGELOG + audit doc updates."""
BASE = "/home/z/my-project/download/personal-automation-hub/"

def patch(path, pairs, mode="rep"):
    p = BASE + path
    s = open(p).read()
    for old, new in pairs:
        assert old in s, f"MISSING in {path}: {old[:70]!r}"
        s = s.replace(old, new)
    open(p, "w").write(s)
    print(f"patched {path}")

# ---- CHANGELOG ----
s = open(BASE + "CHANGELOG.md").read()
entry = """# Changelog

## v10.0 — AI API Control Center + mobile dashboard (2026-12-12)

**942 automated checks** across eleven suites (new: v10-tests, 55 checks;
migration 93 → 97). **Mobile-verified** in a real browser at 320/375/390/430/
768/1280 px: no horizontal overflow, bottom navigation, grouped More sheet,
44px touch targets, 16px inputs (no iOS zoom), collapsible panels.

- **Fixed a HIGH-severity pre-existing defect**: the served dashboard's inline
  script has been a SyntaxError since v6 (a `\\"` escape inside the backtick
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

## v9.3 — encryption-key rotation, completed (2026-12-11)"""
assert s.startswith("# Changelog\n\n## v9.3")
s = s.replace("# Changelog\n\n## v9.3", entry, 1)
open(BASE + "CHANGELOG.md", "w").write(s)
print("CHANGELOG updated")

# ---- audit docs: counts + defect note ----
patch("docs/MASTER_PROJECT_AUDIT.md", [
    ("**Codebase:** `worker.js` + 16 modules in `src/` (~19,900 lines) · **Tests:** 10 suites, 883/883 green",
     "**Codebase:** `worker.js` + 16 modules in `src/` (~20,800 lines) · **Tests:** 11 suites, 942/942 green"),
    ("| **Total** | **883 passed, 0 failed** |",
     "| **Total** | **942 passed, 0 failed** |"),
    ("""1. **One high-severity latent defect found and fixed (v9.3).**""",
     """1. **Two high-severity latent defects found and fixed (v9.3 + v10).**"""),
    ("""   plus the missing re-encryption migration (`reencryptAllCredentials`,
   `/rotate_keys`, dashboard `ai/keys/reencrypt`). The battery is 883/883 green
   on the v9.3 branch (10 suites, up from 768 across 8 at v9.1).""",
     """   plus the missing re-encryption migration (`reencryptAllCredentials`,
   `/rotate_keys`, dashboard `ai/keys/reencrypt`). v10 then found the served
   dashboard script had been a SyntaxError since v6 (template-escaping bug —
   the dashboard was non-interactive HTML); fixed with a served-script
   regression test, browser-verified at six widths. The battery is 942/942
   green on the v10 branch (11 suites, up from 768 across 8 at v9.1)."""),
])

patch("docs/TESTING_REPORT.md", [
    ("**v9.3 branch (from `main` @ `6db215f`) · Date 2026-12-11 · Result: 883 passed, 0 failed, 0 skipped.**",
     "**v10 branch (from `main` @ `801ef00`) · Date 2026-12-12 · Result: 942 passed, 0 failed, 0 skipped.**"),
    ("scheduler, security, and regression categories are all covered across the 10 suites.",
     "scheduler, security, and regression categories are all covered across the 11 suites."),
])

patch("docs/IMPLEMENTATION_STATUS.md", [
    ("**Tests:** 883/883 green (10 suites) · **Date:** 2026-12-11",
     "**Tests:** 942/942 green (11 suites) · **Date:** 2026-12-12"),
    ("**v9.2 84 · v9.3 25** · migration 93 = **883 passed, 0 failed, 0 skipped**.",
     "**v9.2 84 · v9.3 25 · v10 55** · migration 97 = **942 passed, 0 failed, 0 skipped**."),
    ("# Implementation Status — v9.3",
     "# Implementation Status — v10"),
    ("**Branch:** `feature/v9.3-key-rotation` (from `main` @ `6db215f`)",
     "**Branch:** `feature/v10-control-center` (from `main` @ `801ef00`)"),
])

patch("docs/KNOWN_LIMITATIONS.md", [
    ("All external integrations are mock-tested (883 checks);",
     "All external integrations are mock-tested (942 checks);"),
])

patch("docs/FINAL_PRODUCTION_AUDIT.md", [
    ("**v9.3 branch (from `main` @ `6db215f`) · 883/883 checks green (10 suites) · Date 2026-12-11.**",
     "**v10 branch (from `main` @ `801ef00`) · 942/942 checks green (11 suites) · Date 2026-12-12.**"),
    ("- **Locally tested:** everything — 883/883 across 10 suites.",
     "- **Locally tested:** everything — 942/942 across 11 suites; the mobile dashboard additionally verified in a real browser (320→1280 px, no overflow, no console errors)."),
])

patch("docs/SECURITY_AUDIT.md", [
    ("""## v9.3 additions (encryption-key rotation, completed)""",
     """## v10 additions (AI Control Center)

- **Operator + CSRF on every new mutation**: task profiles, favorites,
  playground, multi-model config, provider add, key update, quota updates —
  same gate as the existing key endpoints (tested: non-operator 403).
- **Served-script integrity**: the v6 template-escaping bug that shipped a
  SyntaxError in the dashboard's inline JS (dead, non-interactive UI) is
  fixed, and a regression test now parses the exact served script on every
  run — a whole class of silent frontend breakage is now caught.
- **Playground safety**: one capped real call through the same gateway and
  eligibility checks as production (strict free-only, quotas, circuit
  breakers); no tools execute; secrets never returned (masked hints only).
- **Request logs leak guard**: the log API is tested to contain no
  credential envelope or plaintext key material.

## v9.3 additions (encryption-key rotation, completed)"""),
])
print("ALL AUDIT DOCS PATCHED")
