# AI Gateway

Provider-independent, free-only AI access layer. Nothing in the hub
talks to Groq directly anymore — everything goes through the gateway.

## Layers

1. **Task router** — `resolveModelForTask(env, task)` maps tasks
   (chat, reasoning, coding, research, summarization, translation,
   document, vision, transcription, embeddings) to a model:
   - vision → `GROQ_VISION_MODEL` only (never a text-only model; if
     unset, image requests are refused with an honest message)
   - transcription → `GROQ_STT_MODEL` (default `whisper-large-v3-turbo`,
     Groq free tier)
   - everything else → `GROQ_MODEL` (default `openai/gpt-oss-120b`)
2. **Credential router** — priority + round-robin selection of
   dashboard-managed AES-256-GCM-encrypted keys (one atomic
   `UPDATE … RETURNING` claim; no read-modify-write race), with the
   `GROQ_API_KEY` secret as the legacy fallback.
3. **Policy layer** — free-only strict mode (default): providers labeled
   `paid` are excluded; a provider answering **402** is labeled paid,
   auto-disabled and alerted (Rule 1: never silently send users to a
   paid service). `FREE_ONLY_STRICT=false` opts out (not recommended).
4. **Circuit breakers** — 3 consecutive provider-level failures open the
   provider's circuit for 60s; after the cooldown the router probes it
   again (half-open); a success closes it.
5. **Quota guard** — per-key `daily_request_limit` (cooldown until
   00:00 UTC), 429 `Retry-After` honored, **never** retried on another
   key of the same provider (only a genuinely separate provider takes
   over), failover bounded to 3 credentials per request.

## Capability registry

`ai_model_catalog.capabilities` (populated from provider `/models`
responses during key tests, conservative defaults otherwise: unknown
models are text-only). `getModelCapabilities` is the single source of
truth for "can this model see images / audio?" — vision requests check
it before any model call.

## Model selection rules (Phase 23)

- Never send images to text-only models (enforced, tested).
- Never send audio to models without transcription support (STT uses
  the dedicated Whisper endpoint).
- Unknown providers remain selectable but flagged in `/ai_status`
  until you verify their free terms.
- Token usage counts only provider-reported values (never invented);
  daily soft/hard budgets are enforced in `groqChat`.

## Telegram

`/ai` `/ai_status` `/ai_models` `/ai_usage` `/ai_health` `/ai_route`
`/ai_failovers` `/ai_keys` `/ai_test confirm` (operator).

## Cost policy

Estimated cost is displayed as $0 **only** when every active provider is
labeled `free`. Unknown providers are shown as "unverified" in
`/ai_status` — verify their free terms in PROVIDERS.md before trusting
them. Paid fallback is impossible in strict mode.
