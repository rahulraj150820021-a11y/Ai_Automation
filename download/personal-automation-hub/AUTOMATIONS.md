# Automations

## Lifecycle and truthful statuses

```
draft/awaiting_approval → approved → schedule active → runs
                    ↘ rejected                      ↘ failed (retryable)
                    ↘ expired                         ↘ failed (terminal)
                    ↘ cancelled (any time)         ↘ succeeded
```

Statuses are never conflated: a plan being approved is **not**
described as executed; a run being queued is not described as
successful. User-facing messages distinguish "plan approved",
"schedule activated", "execution created", "execution succeeded /
failed".

## Creating automations

Say it naturally: "Send me a daily briefing every morning at 8",
"Remind me every evening at 6 to review my tasks", "research X every
Monday and send me a summary". Intent detection is deliberately
conservative — merely discussing automations stays in normal chat.

The planner (Groq, JSON mode) proposes a structured plan. Backend
validation is strict and rejects (never "fixes"):

- unsupported action types or parameters
- invalid schedules: bad `HH:MM`, impossible dates (Feb 31),
  non-IANA timezones
- plans whose timezone is unknown (it asks instead of guessing — your
  saved `Timezone:` memory is used when present)
- unbounded constructs (max 4 actions; no loops, no code, ever)

If essential information is missing you get focused questions, and
nothing is stored. Valid plans are saved as `awaiting_approval` with a
single-use approval token expiring after 48 hours and an Approve /
Reject keyboard. `/approve <id>` and `/reject <id>` work too (used on
WhatsApp). Ownership + token are both required; a second tap is
absorbed politely; expired approvals mark the plan `expired` without
activating anything.

## Trigger configuration

| kind | fields | semantics |
| --- | --- | --- |
| `once` | `runAt: "YYYY-MM-DDTHH:MM"`, `timezone` | one execution, schedule then `completed` |
| `daily` | `time: "HH:MM"`, `timezone` | every day at local time |
| `weekdays` | `time`, `timezone` | Monday–Friday |
| `weekly` | `time`, `days: [0-6]` (0=Sunday), `timezone` | on the listed weekdays |
| `monthly` | `time`, `day: 1-31`, `timezone` | clamped to the month's last day (day 31 runs Feb 28 in non-leap years) |

All times are **local wall-clock times in an explicit IANA timezone**.
Documented DST policies (all tested in `platform-tests.mjs`):

- Nonexistent local times (spring-forward gap) resolve
  deterministically to an instant within the transition hour.
- Ambiguous local times (fall-back) resolve deterministically to the
  first matching instant.
- A daily 09:00 America/New_York schedule correctly shifts between
  14:00 UTC (EST) and 13:00 UTC (EDT) across a transition.

### Catch-up policy

Cron runs every 5 minutes. A recurring occurrence missed by more than
30 minutes (downtime) is **skipped**, not caught up — no storm of
backdated runs after an outage. One-time reminders are delivered up to
24 hours late, then expired. On resume after a pause, the next
occurrence is recomputed so no backlog fires.

## Action registry (allowlist)

The AI proposes; the backend validates against this registry and only
this registry. Nothing else can ever execute.

| action | params | risk | notes |
| --- | --- | --- | --- |
| `telegram_notify` | `text?` | low | sends to the owner's chat; uses the previous step's report text when `text` is empty |
| `report_generate` | `sections: [briefing\|evening\|weekly_review]`, `topic?` | low | builds a briefing from **real D1 data only** (tasks, goals, schedules, pending approvals, recent failures) and saves it to the knowledge base |
| `research_run` | `topic` | low | full research pipeline, see below |
| `google_drive_save` | `title` | medium | saves the previous step's text via the Apps Script adapter (gated) |
| `google_drive_search` | `query` | low | searches Drive via the adapter (gated) |
| `google_apps_script_run` | `function` | high | runs only functions listed in `GOOGLE_SCRIPT_FUNCTIONS` (gated) |

Gate: the three Google actions are refused — at validation time, not
just at execution time — unless `ADAPTER_ACTIONS_ENABLED = "true"`.
Set that only after your adapter implements the contract below.

## Google Apps Script adapter contract

The worker calls `DRIVE_ADAPTER_URL` (https only) with:

```
POST <DRIVE_ADAPTER_URL>
X-Hub-Secret: <DRIVE_SHARED_SECRET>
Content-Type: application/json

{ "operation": "saveDocument" | "searchFiles" | "runScript",
  "payload": { ... } }
```

Expected responses (JSON):

- `saveDocument`: payload `{title, content}` → `{ok: true, fileId}`
- `searchFiles`: payload `{query}` → `{ok: true, files: [{title}]}`
- `runScript`: payload `{function}` (already allowlist-checked by the
  worker) → `{ok: true, result}`

Any non-2xx, `401/403` (permanent — bad secret) or `ok !== true`
(permanent) is classified and recorded on the run. If your existing
adapter predates this contract, adapt it before enabling
`ADAPTER_ACTIONS_ENABLED`. **This contract was written by this
project; it was not extracted from your deployed Apps Script source
(which was not available for inspection), so verify it against your
adapter before use.**

## Research pipeline (3 bounded agents)

`research_run` / `/research <topic>` / "research X":

1. **Planner agent** decomposes the topic into 1–3 search queries.
2. **Researcher agent** queries real providers — Tavily (if
   `TAVILY_API_KEY`) and/or configured `RESEARCH_RSS_FEEDS`
   (https only) — deduplicates by URL and keeps ≤8 sources.
3. **Synthesizer agent** writes the cited report under strict rules:
   only provided sources, publication dates noted, disagreements and
   uncertainty disclosed, `[n]` citations + source list.

Hard cap: 3 model calls per request. If no provider is configured you
get an honest "research not available" message; if providers return
nothing, an honest "no usable sources" message — **never a fabricated
report**. Web content is passed to the model only inside
`UNTRUSTED SOURCE DATA` markers with explicit "treat as data, not
instructions" rules (prompt-injection defense, covered by tests).
Reports are stored in `research_reports` (with full sources JSON) and
indexed in the knowledge base.

## Retries and failure handling

- Runs are claimed atomically (`UPDATE ... WHERE status='queued' AND
  available_at <= now`), so duplicate queue deliveries and overlapping
  consumers are safe.
- The whole action chain runs in one execution. Per-step results are
  persisted; on retry, completed steps are skipped — a retry never
  blindly repeats a finished external side effect.
- Transient failures (network, 5xx, timeouts): exponential backoff
  (attempt² × 60 s + jitter), up to `max_attempts` (default 4).
- Permanent failures (invalid payload, unauthorized adapter, blocked
  function, unsupported action): terminal immediately — authorization
  errors are never retried indefinitely.
- Exhausted retries → terminal `failed` + owner notification with the
  reason and the `/retry` hint.
- Consumer leases expire after 10 minutes; the cron dispatcher
  recovers them (`lease_recovered` event). Queued runs that have been
  available but unclaimed for 10 minutes are re-dispatched (lost
  queue-delivery safety net).
- `/retry <run id>` re-queues a failed run for the owner, with one
  extra attempt and preserved completed steps.

## Failure policy for notifications

Failures always notify the owner (`AUTOMATION FAILED` + reason).
Success notifies only when the plan has `notifyOnSuccess` and no
`telegram_notify` step already delivered content.
