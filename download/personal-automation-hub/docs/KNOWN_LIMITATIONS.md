# Known Limitations — v9.2

Honest boundaries of the current implementation. None are defects; each is a scoped
extension point. Statuses reference `docs/MASTER_PROJECT_AUDIT.md`.

1. **Parallel workflow branches (NOT IMPLEMENTED).** Plan execution is sequential with
   condition expansion (`EXPANDED_STEP_LIMIT`); branches cannot run concurrently.
   Parallelism exists at the model level (`/compare`) and in monitoring fan-out.
2. **Event automation payload conditions are exact-match only.** `payloadEquals` compares
   values for equality (≤ 5 keys); there are no comparison operators or JSONPath filters.
3. **Fact-check is a consistency check, not a truth oracle.** The v9.2 pipeline mechanically
   verifies that each cited claim's distinctive terms appear in the cited source's stored
   text (title + excerpt). It cannot detect a claim that a source's *full* page supports
   but its snippet does not, nor fabricated-but-plausible citations to real sources — the
   report says exactly this.
4. **Cost-aware routing knows free vs unknown, not prices.** A model is "free" only via an
   explicit signal (operator-flagged provider or OpenRouter's `:free` id convention); every
   other model is honestly "unknown cost" and never guessed. There is no per-token price
   table or spend reporting in currency.
5. **Native adapters cover two protocols.** `gemini_native` and `cloudflare_native` are
   implemented beside the OpenAI-compatible default; other vendors' bespoke protocols
   (Anthropic messages API, Cohere, etc.) still go through their OpenAI-compatible
   endpoints where offered.
6. **Browser automation needs the self-hosted renderer.** `/browser` runs validated step
   lists (goto/click/type/submit/extract, ≤ 12 steps, SSRF-guarded) through the external
   service; there is no scripted arbitrary JS execution by design, and the renderer itself
   is a trust boundary that must block private IPs too. Cloudflare Workers provide no
   persistent graphical browser, and the hub never pretends otherwise.
7. **TTS (OPTIONAL).** Voice replies require a self-hosted TTS endpoint; transcription
   works without it (`VOICE.md`).
8. **Single-operator design.** One operator allowlist gates Telegram and the dashboard;
   no multi-tenant data isolation (by design).
9. **Legacy GROQ_API_KEY.** A Worker-secret Groq key works alongside dashboard-managed keys
   but does not participate in D1 key rotation; dashboard-managed keys are recommended.
10. **Live verification pending.** All external integrations are mock-tested (942 checks);
    the live checks (`scripts/live-verify.mjs`, 11 areas) are pending deployment
    credentials.


## v12 — streaming responses

Chat runs over the Telegram webhook, which cannot stream (one request in,
one message out); the dashboard's AI interactions (playground, task tools)
are single-shot JSON. True token streaming would need SSE/ReadableStream
endpoints plus provider streaming adapters (`stream: true` parsing) and a
reworked chat UI. Not implemented — the cheapest current behavior is the
existing bounded-timeout request path with failover, which stays within
Workers' free tier. Cancellation on the dashboard is client-side abort
(stale requests are dropped, v10).


## v16 behavior changes + honest limits
- **Strict free-only now excludes cost-unknown providers** (previously they
  were served). Classify a provider free only from verified pricing; the AI
  Control Center has a per-provider classification select.
- **A provider 429 cools every key of that provider** (≤ 15 min or
  Retry-After). Multiple keys of one provider exist for availability, never
  for multiplying rate limits.
- Free.ai and FreeAPI.pro are not integrated: no verifiable official API
  contracts (see AI_PROVIDER_SETUP.md).
- Google Contacts is not integrated (People API consent implications);
  Google Tasks is (v16).
- Chat streaming is still not implemented (single request/response
  adapters); Stop aborts the browser wait, not the server turn.
- Dashboard chat markdown supports a safe subset (code fences, inline code,
  bold/italic, https links, lists, headings) — raw HTML in model output is
  escaped, never rendered.


## Stage 17 additions (release readiness)
- **Dashboard boot bug fixed**: v13 shipped a temporal-dead-zone error that
  killed the whole dashboard script in real browsers (found only by the
  Stage 17 browser E2E — the automated suites parse but never execute the
  served script). Also fixed: dead theme-toggle button (no dispatcher
  case) and a badge-poll abort race at boot.
- Chat Stop is server-side on a best-effort, per-isolate basis: if the
  cancel request lands on a different Worker isolate, it honestly reports
  a miss and only the browser wait stops.
- Redirect-following now re-asserts every hop for provider URLs; DNS
  rebinding itself cannot be fully prevented on Workers (Cloudflare
  resolves DNS on the edge).
- No CI runs the suite automatically yet (recommended action §5 of the
  release report).

## Stage 18 additions (dashboard loading-screen repair)
- The dashboard has no URL/history routing: a reload returns to
  Overview (state is per-visit); the browser back button leaves the app.
  Adding hash routing is a future enhancement, not a repair.
- The browser E2E (`npm run e2e`) needs the agent-browser CLI and Chrome
  locally installed; three scenarios are honestly NOT TESTED in the
  browser (mocked-AI success, forced 500, hanging endpoint) — each is
  covered by unit suites (v13/v17/v18) and documented in
  docs/DASHBOARD_E2E_REPORT.md.
- `DASHBOARD_RATE_LIMIT_MAX` (new) raises the per-user dashboard rate
  limit for private test deployments only; production default stays at
  20/min per user. The global cap and the D1-failure in-memory fallback
  remain at the fixed constants.
- Server-side chat cancellation remains best-effort per-isolate (v17):
  a cancel landing on a different Worker isolate reports an honest miss.
