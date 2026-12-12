# AI Routing Engine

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


## Sticky task assignments + conversation models (v12)

Routing picks the cheapest suitable key per request — but a task should
not hop models mid-flight. Two persistence layers keep it stable:

**Task assignments (recurring tasks).** The first AI request of a task
ID (e.g. `briefing:telegram:12345`, a plan run id) records its
`provider_id` + `model` in `ai_task_assignments` (policy `sticky`).
Later requests of the SAME task reuse that provider+model first. When
the assigned provider becomes unavailable (rate limit, auth, outage),
the request fails over and the switch is recorded in
`ai_assignment_history` with the reason (`fallback: rate_limited`, …) —
nothing rotates silently. Reset an assignment from
AI Control Center → Advanced → Sticky task assignments.

**Conversation models.** Every chat remembers the provider+model that
answered it (`conversation_model_prefs`). Users can pin a chat to a
provider; a pin is tried first, and when the pinned provider is down the
request falls back — the pin itself is never changed silently; the
fallback is recorded and alerted instead.

Priority order: **pinned conversation model → sticky task assignment →
task-type profile → strategy rotation.** Free-only policy, quotas,
circuit breakers and the daily token budget always apply on top.

Usage attribution: every request event in `ai_usage_events` now carries
`task_id` and `conversation_key`, so per-task and per-chat spend is
visible in Request Logs.
