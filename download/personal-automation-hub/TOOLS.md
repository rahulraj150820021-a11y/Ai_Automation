# Tool registry — complete reference

Every automation action is a REGISTERED tool: code-defined, input-
validated, risk-classified, permission-checked. The model can only
call these tools — it can never execute JavaScript, SQL or shell
commands, and there is no unrestricted internal API surface.

## Risk levels and gating

| Risk | Meaning | Gate |
| --- | --- | --- |
| low | read-only | plan approval only |
| medium | reversible write | plan approval |
| high | send / delete / external comms | plan approval (high-risk review), never tool-test |

Disabling a tool (dashboard → Tools) refuses it in new plans AND fails
honestly in already-approved plans. Tool execution history lives in the
execution-run records; every tool call by an integration writes a
system event.

## Core (14)

telegram_notify · report_generate · research_run · google_drive_save ·
google_drive_search · google_apps_script_run · condition ·
backup_create · gmail_search (adapter) · calendar_list (adapter) ·
calendar_create (adapter) · sheets_append (native-first) ·
docs_create (native-first) · email_send (native-first)

## Google Workspace — native OAuth (31)

**Gmail (10):** gmail_search* · gmail_get_message · gmail_list_threads ·
gmail_get_thread · gmail_search_unread · gmail_search_important ·
gmail_summarize · gmail_extract_tasks · gmail_create_draft ·
gmail_reply_draft · gmail_send (high risk; needs the gmail.send scope;
AI may prepare drafts — sending requires an approved plan)

**Drive (10):** drive_search · drive_list_files · drive_get_metadata ·
drive_read_file · drive_download (text exports; binary is refused
honestly) · drive_upload · drive_create_folder · drive_move_file ·
drive_rename_file · drive_delete_file (high risk, app-created files
only by scope)

**Sheets (7):** sheets_list · sheets_read · sheets_search ·
sheets_append* · sheets_update (≤200 cells) · sheets_create ·
sheets_clear (≤2000 cells, whole-column ranges blocked)

**Docs (6):** docs_read · docs_create* · docs_append · docs_update ·
docs_summarize · docs_export

**Calendar (7):** calendar_list_events* · calendar_get_event ·
calendar_create_event* (via calendar_create) · calendar_update_event ·
calendar_delete_event · calendar_find_free_time · calendar_daily_agenda

(*) = also available through the Apps Script adapter when OAuth is not
connected; native OAuth always takes priority.

## Integrations (9)

github_issues_list · github_issue_create · notion_search ·
notion_create_page · todoist_add_task · todoist_list_tasks ·
slack_post_message (high risk) · discord_send (high risk) · webhook_call
(SSRF-guarded, HMAC-signed, high risk)

## Web & environment (3)

weather_forecast (keyless Open-Meteo) · research RSS/Tavily pipeline ·
website change monitors (hash-based)

Every tool above is backed by the tested code paths in the local test
suites (v7 + v8) with mocked external APIs; live verification steps
are in DEPLOYMENT.md §H.

## v9 additions

- **Smart router** (`src/router.js`): every plain message is routed to
  chat / a registered tool / web search / research, and the router
  decides whether previous context is needed. Fast paths (greetings,
  explicit `research|search` phrasing) skip the model entirely. Tools
  are limited to non-high-risk registry entries; invented names degrade
  to a plain answer.
- **Chat windows** (`src/context-window.js`): the 1-hour close rule,
  2-3 line summaries, raw-message deletion, cron sweep, `/context`.
- **SearXNG** (`SEARXNG_URL`): self-hosted meta-search, SSRF-guarded,
  first-class research provider and the router's search backend.
- **Screenshot service** (`SCREENSHOT_API_URL` +
  `SCREENSHOT_SHARED_SECRET`): `/screenshot <url>` renders via your
  self-hosted service and delivers the photo through Telegram (JPEG/
  PNG/WebP magic-byte checked, 5 MB cap, 30 s budget).
