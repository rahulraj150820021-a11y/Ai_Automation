-- =====================================================================
-- v20 schema upgrades — research search providers, simple key setup,
-- provider directory (Stage 20)
--
-- SAFE + FULLY IDEMPOTENT: every statement is CREATE TABLE IF NOT EXISTS,
-- CREATE INDEX IF NOT EXISTS or INSERT OR IGNORE. Re-runs cleanly on a
-- database that already has v20 applied; never touches populated tables.
--
-- Scope (additive only, ZERO ALTERs on existing tables):
--   * search_providers            — DB-configured search/research API
--                                   providers (Tavily, Brave, Exa,
--                                   SerpAPI, ... ) with encrypted keys,
--                                   priority, enabled state, quota state.
--   * research_runs               — one row per research execution with
--                                   per-stage status, providers used,
--                                   limits and honest error reporting.
--   * research_run_sources        — evidence rows (retrieved page text)
--                                   linked to a research run.
--   * ai_provider_registry seeding is v19's job and is NOT repeated here.
--     This file only ADDS the search-provider registry and research
--     run tracking on top of the existing v19 tables.
--
-- Free keyless search integrations (Wikipedia, OpenAlex, arXiv,
-- Crossref, Europe PMC, GitHub, Semantic Scholar) are hardcoded as
-- built-in always-available fallbacks in src/research.js — they need no
-- key, no table row and no configuration, and are therefore not seeded
-- here. Their availability is a code fact, not a database fact.
-- =====================================================================

-- 1. Search / research API providers ----------------------------------
-- Separate from ai_providers BY DESIGN (Phase 6 requirement): search
-- providers have completely different API contracts (query/results,
-- not chat/completions) and purposes.
CREATE TABLE IF NOT EXISTS search_providers (
  id TEXT PRIMARY KEY,                -- 'tavily', 'brave', 'exa', 'serpapi', 'jina', 'firecrawl', 'perplexity'
  display_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'web',     -- web | academic | reading | answer
  api_kind TEXT NOT NULL,             -- implementation selector in src/research.js
  docs_url TEXT,
  auth_kind TEXT NOT NULL DEFAULT 'api_key',  -- api_key | none
  key_env_var TEXT,                   -- optional env fallback for deployment-configured keys
  key_encrypted TEXT,                 -- AES-256-GCM envelope via the existing credential manager
  key_added_at TEXT,
  free_tier TEXT NOT NULL DEFAULT 'unknown', -- free_tier | free_credits | trial | paid | unknown | keyless
  rate_limit_note TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,     -- lower = tried earlier
  status TEXT NOT NULL DEFAULT 'unconfigured', -- unconfigured | ok | auth_failed | quota_exhausted | rate_limited | error
  status_detail TEXT,
  last_tested_at TEXT,
  last_success_at TEXT,
  last_error_at TEXT,
  request_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_search_providers_enabled
  ON search_providers (enabled, priority);

-- Built-in registry of keyable search providers. INSERT OR IGNORE so
-- operator customizations (priority, enabled) survive upgrades.
-- Free-tier facts verified against official pricing pages on
-- 2026-12-15; see docs/SEARCH_PROVIDERS.md for the verification table.
INSERT OR IGNORE INTO search_providers
  (id, display_name, category, api_kind, docs_url, auth_kind, free_tier, rate_limit_note, priority, status, created_at, updated_at)
VALUES
  ('tavily',    'Tavily',            'web',     'tavily',    'https://docs.tavily.com/documentation/api-reference/endpoint/search', 'api_key', 'free_credits', 'Free tier: 1000 API credits/month (2026-12 verified)', 10, 'unconfigured', datetime('now'), datetime('now')),
  ('brave',     'Brave Search API',  'web',     'brave',     'https://api-dashboard.search.brave.com/app/documentation/web-search-query', 'api_key', 'free_tier',   'Free plan: 1 query/sec, 2000/month (2026-12 verified)', 20, 'unconfigured', datetime('now'), datetime('now')),
  ('exa',       'Exa',               'web',     'exa',       'https://docs.exa.ai/reference/search', 'api_key', 'free_credits', '$10 free credits on signup (2026-12 verified)', 30, 'unconfigured', datetime('now'), datetime('now')),
  ('serpapi',   'SerpAPI',           'web',     'serpapi',   'https://serpapi.com/search-api', 'api_key', 'free_credits', '100 searches/month free (2026-12 verified)', 40, 'unconfigured', datetime('now'), datetime('now')),
  ('perplexity','Perplexity API',    'answer',  'perplexity','https://docs.perplexity.ai/home/api-reference/post-endpoint', 'api_key', 'free_credits', 'Free tier: $5/month credit (2026-12 verified; card on signup per docs)', 50, 'unconfigured', datetime('now'), datetime('now')),
  ('jina',      'Jina AI (Reader/Search)', 'reading', 'jina', 'https://jina.ai/api-reference/', 'api_key', 'free_credits', '1M free tokens for s.reader, 500 for s.search on signup (2026-12 verified)', 60, 'unconfigured', datetime('now'), datetime('now')),
  ('firecrawl', 'Firecrawl',         'reading', 'firecrawl', 'https://docs.firecrawl.dev/api-reference/', 'api_key', 'free_credits', '500 credits one-time on signup (2026-12 verified)', 70, 'unconfigured', datetime('now'), datetime('now'));

-- 2. Research run tracking (Phase 5: research must be diagnosable) ---
CREATE TABLE IF NOT EXISTS research_runs (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'fast',
  status TEXT NOT NULL DEFAULT 'running',   -- running | completed | failed | no_sources
  stage TEXT,                                -- last completed pipeline stage
  stage_json TEXT,                           -- per-stage timing/attempt record
  queries_json TEXT,                         -- generated search queries
  search_providers_used_json TEXT,
  sources_found INTEGER NOT NULL DEFAULT 0,
  pages_fetched INTEGER NOT NULL DEFAULT 0,
  pages_failed INTEGER NOT NULL DEFAULT 0,
  report_id TEXT,                            -- research_reports.id when completed
  error_kind TEXT,                           -- no_provider | no_sources | search_failed | synthesis_failed | timeout
  error_detail TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_runs_owner
  ON research_runs (platform, platform_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS research_run_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  source_index INTEGER NOT NULL,
  title TEXT,
  url TEXT NOT NULL,
  published TEXT,
  provider TEXT,
  quality_score REAL,
  fetch_status TEXT,               -- snippet_only | fetched | fetch_failed
  fetched_chars INTEGER,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_run_sources_run
  ON research_run_sources (run_id, source_index);
