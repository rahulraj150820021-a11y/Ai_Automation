# AI Troubleshooting

## "Eligible keys: 0" but keys exist

Check each layer (AI Control Center → Provider Health):
1. Key disabled or status `invalid`/`quarantined` (API Keys tab → Test).
2. Rate-limit cooldown not expired (`Rate-limited until` shown).
3. Provider circuit open (repeated failures — wait out the cooldown or Test
   a key to start half-open probes).
4. Provider quota exhausted (Quotas tab — resets 00:00 UTC).
5. Strict free-only policy active and all eligible providers are paid-class.

## A task profile seems ignored

Profiles bias only the FIRST attempt; if the preferred key is ineligible the
request falls back to normal routing (check Request Logs for the provider that
actually served the request). A `freeOnly` profile skips paid providers for
that task only.

## Playground says "no eligible credential"

Same eligibility as production (see above). In strict free-only mode, paid
providers are excluded — that is the policy, not a bug.

## Key test fails with "could not be decrypted"

`AI_CREDENTIAL_ENCRYPTION_KEY` does not match the key that encrypted stored
credentials and no valid `AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` is set.
Restore the matching secret pair; if the old secret is lost, re-enter the keys
(stored keys cannot be recovered — by design).

## Dashboard buttons do nothing / page is static

Fixed in v10: the inline dashboard script had been served with a SyntaxError
since v6 (a template-escaping bug) which made the whole page non-interactive.
If you ever see a static dashboard again, open the browser console — a red
SyntaxError means the script is broken, not your session. A regression test
now parses the served script on every run.

## Models missing from the explorer

Models are recorded only from real provider responses during key tests. Run
Test on a key; models the provider lists appear with a `seen_at` timestamp.

## Multi-model research refuses

The mode needs at least two DIFFERENT models on valid, enabled keys, and the
multi-model config must be enabled with maxModels ≥ 2 (Multi-Model tab). The
hard per-task ceiling always applies on top.

## Useful commands

- `/ai` — routing summary; `/ai_test` — test keys; `/ai_route` — routing
  config + next key; `/rotate_keys confirm` — finish an encryption-key
  rotation; `/logs` — recent system events.
- `scripts/live-verify.mjs` (after deploy) — 11 verification areas.
