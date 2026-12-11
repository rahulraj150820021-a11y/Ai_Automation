# Security Audit — v9.1

**Scope:** full codebase at commit `0844ae5` · **Result:** no critical or high findings.
All checks below are enforced in code and covered by named test suites (768/768 green).

## Authentication & sessions

- Telegram webhook requires the secret token on every update — `worker-tests` (141).
- Operator allowlist (`OPERATOR_IDS`); non-operators are rejected — `worker-tests`.
- Dashboard: one-time link token → D1 session (`dashboard_sessions`, SHA-256 token hash),
  12-hour expiry, `HttpOnly; Secure; SameSite=Strict; Path=/` cookie — `v8-tests` (74).
- CSRF: no ambient authentication exists (cookie is SameSite=Strict and every link entry
  requires a fresh single-use token), so cross-site requests cannot carry a session.

## Credential handling

- No secrets in code or history (scanned working tree + full `git log -p` this session;
  only obvious test placeholders like `ghp_verysecrettoken123456` in fixtures exist).
- Provider keys, integration tokens and Google refresh tokens are AES-256-GCM encrypted
  in D1; the dashboard shows masked hints only; decrypted values never reach the frontend
  — `v5-tests` (130, "Fail closed" + masking checks), `v8-tests`.
- Google OAuth uses PKCE S256; state rows expire; tokens refresh before use — `v8-tests`.

## Injection & untrusted content

- SQL: every query is parameterized (`prepare().bind()`); no string interpolation of user
  input into SQL anywhere in `src/`.
- XSS: dashboard output passes through `esc()`; tool/plan text is length-capped — `v8-tests`.
- Prompt injection: tool and research outputs enter the model as untrusted data; runtime
  gates (risk levels, approval tokens, rate limits) do not depend on prompts. A
  prompt-injected request hits the same approval gate as a user-typed one — `v9-tests` (35).
- Files: strict MIME allowlist + size caps; zip-based formats parsed defensively — `v6-tests`.

## Network & execution safety

- SSRF: `src/hardening.js` blocks private/reserved IP literals, localhost and metadata
  endpoints before any fetch, and re-validates on redirect; renderers apply the same
  blocking — `v9-tests`.
- Tool allowlist: only registered `ACTION_REGISTRY` tools execute; disabled tools refuse
  to run even from approved plans — `v7-tests` (69).
- High-risk tools (`gmail_send` etc.) are excluded from the v9 router entirely and only
  run inside plans whose recipient/subject/body were fixed at approval time — `v9-tests`.
- Timeouts on every action (`withTimeout`) and every fetch (`fetchWithTimeout`) — `v7-tests`.

## Abuse prevention & audit

- Rate limits: 20 msgs/min per user, 120/min global, D1-backed — `worker-tests`.
- Unified `action_log` (v9.1): router tools, plan steps and runs, email sends (both paths),
  research runs — with user, action type, target, success, minimal metadata. Email bodies
  and message texts are never logged (asserted by test) — `v9-tests`.
- 90-day audit retention; memory writes have their own `memory_audit` trail; sensitive
  values are refused by `containsSensitiveData` — `v8-tests`.

## Findings & residual risks

| Severity | Finding | Disposition |
|---|---|---|
| Low | Groq key in `GROQ_API_KEY` env var bypasses D1 rotation (legacy path, still quota-tracked) | documented; dashboard-managed keys are the recommended path |
| Low | Browser automation external service trust: SSRF guard applies, but the service itself must be trusted | documented in `docs/KNOWN_LIMITATIONS.md` |
| Info | Same-owner single-user design: no per-user data isolation needed (operator allowlist is the boundary) | by design |

**Live checks still to run after deployment** (see `docs/OPERATIONS_RUNBOOK.md` §7): real
webhook secret enforcement over the internet, Google consent screen, live key tests.
