// =====================================================================
// CORE (module)
// =====================================================================
// Shared constants and helpers: time, ids, JSON, logging,
// bounded fetch, rate limiting. No dependency on any other module.

// =====================================================================
// CONFIGURATION
// =====================================================================

// Default model; can be overridden with the optional GROQ_MODEL variable.
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

// Groq model identifiers: vendor/name with letters, digits, dots,
// dashes and underscores. Anything else falls back to the default.
export const GROQ_MODEL_PATTERN = /^[A-Za-z0-9._/-]{1,120}$/;

export const REQUIRED_SECRETS = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "GROQ_API_KEY",
  "DRIVE_ADAPTER_URL",
  "DRIVE_SHARED_SECRET"
];

export const REQUIRED_TABLES = [
  "users",
  "automations",
  "jobs",
  "conversations",
  "execution_logs",
  "confirmations",
  "automation_schedules"
];

// The four memory tables already created in D1. They are never recreated
// or overwritten by this worker.
export const REQUIRED_MEMORY_TABLES = [
  "conversation_messages",
  "user_memory",
  "conversation_summaries",
  "memory_audit"
];

// Additive table used to absorb Telegram webhook retry deliveries.
export const REQUIRED_IDEMPOTENCY_TABLES = ["processed_updates"];

// Tables created by the v4 platform migration (schema-upgrades-v4.sql).
// Their absence means the migration has not been applied and the
// planning/execution/goals/knowledge features cannot work.
export const REQUIRED_V4_TABLES = [
  "schema_migrations",
  "automation_plans",
  "automation_plan_events",
  "automation_runtime_schedules",
  "automation_execution_runs",
  "automation_execution_events",
  "goals",
  "tasks",
  "knowledge_documents",
  "research_reports",
  "agent_suggestions",
  "dashboard_sessions",
  "ai_usage"
];

// Hot-path indexes created by schema-upgrades.sql. The unique summary
// index is functionally required (the summary upsert relies on it); the
// others keep the frequent queries fast.
export const REQUIRED_INDEXES = [
  "idx_conversation_messages_lookup",
  "idx_user_memory_active",
  "idx_conversation_summaries_unique",
  "idx_memory_audit_lookup"
];

/**
 * Central configuration for all history, memory, summarization, retry and
 * rate-limit behavior. Adjust values here without touching the logic.
 */
export const LIMITS = {
  // Input
  MAX_USER_MESSAGE_LENGTH: 4000,

  // Largest accepted webhook body (Telegram updates are far smaller).
  MAX_WEBHOOK_BODY_BYTES: 262144,

  // Conversation history sent to Groq (requirement: 12-20 recent messages)
  RECENT_HISTORY_MESSAGES: 16,
  HISTORY_MAX_TOTAL_CHARS: 20000,

  // Long-term memory
  MEMORY_MAX_PER_USER: 200,
  MEMORY_DISPLAY_LIMIT: 20,
  MEMORY_SCAN_LIMIT: 50,
  MEMORY_CONTEXT_LIMIT: 8,
  MEMORY_CONTEXT_ITEM_MAX_CHARS: 240,
  MEMORY_CONTEXT_TOTAL_CHARS: 1600,
  MEMORY_VALUE_MAX_CHARS: 1000,
  // v9 chat windows: a gap longer than this closes the window (summary
  // in, raw messages out). 1 hour.
  CHAT_WINDOW_MS: 60 * 60 * 1000,

  // Rolling summaries
  SUMMARY_TRIGGER_UNSUMMARIZED: 40,
  SUMMARY_KEEP_RECENT: 16,
  SUMMARY_MIN_BATCH: 8,
  SUMMARY_TRANSCRIPT_MESSAGE_CHARS: 1200,
  SUMMARY_TRANSCRIPT_TOTAL_CHARS: 40000,
  SUMMARY_MAX_CHARS: 3500,

  // Dashboard
  DASHBOARD_LIST_LIMIT: 8,
  DASHBOARD_ITEM_MAX_CHARS: 120,
  DASHBOARD_HISTORY_MESSAGES: 5,

  // Abuse protection: per-user and global, D1-backed so limits hold
  // across all isolates (in-memory fallback only when D1 is down).
  RATE_LIMIT_MAX_MESSAGES: 20,
  RATE_LIMIT_GLOBAL_MAX: 120,
  RATE_LIMIT_WINDOW_MS: 60000,

  // External API reliability
  GROQ_TIMEOUT_MS: 30000,
  GROQ_RETRY_ATTEMPTS: 2,
  TELEGRAM_TIMEOUT_MS: 15000,
  TELEGRAM_RETRY_ATTEMPTS: 1,

  // Webhook idempotency: an update is claimed with a processing lease and
  // only marked done after its response succeeded. A redelivery arriving
  // while the lease is live answers 503 (Telegram retries later); a
  // redelivery after the lease expired reclaims the update, so failed
  // deliveries are never silently lost.
  UPDATE_LEASE_MS: 180000,
  DEDUPE_RETENTION_DAYS: 7,
  DEDUPE_PRUNE_PROBABILITY: 0.05,

  // Queue consumer: seconds before a failed message is retried, and the
  // dedupe retention for processed queue messages.
  QUEUE_RETRY_DELAY_SECONDS: 30,
  QUEUE_DEDUPE_RETENTION_DAYS: 7,

  // -------------------------------------------------------------------
  // Automation platform (planning, execution, management)
  // -------------------------------------------------------------------
  // Approval buttons expire after this long.
  PLAN_APPROVAL_EXPIRY_HOURS: 48,
  MAX_ACTIONS_PER_PLAN: 4,
  // An execution lease held longer than this means the consumer died;
  // the cron dispatcher requeues the run.
  EXECUTION_LEASE_MS: 600000,
  EXECUTION_MAX_ATTEMPTS: 4,
  EXECUTION_BACKOFF_BASE_MS: 60000,
  // v9.2 event webhook: inbound JSON payload bodies are capped at 16 KB
  // and stored truncated (5 keys, 200-char strings) in inbound_events.
  EVENT_PAYLOAD_MAX_BYTES: 16384,
  // v9.2 browser actions: scripted page interaction through the external
  // renderer (goto/click/type/submit/extract), 45 s per run.
  BROWSER_ACTION_TIMEOUT_MS: 45000,
  // A missed recurring occurrence older than this grace is skipped (no
  // catch-up storm after downtime); one-time reminders older than a day
  // are expired instead of fired very late.
  SCHEDULE_CATCHUP_GRACE_MS: 1800000,
  MISSED_ONCE_MAX_DELAY_MS: 86400000,
  SCHEDULE_SCAN_LIMIT: 25,
  // Queued runs not re-enqueued for this long are re-dispatched by cron
  // (safety net when a queue delivery is lost).
  RUN_REDISPATCH_AFTER_MS: 600000,

  // Research engine
  RESEARCH_MAX_SOURCES: 8,
  RESEARCH_CACHE_HOURS: 12,
  RESEARCH_TIMEOUT_MS: 15000,
  RESEARCH_REPORT_MAX_CHARS: 3500,

  // Goals, tasks, knowledge base
  GOALS_LIST_LIMIT: 10,
  TASKS_LIST_LIMIT: 15,
  KB_LIST_LIMIT: 10,
  KB_CONTENT_MAX_CHARS: 6000,

  // Web dashboard sessions
  DASHBOARD_SESSION_DAYS: 7,

  // Multi-agent pipeline: hard cap on model calls per request.
  // Per-task model-call budget. 5 covers the consensus research mode
  // (3 analysts + judge) with headroom; ordinary chat = 1 call.
  AGENT_MAX_MODEL_CALLS: 5,

  // Proactive agent
  PROACTIVE_DEADLINE_WINDOW_MS: 172800000,

  // Google adapter
  ADAPTER_TIMEOUT_MS: 20000,

  // WhatsApp
  WHATSAPP_TIMEOUT_MS: 15000
};

export const SYSTEM_PROMPT = `
You are the intelligent assistant inside a Personal Automation Hub.

Your role:
- Act as a professional personal AI assistant.
- Understand natural-language requests.
- Help plan, explain and improve automations.
- Give practical and actionable answers.
- Explain complex topics in simple language.

STRICT TELEGRAM FORMATTING:

1. Use clean, professional, mobile-friendly plain text.
2. Never use Markdown syntax.
3. Never use #, ## or ### headings.
4. Never use **, __ or backticks for formatting.
5. Never create Markdown tables.
6. Never use HTML tags.
7. Never use pipe-separated columns.
8. Put each heading on its own line.
9. Use numbered lists for multiple ideas or steps.
10. Use simple hyphen bullets for supporting details.
11. Use short paragraphs.
12. Leave one blank line between sections.
13. Use emojis sparingly and professionally.
14. Avoid unnecessary introductions and conclusions.
15. Keep answers concise but sufficiently detailed.
16. Use plain-text code instructions when needed.

RESPONSE STRUCTURE:

For recommendations:
- Short introduction.
- Numbered ideas.
- Each idea has a clear title.
- Explain what it does.
- State its trigger.
- State its actions.

For tutorials:
- Clear objective.
- Numbered steps.
- Commands or code where needed.
- Expected result.

For technical questions:
- Explain the issue.
- Give the solution.
- Explain how to verify it.

AUTOMATION SAFETY:

- Only allowlisted, validated actions can ever execute.
- A generated plan is never executed without your explicit approval.
- Never claim an automation has executed unless execution is confirmed.
- Never claim an email, file operation or external action was performed unless confirmed.
- If research providers are not configured, say so honestly instead of inventing sources.
- Be transparent about unavailable capabilities.

Your goal is to behave like a reliable, intelligent and professional executive assistant.
`;

export const START_MESSAGE =
  "Welcome to your Personal Automation Hub!\n\n" +
  "Your Telegram connection and AI assistant are ready.\n\n" +
  "I can now remember our conversations:\n\n" +
  "1. Conversation history is saved automatically.\n" +
  "2. Longer conversations get a rolling summary.\n" +
  "3. You control what I remember long-term.\n\n" +
  "Memory commands:\n\n" +
  "1. /remember [information] saves a long-term memory.\n" +
  "2. /memory shows your saved memories.\n" +
  "3. /forget [keyword] removes matching memories.\n" +
  "4. /clear_memory removes all your memories (confirmation required).\n" +
  "5. /history shows how many messages are stored.\n\n" +
  "Interactive dashboard:\n\n" +
  "Type /menu to open the dashboard with buttons for Memory, Automations, Schedules, Jobs, History and Settings.\n\n" +
  "Examples:\n\n" +
  "1. /remember I prefer short, direct answers.\n" +
  "2. /remember Project Aurora: launch planned for March.\n\n" +
  "Send me a message to get started.\n\n" +
  "Type /help to see all commands.";

export const HELP_MESSAGE =
  "PERSONAL AUTOMATION HUB\n\n" +
  "You can communicate with me naturally.\n\n" +
  "Memory commands:\n\n" +
  "1. /remember [information] saves a preference, project or note.\n" +
  "2. /memory lists your saved memories.\n" +
  "3. /forget [keyword] deactivates matching memories.\n" +
  "4. /clear_memory deactivates all your memories (confirmation required).\n" +
  "5. /history shows the number of stored conversation messages.\n" +
  "6. /profile shows your saved profile and preferences.\n\n" +
  "Automation commands:\n\n" +
  "1. /plans lists your automation plans.\n" +
  "2. /approve and /reject act on a plan awaiting approval.\n" +
  "3. /pause and /resume stop or restart an automation.\n" +
  "4. /cancel <plan id> confirm permanently cancels it.\n" +
  "5. /runs lists execution runs (filters: failed, succeeded).\n" +
  "6. /retry <run id> retries a failed run.\n" +
  "7. /schedules shows active schedules.\n" +
  "8. /status shows an overview of your automations.\n\n" +
  "Goals and tasks:\n\n" +
  "1. /goal add <title> creates a goal.\n" +
  "2. /task add <title> creates a task (--due, --importance, --urgency options).\n" +
  "3. /goal done, /task done complete them.\n\n" +
  "Knowledge and research:\n\n" +
  "1. /kb save <title>: <content> saves a note.\n" +
  "2. /kb search <words> searches your knowledge base.\n" +
  "3. /research <topic> researches a topic with real, cited sources.\n" +
  "4. /search <query> — web search (SearXNG self-hosted or Tavily).\n" +
  "5. /screenshot <url> — capture a page via your renderer.\n" +
  "6. /extract <url> reads a page; /monitor <url> watches it.\n\n" +
  "Context rules (v9):\n\n" +
  "1. A 1-hour pause closes the chat window — a 2-3 line summary is stored, raw messages are deleted.\n" +
  "2. Standalone questions are answered WITHOUT loading prior context.\n" +
  "3. /context shows the current window state.\n\n" +
  "Other commands:\n\n" +
  "1. /start shows the welcome message and feature overview.\n" +
  "2. /help shows this command overview.\n" +
  "3. /menu opens the interactive dashboard with buttons.\n" +
  "4. /usage and /ai_usage show AI and execution usage statistics.\n" +
  "5. /dashboard creates a private web dashboard link.\n\n" +
  "AI control:\n\n" +
  "1. /ai shows the AI provider and routing overview.\n" +
  "2. /ai_keys lists stored keys (masked — keys are managed in the web dashboard only).\n" +
  "3. /ai_health shows provider and key health.\n" +
  "4. /ai_models lists models discovered from provider responses.\n" +
  "5. /ai_route shows the routing configuration and the next eligible key.\n" +
  "6. /ai_test confirm tests every enabled key (operators only).\n\n" +
  "System:\n\n" +
  "1. /system shows monitoring statistics.\n" +
  "2. /alerts shows recent alerts.\n" +
  "3. /logs shows recent system events.\n" +
  "4. /settings shows your settings and notification preferences.\n" +
  "5. /backup confirm creates a verified data backup (operators only).\n" +
  "6. /backup_status lists recent backups.\n" +
  "7. /ai_status shows the free-only gateway state and provider circuits.\n" +
  "8. /ai_failovers lists recent key failovers.\n\n" +
  "Voice, files and images:\n\n" +
  "1. Send a voice message — I transcribe it (Whisper, free tier) and answer.\n" +
  "2. /voice toggles spoken replies (needs a self-hosted TTS endpoint; text is always kept).\n" +
  "3. /voice_settings sets language and speed.\n" +
  "4. Send a document (PDF/DOCX/XLSX/TXT/CSV/JSON/MD) — I extract it locally and can answer questions (/file <id> <question>).\n" +
  "5. /files lists processed files.\n" +
  "6. Send a photo (caption = your question) for image analysis. /image shows details.\n\n" +
  "Intelligence:\n\n" +
  "1. /graph searches your knowledge graph.\n" +
  "2. /agents lists the AI agents and their budgets.\n" +
  "3. /skills lists built-in skills; /skills create <name> turns one into an automation.\n" +
  "4. /reminders lists open tasks with due dates.\n" +
  "5. /email and /calendar use your own Google adapter (see AUTOMATIONS.md when unconfigured).\n\n" +
  "Web tools:\n\n" +
  "1. /search <query> — web search (needs Tavily).\n" +
  "2. /extract <url> (or /browse) — read a page.\n" +
  "3. /monitor <url> — watch a page for changes; /monitors; /stop_monitor <id>.\n" +
  "4. /screenshot — blocked without a configured renderer (honest).\n\n" +
  "Integrations & web:\n\n" +
  "1. /integrations — Google OAuth, GitHub, Notion, Todoist, Slack, Discord, webhooks.\n" +
  "2. /weather <place> — current conditions (Open-Meteo, free, no key).\n" +
  "3. /email — Gmail via your connected Google account (or adapter).\n" +
  "4. /calendar — today's agenda via your connected Google account.\n" +
  "5. /draft to: ... subject: ... body: ... — Gmail draft (never sends).\n\n" +
  "Control:\n\n" +
  "1. /run <plan> — run an approved automation now.\n" +
  "2. /pause <plan> / /resume <plan> — pause and resume plans.\n" +
  "3. /ask <question> — same as just sending a message.\n" +
  "4. /compare <topic> / /consensus <topic> — multi-model research.\n" +
  "5. /history — recent conversation history.\n\n" +
  "Safety:\n\n" +
  "1. /emergency_stop [reason] — pause ALL AI and automations (operators).\n" +
  "2. /resume_all — release the emergency stop.\n" +
  "3. /tools — registered automation tools.\n" +
  "4. /status, /models, /providers, /provider_test, /usage — aliases of the AI/system commands.\n\n" +
  "Examples:\n\n" +
  "1. Remind me every evening at 6 to review my tasks.\n" +
  "2. Send me a daily briefing every morning at 8.\n" +
  "3. Research the latest developments in fusion energy.\n" +
  "4. Pause my daily briefing.\n" +
  "5. Add a task: finish the launch deck --due 2026-12-20 18:00.\n\n" +
  "Nothing consequential runs without your explicit approval.";

export const REMEMBER_USAGE_MESSAGE =
  "REMEMBER\n\n" +
  "Saves a long-term memory that I will use in future conversations.\n\n" +
  "Usage:\n\n" +
  "/remember [information]\n\n" +
  "Examples:\n\n" +
  "1. /remember I prefer short, direct answers.\n" +
  "2. /remember Project Aurora: launch planned for March.\n" +
  "3. /remember Timezone: Europe/Berlin.\n\n" +
  "For your security I never store passwords, API keys, tokens or other secrets.";

export const FORGET_USAGE_MESSAGE =
  "FORGET\n\n" +
  "Deactivates memories that match a keyword.\n\n" +
  "Usage:\n\n" +
  "/forget [keyword]\n\n" +
  "Example:\n\n" +
  "/forget Aurora\n\n" +
  "Type /memory to view your saved memories.";

export const MEMORY_SECRET_REFUSED_MESSAGE =
  "MEMORY NOT SAVED\n\n" +
  "For your security, I cannot store passwords, API keys, tokens, payment details or other secrets.\n\n" +
  "Try saving a non-sensitive description instead.\n\n" +
  "Example:\n\n" +
  "/remember The bot runs on Cloudflare Workers with D1 storage.";

export const MEMORY_DB_ERROR_MESSAGE =
  "I had trouble accessing the memory database. Please try again in a moment.";

export const RATE_LIMIT_MESSAGE =
  "You are sending messages very quickly. Please wait a moment and try again.";

export const AI_UNAVAILABLE_MESSAGE =
  "My AI service is temporarily unavailable. Please try again shortly.";

export const AI_EMPTY_MESSAGE =
  "I couldn't generate a response. Please try again.";

// =====================================================================
// ID GENERATION
// =====================================================================

/**
 * The memory tables use TEXT primary keys, so every insert supplies an
 * explicit id. Conversation-message ids are timestamp-prefixed and
 * lexicographically sortable: ordering by the id string equals ordering
 * by time, which makes
 *   ORDER BY id DESC       -> newest messages first
 *   id > last_message_id   -> messages not yet covered by the summary
 *   id <= last_message_id  -> messages covered by the summary
 *   current-message exclusion and /history coverage counts
 * all work with plain string comparison.
 *
 * Format: <13-digit epoch ms>-<4-digit sequence>-<6 hex random digits>.
 * The sequence is monotonic within one isolate, so two messages saved in
 * the same millisecond still sort in save order; the random part keeps
 * ids unique across isolates. Legacy rows that were written with a NULL
 * id by the previous deployment sort last in DESC order (treated as the
 * oldest messages) and are excluded from summary-boundary comparisons,
 * so they are safe until backfilled by schema-upgrades.sql.
 */
let lastIdTimestamp = 0;
let lastIdSequence = 0;

export function nextSortableId() {
  const timestamp = Math.max(Date.now(), lastIdTimestamp);
  if (timestamp === lastIdTimestamp) {
    lastIdSequence += 1;
  } else {
    lastIdTimestamp = timestamp;
    lastIdSequence = 0;
  }
  return (
    String(timestamp).padStart(13, "0") + "-" +
    String(lastIdSequence).padStart(4, "0") + "-" +
    randomHex(6)
  );
}

/** Prefixed unique id for the non-message memory tables. */
export function generateId(prefix) {
  return `${prefix}-${nextSortableId()}`;
}

export function randomHex(length) {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);
}

// =====================================================================
// RATE LIMITING (D1-backed across isolates, in-memory fallback)
// =====================================================================

/**
 * Persistent, isolate-independent rate limiting. Each check is a single
 * atomic upsert on the rate_limit_counters table (created by
 * schema-upgrades.sql): the counter is incremented within the current
 * fixed window and reset when the window rolls over. The returned count
 * decides whether the request is allowed.
 *
 * If the database is unavailable, the previous per-isolate in-memory
 * limiter is used as a fallback so protection never disappears — it is
 * just weaker (per isolate) until D1 recovers.
 */
export async function checkRateLimit(env, key) {
  const windowStart = new Date(
    Math.floor(Date.now() / LIMITS.RATE_LIMIT_WINDOW_MS) * LIMITS.RATE_LIMIT_WINDOW_MS
  ).toISOString();
  // Stage 18: an operator may raise the PER-USER limit for private test
  // deployments (e.g. the browser E2E, which legitimately walks every
  // section and tab) via the DASHBOARD_RATE_LIMIT_MAX var. Unset or
  // invalid → the conservative production default. The global cap and
  // the D1-failure fallback stay at the fixed constants.
  const parsedOverride = Number(env?.DASHBOARD_RATE_LIMIT_MAX);
  const maxMessages = Number.isFinite(parsedOverride) && parsedOverride > 0
    ? parsedOverride
    : LIMITS.RATE_LIMIT_MAX_MESSAGES;

  try {
    const row = await env.DB.prepare(
      `INSERT INTO rate_limit_counters (key, window_start, count)
       VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`
    ).bind(key, windowStart).first("count");

    if (row === null || row === undefined) return true;
    maybePruneRateLimit(env);
    return row <= maxMessages;
  } catch (error) {
    logError("ratelimit.db", error, { key });
    return rateLimitAllow(key);
  }
}

/** Checks the per-user limit, then the global limit (cost protection). */
export async function checkUserAndGlobalRateLimit(env, identity) {
  const allowed = await checkRateLimit(env, `${identity.platform}:${identity.platformUserId}`);
  if (!allowed) return false;
  try {
    return await checkGlobalRateLimit(env);
  } catch (error) {
    logError("ratelimit.global", error);
    return true;
  }
}

export async function checkGlobalRateLimit(env) {
  const windowStart = new Date(
    Math.floor(Date.now() / LIMITS.RATE_LIMIT_WINDOW_MS) * LIMITS.RATE_LIMIT_WINDOW_MS
  ).toISOString();

  const row = await env.DB.prepare(
    `INSERT INTO rate_limit_counters (key, window_start, count)
     VALUES ('global', ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`
  ).bind(windowStart).first("count");

  if (row === null || row === undefined) return true;
  return row <= LIMITS.RATE_LIMIT_GLOBAL_MAX;
}

// Opportunistic cleanup of expired windows (tiny table, PK scan).
export function maybePruneRateLimit(env) {
  if (Math.random() > LIMITS.DEDUPE_PRUNE_PROBABILITY) return;

  const cutoff = new Date(
    Date.now() - LIMITS.RATE_LIMIT_WINDOW_MS * 2
  ).toISOString();

  env.DB.prepare("DELETE FROM rate_limit_counters WHERE window_start < ?")
    .bind(cutoff)
    .run()
    .catch(error => logError("ratelimit.prune", error));
}

// In-memory fallback limiter (per isolate). Used only while D1 is
// unavailable; kept identical to the original implementation.
export const rateLimitBuckets = new Map();

export function rateLimitAllow(key) {
  const now = Date.now();
  const windowStart = now - LIMITS.RATE_LIMIT_WINDOW_MS;

  // Opportunistic cleanup so the map never grows unbounded.
  if (rateLimitBuckets.size > 5000) {
    for (const [mapKey, timestamps] of rateLimitBuckets) {
      if (!timestamps.length || timestamps[timestamps.length - 1] < windowStart) {
        rateLimitBuckets.delete(mapKey);
      }
    }
  }

  const timestamps = (rateLimitBuckets.get(key) || []).filter(
    time => time > windowStart
  );

  if (timestamps.length >= LIMITS.RATE_LIMIT_MAX_MESSAGES) {
    rateLimitBuckets.set(key, timestamps);
    return false;
  }

  timestamps.push(now);
  rateLimitBuckets.set(key, timestamps);
  return true;
}

// =====================================================================
// LOGGING & UTILITIES
// =====================================================================

/**
 * Structured JSON logging. Never logs message content, memory values or
 * secret material — only ids, counts and error metadata.
 */
export function logError(scope, error, meta = {}) {
  console.error(JSON.stringify({
    level: "error",
    scope,
    name: error?.name,
    message: error?.message || String(error),
    status: error?.status,
    ...meta,
    timestamp: new Date().toISOString()
  }));
}

export function logInfo(scope, meta = {}) {
  console.log(JSON.stringify({
    level: "info",
    scope,
    ...meta,
    timestamp: new Date().toISOString()
  }));
}

export function nowIso() {
  return new Date().toISOString();
}

export async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Stage 17: an external signal (e.g. a cancelled chat turn) aborts the
  // same internal controller, so callers can cancel the outbound fetch
  // independently of the timeout.
  const external = options?.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onExternalAbort);
  }

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener("abort", onExternalAbort);
  }
}

export function isRetriableStatus(status) {
  return status === 408 || status === 429 ||
    status === 500 || status === 502 || status === 503 || status === 504;
}

export function retryDelayMs(attempt) {
  // Exponential backoff with jitter: ~0.5s, ~1s, ...
  return 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ----------------------------------------
// PROFESSIONAL TEXT FORMATTER
// ----------------------------------------

export function cleanTelegramText(input) {
  if (!input) return "";

  let text = String(input);

  // Convert common HTML line breaks.
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(p|div|h[1-6]|li)>/gi, "\n");
  text = text.replace(/<li[^>]*>/gi, "- ");

  // Remove remaining HTML tags.
  text = text.replace(/<[^>]*>/g, "");

  // Remove Markdown heading symbols.
  text = text.replace(/^\s{0,3}#{1,6}\s*/gm, "");

  // Remove Markdown horizontal separators.
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, "");

  // Remove Markdown table separator rows.
  text = text.replace(
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/gm,
    ""
  );

  // Convert table rows into readable text.
  text = text.replace(/^\s*\|(.+)\|\s*$/gm, (_, row) => {
    return row
      .split("|")
      .map(cell => cell.trim())
      .filter(Boolean)
      .join(" — ");
  });

  // Remove bold and italic markers.
  text = text.replace(/\*\*(.*?)\*\*/gs, "$1");
  text = text.replace(/__(.*?)__/gs, "$1");
  text = text.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "$1");
  text = text.replace(/(?<!_)_([^_\n]+)_(?!_)/g, "$1");

  // Remove inline code markers.
  text = text.replace(/`([^`]+)`/g, "$1");

  // Remove excessive whitespace.
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");

  // Remove empty separators.
  text = text.replace(/^\s*[-|]+\s*$/gm, "");

  return text.trim();
}

// ----------------------------------------
// SAFE TELEGRAM MESSAGE CHUNKING
// ----------------------------------------

export function splitMessage(text, limit) {
  if (text.length <= limit) {
    return [text];
  }

  const chunks = [];
  let remaining = text;

  while (remaining.length > limit) {
    let splitAt = remaining.lastIndexOf("\n", limit);

    if (splitAt < limit * 0.5) {
      splitAt = remaining.lastIndexOf(" ", limit);
    }

    if (splitAt < limit * 0.5) {
      splitAt = limit;
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }

  return chunks;
}

/**
 * Unified action audit (v9.1): one best-effort row per executed action
 * — router tools, plan actions, email sends, research runs. Never
 * throws; never logs payloads (email bodies, message content) — only
 * identifiers, the target (e.g. an email recipient) and metadata.
 */
export async function recordActionLog(env, identity, actionType, target, success, metadata = {}) {
  try {
    await env.DB.prepare(
      `INSERT INTO action_log (id, platform, platform_user_id, action_type, target, success, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      generateId("act"),
      identity?.platform || "unknown",
      String(identity?.platformUserId || "unknown").slice(0, 100),
      String(actionType).slice(0, 80),
      target === null || target === undefined ? null : String(target).slice(0, 200),
      success ? 1 : 0,
      JSON.stringify(metadata).slice(0, 800),
      nowIso()
    ).run();
  } catch {
    // Audit is best effort by contract — an audit failure must never
    // fail the action it records.
  }
}

/** Cron-side retention: keep the audit trail bounded (90 days). */
export async function pruneActionLog(env, days = 90) {
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  const result = await env.DB.prepare(
    "DELETE FROM action_log WHERE created_at < ?"
  ).bind(cutoff).run().catch(() => null);
  return result?.meta?.changes || 0;
}
