# Providers (free-only compatibility matrix)

Verify every term yourself before relying on a provider — this table
records what the hub assumes and where it is configured.

| Provider | Default label | Evidence used | Notes |
| --- | --- | --- | --- |
| Groq | `free` | documented free tier at signup, rate limited, no card required | STT (Whisper large-v3-turbo) + chat; re-verify current terms |
| OpenAI | `unknown` | chat API requires payment information | NOT auto-selected in strict mode; label it yourself after verification |
| Custom / self-hosted | `unknown` | you add it via the dashboard (OpenAI-compatible base URL) | any https endpoint; label it in the dashboard |
| Local (Ollama, llama.cpp) | `unknown` | your own machine | must be reachable via https (tunnel); see Phase 36 notes below |

## Labels

- `free` — verified free allowance, no card, rate limits respected.
- `unknown` — selectable but flagged in `/ai_status` until verified.
- `paid` — excluded from routing in strict mode; set automatically on
  a 402 response (alert raised, reason recorded, re-enable manually
  only after re-verification).

## Before adding a provider (checklist)

1. Genuinely free allowance? (not just a trial)
2. Payment information required?
3. Does the free allowance expire?
4. Rate limits and quotas?
5. Permitted for your usage?
6. Supports the models you need (chat / vision / audio)?

Record the answers when you label the provider — you are the auditor.

## Self-hosted / local inference (Phase 36)

Workers cannot reach `localhost`. To use Ollama/llama.cpp/Faster-Whisper
as a provider: run it on your machine behind an authenticated https
tunnel (or on a small always-on host), then add it as a custom provider
in the dashboard with its base URL. The hub talks OpenAI-compatible
chat to it. Local STT/TTS endpoints are configured separately
(`VOICE_TTS_BASE_URL`). Never expose a model server without
authentication (SECURITY.md).
