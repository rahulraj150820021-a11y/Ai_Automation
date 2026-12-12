# AI Provider Setup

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


## Optional gateways researched in v16 (verified contracts only)

### Kilo AI Gateway — VERIFIED, supported as a custom provider
- Official docs: https://kilo.ai/docs/gateway — unified OpenAI-compatible API.
- Base URL: `https://ai-gateway.kilo.ai/api/v1` (OpenAI `/chat/completions` shape).
- Auth: API key (`Authorization: Bearer …`), per-request/per-token metered billing.
- Setup: AI Control Center → Providers → add (name: Kilo, base URL above, kind:
  openai) → add your API key in the API Keys tab → **classify pricing as paid**
  (or unknown until you verify your plan). It is metered — never classify it
  free, and strict free-only mode will exclude it until you verify a free tier
  from official pricing.

### Free.ai — NOT INTEGRATED (no verifiable contract)
Searches surface no official API documentation for a service named "Free.ai";
per the project rule ("do not integrate an endpoint whose actual contract
cannot be verified") it is not integrated.

### FreeAPI.pro — NOT INTEGRATED (unverifiable, not freeapi.app)
No official API contract could be verified. Do not confuse it with
freeapi.app, an unrelated open-source practice-data API hub. Community
gateways with anonymous endpoints are exactly the class this project
refuses to trust blindly.
