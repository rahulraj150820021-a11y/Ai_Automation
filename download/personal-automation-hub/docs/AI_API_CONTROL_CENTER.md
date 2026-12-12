# AI API Control Center

The AI API Control Center is the "AI Control Center" section of the authenticated
dashboard (`/dashboard` → AI Control Center). It consolidates every AI provider,
key, model, routing, quota, usage and testing control into 15 tabs. Every tab is
backed by real backend endpoints — there are no decorative controls.

## Tabs

| Tab | What it does | Endpoints |
|---|---|---|
| Overview | Live metrics: providers, keys, discovered models, today/month usage, failovers, routing summary | `GET ai/overview` |
| Providers | Provider registry, add custom OpenAI-compatible / Gemini-native / Workers-AI providers, health cards | `GET ai/health`, `POST ai/providers` |
| API Keys | Add/test/enable/disable/quarantine/delete encrypted keys, priorities | `GET ai/keys`, `POST ai/keys`, `ai/keys/test`, `ai/keys/status`, `ai/keys/update`, `ai/keys/delete` |
| Model Explorer | Discovered models per provider, search, favorites (★) | `GET ai/models`, `ai/favorites` |
| Model Config | Per-key default model + priority | `POST ai/keys/update` |
| AI Routing | Strategy, auto-rotation, prefer-free, daily token budgets, next-key preview | `GET/POST ai/routing` |
| Task Models | Per-task provider/model preferences consumed by the real router | `GET/POST ai/task-profiles` |
| Free Models | Only known-free models (flagged provider or `:free` id) — never guessed | `GET ai/models`, `ai/health`, `ai/favorites` |
| Quotas | Per-provider daily request/token limits | `POST ai/quota` |
| Usage Analytics | Token/request usage today and this month | `GET usage` |
| Request Logs | Filterable request log (provider, model, task, status) | `GET ai/logs` |
| Multi-Model | Caps for multi-model research (compare/consensus) | `GET/POST ai/multi-model` |
| Provider Health | Provider + key health, latency, rate limits | `GET ai/health` |
| Playground | One capped real call (300 tokens, no tools) | `POST ai/playground` |
| Advanced | Encryption-key re-encryption, policy floors | `POST ai/keys/reencrypt`, `GET ai/routing` |

## Mobile

The dashboard is mobile-first: a bottom navigation bar (Overview, AI Center,
Automations, Tasks, Activity, More) with a grouped full-section sheet, 44px
touch targets, 16px inputs (no iOS zoom), horizontally scrollable tab strips,
and collapsible panels. Verified with no horizontal overflow at 320/375/390/
430/768/1280 px.

## Honest limits (see docs/AI_ROUTING.md for details)

- Cost is shown as "Not available" until verified per-model pricing exists —
  it is never invented or guessed as zero.
- Model capabilities are only what providers report; unreported capabilities
  are not assumed.
- Custom providers support `kind` (openai / gemini_native / cloudflare_native),
  name and base URL — per-request custom headers and timeouts are not
  supported yet.
- The playground never executes tools suggested by a model.

## Related docs

`AI_PROVIDER_SETUP.md` · `AI_ROUTING.md` · `AI_MODEL_MANAGEMENT.md` ·
`AI_QUOTA_MANAGEMENT.md` · `AI_SECURITY.md` · `AI_TROUBLESHOOTING.md`
