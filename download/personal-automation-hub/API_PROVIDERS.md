# AI providers — verified status

Rule 1: strictly free infrastructure. "Free" below means the provider
offered a genuine free allowance with no card required at the time this
was written — re-verify before relying on it; the hub labels unknowns
and disables 402-responding providers automatically.

| Provider | Status in the hub | Free tier (verify yourself) | Notes |
| --- | --- | --- | --- |
| Groq | Built in, default | Yes — rate limited, no card at signup | chat (gpt-oss-120b default), Whisper STT; free tier re-check advised |
| OpenAI | Registered, label `unknown` | Chat API requires payment info | NOT auto-selected in strict mode; label only after verifying |
| Custom OpenAI-compatible | Add via dashboard | You verify | any https base URL + key; label free/paid yourself |
| Local (Ollama/llama.cpp) | Add via dashboard | Free (your hardware) | must be reachable via authenticated https tunnel |
| NVIDIA NIM / SambaNova / Mistral / Requesty / LLM7 / OpenCode Zen / Google AI Studio | NOT integrated | — | evaluated: none documented a stable, card-free, personal-use free tier suitable as a mandatory dependency at audit time; integrate via the custom-provider flow only after you verify current terms (PROVIDERS.md checklist) |
| Cloudflare Workers AI | NOT integrated | requires Workers paid plan for reliable use | revisit if your plan changes |
| Tavily (search, not chat) | Optional (TAVILY_API_KEY) | free tier | web search only |
| Jina Reader (r.jina.ai) | Built-in fallback | free, no key, rate limited | page text extraction only |
| Self-hosted TTS | Optional | free | Kokoro-82M / Indic-TTS on your machine |

A model being free does not mean every endpoint of its provider is free
— the capability registry treats unknown models as text-only and never
sends images/audio to unverified models.

## Cost controls actually enforced (tested)

1. Strict mode excludes `paid` providers (default on).
2. 402 responses auto-disable the provider + alert.
3. Per-provider daily request/token hard stops (dashboard-configurable,
   0.9 safety margin) pause a provider BEFORE the allowance is exceeded.
4. Per-key daily request limits.
5. Daily token budget with soft/hard stops.
6. Emergency stop pauses ALL AI work instantly.
7. No paid fallback exists anywhere in the code.
