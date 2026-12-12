# Google Apps Script Integration

Connect your own Google Apps Script projects and call their functions as
tools from the hub — chat, agent plans and the dashboard all use the same
`apps_script_call` tool from the universal registry.

## Why Apps Script

- Native Google OAuth handles Gmail/Calendar/Drive directly (see
  [GOOGLE_OAUTH_SETUP.md](GOOGLE_OAUTH_SETUP.md)) — reliable for the
  built-in tools.
- Apps Script is for everything else: your own functions, spreadsheet
  logic, custom Workspace workflows. It runs on Google's infrastructure
  under YOUR Google account — no extra credentials, no server to run.

Both can coexist. The legacy env-var adapter
(`GOOGLE_SCRIPT_FUNCTIONS` + `DRIVE_ADAPTER_URL`) still works; this is
its multi-connection successor.

## Setup (5 minutes, all free)

1. Open [script.google.com](https://script.google.com) → **New project**.
2. Delete the placeholder, then paste the **starter template** (copy it
   from the dashboard → **Apps Script** tab → "Copy template").
3. Set `SECRET` at the top of the template to a long random string.
4. Run the functions you want once manually if Apps Script asks for
   permissions (Gmail/Calendar/Drive scopes are granted to the script on
   first use — a one-time Google consent).
5. **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Deploy. The HMAC secret protects the endpoint — "Anyone" only means
     the URL is reachable, not that requests are accepted.
6. In the dashboard → **Apps Script** tab: paste the name, the `/exec`
   deployment URL and **the same secret** → **Add connection**.
7. The hub immediately runs a health check and syncs the function list.
   **Enable** the functions you want exposed as tools.

To add your own function, register it in the template's `ACTIONS` object
and redeploy, then run **Test connection** in the dashboard — new
functions appear (disabled by default; enable them explicitly).

## Authorization for Google services (inside your script)

The template's example functions use the Apps Script built-in services.
They run as your account with the scopes they need — Google shows the
consent when the script first touches each service:

| Service | Apps Script service | Typical scopes requested |
|---|---|---|
| Gmail | `GmailApp` | `mail.google.com/` (read/send) |
| Calendar | `CalendarApp` | calendar read/write |
| Drive | `DriveApp` | drive file access |
| Sheets | `SpreadsheetApp` | spreadsheets |
| Docs | `DocumentApp` | documents |
| Forms | `FormApp` | forms |
| Contacts | `ContactsApp` (in the script) | contacts |
| Tasks | `TasksApp` (in the script) | tasks |

Read actions are marked `risk: low`, writes `medium`, destructive or
external sends `high` — high-risk functions need an explicit confirmation
from the dashboard before they run.

## Security model

- **Only** `https://script.google.com/…/macros/s/…/exec` URLs are
  accepted (SSRF: no private hosts, no proxies, no credentials in URLs).
- Per-connection secret, **AES-256-GCM encrypted at rest**; never in the
  URL, never returned by the dashboard API.
- Every request is **HMAC-SHA256 signed** over
  `timestamp|action|JSON(args)` with a ±5-minute window, and the template
  rejects **replays** (monotonic last-seen timestamp). Apps Script Web
  Apps cannot read custom HTTP headers in `doPost`, so the signature and
  timestamp travel inside the JSON body.
- Actions run only if they are **listed in the deployment** (no `eval`)
  **and enabled** in the hub's `apps_script_functions` allowlist.
- Bounds: 25 s timeout, 32 KB args, 512 KB responses.
- The connection can only run what you registered — it never gains
  broader access to the hub.

## Using the tools

- **Chat**: "Search my Gmail for invoices with Apps Script" — the router
  picks `apps_script_call` when it is enabled.
- **Plans**: `apps_script_call` with `{ "action": "sheets_write",
  "connection": "My Scripts", "args": { … } }`.
- **Dashboard**: Apps Script tab → Test / enable / run functions, with
  call counts and failures per function.

## Troubleshooting

- **"non-JSON response"** — the URL is not an `/exec` Web App deployment
  (a `/dev` URL or a script editor URL will not work).
- **"signature mismatch"** — the secret in the dashboard differs from the
  `SECRET` in the template.
- **"stale timestamp"** / **"replayed request"** — clock skew over 5
  minutes, or a replayed request; both are rejected by design.
- **Functions missing** — run **Test connection** (it calls the
  deployment's `list_functions`) and enable them.
- **Quota errors** — Apps Script has daily quotas per account (e.g. mail
  reads); failures surface honestly in the function stats.
