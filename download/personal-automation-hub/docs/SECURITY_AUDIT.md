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
| Low | Browser automation external service trust: SSRF guard applies to every goto/extract target and the service URL itself, but the service must be trusted to block private IPs too (defense in depth, documented) | documented in `docs/KNOWN_LIMITATIONS.md` |
| Info | Same-owner single-user design: no per-user data isolation needed (operator allowlist is the boundary) | by design |

## v9.2 additions (audited with the same rigour)

- **Events webhook** (`POST /events/<token>`): token is a Worker secret (≥ 32 chars)
  compared in constant time; the endpoint answers 401 when unconfigured (fail-closed),
  405 on non-POST, 413 over 16 KB, 400 on bad JSON/missing event names; the token is
  never echoed; payloads are stored truncated (≤ 5 keys, 200-char strings); dispatch is
  idempotent per client `eventId`; every receipt is audited in `action_log` (ids and
  counts only). 21 checks in `v9.2-tests.mjs`.
- **Browser actions**: step grammar is a closed allowlist (goto/click/type/submit/
  extract, ≤ 12 steps, selector ≤ 200 chars, value ≤ 500 chars); every goto URL passes
  `assertSafeExternalUrl` (private/reserved IP blocking); the registry tool is HIGH
  risk → router-excluded and approval-gated like `gmail_send`; the Worker never executes
  a browser itself. 19 checks in `v9.2-tests.mjs`.
- **Cost-aware routing** is operator-scoped (dashboard-only, audit-logged via
  `credentialAudit`); price classes never guess — "unknown" stays unknown.
- **Fact-check pipeline** is pure text processing over already-fetched, already
  SSRF-guarded source data — no new network surface.

**Live checks still to run after deployment** (see `docs/OPERATIONS_RUNBOOK.md` §7b):
run `node scripts/live-verify.mjs` — 11 areas including the events endpoint's
fail-closed behaviour and dashboard API auth enforcement over the real internet.

## v12 additions (Apps Script connector, retention)

- **Apps Script protocol security**: per-connection secrets encrypted at
  rest; HMAC-SHA256 over `ts|action|args` with ±5 min window + monotonic
  replay guard; signature in the JSON body (Apps Script cannot read
  headers); action allowlist enforced on BOTH sides (deployment registry
  + hub `apps_script_functions` rows, discovered functions start
  disabled); SSRF-safe endpoint validation (https + script.google.com
  Web App paths only, no credentials in URLs); 25 s / 32 KB / 512 KB
  bounds; high-risk functions require explicit confirmation; call/fail
  stats + audit events per execution. Regression-tested with an
  independent reimplementation of the template verifier (bad signature,
  replay, stale timestamp, unknown action, cross-deployment secret
  separation).
- **Retention safety**: per-category policies with hard floors; security
  audit events and conversations OFF by default; active jobs, pending
  approvals and credentials never eligible; bounded batched deletes.
- **Routing transparency**: sticky task assignments and conversation
  model pins are visible in the dashboard, and every provider/model
  switch is recorded with its reason.

## v11 additions (Google OAuth repair)

- **PKCE fixed end-to-end**: verifier + challenge from ONE generated
  pair, `S256` method, single-use state (10-min TTL, bound to the
  platform user), replay and expiry rejected — all regression-tested.
- **Callback HTML escaping**: the attacker-controlled `error` parameter
  (and every dynamic value) is escaped at a single point; XSS regression
  test posts a script payload and asserts the escaped form.
- **Exact scope matching**: substring matching that could let
  `calendar.readonly` satisfy `auth/calendar` is replaced by normalized
  exact-token comparison; missing scopes are reported canonically.
- **No token leakage**: access/refresh tokens are AES-256-GCM encrypted
  at rest, never returned to the dashboard (masked views only), never
  logged; tested at every response.
- **Structured secret-free errors**: stage-based OAuth error codes with
  actionable text; connection attempts audited.
- **Refresh hardening**: concurrent refreshes deduplicated per account
  (in-flight guard); refresh responses never overwrite the stored
  refresh token; invalid_grant marks the account expired and raises a
  reconnection alert.

## v10 additions (AI Control Center)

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

## v9.3 additions (encryption-key rotation, completed)

- **Fixed (HIGH, latent):** `decryptSecretWithKey` ignored its `encryptionKey`
  argument and always derived the AES key from `AI_CREDENTIAL_ENCRYPTION_KEY`,
  so the documented previous-key fallback was dead code — following the
  SECURITY.md rotation procedure would have made every stored API key
  unreadable after the deploy. The function now derives the key from the
  secret it is given (cached per secret). Regression test reproduces the
  exact defect (v9.3-tests, "decryptSecretWithKey honors its explicit key
  argument").
- **Re-encryption migration** (`reencryptAllCredentials`): completes a
  rotation by rewriting every stored key with the current key. Operator-only
  (dashboard `ai/keys/reencrypt` with operator + CSRF + confirm, or the
  `/rotate_keys confirm` Telegram command); audited via
  `ai_provider_audit` (`credentials_reencrypted` with total/migrated/
  unchanged/failed counts); idempotent; rows neither key can decrypt are
  reported with their id/name/reason and left untouched — never deleted,
  and no plaintext ever leaves the encryption boundary (results report
  counts only). 25 checks in `v9.3-tests.mjs`.
