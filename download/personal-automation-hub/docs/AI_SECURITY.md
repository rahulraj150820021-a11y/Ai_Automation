# AI Control Center Security

## Authentication and authorization

- The dashboard is session-authenticated (single-use link tokens minted via
  `/dashboard` in Telegram; sessions expire and can be revoked — Security
  Center).
- Every mutating AI endpoint requires the operator role
  (`AI_OPERATOR_USER_IDS`) and CSRF (`X-Hub-CSRF`), exactly like the rest of
  the dashboard. Non-operators receive 403 without side effects.

## Credential handling

- Keys are encrypted with AES-256-GCM before D1 storage (envelope
  `v1:<iv>:<ciphertext+tag>`); decryption happens only in the request path.
- Responses return masked hints (`gsk_••••••••7x2p`) — never plaintext, never
  the envelope.
- Request logs store credential IDs and masked hints only; the log API
  response is tested to contain no envelope or plaintext key material.
- Rotation: `AI_CREDENTIAL_ENCRYPTION_KEY` + `_PREVIOUS` + the v9.3
  re-encryption migration (`/rotate_keys confirm` or the dashboard
  Advanced tab). Rows neither key can decrypt are reported and left in place.

## Network safety

- Custom provider base URLs must be `https://`; requests go through the
  gateway's fetch with timeouts and response-size caps.
- The playground and task profiles route through the SAME eligibility checks
  as production traffic — they cannot reach excluded providers, bypass
  quotas, or override the strict free-only policy.
- The playground never executes tools suggested by a model.

## Audit

Every mutation writes `ai_provider_audit` (key added/tested/updated, provider
added, routing changed, quota updated, task profile set, favorite toggled,
multi-model config changed, credentials re-encrypted) with actor, target ids
and counts — never secret values.

## Input validation

Server-side closed allowlists: routing strategies, provider kinds, task
profile keys, model name patterns, numeric ranges (priority 0-1000, tokens,
temperature 0-2, multi-model caps clamped to hard ceilings). The client-side
forms mirror these; the server never trusts them.

## Known limits

- No per-provider custom headers (so no proxy auth headers) — documented, not
  silently ignored.
- Rate limiting of dashboard API calls follows the existing global dashboard
  rate limits; there is no per-endpoint AI quota on dashboard mutations beyond
  operator auth.
