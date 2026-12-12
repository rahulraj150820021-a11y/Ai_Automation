# Google Workspace Test Report — Stage 17

## What IS verified (automated, against the documented API shapes)

| Area | Evidence |
|---|---|
| OAuth: PKCE verifier/challenge consistency, state validation, token encryption, refresh, exact scope normalization, account selection, disconnect | v11 suite; v12/v13 regressions |
| Gmail read/search/threads/drafts/reply/send + summarize/extract-tasks | v9/v11 suites (mocked Gmail API, native-first path) |
| Calendar agenda/get/update/find-free-time/delete | v9 suite (mocked Calendar API) |
| Drive list/search/upload/download/read/folder/rename/move/delete/metadata | v9 suite (mocked) |
| Sheets list/create/read/update/clear/search | v9 suite (mocked) |
| Docs read/update/append/export/summarize | v9 suite (mocked) |
| Google Tasks (v16) list/create/complete | v16 suite: registry + risk levels, scope gating (honest permanent error for accounts without `auth/tasks`), list/create/complete against the documented Tasks API v1 shapes |

## What is NOT verified (honest statement)

**No real Google service was called during this stage.** The sandbox has
no Google OAuth client credentials, no test account consent, and no real
Gmail/Calendar/Drive/Sheets/Docs/Tasks endpoints were reachable. All
"Google" tests use the local fetch mock implementing the officially
documented request/response contracts.

Before production use, verify with a dedicated test account:
1. Connect via the dashboard OAuth flow (PKCE live).
2. Run: gmail unread list, calendar agenda, drive search, one sheet read,
   one tasks list — all harmless reads.
3. Then with approval prompts: draft an email (don't send), create one
   calendar event, create + complete one task.
4. Disconnect and confirm revocation clears stored tokens.

High-risk actions (send, delete) remain approval-gated in code regardless.
