# AI Gateway Test Report — Stage 17

Commands: `npm run check` (syntax incl. the served dashboard script) and
`npm test` (16 suites). All results are real runs; nothing is inferred.

## Full battery (Stage 17, after all fixes)

| Suite | Checks | Result |
|---|---|---|
| worker | 141 | 0 failed |
| platform | 150 | 0 failed |
| v5 (incl. PROOF 7 provider cooldown = every key) | 130 | 0 failed |
| v6 | 82 | 0 failed |
| v7 | 69 | 0 failed |
| v8 | 74 | 0 failed |
| v9 | 35 | 0 failed |
| v9.2 (adapters, cost ordering) | 84 | 0 failed |
| v9.3 (encryption rotation) | 25 | 0 failed |
| v10 (routing/profiles/playground) | 55 | 0 failed |
| v11 (Google OAuth PKCE) | 39 | 0 failed |
| v12 (Apps Script, sticky, retention) | 76 | 0 failed |
| v13 (dashboard regression) | 114 | 0 failed |
| v16 (gateway phase) | 47 | 0 failed |
| **v17 (this stage: redirect SSRF, cancellation, Retry-After, free-only no-bypass, concurrent 429)** | **20** | **0 failed** |
| migration (incl. v16 data preservation) | 102 | 0 failed |
| **Total** | **1,243** | **0 failed** |

(The final battery is re-run after the E2E fixes; totals in the
RELEASE_READINESS_REPORT reflect the last complete run.)

## Stage 17 additions, by acceptance criterion

- Strict free-only excludes unknown-cost: claim/preview/task-profile
  (v16) + preference-change no-bypass (v17).
- Provider-wide 429: all keys cooled, Retry-After honored (120s) and
  capped (86400s → 15min), concurrent requests, unrelated providers
  untouched (v16 + v17).
- SSRF registration + runtime + REDIRECT revalidation (v16 + v17 — the
  redirect layer is the Stage 17 gap fix).
- Credential encryption/rotation: envelopes, re-encryption, previous-key
  retirement (v9.3 + v16).
- Cancellation: turnId protocol, no failover, honest miss on second
  cancel, system event recorded (v17, mocked provider).
- Migration idempotency + data preservation (migration chain).
- Google Tasks scope enforcement (v16; mocked API).

## Provider integrations — verified status

- Groq, Gemini (native), Cloudflare Workers AI (native), OpenAI-compatible
  custom providers: request/response adapters unit-tested against their
  documented shapes (v9.2 suite). **Not tested against real endpoints in
  this environment.**
- Kilo AI Gateway: web-verified official contract, documented as a
  classified-paid custom provider recipe.
- Free.ai / FreeAPI.pro: no verifiable official contracts — NOT integrated.
