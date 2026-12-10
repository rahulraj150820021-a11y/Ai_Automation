# Research engine (Phase 28)

Free-access research with real citations; nothing is fabricated.

## Sources

1. **RSS feeds** (`RESEARCH_RSS_FEEDS`, comma-separated https URLs) —
   free by nature; feed validation, fetch timeouts, date extraction.
2. **Tavily** (`TAVILY_API_KEY`) — optional; the engine works without
   any paid search API.

## Pipeline (bounded to 3 model calls)

1. Planner decomposes the topic into ≤3 queries.
2. Researcher collects sources; **deduplication** by URL.
3. Synthesizer writes a cited report; every claim maps to a source URL.

## Quality scoring

Every source gets an explainable score (0–5): https (+1), recency
(<7d +2 / <30d +1), substance (>800 chars +2 / >200 +1). Scores and
notes travel with the sources — no invented authority rankings.

## Caching & async

- Same topic within 12h → cached report is served (no new provider
  calls, tested).
- Dashboard Research Center → queue-based background research; the
  result is delivered to your chat; duplicate queue deliveries are
  deduplicated.

## Untrusted content

Retrieved web content is treated as data, never instructions — it
cannot trigger actions or override system prompts (tested with a
prompt-injection attempt).
