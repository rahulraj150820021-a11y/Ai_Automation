# Configuration reference

Every variable the worker actually reads. "Secret" = `wrangler secret
put NAME` (encrypted); "var" = wrangler.toml `[vars]` (plain, non-sensitive).

## Required

| Name | Kind | Purpose |
| --- | --- | --- |
| TELEGRAM_BOT_TOKEN | secret | Bot token from @BotFather |
| TELEGRAM_WEBHOOK_SECRET | secret | Webhook auth (X-Telegram-Bot-Api-Secret-Token) |
| GROQ_API_KEY | secret | Legacy/default AI key (free Groq tier) |

## Strongly recommended

| Name | Kind | Purpose |
| --- | --- | --- |
| AI_CREDENTIAL_ENCRYPTION_KEY | secret | AES-256-GCM key (32+ chars) for dashboard-managed API keys |
| AI_OPERATOR_USER_IDS | var | `"<platform>:<userId>"` list allowed to manage keys, run /ai_test, /backup, emergency controls |
| AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS | secret | Previous encryption key during rotation (see SECURITY.md) |

## Optional

| Name | Kind | Default | Purpose |
| --- | --- | --- | --- |
| GROQ_MODEL | var | openai/gpt-oss-120b | Default chat model |
| GROQ_STT_MODEL | var | whisper-large-v3-turbo | Voice transcription model (Groq free tier) |
| GROQ_VISION_MODEL | var | unset | Vision-capable model; without it images are refused honestly |
| TAVILY_API_KEY | secret | unset | Web search (free tier) |
| RESEARCH_RSS_FEEDS | var | unset | Comma-separated https feeds for research |
| ADAPTER_ACTIONS_ENABLED | var | false | Enable Google adapter actions in automations |
| GOOGLE_SCRIPT_FUNCTIONS | var | unset | Allowlisted Apps Script function names |
| DRIVE_ADAPTER_URL / DRIVE_SHARED_SECRET | secret | unset | Your Apps Script adapter endpoint + auth |
| VOICE_TTS_BASE_URL / VOICE_TTS_SHARED_SECRET | var/secret | unset | Your self-hosted TTS (Kokoro/Indic-TTS) |
| FREE_ONLY_STRICT | var | true | Exclude paid providers from routing (₹0 guarantee) |
| PROVIDER_QUOTA_SAFETY_MARGIN | var | 0.9 | Stop at 90% of each configured provider daily limit |
| SEARXNG_URL | var | unset | Self-hosted SearXNG search (no key; enables /search, research and router web-answers) |
| SCREENSHOT_API_URL | var | unset | Self-hosted screenshot renderer (https) |
| SCREENSHOT_SHARED_SECRET | secret | unset | Renderer auth (>= 16 chars; `wrangler secret put`) |
| GOOGLE_OAUTH_CLIENT_ID | var | unset | Google OAuth client id (native Gmail/Drive/Sheets/Docs/Calendar) |
| GOOGLE_OAUTH_CLIENT_SECRET | secret | unset | Google OAuth client secret (needed for the token exchange) |
| GOOGLE_OAUTH_REDIRECT_URI | var | auto | Override when the callback lives on a custom domain |
| WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_VERIFY_TOKEN | secrets | unset | WhatsApp channel |
| AI_ROUTING_* / settings | — | dashboard | Rotation strategy, budgets (see AI_GATEWAY.md) |

Dashboard-stored settings (settings table): file_retention_days
(0 = keep files forever), tool:<name> enabled/disabled, per-provider
daily request/token quotas, notification prefs, quiet hours.

**Not read by the code (documented as blocked)**: SCREENSHOT_API_URL —
screenshots need a renderer you own; the command explains instead of
pretending.

## Integration credentials (dashboard-stored, encrypted)

GitHub / Notion / Todoist / Slack / Discord / webhook tokens are added
in the dashboard Integrations section — never in wrangler or chat —
and are stored AES-256-GCM encrypted. Weather needs nothing.

## v9 context & memory policy (the explicit rules)

1. **Chat windows**: a gap of more than 1 hour between messages closes
   the window. Its 2-3 line summary is stored; the raw messages are
   DELETED (audit row `window_summarized`). The cron sweep closes
   orphaned windows too, so raw chats never persist longer than ~1 h.
2. **Context need is decided per question**: the smart router marks a
   question `needsContext=false` when it is standalone — history and
   summaries are then not loaded at all (cheaper and often more
   accurate). The system prompt and durable user memories are always
   included.
3. **Memory discipline**: stored memories are short (max 200 chars) and
   important only — durable facts, preferences, decisions, dates.
   `/remember` refuses longer text with guidance.
4. **Router economics**: greetings and explicit phrases bypass the
   model entirely; everything else pays one tiny router call
   (temperature 0, 200 token cap). AI-level failures propagate once —
   the answer call is never a second doomed retry round.

## v9.1 action audit log

`action_log` records every executed action (router tools, plan steps
and runs, email sends, research runs) with `platform_user_id`,
`action_type`, `target` (recipient / topic), `success`, minimal
`metadata_json` and `created_at`. Email bodies and message texts are
never written to it. Rows older than 90 days are pruned automatically by
the cron trigger. Apply `schema-upgrades-v9.sql` to an existing D1
database before deploying v9.1.
