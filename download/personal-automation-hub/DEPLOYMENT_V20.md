# Stage 20 — Deployment & Rollback Guide

## What changed (files)

| File | Change |
| --- | --- |
| `schema-upgrades-v20.sql` | NEW migration: `search_providers` (+7 seeds), `research_runs`, `research_run_sources` + 3 indexes. Additive, idempotent, zero ALTERs. |
| `src/research.js` | Rebuilt pipeline: DB-configured search providers + keyless floor (6 free APIs), page retrieval for deep mode, provider health recording, run tracking, honest stage-by-stage errors. |
| `src/dashboard.js` | New endpoints: `ai/setup/simple`, `research/keys`, `research/keys/delete`, `research/keys/test`, `research/providers/settings`, `ai/providers/custom`; new GET: `ai/providers/directory`, `research/providers`, `research/runs`. |
| `src/dashboard-html.js` | API Keys tab = simple form (provider dropdown from directory, model, key, optional base URL, default-model switch); new AI tabs "All Providers" and "Search Providers"; Research section shows run diagnostics. |
| `local-tests/v20-tests.mjs` | NEW suite (64 checks). |
| `local-tests/{fetch-mock,platform-tests,v10-tests,v18-tests}.mjs` | mock gains keyless/catch-all handlers; 3 stale expectations updated (see DEFECT_REPORT_STAGE20.md D10). |
| `local-tests/schema.sql` | v20 merged (83 tables). |
| `package.json` | test chain includes v20. |

## Deploy

```bash
# 0) backup first (existing tooling)
wrangler d1 export personal-automation-db --remote --output backup-pre-v20.sql

# 1) apply the migration (idempotent — safe to re-run)
wrangler d1 execute personal-automation-db --remote --file=download/personal-automation-hub/schema-upgrades-v20.sql

# 2) deploy the worker
wrangler deploy

# 3) verify
curl -s https://personal-automation-hub.rahulraj150820021.workers.dev/health | jq
```

## Post-deploy setup (dashboard, no env vars needed)

1. **AI providers:** Dashboard → AI Center → **API Keys** → pick provider → type model ID (e.g. `llama-3.3-70b-versatile`) → paste key → *Save Provider*. The key is AES-256-GCM encrypted, the connection is tested immediately, and the model becomes the default for chat + research.
2. **Search keys (optional):** AI Center → **Search Providers** → *Add key* on Tavily/Brave/… (live-tested on save). Research works even with zero search keys — Wikipedia/OpenAlex/arXiv/Crossref/Europe PMC/GitHub run keylessly.
3. **Research:** Research section → topic → Start. Failures are now visible under "Recent runs (diagnostics)" with error kind and detail.

## Rollback

- **Code:** redeploy the previous version (`wrangler deployments rollback` or deploy the prior commit).
- **DB:** v20 only ADDS three tables and never reads them elsewhere; leaving them in place is harmless after a code rollback. To fully revert:
  ```sql
  DROP TABLE IF EXISTS research_run_sources;
  DROP TABLE IF EXISTS research_runs;
  DROP TABLE IF EXISTS search_providers;
  ```
  No existing table is altered by v20, so no column rollback is needed.

## Live-test procedure (production, ~2 minutes)

No provider is marked working until its connection is verified. On production:

1. **AI provider:** API Keys tab → Save Provider with the real key → read the connection-test result shown by the form (result + latency). A `valid` result = real API round-trip succeeded.
2. **Search provider:** Search Providers tab → Add key → the form reports the live search result count from a minimal real query.
3. **Research:** Research section → run a quick topic; the report footer lists the providers that actually produced sources; Recent runs shows pages fetched/failed.

If a live test cannot be performed because no credential is configured, the provider shows `awaiting key` — never "working".
