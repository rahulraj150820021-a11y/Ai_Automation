# Release notes — v8.0.0 (Ultimate Edition, 2026-12-10)

## The headline: native Google Workspace OAuth 2.0

Real integration, not an adapter: PKCE + single-use state handshake,
encrypted refresh tokens (AES-256-GCM), automatic refresh with
invalid_grant → reconnect alerts, health checks, disconnect with token
revocation, multi-account with primary election, least-privilege
scopes (omit gmail.send to disable sending entirely). 31 native Google
tools across Gmail/Drive/Sheets/Docs/Calendar; the Apps Script adapter
remains as the fallback path.

## Integrations platform + keyless weather

GitHub, Notion, Todoist, Slack, Discord and generic webhooks with
encrypted credentials, health checks, and approval-gated tools.
Weather (Open-Meteo) needs NO key — `/weather` works out of the box and
feeds the morning briefing when a location is remembered.

## Truly modular (§2 satisfied)

worker.js is now a **514-line entry point** over 14 focused modules in
src/ (core, telegram, gateway, memory, automation, agent, research,
hardening, dashboard, commands, google, integrations +
files-engine/dashboard-html). The split was verified by a line-level
fidelity check (every original line present exactly once) and the full
733-check battery.

## New commands

/weather · /integrations · /history · /run · /ask · /compare ·
/consensus · /draft (native) — /email and /calendar upgraded to
native OAuth first.

## Dashboard

31 sections: new Integrations manager, OAuth Connections, Agent
Activity + tool-test endpoint (read-only tools only).

## Testing

**733 checks, 7 suites** — including a 12-step mocked end-to-end
workflow (§19: connect → Gmail search → summarize → draft → sheet →
calendar event → schedule → execute → notification → history →
pause/resume → emergency stop) and reliability scenarios (expired
tokens, invalid_grant, missing scopes, unconfigured integrations,
SSRF). All external APIs are mocked and labeled as such — no live test
is claimed without live credentials.

## v8 also fixes (found by its own new tests)

- A masked-view bug that broke every native Google call (token columns
  missing from the account loader).
- Integration tools missing timeouts (instant "timed out" failures).
- Missing `execution` context parameters in adapter actions.
- Telegram eating `<email@example.com>` addresses (rendered as
  `(a@b.c)` now).

Migration: `schema-upgrades-v8.sql` (Google OAuth accounts/states,
integrations store). All migrations v2→v8 additive and idempotent
(87 migration checks).
