# Known Limitations — v9.1

Honest boundaries of the current implementation. None are defects; each is a scoped
extension point. Statuses reference `docs/MASTER_PROJECT_AUDIT.md`.

1. **Per-vendor AI adapters (PARTIAL).** Groq is native; Gemini / OpenRouter / Cloudflare
   AI / HuggingFace connect through the OpenAI-compatible provider registry (`base_url`
   + key). Vendor-specific quirks (non-standard error shapes, bespoke auth) are not
   specially handled; standard OpenAI-compat behaviour is assumed.
2. **Cost-aware routing (PARTIAL).** Routing is priority/quota/health-aware; there is no
   per-token pricing table, so "cost" is expressed as key priority + free-tier flags.
3. **Fact-checking (PARTIAL).** Research enforces inline `[n]` citations and persists
   sources, but there is no independent claim-verification pipeline; the model's citation
   discipline is prompt-enforced, not mechanically checked.
4. **Event-triggered automations (PARTIAL).** Triggers are `once`/`schedule`; condition
   steps run inside flows. There are no inbound-webhook or external-event triggers.
5. **Parallel workflow branches (NOT IMPLEMENTED).** Plan execution is sequential with
   condition expansion (`EXPANDED_STEP_LIMIT`); branches cannot run concurrently.
   Parallelism exists at the model level (`/compare`) and in monitoring fan-out.
6. **Browser automation (PARTIAL).** `/browse` and `/screenshot` use a configured external
   service: page extraction and screenshots, SSRF-guarded. No form filling or scripted
   JS interaction. The external service itself is a trust boundary.
7. **TTS (OPTIONAL).** Voice replies require a self-hosted TTS endpoint; transcription
   works without it (`VOICE.md`).
8. **Single-operator design.** The hub is personal: one operator allowlist gates Telegram
   and the dashboard. There is no multi-tenant data isolation (by design).
9. **Legacy GROQ_API_KEY.** A Worker-secret Groq key works alongside dashboard-managed
   keys but does not participate in D1 key rotation; dashboard-managed keys are the
   recommended path.
10. **Live verification pending.** All external integrations are mock-tested; the live
    checks in `docs/OPERATIONS_RUNBOOK.md` §4–§7 are pending deployment credentials.
