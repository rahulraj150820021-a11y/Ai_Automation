# Integrations

## Google Workspace — native OAuth 2.0 (v8, recommended)

One-time setup (free):
1. Google Cloud Console → create a project → enable the Gmail, Drive,
   Sheets, Docs and Calendar APIs for it.
2. OAuth consent screen (External, your account as test user).
3. Create an OAuth Client ID (Web application). Add the redirect URI:
   `https://<your-worker>.workers.dev/dashboard/oauth/google/callback`
4. `wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET` and set the
   `GOOGLE_OAUTH_CLIENT_ID` var.
5. Dashboard → OAuth Connections → Connect a Google account. Scopes are
   least-privilege; omit gmail.send at the consent step to make
   sending impossible.

31 tools become available (TOOLS.md) with encrypted refresh tokens,
automatic refresh, health checks, disconnect (token revoked), and
multi-account support. The Apps Script adapter path below remains as a
fallback and works independently.


## Google Workspace (via YOUR Apps Script adapter)

All Google access runs through your own Apps Script web app — your
OAuth, your scopes, your audit trail. The Worker never stores Google
tokens. Adapter contract (JSON over https, X-Hub-Secret header):

| Function | Used by | Returns |
| --- | --- | --- |
| driveSave / driveSearch | google_drive_save / _search actions | file ids |
| gmailSearch | /email, gmail_search action | { ok, messages:[{id,from,subject,snippet}] } |
| gmailCreateDraft | /draft | { ok, draftId } — NEVER sends |
| gmailSend | email_send action (plan approval required) | { ok, messageId } |
| calendarList | /calendar, calendar_list action | { ok, events:[{title,startIso}] } |
| calendarCreate | calendar_create action (approval required) | { ok, eventId } |
| sheetsAppend | sheets_append action | { ok, rowNumber } |
| docsCreate | docs_create action | { ok, docId, url } |
| runScript | google_apps_script_run (allowlisted) | { ok, result } |

Enable: ADAPTER_ACTIONS_ENABLED="true" + list functions in
GOOGLE_SCRIPT_FUNCTIONS. Until then every command/action explains the
setup honestly — nothing is presented as connected before it is.

**Email safety**: drafts never send; sending is a high-risk plan action
that requires your explicit plan approval. Nothing deletes mail.

## Telegram

Primary interface: bot commands (auto-registered via setMyCommands),
inline keyboards, voice, documents, photos.

## WhatsApp (optional)

Official Cloud API (WHATSAPP_* secrets). Off until configured.

## Web

- Tavily search (free key) for /search and research.
- Jina Reader (free, keyless) as page-extraction fallback.
- Website monitors: hash-based change detection on your own URLs,
  checked by the cron scheduler, one Telegram alert per change.

## Explicitly blocked

- Browser automation (Phase 32): a Worker cannot run a browser; needs
  a user-owned renderer. /screenshot explains instead of pretending.
- Any paid API as a mandatory or fallback dependency.
