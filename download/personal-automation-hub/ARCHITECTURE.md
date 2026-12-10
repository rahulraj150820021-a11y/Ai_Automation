# Architecture

## Deployment shape (unchanged from the original project)

One Cloudflare Worker (`worker.js`, ES module) plus:

- **D1** (`DB`) — all persistent state
- **Queues** (`JOB_QUEUE`) — async execution of automation runs and notifications
- **Cron Triggers** (`*/5 * * * *`) — schedule dispatch, lease recovery, proactive scan
- **Groq API** — chat, planning, report synthesis, research synthesis
- **Telegram Bot API** — primary channel
- **WhatsApp Business Cloud API** — optional second channel
- **Google Apps Script adapter** — optional Drive/Script operations
  behind `DRIVE_ADAPTER_URL` / `DRIVE_SHARED_SECRET`

## Module map (logical, inside worker.js)

| Module | Responsibility | Key functions |
| --- | --- | --- |
| Configuration | limits, prompts, constants | `LIMITS`, `REQUIRED_*` |
| HTTP routing | `/health`, `/telegram`, `/whatsapp`, `/dashboard` | `fetch` |
| Telegram webhook | auth, validation, lease idempotency | `handleTelegram` |
| Callback handling | menu + plan approval buttons | `handleCallbackQueryUpdate`, `processPlanCallback` |
| Intent detection | conservative NL routing | `detectIntent` |
| Update processing | commands, subsystem routing | `processUpdate`, `handleCommand` |
| Channel abstraction | platform-independent delivery | `sendChannelMessage`, `sendChannelRaw` |
| WhatsApp | webhook handshake, message normalization | `handleWhatsAppWebhook` |
| Memory | persistence, retrieval, privacy, feedback | `saveConversationMessage`, `selectRelevantMemories`, `handleProfileCommand` |
| Summaries | rolling conversation summaries | `maybeSummarizeConversation` |
| AI provider | Groq client with retries + usage logging | `groqChat`, `askGroq` |
| Planning | planner prompt, validation, approval | `handleAutomationRequest`, `validatePlanDraft`, `approvePlanByOwner` |
| Scheduling math | IANA timezones, DST, next occurrence | `nextScheduleOccurrence`, `localToUtcMs` |
| Cron dispatcher | due schedules, lease recovery, redispatch | `scheduledHandler`, `dispatchSchedule` |
| Execution engine | atomic claims, action chains, retries | `processExecuteMessage`, `finishRun` |
| Action registry | allowlisted actions | `ACTION_REGISTRY` |
| Management | commands + NL controls | `handlePlansCommand`, `setScheduleStatusByPlan` |
| Goals/tasks | productivity data | `handleGoalCommand`, `handleTaskCommand` |
| Knowledge base | notes, reports, research docs | `saveKnowledgeDocument`, `searchKnowledge` |
| Research | providers, dedupe, cited reports | `runResearchPipeline` |
| Proactive agent | observations with evidence | `runProactiveScan` |
| Dashboard | sessions, API, HTML | `handleDashboardRequest`, `createDashboardSession` |
| Usage metrics | AI token accounting | `buildUsageSummary` |
| Rate limiting | D1-backed, isolate-independent | `checkRateLimit` |
| Queue consumer | `notify` + `execute` messages | `handleQueueBatch`, `processQueueMessage` |
| Idempotency | webhook lease, plan tokens | `claimUpdate`, `PLAN_CALLBACK_PATTERN` |
| Health | subsystem checks | `healthCheck` |

## Data flow: a scheduled automation

```
user request ("send me a daily briefing at 8")
  → intent detection → planner (Groq, JSON) → strict validation
  → automation_plans (awaiting_approval) + approval keyboard
  → user approves → runtime schedule created (next_run_at computed)
  → cron tick: atomic schedule claim → execution run created
    (idempotency key = scheduleId:occurrence) → queue message
  → consumer: atomic run claim → action chain executes
    (completed steps skipped on retry) → events + result stored
  → telegram_notify delivers the report; failures notify the owner
```

## Execution safety sequence (enforced by construction)

```
REQUEST → INTENT → AI PLAN → INPUT VALIDATION → MISSING-INFO CHECK
→ RISK CLASSIFICATION → USER APPROVAL → PERSISTENT SCHEDULE
→ QUEUE DISPATCH → BACKEND AUTHORIZATION (ownership re-checked)
→ ALLOWLISTED ACTION EXECUTION → RESULT VALIDATION
→ PERSISTENT EXECUTION LOG → USER NOTIFICATION
```

- The AI never receives or produces executable code — only validated
  JSON parameters for registry actions.
- Approvals are single-use tokens, ownership-checked and expiring.
- Unapproved or cancelled plans are re-checked at dispatch **and** at
  execution time.
- Every consequential action has a traceable row in
  `automation_execution_runs` + `automation_execution_events`.

## Integration boundaries

- Outbound HTTP is restricted to: `api.groq.com`,
  `api.telegram.org`, `api.tavily.com` (if configured),
  `graph.facebook.com` (if configured), the configured RSS feeds
  (https only, operator-supplied) and `DRIVE_ADAPTER_URL` (https
  only). No user-supplied URL is ever fetched (SSRF posture, see
  SECURITY.md).
- Retrieved web content is passed to the model only inside explicit
  `UNTRUSTED SOURCE DATA` markers with instructions to treat it as
  data (prompt-injection defense).
- Platform identities (`telegram:12345` vs `whatsapp:9199…`) are
  never merged; all data is keyed by platform + platform_user_id.

## v7 module layout

The deployment entry point stays `worker.js` (wrangler `main`), which
now imports two standalone modules — the start of the modularization
the project needs, chosen deliberately as the two largest, fully
self-contained layers:

```
personal-automation-hub
├── worker.js              # entry: webhook/queue/cron handlers, gateway,
│                          # automation engine, research, commands, dashboard API
└── src/
    ├── files-engine.js    # pure: ZIP + DEFLATE (RFC 1951), DOCX/XLSX/PPTX/PDF
    │                      # extraction, chunking (no deps, no I/O)
    └── dashboard-html.js  # pure: the complete single-page dashboard UI
```

Both modules are dependency-free pure functions — the safest possible
first split. The remaining layers (core helpers, telegram-api, alerts,
gateway, automation, research, commands) follow the same pattern; they
are currently organized as clearly-bounded sections inside worker.js
(each with a `// === SECTION ===` header) and can be extracted
incrementally with the same test-battery safety net (652 checks).
Zero npm dependencies anywhere; wrangler bundles the ES modules
automatically.
