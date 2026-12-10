# Memory

## Architecture

Three layers, all in D1 and keyed by `platform + platform_user_id`
(Telegram and WhatsApp identities are always separate):

1. **Conversation history** (`conversation_messages`) — every user and
   assistant message with role, chat and timestamp. Recent window goes
   to the model (default 16 messages, char-budgeted).
2. **Rolling summaries** (`conversation_summaries`) — one row per
   conversation, upserted atomically past a threshold (40 new
   messages, keeping 16 recent). Preserves decisions and open tasks.
3. **Long-term memory** (`user_memory`) — only what you explicitly
   saved (or explicitly approved), categorized, audited and isolated.

## Context assembly (per message)

System prompt → relevant long-term memories → rolling summary →
recent history → current message. Relevance is keyword-overlap
scoring: standing preferences are always included; other memories
need topical overlap; a few recents are the fallback. Prompt size is
bounded by the `MEMORY_CONTEXT_*` limits. Selected memories get a
best-effort `last_used_at` update when the optional column exists.

## Categories

preference, project, workflow, configuration, personal, note —
auto-classified on save, correctable by re-saving with `/remember`.

## Privacy rules (enforced in code)

- Passwords, API keys, tokens, payment data and high-entropy secrets
  are **never stored**, even on explicit request (`/remember password:
  hunter2` is refused with an explanation).
- Memories are deactivated (`/forget`, `/clear_memory confirm`), never
  hard-deleted without a trace; every change is audited in
  `memory_audit`.
- Ownership isolation: one user can never read, list or act on
  another user's memories (covered by tests).
- Corrections: re-saving with the same key updates in place — future
  retrieval immediately reflects the correction.
- Natural-language feedback: "stop suggesting X" deactivates matching
  memories; the proactive agent honors a `proactive agent: off`
  memory.

## Commands

- `/remember [key]: [value]` — save/update (also "key = value", "key
  is value", free-form notes).
- `/memory` — list active memories.
- `/forget [keyword]` — deactivate matching memories.
- `/clear_memory confirm` — deactivate all (explicit confirmation
  required).
- `/history` — per-chat and total message counts, summary status.
- `/profile` — your profile built from actual saved memories:
  timezone, preferences, personal facts, proactive-agent setting.

## What is deliberately NOT done

- No automatic extraction of memories from ordinary conversation (the
  roadmap allows AI extraction, but storing without explicit consent
  was judged the wrong default for a personal hub; every long-term
  memory traces to a user command).
- No inferred sensitive attributes; no secret storage under any
  circumstance.
