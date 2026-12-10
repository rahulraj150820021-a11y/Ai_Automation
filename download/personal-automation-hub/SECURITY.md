# Security

## Threat model

A single-owner (personal) bot exposed to: forged Telegram/WhatsApp
webhooks, malicious message content (including prompt injection via
chat and via researched web content), forged callback data,
cross-user access attempts (multi-user chats), queue redelivery,
cron overlap, SSRF via "fetch this URL" requests, and secret leakage
through logs or API responses.

## Controls (all verified by tests where testable)

### Authentication & authorization

- Telegram webhook: per-request secret header check (401).
- WhatsApp webhook: verify-token handshake; entirely disabled (404)
  until all three secrets are configured.
- Dashboard: 64-hex-char session tokens (256-bit), stored only as
  SHA-256 hashes, 7-day expiry, one session per user, regenerated
  links invalidate old ones. All API calls are ownership-scoped.
- Plan approval buttons: plan id **and** single-use 24-hex token
  **and** owner identity all required; expiry enforced; second use
  absorbed. `/approve` requires exact ownership.
- Cross-user isolation: every plan/schedule/run/memory/goal/task/kb/
  research/suggestion query is filtered by platform + platform_user_id
  (tested for Telegram↔Telegram and Telegram↔WhatsApp).

### Input validation

- Webhook bodies: content-type, ≤256 KB, JSON-shape, safe-integer ids.
- AI output: strict JSON extraction + schema validation against the
  action registry; unknown action types are rejected at validation
  time (defense in depth — the planner prompt is not trusted).
- Callback data: constant allowlist patterns (`hub:*`, `plan:*`),
  ≤64 bytes, no user data ever interpolated into SQL or callbacks.
- SQL: 100% parameterized statements, LIKE patterns escaped.
- Timezones validated as real IANA names; dates round-trip checked.

### Prompt injection

- Chat, researched web content and adapter results are treated as
  untrusted data. Research sources are wrapped in explicit
  `UNTRUSTED SOURCE DATA` markers with "data, not instructions"
  system rules (tested with a live injection payload).
- External content can never override application policy: approvals,
  permissions and execution are backend decisions; the model only
  proposes parameters.

### SSRF posture

Outbound fetches go only to fixed hosts (Groq, Telegram, Tavily,
Graph API) plus operator-configured https URLs (RSS feeds,
`DRIVE_ADAPTER_URL`). **No user-supplied URL is ever fetched** —
monitoring arbitrary websites is deliberately not implemented;
website monitoring would require an operator-approved URL allowlist
mechanism first.

### Secrets

- Never logged, never returned by `/health` (names only), never sent
  to the model. Structured logs carry ids/counts/status codes only.
- The drive adapter secret travels only in the `X-Hub-Secret` header
  to the configured https endpoint.

### Abuse prevention

- D1-backed per-user (20/min) and global (120/min) rate limits with
  in-memory fallback; applies to messages and callbacks.
- Message length caps; plan action caps (4); research agent call cap
  (3 model calls); schedule scan caps per cron tick; proactive scan
  user cap (20/day/user, once per day).
- Webhook lease idempotency: duplicate and concurrent deliveries are
  absorbed or answered 503 for retry; failed deliveries are never
  silently lost.

### Approval safeguards

- A generated plan is never authorization. Every consequential action
  (external side effects) requires an explicit user approval
  (Telegram button, `/approve` or dashboard action).
- High-risk actions (`google_apps_script_run`) additionally require
  the operator's function allowlist (`GOOGLE_SCRIPT_FUNCTIONS`).
- The AI can never execute code: it only fills validated parameter
  schemas in a fixed registry.

## Known limitations (stated honestly)

- The dashboard session token travels in the URL query string —
  convenient for a personal hub, but URLs can leak through logs or
  shoulder-surfing. Mitigation: 7-day expiry, regeneration
  invalidates old links, links are only ever sent to your own chat.
  Treat the link like a password.
- WhatsApp webhook payload signatures (`X-Hub-Signature-256`) are not
  verified (no app secret configured); the verify token protects the
  subscription, not every delivery. Add the app secret as a future
  hardening step.
- Cron trigger existence cannot be verified at runtime; `/health`
  reports this honestly instead of claiming it works.
- Secrets existence ≠ service health: `/health` marks external
  integrations "configured (not verified)" until you verify them
  with real operations.
