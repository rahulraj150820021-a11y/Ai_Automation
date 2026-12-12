# Google OAuth Setup

How to connect a Google account to the Personal Automation Hub with native
OAuth 2.0 — and what to do when the connection fails. This document
describes the **repaired flow (v11)**: before v11, a PKCE implementation
bug made every live connection fail at the token exchange (see
"Troubleshooting" below).

## One-time Google Cloud Console setup (free)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → create
   (or pick) a project.
2. **APIs & Services → Library** — enable: Gmail API, Google Calendar API,
   Google Drive API, Google Sheets API, Google Docs API.
3. **APIs & Services → OAuth consent screen** — External, add your Google
   account as a **test user** (while in testing mode the app is free and
   only test users can connect — that is enough for personal use).
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**
   → Web application → **Authorized redirect URIs** — paste the EXACT
   redirect URI shown in the dashboard (OAuth Connections):
   ```
   https://<your-worker>.workers.dev/dashboard/oauth/google/callback
   ```
   It must match character-for-character (no trailing slash, same host).
5. Copy the **Client ID** and **Client Secret**.

## Worker secrets

Set both as Cloudflare Worker secrets (never in the code or the dashboard):

```
wrangler secret put GOOGLE_OAUTH_CLIENT_ID
wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET
```

Optional: `GOOGLE_OAUTH_REDIRECT_URI` to pin the redirect URI explicitly
(default: `https://<worker-origin>/dashboard/oauth/google/callback`).

The dashboard's OAuth Connections page shows a live setup checklist
(client ID, client secret, redirect URI, account connected, scopes granted)
and warns when the client ID is set but the secret is not — the consent
screen would start but the exchange would always fail.

## Connecting

Dashboard → **OAuth Connections** → "Connect a Google account" → pick your
account → consent. The flow is:

1. The worker generates **one PKCE pair** and a single-use state bound to
   your dashboard user (10-minute expiry) and stores the verifier in D1.
2. Google shows the consent screen for the least-privilege scopes
   (Gmail read/compose/send, Drive metadata/file, Sheets, Docs, Calendar, Tasks (v16),
   openid, email).
3. Google redirects to the callback. The worker validates the state
   (single-use, unexpired), exchanges the code **with the stored PKCE
   verifier**, reads your userinfo, and stores access + refresh tokens
   **encrypted (AES-256-GCM envelope)** in D1.
4. The dashboard shows the account as connected with granted scopes.

Tokens never reach frontend JavaScript, logs, or API responses — the
dashboard shows only masked hints.

## Error codes (structured, secret-free)

| Code | Stage | Meaning | Action |
|---|---|---|---|
| `GOOGLE_OAUTH_CONSENT_DENIED` | consent | You (or Google) denied the screen | Start again from the dashboard |
| `GOOGLE_OAUTH_CALLBACK_INVALID` | callback | Missing state or code | Start again from the dashboard |
| `GOOGLE_OAUTH_INVALID_GRANT` | token_exchange | Rejected code: expired, replayed, PKCE mismatch, or the redirect URI changed since consent | Start again; if it persists re-check the redirect URI |
| `GOOGLE_OAUTH_REDIRECT_MISMATCH` | token_exchange | Redirect URI ≠ the one registered in Google Cloud Console | Copy the exact URI from the dashboard into Credentials → Authorized redirect URIs |
| `GOOGLE_OAUTH_CLIENT_CONFIG` | token_exchange | Invalid client ID/secret | Check both worker secrets |
| `GOOGLE_OAUTH_CALLBACK_FAILED` | token_exchange | Other exchange failure | Check worker secrets and Google Cloud configuration |

## Troubleshooting

- **"Connect" opens consent, then "Connection failed: token exchange"** —
  before v11 this was the PKCE bug (verifier and challenge generated as two
  different pairs; every exchange returned `invalid_grant`). Fixed in v11
  and regression-tested (`v11-tests`, "stored verifier reproduces the sent
  code_challenge").
- **Invalid redirect URI** — the registered URI must be byte-identical to
  the one the dashboard shows.
- **"Access blocked: app not verified"** — add your Google account as a
  test user on the consent screen, or publish the app.
- **Account shows "expired"** — the refresh token was revoked (password
  change, revoked in Google Account → Security → Third-party access, or
  unused for 6+ months). Reconnect from the dashboard.
- **Missing scopes on an old account** — reconnect once: the flow always
  requests the full canonical scope set and updates the stored grants
  (there is no need to disconnect first).
- **Dashboard login vs Google connection** — these are different things:
  dashboard access is your Telegram-minted session; Google connection is
  the OAuth account. The checklist on the OAuth Connections page separates
  them.

## Scope matching (technical)

Internal tools use short aliases (`auth/gmail.readonly`); Google returns
space-separated canonical URLs. Matching normalizes both sides and
compares **exact scope tokens** — never substring matching (v11 closed the
trap where `calendar.readonly` would satisfy `auth/calendar`). A tool that
lacks its scope fails with the canonical missing scope, not silently.

## Security properties

Single-use state (10-minute TTL, bound to the platform user) · PKCE S256
· encrypted tokens at rest · refresh never overwrites the stored refresh
token · concurrent refreshes deduplicated · one automatic refresh+retry on
401 · HTML-escaped callback (XSS-safe) · all connections/disconnections
audited · no tokens or client secrets in any response or log.
