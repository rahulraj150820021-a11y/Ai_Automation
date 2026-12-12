# Security Audit — Stage 17

Scope: the AI Gateway, dashboard, Google integration and storage paths,
audited at commits `01849af` (V13) + `42eaa1e` (V16) plus the Stage 17
hardening on `feature/stage-17-release-readiness`.

## AI Gateway

| Control | Finding | Evidence |
|---|---|---|
| Strict free-only | Only `free_tier = 'free'` serves in all 3 enforcement paths; unknown-cost never treated as free | v16 + v17 suites |
| Routing preferences vs policy | `preferFree`/strategy changes cannot bypass free-only | v17 suite |
| Provider 429 | Cools every key of the provider (≤15 min or Retry-After); sibling-key rotation cannot evade; unrelated providers untouched | v16 + v17 suites (incl. concurrent) |
| SSRF — registration | IP literals, private/reserved hosts, odd ports, URL credentials blocked | v16 suite (5 rejection cases) |
| SSRF — runtime | Stored base URLs re-validated before every request (DB-tamper defense) | v16 suite |
| SSRF — redirects | Provider fetches follow redirects manually; every hop re-asserted; infinite-redirect loops terminated ("too many redirects" → provider_error, honest failover) | v17 suite (blocked metadata + cred-URL redirects, followed safe redirect) |
| Credential encryption | AES-256-GCM, fresh 12-byte IV per encryption, auth-tag verified on decrypt, versioned envelope | v9.3/v16 suites |
| Key rotation | Current + `AI_CREDENTIAL_ENCREPTION_KEY_PREVIOUS`... (see SECURITY.md) `ai/keys/reencrypt` migrates all credentials; previous key retirable after | v16 suite |
| Secrets in logs/responses | Credential rows never return key material; masked hints only; audit events carry ids, not secrets | worker/v10/v16 suites; E2E API observation |

## Dashboard & sessions

- Session: 64-hex token, only its SHA-256 hash stored; short-lived
  HttpOnly `Secure; SameSite=Strict` cookie exchanged from the one-time
  link token. 401s surface an honest "session expired" state (E2E
  verified through the login page).
- CSRF: every mutating dashboard API requires the `X-Hub-CSRF` header;
  cross-origin writes fail it (platform suite).
- Operator gating: provider/classify/reencrypt/playground etc. are
  operator-only (v10/v16 suites).
- Model output is NEVER trusted as HTML: escape-first markdown renderer
  (XSS suite checks raw `<script>` escaping; https-only links).

## Google

- PKCE + state validation, exact-token scope matching, AES-encrypted
  tokens at rest (v11 suite). Real-service flows remain unverified in
  this environment (see GOOGLE_WORKSPACE_TEST_REPORT.md).

## Honest limitations

- DNS rebinding cannot be fully prevented on Workers (DNS resolves on
  Cloudflare's edge; no API exposes the resolved IP). Mitigations: IP
  literals blocked, private hostname patterns blocked, redirect targets
  re-asserted, Workers cannot reach link-local metadata from the edge.
- Server-side chat cancellation is per-isolate best-effort (documented);
  the browser abort always works.
