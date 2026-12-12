# AI Model Management

## Discovery

Models are recorded in `ai_model_catalog` from real provider responses during
key tests (a test call also asks `/models` where supported). Nothing is
invented: a model appears only after the provider reported it, with a
`seen_at` timestamp.

## Model Explorer (AI Control Center → Model Explorer)

- Search across all discovered models.
- Per-provider collapsible lists with last-seen times.
- Favorites (★): stored in `ai_model_favorites`, audited. Favorites are a UI
  affordance only — they never influence routing.

## Model Config (AI Control Center → Model Config)

Each key serves requests with its default model; this tab edits a key's
default model and priority (`POST ai/keys/update`, operator-only). The
runtime layer on top is Task Models (per-task preferences, see
`AI_ROUTING.md`).

## Free models (AI Control Center → Free Models)

A model is listed as known-free ONLY when:

1. its provider is flagged `free` (operator-set, or auto-detected), or
2. the model id follows the OpenRouter `:free` convention.

Everything else is "unknown cost" — never guessed free, even if the name looks
free. Provider `paid` marking is automatic on explicit payment errors.

## Capabilities and pricing — honest state

The catalog stores `capabilities` as recorded from provider responses. There
is no per-model capability matrix (context windows, modality support, tool
calling) or verified pricing table yet. Consequences, honestly:

- The Free Models tab shows free/paid class, not per-model rate limits.
- Usage pages show provider-reported token counts, not costs.
- Model comparison in the playground compares two real responses side by
  side (same capped call), not spec sheets.

When verified capability/pricing metadata is added later, the schema
(`ai_model_catalog.capabilities`) and the routing engine's price-class logic
(`src/gateway.js`) are the places to extend.
