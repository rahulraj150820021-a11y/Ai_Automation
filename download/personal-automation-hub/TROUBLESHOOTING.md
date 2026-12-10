# Troubleshooting

| Symptom | Where to look | Fix |
| --- | --- | --- |
| Bot silent | `wrangler tail`, webhook secret mismatch in Telegram's error | re-register webhook (DEPLOYMENT §C), verify TELEGRAM_WEBHOOK_SECRET |
| "AI service temporarily unavailable" | /logs, /ai_health | provider down/rate limited; circuit re-probes in 60s; check /ai_status |
| "EMERGENCY STOP ACTIVE" | /health, dashboard Security | /resume_all (operators) |
| Provider paused (quota) | /ai_status | waits for UTC reset or raise its limit in the dashboard (AI section) |
| 402 from provider | alert + /ai_status | provider turned paid; auto-disabled under the free-only policy — re-verify terms before relabeling |
| Voice not transcribed | /logs scope voice.transcribe | Groq free-tier limits; try a shorter message |
| No spoken replies | /voice_settings | TTS endpoint not configured (self-hosted, free — VOICE.md); text is always kept |
| File "no_text" | — | scanned PDF; OCR is not configured; extraction never fakes |
| Images refused | /image | GROQ_VISION_MODEL unset — configure a verified vision model |
| "needs two DIFFERENT models" | /research x consensus | add a second provider/model (PROVIDERS.md) |
| Monitor never alerts | /monitors | page must differ in extracted text; check /logs monitor.check |
| Research says "no usable sources" | — | set TAVILY_API_KEY or RESEARCH_RSS_FEEDS |
| Dashboard 401 | — | link tokens expire; send /dashboard again |
| Dashboard 403 on key ops | — | set AI_OPERATOR_USER_IDS with your id |
| Plan won't run after edit | Plans section | editing an approved plan resets approval (security); approve again |
| "tool disabled by operator" | /tools | re-enable in dashboard Tools |
| Scheduled automation missed | /runs, AUTOMATIONS.md | >30min catch-up skipped by design; check cron deployment |
| Queue stuck | /health, wrangler queues | DLQ inspection via `wrangler queues info` |

Diagnostics: /health (full subsystem check), /status, /logs, /alerts,
/runs, /ai_status, /ai_health, /usage. All commands are also documented
in /help.
