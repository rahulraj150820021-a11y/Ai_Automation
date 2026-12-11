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

## v5 additions — credential and session security

### API key lifecycle

- **Encryption at rest**: keys are encrypted with AES-256-GCM
  (versioned envelope `v1:<iv>:<ciphertext+tag>`) using a key derived
  from the `AI_CREDENTIAL_ENCRYPTION_KEY` Worker secret. GCM is
  authenticated: tampering is detected, not silently decrypted.
- **Fail closed**: without the secret, adding keys is refused and
  stored keys are skipped (never a plaintext fallback). The legacy
  `GROQ_API_KEY` secret path is independent and unaffected.
- **Never exposed**: after saving, the key value is never returned by
  any API, never sent to Telegram, never logged. Only `masked_hint`
  (`gsk_••••••••7x2p`) exists in cleartext, computed once at insert.
  Backups exclude credentials entirely (encrypted or otherwise).
- **Rotation of the encryption secret** invalidates stored keys
  (delete + re-add; documented in DEPLOYMENT.md §F). Rotation of a
  provider key is just delete + re-add in the dashboard — no redeploys.
- **Testing** uses one cheap GET /models per key — no generation
  costs, no quota games.

### Routing safety

- Selection is a single atomic `UPDATE … RETURNING` — concurrent
  requests cannot claim the same key unnoticed.
- A 429 marks the key's cooldown (Retry-After / reset headers when
  present, default 60s) and the request is **never** retried on another
  key of the same provider — provider quotas are respected. Only a
  genuinely separate configured provider may take over.
- Invalid (401) keys are excluded permanently until re-validated;
  repeated transient failures (5) auto-quarantine a key.
- Failover is bounded (≤3 credentials per request), never endless.

### Dashboard sessions (v5)

- The 7-day link token is a bootstrap: opening it exchanges for a
  12-hour HttpOnly, Secure, SameSite=Strict cookie. JavaScript can
  never read it. The link remains valid for API use (compatibility).
- All POST endpoints require a custom `X-Hub-CSRF: 1` header plus
  same-origin `Origin` (when present) — cross-site forms can do
  neither. Verified by tests.
- Auth attempts are rate-limited per IP (`CF-Connecting-IP`) and both
  logins and failures are recorded in `security_events` (displayed in
  the Security & Audit section, along with active sessions and a
  revoke-all control).
- Key/routing/provider/backup management requires operator status
  (`AI_OPERATOR_USER_IDS`); unset means single-user mode (documented).

### Honest status labels

`/health` distinguishes `verified` (checked at runtime) from
`configured (not verified)`. Encryption is reported as
`configured (AES-256-GCM)` only when the secret exists — its strength
against a compromised Workers runtime is not claimed beyond
encryption-at-rest in D1.

## v6 additions

- **Free-only policy**: 402 responses auto-disable a provider (labeled
  paid) with an alert — paid fallback is impossible in strict mode.
- **Vision/audio isolation**: images are only ever sent to an
  explicitly configured vision-capable model (multimodal content parts);
  image content is framed as untrusted data (prompt-injection
  containment, tested).
- **File hardening**: 5 MB cap, MIME allowlist, zip-bomb guards
  (20 MB decompressed / 200 entries), path-traversal-free Telegram file
  paths, per-user ownership, honest failure states.
- **Local-only extraction**: documents are parsed in the Worker with an
  in-repo DEFLATE decoder — no third-party parsing service, no uploads.
- **Restore safety**: merges only (plans return awaiting approval),
  explicit two-step confirmation, every restore recorded as a security
  event; backups structurally exclude credentials and sessions.
- **Skill system**: trusted, code-registered skills only — arbitrary
  uploaded JavaScript/Python is never executed.

## v7 additions

- **Emergency stop**: settings-backed global switch (survives deploys);
  pauses AI, scheduling, queue execution and monitors; held runs
  re-dispatch after resume; operator-only in both Telegram and the
  dashboard; every transition is a security event.
- **Quota hard stops**: per-provider daily limits pause a provider before
  the free allowance is exceeded (₹0 guarantee) — bypassing by key
  rotation is impossible (the provider itself is paused).
- **SSRF guard for web tools**: scheme/port/credentials checks,
  IP-literal and private/reserved hostname blocking (including
  link-local metadata ranges), per-hop redirect re-validation, response
  size caps. Tested against 16 attack URLs.
- **Approval invalidation**: editing an approved plan resets it to
  awaiting approval and removes its schedules — an approval can never
  cover actions it was not given for.
- **Encryption-key rotation** (completed in v9.3): set
  AI_CREDENTIAL_ENCRYPTION_KEY to the new value and
  AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS to the old one, then deploy.
  Stored keys decrypt via the previous key during the transition (the
  v9.2 fallback was dead code — `decryptSecretWithKey` ignored its key
  argument, so following this procedure made every stored key
  unreadable; fixed and regression-tested in v9.3). Finish the rotation
  by re-encrypting: `/rotate_keys confirm` in Telegram or
  `POST /dashboard/api/ai/keys/reencrypt { "confirm": true }` — every
  stored key is decrypted via the previous key and rewritten with the
  current one (operator-only, audited, idempotent; rows neither key
  can decrypt are reported and left untouched, never deleted). Verify
  with `/ai_test`, then remove AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS.
- **Tool registry disablement**: a disabled tool is refused in new plans
  and fails honestly in already-approved ones (permanent error, recorded).

## v8 additions (Google OAuth + integrations)

- **OAuth 2.0 with PKCE**: single-use, TTL-bound, user-bound state;
  the code_verifier never appears in any URL; forged/replayed/expired
  states are refused (tested).
- **Tokens**: only AES-256-GCM envelopes touch the database; access +
  refresh tokens never appear in logs, API responses or Telegram
  messages (dashboard shows scopes/status only).
- **Scope enforcement per tool**: a tool whose required scope was not
  granted refuses honestly — no silent downgrade (tested).
- **invalid_grant** marks the account expired, alerts once, and
  requires an explicit reconnect.
- **Disconnect** revokes the refresh token at Google AND deletes the
  row (best-effort revocation, guaranteed deletion).
- **Integration credentials** share the AI-credential encryption
  envelope; health checks never echo tokens; webhooks are SSRF-guarded
  on EVERY call (not just at registration).
- **webhook_call / slack_post_message / discord_send / gmail_send** are
  high-risk (approval-gated); the tool-test button executes read-only
  tools only.
- **Multi-account**: accounts are strictly user-scoped; one user can
  never see or use another user's Google connections.
