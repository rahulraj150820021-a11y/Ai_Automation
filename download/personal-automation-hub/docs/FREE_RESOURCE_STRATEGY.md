# Free Resource Strategy — v9.1

Goal: run the whole hub inside free tiers, with a low-cost fallback path. Detail per
platform is in `FREE_TIER_LIMITS.md`; this document is the strategy.

## Current free-tier posture

| Resource | Free budget posture | How the code stays inside it |
|---|---|---|
| Cloudflare Workers | 100k req/day (free) | chat replies answer directly; long work goes to Queues, not request retries |
| Cloudflare D1 | 5 GB storage, free daily reads/writes | covering indexes; bounded tables (chat windows delete raw messages, audit pruned at 90 days, probabilistic cleanup of events/metrics/old backups) |
| Cloudflare Queues | free allocation | batched consumer (`handleQueueBatch`), retries with backoff + DLQ instead of re-enqueue storms |
| Cron | free | one 5-minute trigger drives everything; work is dispatched, not done inline |
| Groq | free tier rate limits | credential router rotates multiple keys, per-purpose token caps (`maxCompletionTokens`), 200-token router calls instead of guessing, failures disable a key instead of hammering it |
| SearXNG | self-hosted / free instances | limit-parameterized queries (5–8 results), zero-result honesty (no retries) |
| Google APIs | free Gmail/Calendar/Drive/Docs scopes | native-first adapter, refresh-before-use (no wasted auth round trips) |
| TTS | self-hosted (Kokoro / Indic-TTS) | optional — voice replies stay text until configured (`VOICE.md`) |

## Strategy rules (implemented)

1. **Prefer free local compute** — file parsing, zip/PDF/DOCX extraction and indexing all
   run inside the Worker; no external parsing service.
2. **Rotate before you pay** — multiple dashboard-managed keys per provider; the router
   rotates on quota signals and prefers lower-priority keys for cheap purposes.
3. **Cost-aware key preference (v9.2)** — with `preferFree` ON (default, dashboard AI
   Routing), same-priority keys whose model is KNOWN free (operator-flagged provider or
   OpenRouter `:free` id) are tried before cost-unknown ones. `modelPriceClass` never
   guesses: an unpriced model stays "unknown" and is simply not preferred.
4. **Cap every model call** — purpose-specific `maxCompletionTokens`; router decisions
   are tiny; research synthesis is capped; conversation context is windowed (16 recent
   messages, max 8 memories) so prompt size stays flat.
5. **Never pay for silence** — honest "no sources found" / "not configured" replies
   instead of retry loops; zero-result searches do not trigger retries.
6. **Verification without model spend (v9.2)** — the fact-check pipeline is mechanical
   text matching (no extra model calls), so trust improves at ₹0.
7. **Bounded storage** — every append-only table has a pruner (chat windows, audit log,
   events/metrics/backups via probabilistic cleanup; inbound_events is capped by the
   same routine care — query it with the event_name index when reviewing).

## Low-cost fallback (optional, config-only)

- Add a paid OpenAI-compatible provider key in the dashboard (OpenRouter etc.) at
  **priority higher than the free keys**; the failover path uses it only when free keys
  are exhausted — no code change.
- Raise `free_tier`-flagged provider budgets in AI Routing when you accept the cost.

## What is deliberately NOT done

- No scraping around provider limits, no assumption that free services are unlimited.
- No per-token price table in a currency — "cost" is expressed as free (explicit
  signals only) vs unknown, never a guessed number — see `docs/KNOWN_LIMITATIONS.md`.
