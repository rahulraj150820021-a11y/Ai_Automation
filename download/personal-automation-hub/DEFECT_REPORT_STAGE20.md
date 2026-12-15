# Stage 20 — Defect Report: Research, Automation, Providers, API Keys

**Date:** 2026-12-15 · **Repo:** `rahulraj150820021-a11y/Ai_Automation` · **Branch:** `feature/v20-research-providers`
**Verification:** v20 suite 64/64 green; full regression (18 existing suites + v20) green; `node --check` clean on every modified file.

Format: defect → root cause (exact file/function) → reproduction → fix → test proving the fix.

---

## D1 — CRITICAL: Research is dead unless deployment env vars are set

- **Actual defect:** With no `TAVILY_API_KEY` / `SEARXNG_URL` / `RESEARCH_RSS_FEEDS`, every research request aborts with `RESEARCH NOT AVAILABLE` before any search is attempted. The dashboard offers no way to configure a search key, so a dashboard-only deployment has no research at all.
- **Root cause:** `src/research.js` `runResearchPipeline()` — provider gate `if (!researchProviders(env).length) return {ok:false,...}`; providers were env-var-only.
- **Reproduction:** fresh DB, no secrets → Telegram `research fusion energy` → refusal; dashboard Research Center → queue message → refusal delivered to chat.
- **Fix:** (1) search providers are now **DB-configured** (`search_providers` table, dashboard-managed keys, v20 migration); env vars remain as fallbacks; (2) a **keyless floor** of free public APIs (Wikipedia, OpenAlex, arXiv, Crossref, Europe PMC, GitHub) always runs as the last-resort chain step, so research never fails for lack of a key.
- **Test:** `v20-tests.mjs` § "research works with zero configured keys (keyless floor)" — pipeline `ok`, wikipedia in `providersUsed`, sources ≥ 1, report produced.

## D2 — No free keyless search options at all

- **Actual defect:** none of the legitimately free, no-auth research APIs were integrated; research was pay-or-nothing.
- **Root cause:** no adapters existed in `src/research.js`.
- **Reproduction:** code inspection (pre-v20 `researchProviders` listed only searxng/tavily/rss).
- **Fix:** six keyless adapters (`fetchWikipedia`, `fetchOpenAlex`, `fetchArxiv`, `fetchCrossref`, `fetchEuropePmc`, `fetchGithub`) with polite GETs, bounded by the existing `RESEARCH_TIMEOUT_MS`/`RESEARCH_MAX_SOURCES` limits; each failure is logged and skipped (never fatal to the run).
- **Test:** v20 § keyless floor + § "research survives key deletion (keyless floor)" + § fallback chain.

## D3 — Deep mode never fetched pages (snippet-only evidence)

- **Actual defect:** "deep" research used the same snippet-only material as fast mode; no page retrieval, no full-text evidence.
- **Root cause:** `collectResearchSources()` returned search snippets only; no fetch/extract step existed.
- **Reproduction:** run any deep research; sources contain only ≤700-char snippets.
- **Fix:** `fetchPageText()` — bounded page retrieval (https-only, 15 s timeout, 300 KB cap, script/style/nav stripping, entity decode) wired into deep mode for the top-quality sources (≤4 pages/run). JS-heavy pages are honestly marked `snippet_only` in the report and run table.
- **Test:** v20 § "deep mode — page retrieval and honest fallback" (full page extracted >500 chars, scripts stripped, JS page honestly reported, run row records pages fetched/failed).

## D4 — "deep" mode was fictional

- **Actual defect:** `handleResearchRequest` accepted the word "deep" but mapped it to the same single-pass fast pipeline; `runResearchPipeline` ignored the mode for budgeting; dead `queries` const at the top of the function.
- **Root cause:** `research.js` `runResearchPipeline()` (old lines 336/603).
- **Reproduction:** `/research X deep` produced a report identical to `/research X`.
- **Fix:** `RESEARCH_MODE_CONFIG` per-mode budgets (fast/deep/technical/academic: queries 2–4, pages 0–4, minSources 2–4); deep runs the planner with up to 4 queries, searches all of them, fetches pages; mode is persisted on the report and run rows.
- **Test:** v20 § deep mode (pages attempted ≥ 1, `research_runs.mode='deep'`, pages_fetched/pages_failed recorded).

## D5 — Research failures were invisible

- **Actual defect:** no execution trace — when research failed, nothing in the dashboard explained why; reports table only held successes.
- **Root cause:** no run-tracking table; the queue consumer swallowed error detail into a Telegram message.
- **Reproduction:** fail a search provider → nothing diagnosable anywhere.
- **Fix:** `research_runs` + `research_run_sources` tables record stage, queries, providers used, sources found, pages ok/fail, error kind + detail, duration; `GET research/runs` endpoint; Research dashboard section shows "Recent runs (diagnostics)".
- **Test:** v20 § keyless floor (run row completed with sources, sources persisted); § deep (run row with pages); migration section (tables created idempotently).

## D6 — Provider directory showed only 2 providers

- **Actual defect:** the model page's provider list came from `ai_providers` alone (2 seeded rows); the v19 18-provider registry + 49-model catalog existed in the schema but was surfaced nowhere — no UI, no API.
- **Root cause:** no consumer of `ai_provider_registry`.
- **Reproduction:** open the dashboard Providers tab pre-v20 → 2 entries.
- **Fix:** `GET ai/providers/directory` returns the full registry (provider id, name, category, base URL, protocol, discovery method, docs URL, requires-key, local flag, notes) joined with the real **configured** state (configured = an enabled credential exists — seeded `not_configured` rows do not count) plus custom providers; dashboard tab "All Providers" renders it grouped by category with docs links and awaiting-key badges.
- **Test:** v20 § "provider directory" — ≥18 providers, openrouter present & unconfigured, ≥10 unconfigured visible, docs URLs present.

## D7 — No one-step "select provider, enter model + key, save"

- **Actual defect:** adding a provider required 3+ separate operator-only API calls (`ai/providers`, `ai/keys`, `ai/keys/test`) plus manual model/catalog juggling; the form had a 2-option dropdown (groq/openai) and no model requirement.
- **Root cause:** dashboard POST endpoints were granular by design (v9-v16) with no composite flow.
- **Reproduction:** pre-v20 API Keys form → no model field required, provider choices = 2.
- **Fix:** `POST ai/setup/simple` — one call validates (model ID pattern, key length ≤400, https base URL, SSRF guard), inserts the provider row (`INSERT OR IGNORE`, registry entries bring their own base URL incl. endpoint path), stores the key via the **existing AES-256-GCM credential manager** (`addCredential`), registers the model in `ai_model_catalog`, runs `testCredential`, and (on success + makeDefault) pins the **chat and research task profiles** so the model is actually used by routing. UI: the API Keys tab form is now Provider (directory dropdown + Custom) → Model → Key → optional base URL → Save Provider.
- **Test:** v20 § simple setup — operator-only, validation rejections, success path (encrypted envelope `v1:…`, decrypts to original, catalog row, chat+research profiles pinned, masked key returned, custom provider works, SSRF URL rejected).

## D8 — Search keys could not be managed from the dashboard

- **Actual defect:** search API keys (Tavily/Brave/Exa/SerpAPI/Jina/Perplexity) could only be set as deployment secrets.
- **Root cause:** env-var-only configuration.
- **Reproduction:** no dashboard page listed search providers.
- **Fix:** `search_providers` table (7 built-ins seeded with docs URLs, free-tier facts verified 2026-12-15, priorities, enabled state, health columns) + endpoints `POST research/keys` (encrypt via `encryptSecret`, immediate live test), `research/keys/test`, `research/keys/delete`, `research/providers/settings`; UI tab "Search Providers" with Add key / Test / Remove key actions and the keyless list. Provider health (`status`, `status_detail`, `last_success_at`, error counters) is recorded on every search outcome.
- **Test:** v20 § search provider keys — 401-auth live-test, save-encrypted, decrypt, delete, dead-provider skip, fallback chain ordering.

## D9 — Automation reliability (Phase 7 verification)

- **Audit result:** the scheduler/dispatcher/queue/retry/idempotency code paths were found **implemented correctly** on inspection (atomic schedule claim with lease, idempotency-key run creation, catch-up grace, lease recovery, DLQ). No code defect found; what was missing was **runtime proof** in the battery.
- **Fix:** added the end-to-end scheduler test: due schedule → `dispatchDueSchedules` → run created `queued` + idempotency key → `next_run_at` advanced + lease claimed → second tick creates **no duplicate** → queue consumer executes to completion → execution events recorded.
- **Test:** v20 § automation scheduler end-to-end (7 checks).

## D10 — Regression-proof and stale-expectation defects in the test battery itself

- **(a) v18 regression-proof anchor was a moving ref:** `testDefectiveMainFails` checked out `origin/main` as the "pre-fix" baseline; once the fix was pushed, the proof of the defect could no longer reproduce (the baseline contained the fix). Anchored to the true pre-fix SHA `ae31298`.
- **(b) v10 counted providers as 3:** the v19 merge seeded 13 provider rows into `local-tests/schema.sql`, silently breaking `providers.total === 3` on the clean tree (verified pre-existing via `git stash`). Updated to 14.
- **(c) platform-tests research contract:** v20's keyless floor means "no provider configured" no longer refuses before searching; the test now asserts the honest outcome (`COMPLETED WITH NO RESULTS`) + no synthesizer call + no fabricated report.
- **Test:** all three suites green (150/0, 55/0, 37/0).

---

## Provider integration status (honest)

- **Registry (18 providers):** google, openrouter, nvidia, kilo, nous, tokenharbor, vercel, moonmath, requesty, numes, vultr, groq, openai, hf + ollama/vllm/lmstudio/custom categories — displayed in the directory with exact endpoints/auth/discovery from the FreeGent reference (v19, already in main).
- **Chat protocols the gateway can actually drive today:** OpenAI-compatible (`openai`/`remote`), Gemini native, Cloudflare Workers AI native. Anthropic-native adapter: **not implemented** — an Anthropic provider can still be added as a custom OpenAI-compatible endpoint only if the endpoint actually speaks that protocol; honest status: not supported natively.
- **Search adapters implemented:** tavily, brave, exa, serpapi, jina (+ env searxng/rss, + 6 keyless). Perplexity and Firecrawl are seeded in the registry (documented, verified free-tier facts) but have no code adapter yet — marked honestly as awaiting implementation; they do not appear as working options.
- **Live provider testing:** all live network tests in this sandbox run against **mocked endpoints** (the sandbox has no outbound API access with real credentials). The `testCredential` path on a real deployment performs a real request — the exact procedure is documented in DEPLOYMENT_V20.md.
