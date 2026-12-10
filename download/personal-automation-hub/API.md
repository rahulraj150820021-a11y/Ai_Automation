# API

## HTTP endpoints

### `GET /health`

Deep component check. Statuses are honest:
`verified` (checked at runtime) / `configured (not verified)` (a secret
exists — that proves nothing about the service) / `missing` /
`degraded`. Returns 200 when everything required is present, 503
otherwise. Response body (abridged):

```json
{
  "ok": true,
  "service": "personal-automation-hub",
  "model": "openai/gpt-oss-120b",
  "checks": {
    "database": "connected", "databaseTables": "verified",
    "memoryTables": "verified", "webhookIdempotency": "verified",
    "indexes": "verified", "rateLimiting": "verified",
    "queueConsumer": "verified", "queue": "configured",
    "secrets": "configured",
    "automationPlanning": "verified", "executionEngine": "verified",
    "scheduler": "implemented (verify the cron trigger in wrangler.toml)",
    "goalsTasks": "verified", "knowledgeBase": "verified",
    "researchStorage": "verified", "proactiveAgent": "verified",
    "webDashboard": "verified", "aiUsageMetrics": "verified",
    "memoryTrackingColumns": "verified",
    "researchProviders": { "tavily": "not configured", "rss": "not configured" },
    "whatsapp": "not configured",
    "driveAdapter": "configured (actions disabled)"
  }
}
```

Note: a Cron Trigger cannot be verified from runtime — `/health`
says so instead of pretending.

### `POST /telegram`

Telegram webhook. Requires `X-Telegram-Bot-Api-Secret-Token` matching
`TELEGRAM_WEBHOOK_SECRET` (401 otherwise), JSON content type (415),
≤256 KB (413). Handles `message` and `callback_query` updates with
lease-based idempotency (a busy update answers 503 so Telegram
retries). Callback data formats: `hub:<page>` (dashboard menu) and
`plan:a|c|r:<planId>:<24-hex-token>` (approval buttons, ≤64 bytes).

### `/whatsapp` (404 until WhatsApp is configured)

- `GET`: Meta webhook verification handshake — echoes `hub.challenge`
  when `hub.verify_token` matches `WHATSAPP_VERIFY_TOKEN`, else 403.
- `POST`: WhatsApp Business Cloud API payloads. Text messages are
  normalized into the shared pipeline with identity
  `{platform: "whatsapp", platformUserId: <from>}`; redeliveries are
  deduplicated by message id; non-text messages and status updates are
  acknowledged and ignored.

### `/dashboard`

- `GET /dashboard[?t=<64-hex-token>]`: serves the dashboard HTML. The
  token comes from the `/dashboard` command in chat; without a valid
  token an info page is served.
- `GET /dashboard/api/<section>?t=<token>`: sections `overview`,
  `plans`, `schedules`, `runs`, `memory`, `goals`, `tasks`,
  `knowledge`, `research`, `usage`. All data is scoped to the
  session's identity. 401 on invalid/expired tokens.
- `POST /dashboard/api/action?t=<token>`: body
  `{"action": "approve|reject|pause|resume|cancel", "planId": "..."}`.
  Ownership is enforced; the same core functions as the Telegram
  buttons are used.

## Queue message schema (JOB_QUEUE)

```json
{ "type": "notify", "chatId": 12345, "text": "..." }
```
Sends a Telegram notification. Idempotent per queue message id via
`queue_dedupe`.

```json
{ "type": "execute", "executionId": "run-<13digits>-<4>-<6hex>" }
```
Executes an automation run. The run is claimed atomically in D1
(`status='queued' AND available_at <= now`), so duplicate deliveries
and competing consumers are harmless; completed steps are skipped on
retry. Invalid ids are acknowledged and ignored.

Unknown types and non-object bodies are always acknowledged (never
crash the consumer, never retry-loop).

## Groq usage

Model: `GROQ_MODEL` if set (validated pattern) else
`openai/gpt-oss-120b`. Every call is logged into `ai_usage` with
purpose (`chat`, `summary`, `planner`, `report`, `agent_planner`,
`agent_synthesis`) and token counts from the provider's usage field.
Message content is never logged.
