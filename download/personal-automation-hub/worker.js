/**
 * Personal Automation Hub — Cloudflare Worker
 *
 * Upgraded with persistent AI memory:
 *  - Persistent conversation history (conversation_messages)
 *  - Long-term user memory with audit trail (user_memory, memory_audit)
 *  - Rolling conversation summaries (conversation_summaries)
 *  - Telegram memory commands (/remember, /memory, /forget, /clear_memory, /history)
 *  - Webhook idempotency with a processing lease (processed_updates):
 *    an update is only marked done after its response succeeded, and
 *    failed or crashed deliveries are retried or reclaimed, never
 *    silently lost
 *  - Explicit lexicographically sortable ids for every insert into the
 *    TEXT-primary-key memory tables (legacy NULL-id rows are handled
 *    safely; schema-upgrades.sql backfills them)
 *
 * The existing architecture is fully preserved: Telegram webhook with secret
 * validation, Groq integration (openai/gpt-oss-120b), D1, Cloudflare Queues,
 * professional plain-text Telegram formatting, message chunking, the /health
 * endpoint and all existing secrets, tables and automation infrastructure.
 *
 * All tunable limits are collected in the exported LIMITS object.
 */

// =====================================================================
// CONFIGURATION
// =====================================================================

const GROQ_MODEL = "openai/gpt-oss-120b";

const REQUIRED_SECRETS = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "GROQ_API_KEY",
  "DRIVE_ADAPTER_URL",
  "DRIVE_SHARED_SECRET"
];

const REQUIRED_TABLES = [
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
const REQUIRED_MEMORY_TABLES = [
  "conversation_messages",
  "user_memory",
  "conversation_summaries",
  "memory_audit"
];

// Additive table used to absorb Telegram webhook retry deliveries.
const REQUIRED_IDEMPOTENCY_TABLES = ["processed_updates"];

/**
 * Central configuration for all history, memory, summarization, retry and
 * rate-limit behavior. Adjust values here without touching the logic.
 */
export const LIMITS = {
  // Input
  MAX_USER_MESSAGE_LENGTH: 4000,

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

  // Rolling summaries
  SUMMARY_TRIGGER_UNSUMMARIZED: 40,
  SUMMARY_KEEP_RECENT: 16,
  SUMMARY_MIN_BATCH: 8,
  SUMMARY_TRANSCRIPT_MESSAGE_CHARS: 1200,
  SUMMARY_TRANSCRIPT_TOTAL_CHARS: 40000,
  SUMMARY_MAX_CHARS: 3500,

  // Abuse protection (best effort, per isolate)
  RATE_LIMIT_MAX_MESSAGES: 20,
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
  DEDUPE_PRUNE_PROBABILITY: 0.05
};

const SYSTEM_PROMPT = `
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

- Never claim an automation has executed unless execution is confirmed.
- Never claim an email was sent unless confirmed.
- Never claim a search or external action was performed unless confirmed.
- The automation execution engine is still under development.
- Be transparent about unavailable capabilities.

Your goal is to behave like a reliable, intelligent and professional executive assistant.
`;

const START_MESSAGE =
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
  "Examples:\n\n" +
  "1. /remember I prefer short, direct answers.\n" +
  "2. /remember Project Aurora: launch planned for March.\n\n" +
  "Send me a message to get started.\n\n" +
  "Type /help to see all commands.";

const HELP_MESSAGE =
  "PERSONAL AUTOMATION HUB\n\n" +
  "You can communicate with me naturally.\n\n" +
  "Memory commands:\n\n" +
  "1. /remember [information] saves a preference, project or note.\n" +
  "2. /memory lists your saved memories.\n" +
  "3. /forget [keyword] deactivates matching memories.\n" +
  "4. /clear_memory deactivates all your memories (confirmation required).\n" +
  "5. /history shows the number of stored conversation messages.\n\n" +
  "Other commands:\n\n" +
  "1. /start shows the welcome message and feature overview.\n" +
  "2. /help shows this command overview.\n\n" +
  "Examples:\n\n" +
  "1. Suggest useful automations.\n" +
  "2. Help me plan daily briefings.\n" +
  "3. Explain my automation architecture.\n" +
  "4. Help me automate research.\n" +
  "5. Design a new workflow.\n\n" +
  "Automation execution is being developed.";

const REMEMBER_USAGE_MESSAGE =
  "REMEMBER\n\n" +
  "Saves a long-term memory that I will use in future conversations.\n\n" +
  "Usage:\n\n" +
  "/remember [information]\n\n" +
  "Examples:\n\n" +
  "1. /remember I prefer short, direct answers.\n" +
  "2. /remember Project Aurora: launch planned for March.\n" +
  "3. /remember Timezone: Europe/Berlin.\n\n" +
  "For your security I never store passwords, API keys, tokens or other secrets.";

const FORGET_USAGE_MESSAGE =
  "FORGET\n\n" +
  "Deactivates memories that match a keyword.\n\n" +
  "Usage:\n\n" +
  "/forget [keyword]\n\n" +
  "Example:\n\n" +
  "/forget Aurora\n\n" +
  "Type /memory to view your saved memories.";

const MEMORY_SECRET_REFUSED_MESSAGE =
  "MEMORY NOT SAVED\n\n" +
  "For your security, I cannot store passwords, API keys, tokens, payment details or other secrets.\n\n" +
  "Try saving a non-sensitive description instead.\n\n" +
  "Example:\n\n" +
  "/remember The bot runs on Cloudflare Workers with D1 storage.";

const MEMORY_DB_ERROR_MESSAGE =
  "I had trouble accessing the memory database. Please try again in a moment.";

const RATE_LIMIT_MESSAGE =
  "You are sending messages very quickly. Please wait a moment and try again.";

const AI_UNAVAILABLE_MESSAGE =
  "My AI service is temporarily unavailable. Please try again shortly.";

const AI_EMPTY_MESSAGE =
  "I couldn't generate a response. Please try again.";

// =====================================================================
// WORKER ENTRY
// =====================================================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === "/health" && request.method === "GET") {
      return healthCheck(env);
    }

    // Telegram webhook
    if (url.pathname === "/telegram" && request.method === "POST") {
      return handleTelegram(request, env, ctx);
    }

    return new Response("Not Found", { status: 404 });
  }
};

// =====================================================================
// HEALTH CHECK
// =====================================================================

async function healthCheck(env) {
  try {
    const missingSecrets = REQUIRED_SECRETS.filter(
      key => !env[key]
    );

    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all();

    const existing = new Set(
      (tables.results || []).map(row => row.name)
    );

    const missingTables = REQUIRED_TABLES.filter(
      name => !existing.has(name)
    );

    const missingMemoryTables = REQUIRED_MEMORY_TABLES.filter(
      name => !existing.has(name)
    );

    const missingIdempotencyTables = REQUIRED_IDEMPOTENCY_TABLES.filter(
      name => !existing.has(name)
    );

    // The lease columns come from schema-upgrades.sql; report exactly
    // what is missing so the migration state is visible.
    const missingIdempotencyColumns = [];
    if (!missingIdempotencyTables.length) {
      for (const column of ["state", "lease_expires_at"]) {
        try {
          await env.DB.prepare(
            `SELECT ${column} FROM processed_updates LIMIT 1`
          ).all();
        } catch {
          missingIdempotencyColumns.push(column);
        }
      }
    }

    const webhookIdempotency = missingIdempotencyTables.length
      ? "missing"
      : missingIdempotencyColumns.length
        ? "incomplete"
        : "verified";

    const checks = {
      database: "connected",
      databaseTables: missingTables.length ? "missing" : "verified",
      memoryTables: missingMemoryTables.length ? "missing" : "verified",
      webhookIdempotency,
      queue: env.JOB_QUEUE?.send ? "configured" : "missing",
      secrets: missingSecrets.length ? "missing" : "configured"
    };

    const ok =
      missingSecrets.length === 0 &&
      missingTables.length === 0 &&
      missingMemoryTables.length === 0 &&
      missingIdempotencyTables.length === 0 &&
      missingIdempotencyColumns.length === 0 &&
      !!env.JOB_QUEUE?.send;

    return Response.json({
      ok,
      service: "personal-automation-hub",
      checks,
      ...(missingSecrets.length ? { missingSecrets } : {}),
      ...(missingTables.length ? { missingTables } : {}),
      ...(missingMemoryTables.length ? { missingMemoryTables } : {}),
      ...(missingIdempotencyTables.length ? { missingIdempotencyTables } : {}),
      ...(missingIdempotencyColumns.length ? { missingIdempotencyColumns } : {})
    }, {
      status: ok ? 200 : 503
    });

  } catch (error) {
    logError("health", error);

    return Response.json({
      ok: false,
      service: "personal-automation-hub",
      error: "Health check failed"
    }, {
      status: 503
    });
  }
}

// =====================================================================
// TELEGRAM WEBHOOK
// =====================================================================

async function handleTelegram(request, env, ctx) {
  const suppliedSecret = request.headers.get(
    "X-Telegram-Bot-Api-Secret-Token"
  );

  if (
    !env.TELEGRAM_WEBHOOK_SECRET ||
    suppliedSecret !== env.TELEGRAM_WEBHOOK_SECRET
  ) {
    return new Response("Unauthorized", {
      status: 401
    });
  }

  let update;

  try {
    update = await request.json();
  } catch {
    return new Response("Invalid JSON", {
      status: 400
    });
  }

  const message = update.message;
  const chatId = message?.chat?.id;
  const userText = message?.text?.trim();

  if (!chatId || !userText) {
    return Response.json({
      ok: true,
      ignored: true
    });
  }

  // History and memory are isolated per platform, user and chat.
  const identity = {
    platform: "telegram",
    platformUserId: String(message?.from?.id ?? chatId)
  };
  const chatKey = String(chatId);

  // Idempotency: claim the update with a processing lease. An update is
  // only marked done after its response succeeded, so redeliveries of
  // failed or crashed updates are processed again instead of being
  // absorbed (no message is ever silently lost).
  const claim = await claimUpdate(env, update.update_id, chatId);

  if (claim === "duplicate") {
    return Response.json({
      ok: true,
      duplicate: true
    });
  }

  if (claim === "busy") {
    // Another delivery of the same update is still being processed;
    // tell Telegram to try again later (after the lease expires).
    return Response.json({
      ok: false,
      error: "update is already being processed"
    }, {
      status: 503
    });
  }

  let response;

  try {
    response = await processUpdate(env, ctx, chatId, chatKey, userText, identity);
  } catch (error) {
    logError("telegram.unhandled", error, { chatId: chatKey, userId: identity.platformUserId });

    return Response.json({
      ok: false,
      error: "Internal error"
    }, {
      status: 500
    });
  }

  // Mark the update done only once a successful response is on its way;
  // failed deliveries keep the lease so Telegram's retries are answered.
  if (response.status >= 200 && response.status < 300) {
    await markUpdateDone(env, update.update_id);
  }

  return response;
}

/**
 * The actual update handling, run only after the update was claimed:
 * rate limiting, length limits, bot commands and the AI pipeline.
 */
async function processUpdate(env, ctx, chatId, chatKey, userText, identity) {
  // Basic abuse protection (best effort, per isolate).
  if (!rateLimitAllow(`${identity.platform}:${identity.platformUserId}`)) {
    return sendTelegram(env, chatId, RATE_LIMIT_MESSAGE);
  }

  if (userText.length > LIMITS.MAX_USER_MESSAGE_LENGTH) {
    return sendTelegram(
      env,
      chatId,
      "Your message is too long. Please send a shorter message."
    );
  }

  // Bot commands. Unknown slash commands fall through to the AI
  // (existing behavior).
  if (userText.startsWith("/")) {
    const { command, arg } = parseCommand(userText);
    const handled = await handleCommand(env, chatId, chatKey, command, arg, identity);
    if (handled) return handled;
  }

  try {
    return await handleAiMessage(env, ctx, chatId, chatKey, userText, identity);
  } catch (error) {
    logError("ai", error, { chatId: chatKey, userId: identity.platformUserId });

    return sendTelegram(env, chatId, AI_UNAVAILABLE_MESSAGE);
  }
}

function parseCommand(text) {
  const trimmed = text.trim();
  const spaceIndex = trimmed.search(/\s/);
  let head = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
  const arg = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex).trim();

  // Strip a possible "@botname" suffix (group chats).
  const atSign = head.indexOf("@");
  if (atSign !== -1) head = head.slice(0, atSign);

  return { command: head.toLowerCase(), arg };
}

async function handleCommand(env, chatId, chatKey, command, arg, identity) {
  switch (command) {
    case "/start":
      return sendTelegram(env, chatId, START_MESSAGE);
    case "/help":
      return sendTelegram(env, chatId, HELP_MESSAGE);
    case "/remember":
      return withMemoryDbGuard(env, chatId, () =>
        handleRemember(env, chatId, arg, identity)
      );
    case "/memory":
      return withMemoryDbGuard(env, chatId, () =>
        handleMemoryList(env, chatId, identity)
      );
    case "/forget":
      return withMemoryDbGuard(env, chatId, () =>
        handleForget(env, chatId, arg, identity)
      );
    case "/clear_memory":
      return withMemoryDbGuard(env, chatId, () =>
        handleClearMemory(env, chatId, arg, identity)
      );
    case "/history":
      return withMemoryDbGuard(env, chatId, () =>
        handleHistory(env, chatId, chatKey, identity)
      );
    default:
      return null;
  }
}

// A memory-database failure must never break the bot; commands degrade
// gracefully with a clear message instead of a 500 response.
async function withMemoryDbGuard(env, chatId, operation) {
  try {
    return await operation();
  } catch (error) {
    logError("memory.command", error, { chatId });
    return sendTelegram(env, chatId, MEMORY_DB_ERROR_MESSAGE);
  }
}

// =====================================================================
// COMMAND HANDLERS
// =====================================================================

async function handleRemember(env, chatId, arg, identity) {
  if (!arg) {
    return sendTelegram(env, chatId, REMEMBER_USAGE_MESSAGE);
  }

  if (arg.length > LIMITS.MEMORY_VALUE_MAX_CHARS) {
    return sendTelegram(
      env,
      chatId,
      `Memory text is too long. Please keep it under ${LIMITS.MEMORY_VALUE_MAX_CHARS} characters.`
    );
  }

  // Privacy rule: never store secrets, even on explicit request.
  if (containsSensitiveData(arg)) {
    return sendTelegram(env, chatId, MEMORY_SECRET_REFUSED_MESSAGE);
  }

  const { key, value, category } = parseMemoryInput(arg);

  // Update an existing memory with the same key when appropriate.
  const existing = await findActiveMemoryByKey(env, identity, key);

  if (existing) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE user_memory
         SET memory_value = ?, category = ?, source = 'user_command',
             confidence = 1.0, active = 1, updated_at = ?
         WHERE id = ?`
      ).bind(value, category, nowIso(), existing.id),
      auditStatement(env, identity, key, "update")
    ]);

    return sendTelegram(
      env,
      chatId,
      "MEMORY UPDATED\n\n" +
      `Updated: ${describeMemory(key, value)}\n\n` +
      `Category: ${category}\n\n` +
      "The previous value was replaced.\n\n" +
      "Use /memory to view saved memories."
    );
  }

  const activeCount = await countActiveMemories(env, identity);
  if (activeCount >= LIMITS.MEMORY_MAX_PER_USER) {
    return sendTelegram(
      env,
      chatId,
      "MEMORY LIMIT REACHED\n\n" +
      `You have ${activeCount} active memories, which is the maximum.\n\n` +
      "Please remove some first with /forget [keyword] or /clear_memory."
    );
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO user_memory
         (id, platform, platform_user_id, category, memory_key, memory_value,
          source, confidence, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'user_command', 1.0, 1, ?, ?)`
    ).bind(
      generateId("mem"),
      identity.platform,
      identity.platformUserId,
      category,
      key,
      value,
      nowIso(),
      nowIso()
    ),
    auditStatement(env, identity, key, "create")
  ]);

  return sendTelegram(
    env,
    chatId,
    "MEMORY SAVED\n\n" +
    `Saved: ${describeMemory(key, value)}\n\n` +
    `Category: ${category}\n\n` +
    "I will use this in future conversations.\n\n" +
    "Use /memory to view saved memories, or /forget [keyword] to remove it."
  );
}

async function handleMemoryList(env, chatId, identity) {
  const rows = await env.DB.prepare(
    `SELECT category, memory_key, memory_value FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY updated_at DESC, id DESC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, LIMITS.MEMORY_DISPLAY_LIMIT + 1).all();

  const memories = rows.results || [];

  if (!memories.length) {
    return sendTelegram(
      env,
      chatId,
      "NO SAVED MEMORIES\n\n" +
      "You have no active memories yet.\n\n" +
      "Use /remember [information] to save one.\n\n" +
      "Example: /remember I prefer short, direct answers."
    );
  }

  const total = await countActiveMemories(env, identity);
  const shown = memories.slice(0, LIMITS.MEMORY_DISPLAY_LIMIT);

  const lines = shown.map((memory, index) => {
    const body = describeMemory(memory.memory_key, memory.memory_value);
    return `${index + 1}. ${body} (${memory.category || "note"})`;
  });

  const more = total > shown.length
    ? `\n\nShowing the ${shown.length} most recent of ${total} memories.`
    : "";

  return sendTelegram(
    env,
    chatId,
    `SAVED MEMORIES (${total})\n\n` +
    lines.join("\n") +
    more +
    "\n\nUse /forget [keyword] to remove a memory, or /clear_memory to remove all of them."
  );
}

async function handleForget(env, chatId, arg, identity) {
  if (!arg) {
    return sendTelegram(env, chatId, FORGET_USAGE_MESSAGE);
  }

  const keyword = arg.slice(0, 100);
  const pattern = `%${escapeLikePattern(keyword)}%`;

  const rows = await env.DB.prepare(
    `SELECT id, memory_key FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
       AND (memory_key LIKE ? ESCAPE '\\' OR memory_value LIKE ? ESCAPE '\\')
     ORDER BY id`
  ).bind(identity.platform, identity.platformUserId, pattern, pattern).all();

  const matches = rows.results || [];

  if (!matches.length) {
    return sendTelegram(
      env,
      chatId,
      "NO MATCHING MEMORIES\n\n" +
      `No active memories match: ${keyword}\n\n` +
      "Type /memory to view your saved memories."
    );
  }

  await env.DB.batch([
    ...matches.map(memory =>
      env.DB.prepare(
        "UPDATE user_memory SET active = 0, updated_at = ? WHERE id = ?"
      ).bind(nowIso(), memory.id)
    ),
    ...matches.map(memory =>
      auditStatement(env, identity, memory.memory_key, "deactivate")
    )
  ]);

  return sendTelegram(
    env,
    chatId,
    `MEMORIES REMOVED (${matches.length})\n\n` +
    matches.map((memory, index) => `${index + 1}. ${memory.memory_key}`).join("\n") +
    "\n\nRemoved memories are deactivated and will no longer be used.\n\n" +
    "Use /remember to save a memory again."
  );
}

async function handleClearMemory(env, chatId, arg, identity) {
  const rows = await env.DB.prepare(
    `SELECT id, memory_key FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY id`
  ).bind(identity.platform, identity.platformUserId).all();

  const memories = rows.results || [];

  // Explicit confirmation is required before clearing anything.
  if (arg.trim().toLowerCase() !== "confirm") {
    return sendTelegram(
      env,
      chatId,
      "CONFIRM MEMORY CLEAR\n\n" +
      (memories.length
        ? `You have ${memories.length} active memories.\n\n`
        : "You currently have no active memories.\n\n") +
      "This will deactivate all of them, and it cannot be undone automatically.\n\n" +
      "To proceed, reply with:\n\n" +
      "/clear_memory confirm"
    );
  }

  if (!memories.length) {
    return sendTelegram(env, chatId, "You have no active memories to clear.");
  }

  // Only the requesting user's memories are affected.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE user_memory
       SET active = 0, updated_at = ?
       WHERE platform = ? AND platform_user_id = ? AND active = 1`
    ).bind(nowIso(), identity.platform, identity.platformUserId),
    ...memories.map(memory =>
      auditStatement(env, identity, memory.memory_key, "clear")
    )
  ]);

  return sendTelegram(
    env,
    chatId,
    `ALL MEMORIES DEACTIVATED\n\n` +
    `${memories.length} memories were deactivated.\n\n` +
    "Your conversation history is unchanged.\n\n" +
    "Use /remember to save new memories."
  );
}

async function handleHistory(env, chatId, chatKey, identity) {
  const chatRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ?`
  ).bind(identity.platform, identity.platformUserId, chatKey).first();

  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ?`
  ).bind(identity.platform, identity.platformUserId).first();

  const summaryRow = await env.DB.prepare(
    `SELECT last_message_id FROM conversation_summaries
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
     ORDER BY id DESC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, chatKey).first();

  let summaryLine = "Rolling summary: not active yet.";

  if (summaryRow?.last_message_id) {
    const coveredRow = await env.DB.prepare(
      `SELECT COUNT(*) AS count FROM conversation_messages
       WHERE platform = ? AND platform_user_id = ? AND chat_id = ? AND id <= ?`
    ).bind(identity.platform, identity.platformUserId, chatKey, summaryRow.last_message_id).first();

    summaryLine = `Rolling summary: active (covers ${coveredRow?.count ?? 0} older messages).`;
  }

  return sendTelegram(
    env,
    chatId,
    "CONVERSATION HISTORY\n\n" +
    `Messages stored for this chat: ${chatRow?.count ?? 0}\n` +
    `Messages stored across all your chats: ${totalRow?.count ?? 0}\n` +
    summaryLine + "\n\n" +
    "History is saved automatically, so I remember our recent conversations.\n\n" +
    "/clear_memory only removes saved memories, never your conversation history."
  );
}

// =====================================================================
// AI MESSAGE PIPELINE
// =====================================================================

async function handleAiMessage(env, ctx, chatId, chatKey, userText, identity) {
  // 1. Persist the incoming user message. Best effort: a history failure
  //    must never break an ordinary chatbot response.
  let currentMessageId = null;
  try {
    currentMessageId = await saveConversationMessage(env, identity, chatKey, "user", userText);
  } catch (error) {
    logError("history.save.user", error, { chatId: chatKey, userId: identity.platformUserId });
  }

  // 2. Build the Groq context. Memory, summary and history failures
  //    degrade gracefully inside the builder.
  const messages = await buildConversationContext(env, identity, chatKey, currentMessageId, userText);

  // 3. Generate the answer (existing model, temperature and error handling).
  let answer;
  try {
    answer = await askGroq(env, messages);
  } catch (error) {
    logError("groq.chat", error, { chatId: chatKey, userId: identity.platformUserId });
    return sendTelegram(env, chatId, AI_UNAVAILABLE_MESSAGE);
  }

  if (!answer) {
    return sendTelegram(env, chatId, AI_EMPTY_MESSAGE);
  }

  // 4. Persist the successfully generated assistant response (best effort).
  try {
    await saveConversationMessage(env, identity, chatKey, "assistant", answer);
  } catch (error) {
    logError("history.save.assistant", error, { chatId: chatKey, userId: identity.platformUserId });
  }

  // 5. Deliver the reply (existing formatting and chunking).
  const response = await sendTelegram(env, chatId, answer);

  // 6. Maintain the rolling summary only after the user already has the
  //    reply, so summarization never delays the response.
  const summarization = maybeSummarizeConversation(env, identity, chatKey).catch(error =>
    logError("summary", error, { chatId: chatKey })
  );

  if (ctx?.waitUntil) {
    ctx.waitUntil(summarization);
  } else {
    await summarization;
  }

  return response;
}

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

function nextSortableId() {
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
function generateId(prefix) {
  return `${prefix}-${nextSortableId()}`;
}

function randomHex(length) {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);
}

// =====================================================================
// CONVERSATION HISTORY
// =====================================================================

/**
 * Inserts a conversation message with an explicit, sortable id and
 * returns exactly that id, so callers can exclude the current message
 * from the history they build and summaries can reference the boundary.
 */
async function saveConversationMessage(env, identity, chatKey, role, content) {
  const id = nextSortableId();

  await env.DB.prepare(
    `INSERT INTO conversation_messages
       (id, platform, platform_user_id, chat_id, role, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, identity.platform, identity.platformUserId, chatKey, role, content, nowIso()).run();

  return id;
}

/**
 * Loads the most recent messages of one conversation in chronological
 * order. Conversations are isolated by platform, user and chat. The
 * current message is excluded so it is never sent to Groq twice.
 */
async function getRecentConversationHistory(env, identity, chatKey, options = {}) {
  const {
    excludeMessageId = null,
    limit = LIMITS.RECENT_HISTORY_MESSAGES,
    maxTotalChars = LIMITS.HISTORY_MAX_TOTAL_CHARS
  } = options;

  // Fetch one extra row so excluding the current message keeps the
  // history window full.
  const rows = await env.DB.prepare(
    `SELECT id, role, content FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
     ORDER BY id DESC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, chatKey, limit + 1).all();

  const newestFirst = (rows.results || [])
    .filter(row => row.id !== excludeMessageId)
    .slice(0, limit)
    .map(row => ({
      id: row.id,
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content || "")
    }));

  // Keep the newest messages within the total character budget.
  const selected = [];
  let totalChars = 0;
  for (const message of newestFirst) {
    if (selected.length > 0 && totalChars + message.content.length > maxTotalChars) break;
    selected.push(message);
    totalChars += message.content.length;
  }

  // Chronological order: oldest first.
  selected.reverse();
  return selected;
}

// =====================================================================
// LONG-TERM MEMORY (D1 ACCESS)
// =====================================================================

async function findActiveMemoryByKey(env, identity, memoryKey) {
  return env.DB.prepare(
    `SELECT id, memory_value FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND memory_key = ? COLLATE NOCASE AND active = 1
     ORDER BY id DESC
     LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, memoryKey).first();
}

async function countActiveMemories(env, identity) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1`
  ).bind(identity.platform, identity.platformUserId).first();
  return row?.count ?? 0;
}

async function getActiveMemories(env, identity) {
  const rows = await env.DB.prepare(
    `SELECT id, category, memory_key, memory_value, updated_at
     FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY updated_at DESC, id DESC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, LIMITS.MEMORY_SCAN_LIMIT).all();
  return rows.results || [];
}

function auditStatement(env, identity, memoryKey, action) {
  return env.DB.prepare(
    `INSERT INTO memory_audit (id, platform, platform_user_id, memory_key, action, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(generateId("aud"), identity.platform, identity.platformUserId, memoryKey, action, nowIso());
}

// =====================================================================
// MEMORY PARSING AND PRIVACY
// =====================================================================

/**
 * Parses free-form /remember input into a key, a value and a category.
 * Supported shapes: "key: value", "key = value", "key is value", and any
 * other text (stored as a note with a derived label).
 */
function parseMemoryInput(text) {
  const cleaned = text.trim();

  let key = null;
  let value = null;

  // "key: value" or "key = value" (but not bare URLs like https://...).
  const delimiterMatch = cleaned.match(/^([^:=]{1,80}?)\s*[:=]\s*(.+)$/s);
  if (delimiterMatch && !/^https?$/i.test(delimiterMatch[1].trim())) {
    key = delimiterMatch[1].trim();
    value = delimiterMatch[2].trim();
  }

  // "key is value".
  if (!key) {
    const isMatch = cleaned.match(/^(.{1,60}?)\s+is\s+(.+)$/is);
    if (isMatch) {
      key = isMatch[1].trim();
      value = isMatch[2].trim();
    }
  }

  // Free-form note: store the whole text as the value.
  if (!key) {
    value = cleaned;
    key = cleaned.split(/\s+/).slice(0, 8).join(" ");
  }

  key = key.replace(/\s+/g, " ").trim().slice(0, 100);
  value = value.replace(/\s+/g, " ").trim().slice(0, LIMITS.MEMORY_VALUE_MAX_CHARS);

  return { key, value, category: classifyMemory(`${key} ${value}`) };
}

const MEMORY_CATEGORY_RULES = [
  ["preference", /\b(prefer|prefers|preferred|like|likes|favorite|favourite|style|tone|concise|brief|verbose|always|never|respond|answers?)\b/i],
  ["project", /\b(project|milestone|deadline|launch|building|developing|working on|startup|client|app|website)\b/i],
  ["workflow", /\b(automation|workflow|routine|schedule|pipeline|briefing|cron|trigger)\b/i],
  ["configuration", /\b(config|configuration|settings?|setup|format|template|timezone|stack|language|framework)\b/i],
  ["personal", /\b(my name|call me|i am|i'm|birthday|live in)\b/i]
];

function classifyMemory(text) {
  for (const [category, pattern] of MEMORY_CATEGORY_RULES) {
    if (pattern.test(text)) return category;
  }
  return "note";
}

/**
 * Privacy filter: secrets and payment data are never stored, even when a
 * user explicitly asks for it. False positives are acceptable here — the
 * safe direction is refusing to save.
 */
const SENSITIVE_DATA_PATTERNS = [
  /\b(passwords?|passphrases?|api[_ -]?keys?|secrets?|tokens?|bearers?|credentials?|private keys?)\b/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  // Payment-card-like digit sequences (13-19 digits, optional separators).
  /\b(?:\d[ -]?){12,18}\d\b/,
  // Long opaque high-entropy strings (typical API keys).
  /\b[A-Za-z0-9+\/_-]{40,}\b/
];

function containsSensitiveData(text) {
  return SENSITIVE_DATA_PATTERNS.some(pattern => pattern.test(text));
}

function escapeLikePattern(text) {
  return String(text).replace(/[\\%_]/g, character => "\\" + character);
}

function describeMemory(key, value) {
  return String(value).toLowerCase().startsWith(String(key).toLowerCase())
    ? value
    : `${key}: ${value}`;
}

// =====================================================================
// MEMORY RELEVANCE SELECTION
// =====================================================================

const STOPWORDS = new Set([
  "the","a","an","and","or","but","if","then","else","for","to","of","in","on","at","by",
  "with","from","about","into","over","after","before","is","are","was","were","be","been",
  "being","am","do","does","did","doing","have","has","had","having","i","me","my","mine",
  "you","your","yours","we","our","he","she","it","its","they","them","their","this","that",
  "these","those","what","which","who","whom","when","where","why","how","all","any","both",
  "each","few","more","most","other","some","such","no","nor","not","only","own","same","so",
  "than","too","very","can","will","just","should","now","also","please","would","could",
  "may","might","must","shall","want","need","know","let","get","got","make","made","use",
  "using","like"
]);

function tokenizeQuery(text) {
  const tokens = String(text || "").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  return new Set(tokens.filter(token => !STOPWORDS.has(token)));
}

/**
 * Picks the memories most relevant to the current message. Standing
 * preferences are always included; everything else needs keyword overlap
 * with the message. Falls back to a few recent memories when nothing
 * matches.
 */
function selectRelevantMemories(memories, queryText) {
  const queryTokens = tokenizeQuery(queryText);

  const scored = memories.map(memory => {
    const memoryTokens = tokenizeQuery(`${memory.memory_key} ${memory.memory_value}`);
    let score = 0;
    for (const token of queryTokens) {
      if (memoryTokens.has(token)) score++;
    }
    return { memory, score };
  });

  // Highest score first, most recent as tie-breaker.
  scored.sort((a, b) =>
    b.score - a.score ||
    Date.parse(b.memory.updated_at || 0) - Date.parse(a.memory.updated_at || 0)
  );

  const selected = [];
  const seen = new Set();
  const add = memory => {
    if (!seen.has(memory.id) && selected.length < LIMITS.MEMORY_CONTEXT_LIMIT) {
      seen.add(memory.id);
      selected.push(memory);
    }
  };

  // Standing preferences stay relevant even without keyword overlap.
  for (const { memory } of scored) {
    if (memory.category === "preference") add(memory);
  }

  // Memories that actually overlap with the current message.
  for (const { memory, score } of scored) {
    if (score > 0) add(memory);
  }

  // If nothing matched at all, fall back to a few recent memories so
  // the feature still works for note-type memories.
  if (!selected.length) {
    for (const { memory } of scored) add(memory);
  }

  return selected.slice(0, LIMITS.MEMORY_CONTEXT_LIMIT);
}

function buildMemoryContextMessage(memories) {
  const lines = [];
  let totalChars = 0;

  for (const memory of memories) {
    let entry = `${memory.memory_key}: ${memory.memory_value}`;
    if (entry.length > LIMITS.MEMORY_CONTEXT_ITEM_MAX_CHARS) {
      entry = entry.slice(0, LIMITS.MEMORY_CONTEXT_ITEM_MAX_CHARS - 3) + "...";
    }
    if (totalChars + entry.length > LIMITS.MEMORY_CONTEXT_TOTAL_CHARS) break;
    lines.push(entry);
    totalChars += entry.length;
  }

  if (!lines.length) return null;

  return (
    "Saved long-term information about this user (explicitly provided by them):\n\n" +
    lines.map((line, index) => `${index + 1}. ${line}`).join("\n") +
    "\n\nUse this information naturally when it is relevant. Do not mention " +
    "that you have memory unless the user asks about it."
  );
}

// =====================================================================
// GROQ CONTEXT ASSEMBLY
// =====================================================================

/**
 * Builds the Groq message list in the required order:
 *   1. Main system instructions.
 *   2. Relevant persistent user memories.
 *   3. Conversation summary.
 *   4. Recent conversation history.
 *   5. Current user message (exactly once).
 *
 * Every optional block degrades gracefully: a failed memory, summary or
 * history read never breaks the chatbot response.
 */
async function buildConversationContext(env, identity, chatKey, currentMessageId, userText) {
  const messages = [{ role: "system", content: SYSTEM_PROMPT }];

  // 2. Relevant persistent user memories.
  let memoryCount = 0;
  try {
    const memories = await getActiveMemories(env, identity);
    const relevant = selectRelevantMemories(memories, userText);
    const memoryMessage = buildMemoryContextMessage(relevant);
    if (memoryMessage) {
      messages.push({ role: "system", content: memoryMessage });
      memoryCount = relevant.length;
    }
  } catch (error) {
    logError("memory.context", error, { chatId: chatKey });
  }

  // 3. Conversation summary.
  let hasSummary = false;
  try {
    const summaryRow = await env.DB.prepare(
      `SELECT summary FROM conversation_summaries
       WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
       ORDER BY id DESC LIMIT 1`
    ).bind(identity.platform, identity.platformUserId, chatKey).first();

    if (summaryRow?.summary) {
      hasSummary = true;
      messages.push({
        role: "system",
        content:
          "Summary of the earlier part of this conversation:\n\n" +
          String(summaryRow.summary).slice(0, LIMITS.SUMMARY_MAX_CHARS)
      });
    }
  } catch (error) {
    logError("summary.context", error, { chatId: chatKey });
  }

  // 4. Recent conversation history (current message excluded).
  let historyCount = 0;
  try {
    const history = await getRecentConversationHistory(env, identity, chatKey, {
      excludeMessageId: currentMessageId
    });

    for (const entry of history) {
      messages.push({ role: entry.role, content: entry.content });
    }
    historyCount = history.length;
  } catch (error) {
    logError("history.context", error, { chatId: chatKey });
  }

  // 5. Current user message, exactly once and always last.
  messages.push({ role: "user", content: userText });

  logInfo("context", {
    chatId: chatKey,
    userId: identity.platformUserId,
    memoryCount,
    hasSummary,
    historyCount,
    contextMessages: messages.length
  });

  return messages;
}

// =====================================================================
// CONVERSATION SUMMARIZATION
// =====================================================================

// Guards against concurrent summarization of the same conversation.
const summarizationInFlight = new Set();

async function maybeSummarizeConversation(env, identity, chatKey) {
  const key = `${identity.platform}:${identity.platformUserId}:${chatKey}`;
  if (summarizationInFlight.has(key)) return;

  summarizationInFlight.add(key);
  try {
    await summarizeConversation(env, identity, chatKey);
  } finally {
    summarizationInFlight.delete(key);
  }
}

async function summarizeConversation(env, identity, chatKey) {
  const summaryRow = await env.DB.prepare(
    `SELECT id, summary, last_message_id FROM conversation_summaries
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
     ORDER BY id DESC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, chatKey).first();

  const lastSummarizedId = summaryRow?.last_message_id ?? 0;

  // Count messages not yet covered by the summary. Summarization only
  // runs above a threshold, so it is never triggered by every message.
  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ? AND id > ?`
  ).bind(identity.platform, identity.platformUserId, chatKey, lastSummarizedId).first();

  const unsummarized = countRow?.count ?? 0;
  if (unsummarized < LIMITS.SUMMARY_TRIGGER_UNSUMMARIZED) return;

  // Summarize everything except the newest raw messages.
  const batchCount = unsummarized - LIMITS.SUMMARY_KEEP_RECENT;
  if (batchCount < LIMITS.SUMMARY_MIN_BATCH) return;

  const rows = await env.DB.prepare(
    `SELECT id, role, content FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ? AND id > ?
     ORDER BY id ASC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, chatKey, lastSummarizedId, batchCount).all();

  const batch = rows.results || [];
  if (!batch.length) return;

  const transcript = formatTranscript(batch);
  const summary = await generateConversationSummary(env, summaryRow?.summary || "", transcript);
  if (!summary) return;

  const trimmed = summary.slice(0, LIMITS.SUMMARY_MAX_CHARS).trim();
  const lastMessageId = batch[batch.length - 1].id;
  const timestamp = nowIso();

  // Upsert the single summary row for this conversation. The unique
  // index on (platform, platform_user_id, chat_id) from
  // schema-upgrades.sql makes this atomic: an existing summary row is
  // updated in place and no duplicate summary rows can be created, even
  // if two isolates summarize the same conversation concurrently.
  await env.DB.prepare(
    `INSERT INTO conversation_summaries
       (id, platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (platform, platform_user_id, chat_id) DO UPDATE SET
       summary = excluded.summary,
       last_message_id = excluded.last_message_id,
       updated_at = excluded.updated_at`
  ).bind(
    generateId("sum"),
    identity.platform,
    identity.platformUserId,
    chatKey,
    trimmed,
    lastMessageId,
    timestamp
  ).run();

  logInfo("summary.updated", {
    chatId: chatKey,
    userId: identity.platformUserId,
    summarizedMessages: batch.length,
    lastMessageId
  });
}

function formatTranscript(messages) {
  const lines = [];
  let totalChars = 0;

  for (const message of messages) {
    let content = String(message.content || "").replace(/\s+/g, " ").trim();
    if (content.length > LIMITS.SUMMARY_TRANSCRIPT_MESSAGE_CHARS) {
      content = content.slice(0, LIMITS.SUMMARY_TRANSCRIPT_MESSAGE_CHARS) + " ...";
    }
    const line = `${message.role === "assistant" ? "Assistant" : "User"}: ${content}`;
    lines.push(line);
    totalChars += line.length;
  }

  // If the transcript is too large, drop the oldest lines first.
  let start = 0;
  while (totalChars > LIMITS.SUMMARY_TRANSCRIPT_TOTAL_CHARS && start < lines.length - 1) {
    totalChars -= lines[start].length;
    start++;
  }

  const body = lines.slice(start).join("\n");
  return (start > 0 ? "(older messages omitted)\n\n" : "") + body;
}

async function generateConversationSummary(env, existingSummary, transcript) {
  const messages = [
    {
      role: "system",
      content:
        "You maintain a rolling summary of a conversation between a user and their personal automation assistant.\n\n" +
        "Merge the existing summary with the new excerpt into one updated summary.\n\n" +
        "Rules:\n" +
        "1. Preserve ongoing projects, decisions, preferences, open tasks and unresolved questions.\n" +
        "2. Drop greetings, small talk and resolved details.\n" +
        "3. Keep it under 250 words in plain text.\n" +
        "4. Never include passwords, keys, tokens or other secrets.\n" +
        "5. Output only the summary text."
    },
    {
      role: "user",
      content:
        `EXISTING SUMMARY:\n${existingSummary || "(none)"}\n\nNEW CONVERSATION EXCERPT:\n${transcript}`
    }
  ];

  try {
    return await groqChat(env, messages, {
      temperature: 0.2,
      maxCompletionTokens: 600
    });
  } catch (error) {
    // Summarization is a background optimization; failures are logged
    // and skipped until the next trigger.
    logError("summary.groq", error);
    return null;
  }
}

// =====================================================================
// GROQ AI
// =====================================================================

async function askGroq(env, messages) {
  return groqChat(env, messages, {
    temperature: 0.4,
    maxCompletionTokens: 1200
  });
}

/**
 * Low-level Groq chat completion with a timeout and retries for
 * transient failures (429, 5xx, timeouts). Permanent errors fail fast.
 * The model, endpoint and error semantics match the original
 * implementation.
 */
async function groqChat(env, messages, { temperature, maxCompletionTokens }) {
  const url = "https://api.groq.com/openai/v1/chat/completions";
  const body = JSON.stringify({
    model: GROQ_MODEL,
    messages,
    temperature,
    max_completion_tokens: maxCompletionTokens
  });

  let lastError = null;

  for (let attempt = 0; attempt <= LIMITS.GROQ_RETRY_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(retryDelayMs(attempt));

    try {
      const response = await fetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body
      }, LIMITS.GROQ_TIMEOUT_MS);

      if (!response.ok) {
        const errorText = await response.text();
        logError("groq.http", new Error("Groq API request failed"), {
          status: response.status,
          body: errorText.slice(0, 500)
        });

        const error = new Error("Groq API request failed");
        error.status = response.status;

        if (!isRetriableStatus(response.status)) throw error;
        lastError = error;
        continue;
      }

      const data = await response.json();
      return data.choices?.[0]?.message?.content?.trim() || "";
    } catch (error) {
      // Permanent HTTP errors carry a status and are rethrown.
      if (error.status !== undefined) throw error;
      // Timeouts and network failures are retried if attempts remain.
      if (attempt === LIMITS.GROQ_RETRY_ATTEMPTS) throw error;
      lastError = error;
    }
  }

  throw lastError || new Error("Groq API request failed");
}

// =====================================================================
// TELEGRAM MESSAGE DELIVERY
// =====================================================================

async function sendTelegram(env, chatId, text) {
  const cleanedText = cleanTelegramText(text);

  // Telegram messages have a 4096-character limit.
  const chunks = splitMessage(cleanedText, 4000);

  try {
    for (const chunk of chunks) {
      const result = await telegramApi(env, "sendMessage", {
        chat_id: chatId,
        text: chunk,
        disable_web_page_preview: true
      });

      if (!result.ok) {
        logError("telegram.delivery", new Error("Telegram delivery failed"), {
          status: result.status,
          body: String(result.body || "").slice(0, 300)
        });

        return Response.json({
          ok: false,
          error: "Telegram delivery failed"
        }, {
          status: 502
        });
      }
    }

    return Response.json({
      ok: true
    });

  } catch (error) {
    logError("telegram.network", error);

    return Response.json({
      ok: false,
      error: "Telegram network failure"
    }, {
      status: 502
    });
  }
}

/**
 * Calls the Telegram Bot API with a timeout and one retry for transient
 * failures (429/5xx), honoring short Retry-After values.
 */
async function telegramApi(env, method, payload) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`;

  let lastError = null;

  for (let attempt = 0; attempt <= LIMITS.TELEGRAM_RETRY_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(retryDelayMs(attempt));

    try {
      const response = await fetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      }, LIMITS.TELEGRAM_TIMEOUT_MS);

      if (!response.ok) {
        const errorText = await response.text();
        const retriable = isRetriableStatus(response.status);
        const exhausted = attempt === LIMITS.TELEGRAM_RETRY_ATTEMPTS;

        if (!retriable || exhausted) {
          return { ok: false, status: response.status, body: errorText };
        }

        const retryAfterSeconds = Number(response.headers.get("Retry-After"));
        if (retryAfterSeconds > 0 && retryAfterSeconds <= 3) {
          await sleep(retryAfterSeconds * 1000);
        }

        lastError = new Error(`Telegram API responded with status ${response.status}`);
        continue;
      }

      // HTTP 200 alone does not mean Telegram accepted the request: the
      // Bot API reports failures inside the JSON body with ok: false
      // (for example an unknown chat id or a blocked bot), always
      // accompanied by a 4xx status, but gateways can mask that as 200.
      let data = null;
      try {
        data = await response.json();
      } catch {
        if (attempt === LIMITS.TELEGRAM_RETRY_ATTEMPTS) {
          return {
            ok: false,
            status: response.status,
            body: "invalid JSON response"
          };
        }
        lastError = new Error("Telegram API returned an invalid JSON body");
        continue;
      }

      if (!data || data.ok !== true) {
        return {
          ok: false,
          status: response.status,
          body: JSON.stringify(data || {}).slice(0, 300)
        };
      }

      return { ok: true, result: data.result };
    } catch (error) {
      if (attempt === LIMITS.TELEGRAM_RETRY_ATTEMPTS) throw error;
      lastError = error;
    }
  }

  throw lastError || new Error("Telegram request failed");
}

// =====================================================================
// RATE LIMITING (best effort, per isolate)
// =====================================================================

const rateLimitBuckets = new Map();

function rateLimitAllow(key) {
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
// WEBHOOK IDEMPOTENCY
// =====================================================================

/**
 * Telegram redelivers an update when the webhook response is lost, and
 * can deliver the same update more than once while the first delivery
 * is still running. Instead of marking an update as processed up front,
 * the update is claimed with a processing lease:
 *
 *  - a first delivery inserts the update with state 'processing' and a
 *    lease that expires after UPDATE_LEASE_MS, then processes it;
 *  - a completed update (state 'done') is a duplicate and absorbed;
 *  - an update still owned by a live lease answers 503 so Telegram
 *    retries later;
 *  - an update whose lease expired (the previous attempt crashed or
 *    failed before responding) is taken over and processed again.
 *
 * If the table is unavailable, idempotency degrades gracefully and the
 * update is processed without protection.
 *
 * Returns "new" (caller owns the update), "duplicate" (already
 * completed) or "busy" (being processed elsewhere).
 */
async function claimUpdate(env, updateId, chatId) {
  if (updateId === undefined || updateId === null) return "new";

  try {
    const now = nowIso();
    const leaseExpiresAt = new Date(
      Date.now() + LIMITS.UPDATE_LEASE_MS
    ).toISOString();

    const insert = await env.DB.prepare(
      `INSERT OR IGNORE INTO processed_updates
         (update_id, chat_id, state, lease_expires_at, processed_at)
       VALUES (?, ?, 'processing', ?, ?)`
    ).bind(Number(updateId), Number(chatId), leaseExpiresAt, now).run();

    if (insert?.meta?.changes > 0) {
      maybePruneProcessedUpdates(env);
      return "new";
    }

    const existing = await env.DB.prepare(
      "SELECT state, lease_expires_at FROM processed_updates WHERE update_id = ?"
    ).bind(Number(updateId)).first();

    if (!existing || existing.state === "done") {
      logInfo("dedupe.duplicate", { updateId });
      return "duplicate";
    }

    // The update is still processing. Take it over only when the
    // previous owner's lease expired (that attempt died mid-flight).
    // The conditional WHERE makes the takeover safe when several
    // redeliveries race at the same time: the first successful renewal
    // moves the lease into the future, so all later attempts find a
    // live lease and back off.
    const takeover = await env.DB.prepare(
      `UPDATE processed_updates
       SET lease_expires_at = ?, processed_at = ?
       WHERE update_id = ? AND state = 'processing'
         AND COALESCE(lease_expires_at, '') <= ?`
    ).bind(leaseExpiresAt, now, Number(updateId), now).run();

    if (takeover?.meta?.changes > 0) {
      logInfo("dedupe.leaseReclaimed", { updateId });
      return "new";
    }

    return "busy";
  } catch (error) {
    logError("dedupe.claim", error, { updateId });
    return "new";
  }
}

/**
 * Marks an update as fully processed. Called only after the response
 * was successfully returned — never before the work completed.
 */
async function markUpdateDone(env, updateId) {
  if (updateId === undefined || updateId === null) return;

  try {
    await env.DB.prepare(
      `UPDATE processed_updates
       SET state = 'done', lease_expires_at = NULL, processed_at = ?
       WHERE update_id = ?`
    ).bind(nowIso(), Number(updateId)).run();
  } catch (error) {
    // The response is already delivered; a failed marker only means a
    // possible redelivery later, which the expired lease safely absorbs.
    logError("dedupe.complete", error, { updateId });
  }
}

function maybePruneProcessedUpdates(env) {
  if (Math.random() > LIMITS.DEDUPE_PRUNE_PROBABILITY) return;

  const cutoff = new Date(
    Date.now() - LIMITS.DEDUPE_RETENTION_DAYS * 86400000
  ).toISOString();

  env.DB.prepare(
    `DELETE FROM processed_updates
     WHERE (state = 'done' AND processed_at < ?)
        OR (lease_expires_at IS NOT NULL AND lease_expires_at < ?)`
  )
    .bind(cutoff, cutoff)
    .run()
    .catch(error => logError("dedupe.prune", error));
}

// =====================================================================
// LOGGING & UTILITIES
// =====================================================================

/**
 * Structured JSON logging. Never logs message content, memory values or
 * secret material — only ids, counts and error metadata.
 */
function logError(scope, error, meta = {}) {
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

function logInfo(scope, meta = {}) {
  console.log(JSON.stringify({
    level: "info",
    scope,
    ...meta,
    timestamp: new Date().toISOString()
  }));
}

function nowIso() {
  return new Date().toISOString();
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isRetriableStatus(status) {
  return status === 408 || status === 429 ||
    status === 500 || status === 502 || status === 503 || status === 504;
}

function retryDelayMs(attempt) {
  // Exponential backoff with jitter: ~0.5s, ~1s, ...
  return 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ----------------------------------------
// PROFESSIONAL TEXT FORMATTER
// ----------------------------------------

function cleanTelegramText(input) {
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

function splitMessage(text, limit) {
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
