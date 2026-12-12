#!/usr/bin/env python3
"""v10 documentation: 7 new AI docs + CHANGELOG + audit doc updates."""
import os
BASE = "/home/z/my-project/download/personal-automation-hub/"
os.makedirs(BASE + "docs", exist_ok=True)

def write(path, content):
    open(BASE + path, "w").write(content)
    print(f"wrote {path} ({len(content.splitlines())} lines)")

# ---------------------------------------------------------------------
write("docs/AI_API_CONTROL_CENTER.md", """# AI API Control Center

The AI API Control Center is the "AI Control Center" section of the authenticated
dashboard (`/dashboard` → AI Control Center). It consolidates every AI provider,
key, model, routing, quota, usage and testing control into 15 tabs. Every tab is
backed by real backend endpoints — there are no decorative controls.

## Tabs

| Tab | What it does | Endpoints |
|---|---|---|
| Overview | Live metrics: providers, keys, discovered models, today/month usage, failovers, routing summary | `GET ai/overview` |
| Providers | Provider registry, add custom OpenAI-compatible / Gemini-native / Workers-AI providers, health cards | `GET ai/health`, `POST ai/providers` |
| API Keys | Add/test/enable/disable/quarantine/delete encrypted keys, priorities | `GET ai/keys`, `POST ai/keys`, `ai/keys/test`, `ai/keys/status`, `ai/keys/update`, `ai/keys/delete` |
| Model Explorer | Discovered models per provider, search, favorites (★) | `GET ai/models`, `ai/favorites` |
| Model Config | Per-key default model + priority | `POST ai/keys/update` |
| AI Routing | Strategy, auto-rotation, prefer-free, daily token budgets, next-key preview | `GET/POST ai/routing` |
| Task Models | Per-task provider/model preferences consumed by the real router | `GET/POST ai/task-profiles` |
| Free Models | Only known-free models (flagged provider or `:free` id) — never guessed | `GET ai/models`, `ai/health`, `ai/favorites` |
| Quotas | Per-provider daily request/token limits | `POST ai/quota` |
| Usage Analytics | Token/request usage today and this month | `GET usage` |
| Request Logs | Filterable request log (provider, model, task, status) | `GET ai/logs` |
| Multi-Model | Caps for multi-model research (compare/consensus) | `GET/POST ai/multi-model` |
| Provider Health | Provider + key health, latency, rate limits | `GET ai/health` |
| Playground | One capped real call (300 tokens, no tools) | `POST ai/playground` |
| Advanced | Encryption-key re-encryption, policy floors | `POST ai/keys/reencrypt`, `GET ai/routing` |

## Mobile

The dashboard is mobile-first: a bottom navigation bar (Overview, AI Center,
Automations, Tasks, Activity, More) with a grouped full-section sheet, 44px
touch targets, 16px inputs (no iOS zoom), horizontally scrollable tab strips,
and collapsible panels. Verified with no horizontal overflow at 320/375/390/
430/768/1280 px.

## Honest limits (see docs/AI_ROUTING.md for details)

- Cost is shown as "Not available" until verified per-model pricing exists —
  it is never invented or guessed as zero.
- Model capabilities are only what providers report; unreported capabilities
  are not assumed.
- Custom providers support `kind` (openai / gemini_native / cloudflare_native),
  name and base URL — per-request custom headers and timeouts are not
  supported yet.
- The playground never executes tools suggested by a model.

## Related docs

`AI_PROVIDER_SETUP.md` · `AI_ROUTING.md` · `AI_MODEL_MANAGEMENT.md` ·
`AI_QUOTA_MANAGEMENT.md` · `AI_SECURITY.md` · `AI_TROUBLESHOOTING.md`
""")

# ---------------------------------------------------------------------
write("docs/AI_PROVIDER_SETUP.md", """# AI Provider Setup

## Built-in providers

`groq` (Groq) and `openai` (OpenAI) are seeded in the schema. Add a key in
AI Control Center → API Keys and it is immediately selectable by the router.

## Adding a custom provider (dashboard)

AI Control Center → Providers → "Add provider":

1. **Provider name** (2-40 chars).
2. **Base URL** — `https://` only. Server-side validated; the stored URL is
   normalized without a trailing slash. Requests go to `<base>/chat/completions`
   (OpenAI-compatible), `…:generateContent`-style native calls for
   `gemini_native`, or `/run/<model>` for `cloudflare_native`.
3. **API format** (`kind`): `openai` (OpenAI-compatible `/v1/chat/completions`),
   `gemini_native` (Google `generateContent` + `usageMetadata` mapping),
   `cloudflare_native` (Workers AI `/run/<model>`).

After adding the provider, add one or more API keys (API Keys tab). Test a key
with the Test button — one cheap request; the response also records any models
the provider lists into the model catalog.

## Provider flags the system maintains

- `status` / `last_checked_at` — updated by key tests.
- `free_tier` — a provider is marked `paid` automatically when a call returns
  an explicit paid/quota-payment error; `free` is operator-set. Never guessed.
- `circuit_state` — circuit breaker (`open` after repeated failures, half-open
  probes after the cooldown).
- `quota_state` — `exhausted` when a configured daily limit is hit; pauses the
  provider until 00:00 UTC.

## What is NOT supported yet

- Custom request headers per provider.
- Per-provider request timeouts (the global provider timeout applies).
- Deleting a provider from the dashboard (usage history is preserved by
  design; remove a provider by removing its keys — its records remain for
  audit). This is deliberate: historical usage and audit rows keep their
  provider references.

## Files

`src/gateway.js` (registry, encryption, routing, health), `schema-upgrades-v10.sql`
(v10 tables), `schema.sql` (full schema incl. `ai_providers`).
""")

# ---------------------------------------------------------------------
write("docs/AI_ROUTING.md", """# AI Routing Engine

Every AI request (chat, research, voice, vision, automation tools, playground)
goes through the same gateway: `groqChat()` → `groqChatWithCredentials()`
(managed keys) → `groqChatLegacy()` (the `GROQ_API_KEY` Worker secret fallback).

## Strategies (AI Control Center → AI Routing)

| Strategy | Ordering |
|---|---|
| `priority-rr` (default) | Priority tier first; within a tier, least-recently-used (round-robin). With auto-rotation OFF it degrades to strict-priority. |
| `strict-priority` | Best eligible key reused until it becomes ineligible — never rotated. |
| `free-first` | Known-free keys before priority tiers (implies the cost split even when "Prefer free" is OFF). |
| `lowest-latency` | Priority tier, then the fastest recorded average latency (untested keys last). |
| `lowest-cost` | Free/unknown cost split first, then priority + latency. |

The read-only "Next eligible key" preview uses the same eligibility and
ordering as the real claim — it shows what the router would pick next.

## Eligibility (all strategies)

Enabled, status `valid`/`untested`, rate-limit cooldown expired, provider
circuit breaker not open, provider quota not exhausted, strict free-only
policy respected (paid-class providers are excluded when strict).

## Free-only policy

`FREE_ONLY_STRICT` defaults to strict. Unknown-cost providers are NEVER treated
as free; a free model is never treated as unlimited (provider daily quotas and
credential request limits still apply). The dashboard cannot silently override
the policy — task profiles and the playground go through the same eligibility
checks.

## Task model profiles (v10)

`ai_task_profiles` stores per-task preferences (preferred provider, preferred
model, task-scoped free-only, max tokens, temperature). The runtime applies
them as a BIAS on the first credential claim of `groqChatWithCredentials`:
the preferred provider's key is tried first, its model is used, and a
`freeOnly` profile skips paid-class providers for that task. If the preferred
key is ineligible, the request falls back to normal routing. Profiles never
bypass quotas, circuit breakers, the strict policy or daily token budgets.

Defined tasks: chat, research, web_search, summarization, document, coding,
code_review, planning, goal_decomposition, translation, classification,
fact_check, vision, transcription, tts, image_gen, data_analysis, multi_eval.

## Fallback behavior

Per request: up to 3 credentials, excluding keys that already failed this
request and providers that returned a rate limit (a 429 never rotates to
another key of the same provider). Circuit breakers, per-key daily request
limits and provider quotas are enforced before each attempt. Every attempt
and failover is recorded (`ai_provider_failovers`, `ai_usage_events`,
`ai_provider_audit`).

## Cost accounting

Token counts are provider-reported. Estimated cost is "Not available"
(`null`) until verified per-model pricing exists; unknown pricing is never
displayed as zero (see `AI_MODEL_MANAGEMENT.md`).

## Not implemented (documented, not pretended)

Weighted round-robin, quality-first, capability-based and availability-based
strategies; per-request cost budgets. The five strategies above are the ones
with real orderings.
""")

# ---------------------------------------------------------------------
write("docs/AI_MODEL_MANAGEMENT.md", """# AI Model Management

## Discovery

Models are recorded in `ai_model_catalog` from real provider responses during
key tests (a test call also asks `/models` where supported). Nothing is
invented: a model appears only after the provider reported it, with a
`seen_at` timestamp.

## Model Explorer (AI Control Center → Model Explorer)

- Search across all discovered models.
- Per-provider collapsible lists with last-seen times.
- Favorites (★): stored in `ai_model_favorites`, audited. Favorites are a UI
  affordance only — they never influence routing.

## Model Config (AI Control Center → Model Config)

Each key serves requests with its default model; this tab edits a key's
default model and priority (`POST ai/keys/update`, operator-only). The
runtime layer on top is Task Models (per-task preferences, see
`AI_ROUTING.md`).

## Free models (AI Control Center → Free Models)

A model is listed as known-free ONLY when:

1. its provider is flagged `free` (operator-set, or auto-detected), or
2. the model id follows the OpenRouter `:free` convention.

Everything else is "unknown cost" — never guessed free, even if the name looks
free. Provider `paid` marking is automatic on explicit payment errors.

## Capabilities and pricing — honest state

The catalog stores `capabilities` as recorded from provider responses. There
is no per-model capability matrix (context windows, modality support, tool
calling) or verified pricing table yet. Consequences, honestly:

- The Free Models tab shows free/paid class, not per-model rate limits.
- Usage pages show provider-reported token counts, not costs.
- Model comparison in the playground compares two real responses side by
  side (same capped call), not spec sheets.

When verified capability/pricing metadata is added later, the schema
(`ai_model_catalog.capabilities`) and the routing engine's price-class logic
(`src/gateway.js`) are the places to extend.
""")

# ---------------------------------------------------------------------
write("docs/AI_QUOTA_MANAGEMENT.md", """# Quota and Limit Management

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
""")

# ---------------------------------------------------------------------
write("docs/AI_SECURITY.md", """# AI Control Center Security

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
""")

# ---------------------------------------------------------------------
write("docs/AI_TROUBLESHOOTING.md", """# AI Troubleshooting

## "Eligible keys: 0" but keys exist

Check each layer (AI Control Center → Provider Health):
1. Key disabled or status `invalid`/`quarantined` (API Keys tab → Test).
2. Rate-limit cooldown not expired (`Rate-limited until` shown).
3. Provider circuit open (repeated failures — wait out the cooldown or Test
   a key to start half-open probes).
4. Provider quota exhausted (Quotas tab — resets 00:00 UTC).
5. Strict free-only policy active and all eligible providers are paid-class.

## A task profile seems ignored

Profiles bias only the FIRST attempt; if the preferred key is ineligible the
request falls back to normal routing (check Request Logs for the provider that
actually served the request). A `freeOnly` profile skips paid providers for
that task only.

## Playground says "no eligible credential"

Same eligibility as production (see above). In strict free-only mode, paid
providers are excluded — that is the policy, not a bug.

## Key test fails with "could not be decrypted"

`AI_CREDENTIAL_ENCRYPTION_KEY` does not match the key that encrypted stored
credentials and no valid `AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` is set.
Restore the matching secret pair; if the old secret is lost, re-enter the keys
(stored keys cannot be recovered — by design).

## Dashboard buttons do nothing / page is static

Fixed in v10: the inline dashboard script had been served with a SyntaxError
since v6 (a template-escaping bug) which made the whole page non-interactive.
If you ever see a static dashboard again, open the browser console — a red
SyntaxError means the script is broken, not your session. A regression test
now parses the served script on every run.

## Models missing from the explorer

Models are recorded only from real provider responses during key tests. Run
Test on a key; models the provider lists appear with a `seen_at` timestamp.

## Multi-model research refuses

The mode needs at least two DIFFERENT models on valid, enabled keys, and the
multi-model config must be enabled with maxModels ≥ 2 (Multi-Model tab). The
hard per-task ceiling always applies on top.

## Useful commands

- `/ai` — routing summary; `/ai_test` — test keys; `/ai_route` — routing
  config + next key; `/rotate_keys confirm` — finish an encryption-key
  rotation; `/logs` — recent system events.
- `scripts/live-verify.mjs` (after deploy) — 11 verification areas.
""")

print("ALL 7 DOCS WRITTEN")
