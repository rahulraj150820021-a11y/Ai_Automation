# Quota and Limit Management

## Layers (all enforced server-side, per request)

1. **Daily token budgets** (global): soft limit warns, hard limit refuses —
   AI Control Center → AI Routing.
2. **Provider daily quotas** (AI Control Center → Quotas): `daily_request_limit`
   and `daily_token_limit` per provider; a provider that exceeds a limit is
   paused (`quota_state='exhausted'`) until 00:00 UTC. No key rotation can
   bypass a paused provider.
3. **Per-credential daily request limit**: an exhausted key gets a cooldown
   until 00:00 UTC and the router moves on.
4. **Rate limits**: a 429 sets the key's `rate_limit_reset_at` and the whole
   provider is skipped for that request (never bypassed with another key of
   the same provider).
5. **Circuit breakers**: repeated provider failures open the circuit for a
   cooldown, then half-open probes.

Quota usage is counted from `ai_usage_events` in a single pass before the
request; updates use conditional SQL. Concurrent requests cannot exceed a hard
limit by more than one in-flight request per isolate (documented bound, not an
atomic ledger).

## What is displayed

Quota tab: per-provider limits, current state (ok / paused), and the audit
trail of changes. Unknown quota is never displayed as "unlimited" — a provider
without configured limits is labeled `unlimited (not configured)`, distinct
from verified unlimited.

## Not supported yet

Monthly quotas, spending limits (requires verified pricing — see
`AI_MODEL_MANAGEMENT.md`), per-credential token quotas, and maximum
concurrent requests. These are documented as deferred, not simulated.
