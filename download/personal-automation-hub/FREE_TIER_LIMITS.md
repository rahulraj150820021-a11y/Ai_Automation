# Free-tier limits and quotas

₹0 policy: hard stops BEFORE limits are exceeded; never rotate keys,
accounts or IPs to circumvent provider quotas.

## Cloudflare (free plan)

- Workers: 100,000 requests/day; 10 ms CPU per invocation (our measured
  pipeline: ~1.3 ms; file extraction of a 300 KB DOCX: ~16 ms — large
  files can exceed 10 ms CPU; the 5 MB cap and 20 MB decompression bound
  keep this rare, but keep the free Workers 10 ms limit in mind for big
  documents).
- Cron triggers: five per account (the hub uses one: */5).
- D1: 5 GB storage total; 5 million rows read/day (our full chat
  pipeline touches a handful of rows).
- Queues: free consumer included with limits; DLQ configured.

## Groq (verify current terms before relying on them)

- Chat: free tier with per-model rate limits (the hub enforces your
  configured daily request/token caps, 429 cooldowns, no same-provider
  retry on quota errors).
- Whisper large-v3-turbo STT: free tier, rate limited.

## Other services

- Tavily: free tier, monthly credits — /search and research only.
- Jina Reader: free, unauthenticated, rate limited — used only as the
  page-extraction fallback (direct fetch first).
- Your self-hosted TTS/Kokoro: your hardware, no service limits.

## How the hub enforces all this (tested)

- Dashboard-stored per-provider daily request/token limits, applied at
  90% (configurable PROVIDER_QUOTA_SAFETY_MARGIN).
- Exhausted provider → paused + alerted, auto-resumed at UTC reset.
- Per-key daily request limits; 429 Retry-After honored.
- Daily token budget (soft/hard).
- Emergency stop: instant, global, resumable.
- Quota display in /usage and the dashboard always labels estimates —
  providers that do not expose usage APIs are never shown as exact.
