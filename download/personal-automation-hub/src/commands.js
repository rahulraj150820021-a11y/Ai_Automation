// =====================================================================
// COMMANDS (module)
// =====================================================================
// Telegram command handlers and the interactive inline keyboard.

import { MEMORY_DISCIPLINE } from "./context-window.js";
import { IMAGE_LIMITS, getVoiceSettings, handleFileQuestion, isTtsConfigured, setVoiceSettings, synthesizeSpeech, telegramSendVoice } from "./agent.js";
import { AGENTS, PLAN_STATUS_LABELS, callDriveAdapter, createPlanFromSkill, enqueueExecution, isAdapterEnabled, listSkills, planEventStatementSafe, setSkillEnabled } from "./automation.js";
import { FORGET_USAGE_MESSAGE, HELP_MESSAGE, LIMITS, MEMORY_SECRET_REFUSED_MESSAGE, REMEMBER_USAGE_MESSAGE, cleanTelegramText, generateId, logError, nowIso } from "./core.js";
import { ALERT_CATEGORIES, createBackup, getRoutingConfig, isFreeOnlyStrict, isOperator, listBackups, listProviders, monitoringSummary, previewNextCredential, recentSystemEvents, recordSystemEvent, reencryptAllCredentials, resolveGroqModel, resolveTranscriptionModel, resolveVisionModel, testAllEnabledCredentials } from "./gateway.js";
import { GOOGLE_TOOL_DEFS, listGoogleAccounts, resolveGoogleAccount } from "./google.js";
import { emergencyStopMessage, getEmergencyStop } from "./hardening.js";
import { WEATHER, fetchWeather, formatWeather, listIntegrations } from "./integrations.js";
import { adapterFunctionsConfigured, auditStatement, containsSensitiveData, countActiveMemories, describeMemory, escapeLikePattern, findActiveMemoryByKey, getRecentConversationHistory, getUserTimezone, parseMemoryInput, searchKnowledgeGraph } from "./memory.js";
import { sendChannelMessage, sendTelegram, telegramApi } from "./telegram.js";

// =====================================================================
// COMMAND HANDLERS
// =====================================================================

export async function handleRemember(env, chatId, arg, identity) {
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

  // v9 memory discipline: short, important-only storage.
  if (value.length > MEMORY_DISCIPLINE.MAX_VALUE_CHARS) {
    return sendChannelMessage(env, identity, chatId,
      `MEMORY\n\nThat is longer than ${MEMORY_DISCIPLINE.MAX_VALUE_CHARS} characters. Keep memories short and essential — store the key fact only, not the story around it.`);
  }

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

export async function handleMemoryList(env, chatId, identity) {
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

export async function handleForget(env, chatId, arg, identity) {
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

export async function handleClearMemory(env, chatId, arg, identity) {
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

export async function handleHistory(env, chatId, chatKey, identity) {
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
// INTERACTIVE DASHBOARD (inline keyboards)
// =====================================================================

/**
 * Dashboard menu pages. Callback data uses a strict, constant
 * allowlist ("hub:<page>"), so no user-controlled data ever reaches a
 * query or a template, and every callback is at most 64 bytes.
 */
export const MENU_CALLBACK_PREFIX = "hub:";
export const MENU_CALLBACK_PATTERN =
  /^hub:(home|chat|memory|plans|auto|sched|jobs|history|settings|help)$/;

export function menuButton(label, page) {
  return { text: label, callback_data: `${MENU_CALLBACK_PREFIX}${page}` };
}

export function menuKeyboard(page) {
  if (page === "home") {
    return [
      [menuButton("AI Chat", "chat"), menuButton("Memory", "memory")],
      [menuButton("Plans", "plans"), menuButton("Automations", "auto")],
      [menuButton("Schedules", "sched"), menuButton("Jobs", "jobs")],
      [menuButton("History", "history"), menuButton("Settings", "settings")],
      [menuButton("Help", "help")]
    ];
  }
  return [[menuButton("Home", "home")]];
}

/**
 * Renders a dashboard page. All dynamic pages degrade gracefully: if
 * the database is unavailable the page still renders with a clear note
 * and the navigation keyboard.
 */
export async function renderMenuPage(env, identity, chatKey, page) {
  switch (page) {
    case "home":
      return {
        text:
          "PERSONAL AUTOMATION HUB\n\n" +
          "Dashboard home. Use the buttons below to navigate.\n\n" +
          "1. AI Chat: send any normal message and I will answer.\n" +
          "2. Memory: view and manage what I remember.\n" +
          "3. Automations, Schedules and Jobs: view your saved configuration.\n" +
          "4. History: check your stored conversation history.\n" +
          "5. Settings: safe runtime information.",
        keyboard: menuKeyboard("home")
      };
    case "chat":
      return {
        text:
          "AI CHAT\n\n" +
          "No button needed: just send me a normal message in this chat.\n\n" +
          "I remember our recent conversation, your saved memories and a rolling summary of longer chats.\n\n" +
          "Examples:\n\n" +
          "1. Suggest useful automations.\n" +
          "2. Help me plan a daily briefing.",
        keyboard: menuKeyboard("chat")
      };
    case "memory":
      return renderMemoryPage(env, identity);
    case "plans":
      return renderPlansMenuPage(env, identity);
    case "auto":
      return renderAutomationsPage(env);
    case "sched":
      return renderSchedulesPage(env);
    case "jobs":
      return renderJobsPage(env);
    case "history":
      return renderHistoryPage(env, identity, chatKey);
    case "settings":
      return renderSettingsPage(env, identity);
    case "help":
    default:
      return {
        text: HELP_MESSAGE,
        keyboard: menuKeyboard("help")
      };
  }
}

export async function renderMemoryPage(env, identity) {
  let count = null;
  try {
    count = await countActiveMemories(env, identity);
  } catch (error) {
    logError("dashboard.memory", error, { userId: identity.platformUserId });
  }

  const countLine = count === null
    ? "Memory database is currently unavailable."
    : `You have ${count} active memories.`;

  return {
    text:
      "MEMORY\n\n" +
      countLine + "\n\n" +
      "Commands:\n\n" +
      "1. /remember [information] saves a long-term memory.\n" +
      "2. /memory lists your saved memories.\n" +
      "3. /forget [keyword] deactivates matching memories.\n" +
      "4. /clear_memory deactivates all your memories (confirmation required).\n\n" +
      "Memories are private to your account and never shared with other users.",
    keyboard: menuKeyboard("memory")
  };
}

/**
 * Plans page: the in-app automation engine (natural-language requests
 * become plans, plans become scheduled executions). Real database
 * state only — nothing is listed that was not actually created.
 */
export async function renderPlansMenuPage(env, identity) {
  let lines = [];
  let available = true;

  try {
    const rows = await env.DB.prepare(
      `SELECT title, status FROM automation_plans
       WHERE platform = ? AND platform_user_id = ?
       ORDER BY updated_at DESC LIMIT ?`
    ).bind(identity.platform, identity.platformUserId, LIMITS.DASHBOARD_LIST_LIMIT).all();
    lines = (rows.results || []).map((plan, index) =>
      `${index + 1}. ${plan.title} — ${PLAN_STATUS_LABELS[plan.status] || plan.status}`
    );
  } catch (error) {
    logError("dashboard.plans", error, { userId: identity.platformUserId });
    available = false;
  }

  return {
    text:
      "AUTOMATION PLANS\n\n" +
      (available
        ? (lines.length
            ? lines.join("\n")
            : "No automation plans yet.\n\nAsk me, for example:\n\n1. Remind me every evening at 6 to review my tasks.\n2. Send me a daily briefing every morning at 8.")
        : "Plan data is currently unavailable. Please try again later.") +
      "\n\nCommands: /plans — /runs — /schedules — /status",
    keyboard: menuKeyboard("plans")
  };
}

/**
 * The production schemas of the automation tables are owned by the
 * existing automation infrastructure, so dashboard listings read rows
 * generically (SELECT * with a rowid cursor) and describe them by
 * picking from well-known column names. No column is ever assumed to
 * exist, and a query failure renders a clear "unavailable" page.
 */
export async function listDynamicRows(env, table, limit) {
  const rows = await env.DB.prepare(
    `SELECT * FROM ${table} ORDER BY rowid DESC LIMIT ?`
  ).bind(limit).all();
  return rows.results || [];
}

export function describeDynamicRow(row, index) {
  const labelKey = ["name", "title", "label", "automation_name", "description",
    "summary", "command", "payload", "prompt", "query"].find(
      key => typeof row[key] === "string" && row[key].trim()
    );
  const statusKey = ["status", "state", "stage"].find(
    key => typeof row[key] === "string" || typeof row[key] === "number" ||
      typeof row[key] === "boolean"
  );
  const idKey = ["id", "job_id", "automation_id", "schedule_id"].find(
    key => row[key] !== undefined && row[key] !== null
  );

  let line = String(row[labelKey] || `Entry ${index + 1}`).replace(/\s+/g, " ").trim();
  if (line.length > LIMITS.DASHBOARD_ITEM_MAX_CHARS) {
    line = line.slice(0, LIMITS.DASHBOARD_ITEM_MAX_CHARS - 3) + "...";
  }

  if (statusKey && row[statusKey] !== undefined) {
    const status = String(row[statusKey]).slice(0, 30);
    line += ` — ${status}`;
  } else if (idKey && idKey !== "id") {
    line += ` (${idKey} ${String(row[idKey]).slice(0, 40)})`;
  }

  return `${index + 1}. ${line}`;
}

export function formatDynamicList(lines, emptyText, unavailableText, available) {
  if (!available) return unavailableText;
  if (!lines.length) return emptyText;
  return lines.join("\n");
}

export async function renderAutomationsPage(env) {
  let lines = [];
  let available = true;

  try {
    const rows = await listDynamicRows(env, "automations", LIMITS.DASHBOARD_LIST_LIMIT);
    lines = rows.map((row, index) => describeDynamicRow(row, index));
  } catch (error) {
    logError("dashboard.automations", error);
    available = false;
  }

  return {
    text:
      "AUTOMATIONS\n\n" +
      formatDynamicList(
        lines,
        "No automations are configured yet.",
        "Automation data is currently unavailable. Please try again later.",
        available
      ) + "\n\n" +
      "This view is read-only. Automations run through your existing Apps Script flows; the in-chat execution engine is under development, so nothing is executed from this menu.",
    keyboard: menuKeyboard("auto")
  };
}

export async function renderSchedulesPage(env) {
  let lines = [];
  let available = true;

  try {
    const rows = await listDynamicRows(env, "automation_schedules", LIMITS.DASHBOARD_LIST_LIMIT);
    lines = rows.map((row, index) => describeDynamicRow(row, index));
  } catch (error) {
    logError("dashboard.schedules", error);
    available = false;
  }

  return {
    text:
      "SCHEDULES\n\n" +
      formatDynamicList(
        lines,
        "No schedules are configured yet.",
        "Schedule data is currently unavailable. Please try again later.",
        available
      ) + "\n\n" +
      "This view is read-only. Schedule execution continues through your existing automation infrastructure.",
    keyboard: menuKeyboard("sched")
  };
}

export async function renderJobsPage(env) {
  const sections = [];
  let jobsAvailable = true;
  let logsAvailable = true;

  try {
    const jobs = await listDynamicRows(env, "jobs", LIMITS.DASHBOARD_LIST_LIMIT);
    sections.push(
      "Recent jobs:\n\n" +
      formatDynamicList(
        jobs.map((row, index) => describeDynamicRow(row, index)),
        "No jobs recorded yet.",
        "",
        true
      )
    );
  } catch (error) {
    logError("dashboard.jobs", error);
    jobsAvailable = false;
  }

  try {
    const logs = await listDynamicRows(env, "execution_logs", LIMITS.DASHBOARD_LIST_LIMIT);
    sections.push(
      "Recent execution logs:\n\n" +
      formatDynamicList(
        logs.map((row, index) => describeDynamicRow(row, index)),
        "No execution logs recorded yet.",
        "",
        true
      )
    );
  } catch (error) {
    logError("dashboard.executionLogs", error);
    logsAvailable = false;
  }

  return {
    text:
      "JOBS\n\n" +
      (jobsAvailable || logsAvailable
        ? sections.join("\n\n")
        : "Job data is currently unavailable. Please try again later.") +
      "\n\nThis view is read-only and shows recorded status only.",
    keyboard: menuKeyboard("jobs")
  };
}

export async function renderHistoryPage(env, identity, chatKey) {
  let recentLines = [];
  let count = null;
  let available = true;

  try {
    const [history, countRow] = await Promise.all([
      getRecentConversationHistory(env, identity, chatKey, {
        limit: LIMITS.DASHBOARD_HISTORY_MESSAGES
      }),
      env.DB.prepare(
        "SELECT COUNT(*) AS count FROM conversation_messages WHERE platform = ? AND platform_user_id = ? AND chat_id = ?"
      ).bind(identity.platform, identity.platformUserId, chatKey).first()
    ]);

    count = countRow?.count ?? 0;
    recentLines = history.map(entry => {
      const who = entry.role === "assistant" ? "Assistant" : "You";
      let content = entry.content.replace(/\s+/g, " ").trim();
      if (content.length > 80) content = content.slice(0, 77) + "...";
      return `${who}: ${content}`;
    });
  } catch (error) {
    logError("dashboard.history", error, { chatId: chatKey });
    available = false;
  }

  return {
    text:
      "HISTORY\n\n" +
      (available
        ? `Messages stored for this chat: ${count}\n\n` +
          (recentLines.length
            ? `Last ${recentLines.length} messages:\n\n${recentLines.join("\n")}`
            : "No messages stored yet.")
        : "History data is currently unavailable. Please try again later.") +
      "\n\nUse /history for detailed statistics.",
    keyboard: menuKeyboard("history")
  };
}

export async function renderSettingsPage(env, identity) {
  let memoryCount = null;
  try {
    memoryCount = await countActiveMemories(env, identity);
  } catch {
    memoryCount = null;
  }

  const model = resolveGroqModel(env);

  return {
    text:
      "SETTINGS\n\n" +
      "Safe runtime settings (secrets are never shown):\n\n" +
      `1. AI model: ${model}\n` +
      `2. History window: ${LIMITS.RECENT_HISTORY_MESSAGES} recent messages\n` +
      `3. Rate limit: ${LIMITS.RATE_LIMIT_MAX_MESSAGES} messages per ${LIMITS.RATE_LIMIT_WINDOW_MS / 1000}s\n` +
      `4. Long-term memories: ${memoryCount === null ? "unavailable" : memoryCount} active\n` +
      `5. Webhook retry lease: ${LIMITS.UPDATE_LEASE_MS / 1000}s\n\n` +
      "Platform: Telegram (WhatsApp support is planned but not connected).\n\n" +
      "Personal preferences can be saved with /remember, for example:\n\n" +
      "/remember I prefer short, direct answers.",
    keyboard: menuKeyboard("settings")
  };
}

/** /menu command: sends the home page as a fresh message. */
export async function sendMenuCommand(env, chatId, identity, chatKey) {
  const menu = await renderMenuPage(env, identity, chatKey, "home");
  return sendTelegramWithKeyboard(env, chatId, menu.text, menu.keyboard);
}

/**
 * Presents a menu page for a callback: edits the message the button was
 * attached to (avoiding chat clutter), falling back to a fresh message
 * when editing is impossible (for example on very old messages).
 * Editing to identical content is treated as success.
 */
export async function presentMenu(env, chatId, messageId, text, keyboard) {
  const cleaned = cleanTelegramText(text).slice(0, 4000);

  if (Number.isSafeInteger(messageId)) {
    const edited = await telegramApi(env, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: cleaned,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: keyboard }
    });

    if (edited.ok) return Response.json({ ok: true });

    if (String(edited.body || "").includes("message is not modified")) {
      return Response.json({ ok: true });
    }

    logError("dashboard.edit", new Error("editMessageText failed"), {
      status: edited.status,
      body: String(edited.body || "").slice(0, 200)
    });
  }

  return sendTelegramWithKeyboard(env, chatId, cleaned, keyboard);
}

/**
 * Sends a text message with an inline keyboard attached. Uses the same
 * delivery and error semantics as sendTelegram.
 */
export async function sendTelegramWithKeyboard(env, chatId, text, keyboard) {
  const cleaned = cleanTelegramText(text).slice(0, 4000);

  try {
    const result = await telegramApi(env, "sendMessage", {
      chat_id: chatId,
      text: cleaned,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: keyboard }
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

    return Response.json({ ok: true });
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
 * Answers a callback query. Must be called for every callback (even on
 * errors) so Telegram's loading indicator on the button is cleared.
 * Failures are logged and never propagate.
 */
export async function answerCallbackQuerySafe(env, callbackQueryId, text) {
  try {
    await telegramApi(env, "answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      ...(text ? { text: String(text).slice(0, 190) } : {})
    });
  } catch (error) {
    logError("dashboard.answer", error);
  }
}

// =====================================================================
// V5 — TELEGRAM COMMANDS (AI control, monitoring, backup, settings)
// =====================================================================
//
// API keys are NEVER accepted through Telegram (the dashboard is the
// only place to store credentials). These commands are read-only plus
// two operator-gated, confirmation-required actions.

export function operatorRefusedMessage() {
  return "Only configured operators may run this command (AI_OPERATOR_USER_IDS in the Worker settings).";
}

export async function handleAiCommand(env, chatId, chatKey, identity) {
  const [config, providers, keys] = await Promise.all([
    getRoutingConfig(env),
    listProviders(env),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM ai_api_credentials"
    ).first().catch(() => ({ c: 0 }))
  ]);

  const eligible = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM ai_api_credentials
     WHERE enabled = 1 AND status IN ('valid', 'untested')
       AND (rate_limit_reset_at IS NULL OR rate_limit_reset_at <= ?)`
  ).bind(nowIso()).first().catch(() => ({ c: 0 }));

  return sendChannelMessage(
    env, identity, chatId,
    "AI CONTROL\n\n" +
    `Automatic key rotation: ${config.autoRotationEnabled ? "ON" : "OFF"}\n` +
    `Strategy: ${config.strategy === "priority-rr" ? "priority with round-robin" : "strict priority"}\n` +
    `Keys: ${keys?.c ?? 0} stored (${eligible?.c ?? 0} eligible right now)\n` +
    `Providers: ${providers.map(provider => `${provider.display_name} (${provider.status})`).join(", ") || "none"}\n` +
    `Legacy Groq secret: ${env.GROQ_API_KEY ? "active as fallback" : "not configured"}\n` +
    (config.dailySoftTokenLimit || config.dailyHardTokenLimit
      ? `Daily budgets: ${config.dailySoftTokenLimit ? `soft ${config.dailySoftTokenLimit}` : "no soft"} / ${config.dailyHardTokenLimit ? `hard ${config.dailyHardTokenLimit}` : "no hard"} tokens\n`
      : "") +
    "\nDetails: /ai_keys — /ai_health — /ai_route — /ai_usage\n" +
    "Manage keys in the web dashboard (/dashboard)."
  );
}

export async function handleAiKeysCommand(env, chatId, identity) {
  const rows = await env.DB.prepare(
    `SELECT name, provider_id, masked_hint, status, enabled, priority,
            request_count, error_count, last_used_at
     FROM ai_api_credentials ORDER BY priority ASC LIMIT 20`
  ).all();

  const keys = rows.results || [];
  if (!keys.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "API KEYS\n\nNo keys are stored.\n\nAdd them in the web dashboard (/dashboard) — keys are encrypted and never shown again after saving. Telegram is never used to enter keys."
    );
  }

  const lines = keys.map((key, index) => {
    const state = !key.enabled ? "disabled" : key.status;
    return `${index + 1}. ${key.name} [${key.provider_id}] ${key.masked_hint}` +
      `\n   ${state} — ${key.request_count} requests, ${key.error_count} errors, priority ${key.priority}` +
      (key.last_used_at ? `, last used ${String(key.last_used_at).replace("T", " ").slice(0, 16)} UTC` : "");
  });

  return sendChannelMessage(
    env, identity, chatId,
    `API KEYS (${keys.length})\n\n` +
    lines.join("\n\n") +
    "\n\nKeys are masked and can only be managed from the web dashboard."
  );
}

export async function handleAiHealthCommand(env, chatId, identity) {
  const [providers, keys, metrics] = await Promise.all([
    listProviders(env),
    env.DB.prepare(
      `SELECT name, provider_id, status, avg_latency_ms, rate_limit_reset_at,
              last_tested_at, last_error
       FROM ai_api_credentials ORDER BY priority ASC LIMIT 20`
    ).all(),
    env.DB.prepare(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens,
              SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failures
       FROM ai_usage_events WHERE created_at >= ?`
    ).bind(new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString()).first()
  ]);

  const providerLines = providers.map(provider =>
    `${provider.display_name}: ${provider.status}` +
    (provider.last_checked_at ? ` (checked ${String(provider.last_checked_at).replace("T", " ").slice(0, 16)} UTC)` : "")
  );

  const keyList = (keys.results || []).map(key => {
    const rateLimited = key.rate_limit_reset_at && Date.parse(key.rate_limit_reset_at) > Date.now();
    return `${key.name} [${key.provider_id}]: ${key.status}` +
      (rateLimited ? ` — cooling down until ${String(key.rate_limit_reset_at).replace("T", " ").slice(0, 16)} UTC` : "") +
      (key.avg_latency_ms ? `, ${key.avg_latency_ms}ms avg` : "");
  });

  return sendChannelMessage(
    env, identity, chatId,
    "AI PROVIDER HEALTH\n\n" +
    (providerLines.join("\n") || "No providers configured.") +
    "\n\nKeys:\n" + (keyList.join("\n") || "none") +
    `\n\nToday: ${metrics?.requests ?? 0} requests, ${metrics?.tokens ?? 0} tokens (provider-reported), ${metrics?.failures ?? 0} failures`
  );
}

export async function handleAiModelsCommand(env, chatId, identity) {
  const rows = await env.DB.prepare(
    "SELECT provider_id, model FROM ai_model_catalog ORDER BY provider_id, model LIMIT 100"
  ).all();

  const models = rows.results || [];
  if (!models.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "AI MODELS\n\nNo models recorded yet.\n\nModels are discovered when a key is tested in the dashboard (one cheap request per test). Nothing is invented here."
    );
  }

  const grouped = {};
  for (const row of models) {
    if (!grouped[row.provider_id]) grouped[row.provider_id] = [];
    grouped[row.provider_id].push(row.model);
  }

  return sendChannelMessage(
    env, identity, chatId,
    "AI MODELS (recorded from provider responses)\n\n" +
    Object.entries(grouped)
      .map(([provider, list]) => `${provider}:\n${list.map(model => `- ${model}`).join("\n")}`)
      .join("\n\n") +
    `\n\nActive model: ${resolveGroqModel(env)}`
  );
}

export async function handleAiRouteCommand(env, chatId, identity) {
  const config = await getRoutingConfig(env);
  const preview = await previewNextCredential(env);

  return sendChannelMessage(
    env, identity, chatId,
    "AI ROUTING\n\n" +
    `Automatic rotation: ${config.autoRotationEnabled ? "ON" : "OFF"}\n` +
    `Strategy: ${config.strategy === "priority-rr" ? "priority with round-robin within a tier" : "strict priority"}\n` +
    (config.dailySoftTokenLimit ? `Soft token limit: ${config.dailySoftTokenLimit}/day\n` : "") +
    (config.dailyHardTokenLimit ? `Hard token limit: ${config.dailyHardTokenLimit}/day\n` : "") +
    `Next eligible key: ${preview ? `${preview.name} (${preview.masked_hint}, priority ${preview.priority})` : "none — the legacy Groq secret is used"}\n\n` +
    "Failover rules: invalid keys are skipped permanently; rate-limited providers are never bypassed with another key of the same provider."
  );
}

/** /ai_test confirm — operator only; one cheap request per enabled key. */
export async function handleAiTestCommand(env, chatId, arg, identity) {
  if (!isOperator(env, identity)) {
    return sendChannelMessage(env, identity, chatId, operatorRefusedMessage());
  }

  if (arg.trim().toLowerCase() !== "confirm") {
    return sendChannelMessage(
      env, identity, chatId,
      "TEST ALL KEYS\n\nThis sends one cheap request (listing models, no generation) per enabled key.\n\nTo proceed, send:\n\n/ai_test confirm"
    );
  }

  const results = await testAllEnabledCredentials(env, "telegram");
  if (!results.length) {
    return sendChannelMessage(env, identity, chatId, "No enabled keys to test.");
  }

  const lines = results.map(result =>
    `- ${result.credentialId}: ${result.label}`
  );
  return sendChannelMessage(
    env, identity, chatId,
    `KEY TEST RESULTS (${results.length} keys)\n\n` +
    lines.join("\n") +
    "\n\nNames and details: /ai_keys"
  );
}

export async function handleSystemCommand(env, chatId, identity) {
  const summary = await monitoringSummary(env);

  return sendChannelMessage(
    env, identity, chatId,
    "SYSTEM STATUS (LAST 24H)\n\n" +
    `Worker errors: ${summary.errors24h}\n` +
    `Warnings: ${summary.warnings24h}\n` +
    `Telegram delivery errors: ${summary.telegramErrors24h}\n` +
    `Failed automations: ${summary.failedRuns24h}\n` +
    `Queued executions: ${summary.queuedRuns}\n` +
    `Rate-limit events: ${summary.rateLimitEvents24h}\n` +
    `Provider failovers (7d): ${summary.providerFailures7d}\n` +
    (summary.providerLatency.length
      ? "\nProvider latency (7d):\n" +
        summary.providerLatency.map(entry =>
          `- ${entry.provider_id}: ${Math.round(Number(entry.latency) || 0)}ms avg over ${entry.requests} requests`
        ).join("\n")
      : "") +
    "\n\nRecent events: /logs — Health: /health"
  );
}

export async function handleAlertsCommand(env, chatId, identity) {
  const rows = await env.DB.prepare(
    "SELECT created_at, kind, severity, message FROM alerts ORDER BY created_at DESC LIMIT 10"
  ).all();

  const alerts = rows.results || [];
  if (!alerts.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "ALERTS\n\nNo alerts recorded.\n\nCategories: automation failures, invalid API keys, provider outages, rate limits, usage limits. Notification preferences can be changed in the dashboard (Alerts section)."
    );
  }

  return sendChannelMessage(
    env, identity, chatId,
    `ALERTS (${alerts.length} most recent)\n\n` +
    alerts.map(alert =>
      `[${alert.severity}] ${String(alert.created_at).replace("T", " ").slice(0, 16)} UTC — ${alert.message.slice(0, 160)}`
    ).join("\n\n")
  );
}

/** /backup confirm — operator only. */
/**
 * v9.3 — /rotate_keys: completes an encryption-key rotation. After the
 * operator changes AI_CREDENTIAL_ENCRYPTION_KEY (with
 * AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS holding the old secret, per
 * SECURITY.md), this rewrites every stored API key with the new key so
 * the PREVIOUS secret can be removed. API key VALUES are never exposed;
 * the command only reports counts.
 */
export async function handleRotateKeysCommand(env, chatId, arg, identity) {
  if (!isOperator(env, identity)) {
    return sendChannelMessage(env, identity, chatId, operatorRefusedMessage());
  }

  if (arg.trim().toLowerCase() !== "confirm") {
    return sendChannelMessage(
      env, identity, chatId,
      "ROTATE KEYS\n\nUse after changing the AI_CREDENTIAL_ENCRYPTION_KEY secret (AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS must hold the old secret). Re-encrypts every stored API key with the new key so the previous secret can be removed.\n\nTo proceed, send:\n\n/rotate_keys confirm"
    );
  }

  const result = await reencryptAllCredentials(env, "telegram");
  if (!result.ok && result.error) {
    return sendChannelMessage(
      env, identity, chatId,
      `KEY ROTATION FAILED\n\n${result.error}`
    );
  }

  const lines = [
    "KEY ROTATION COMPLETE",
    "",
    `Total keys: ${result.total}`,
    `Re-encrypted: ${result.migrated}`,
    `Already on the current key: ${result.unchanged}`
  ];
  if (result.failed && result.failed.length) {
    lines.push(
      "",
      `${result.failed.length} key(s) could not be re-encrypted — neither the current nor the previous key decrypts them. They were left untouched; re-enter them in the dashboard:`
    );
    for (const failure of result.failed.slice(0, 5)) {
      lines.push(`• ${failure.name}: ${failure.reason}`);
    }
  } else {
    lines.push("", "You can now remove AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS.");
  }
  return sendChannelMessage(env, identity, chatId, lines.join("\n"));
}

export async function handleBackupCommand(env, chatId, arg, identity) {
  if (!isOperator(env, identity)) {
    return sendChannelMessage(env, identity, chatId, operatorRefusedMessage());
  }

  if (arg.trim().toLowerCase() !== "confirm") {
    return sendChannelMessage(
      env, identity, chatId,
      "BACKUP\n\nCreates and verifies an export of your data (plans, schedules, memories, goals, tasks, research, settings). API keys are never included.\n\nTo proceed, send:\n\n/backup confirm"
    );
  }

  const result = await createBackup(env);
  if (!result.ok) {
    return sendChannelMessage(
      env, identity, chatId,
      "BACKUP FAILED\n\nThe export did not verify. Nothing was marked as successful — see /logs and OPERATIONS.md."
    );
  }

  return sendChannelMessage(
    env, identity, chatId,
    "BACKUP COMPLETED AND VERIFIED\n\n" +
    Object.entries(result.counts)
      .map(([key, count]) => `${key}: ${count}`)
      .join("\n") +
    `\n\nSize: ${Math.round(result.sizeBytes / 1024)} KB\n\nDownload it from the dashboard (Backup & Recovery section).`
  );
}

export async function handleBackupStatusCommand(env, chatId, identity) {
  const backups = await listBackups(env);
  if (!backups.length) {
    return sendChannelMessage(env, identity, chatId, "BACKUPS\n\nNo backups recorded yet.\n\nCreate one with: /backup confirm");
  }

  return sendChannelMessage(
    env, identity, chatId,
    `BACKUPS (${backups.length} most recent)\n\n` +
    backups.map(backup =>
      `${String(backup.created_at).replace("T", " ").slice(0, 16)} UTC — ${backup.status}` +
      (backup.verified ? " (verified)" : "") +
      `, ${Math.round(backup.size_bytes / 1024)} KB`
    ).join("\n")
  );
}

export async function handleSettingsCommand(env, chatId, chatKey, identity) {
  const [rows, prefs] = await Promise.all([
    env.DB.prepare("SELECT key, value FROM settings").all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT category, enabled FROM notification_preferences
       WHERE platform = ? AND platform_user_id = ?`
    ).bind(identity.platform, identity.platformUserId).all().catch(() => ({ results: [] }))
  ]);

  const settings = rows.results || [];
  const preferences = Object.fromEntries(
    (prefs.results || []).map(pref => [pref.category, pref.enabled === 1])
  );

  const timezone = await getUserTimezone(env, identity);

  return sendChannelMessage(
    env, identity, chatId,
    "SETTINGS\n\n" +
    (timezone ? `Timezone: ${timezone}\n` : "") +
    (settings.length
      ? settings.map(setting => `${setting.key}: ${setting.value}`).join("\n") + "\n"
      : "") +
    "Notifications:\n" +
    ALERT_CATEGORIES.map(category =>
      `- ${category}: ${preferences[category] === undefined || preferences[category] ? "on" : "off"}`
    ).join("\n") +
    "\n\nChange notifications and times in the dashboard (Settings / Alerts sections).\nTimezone: /remember Timezone: <IANA name>"
  );
}

export async function handleLogsCommand(env, chatId, arg, identity) {
  const level = ["error", "warn", "info"].includes(arg.trim().toLowerCase())
    ? arg.trim().toLowerCase()
    : "";
  const events = await recentSystemEvents(env, 10, level);

  if (!events.length) {
    return sendChannelMessage(
      env, identity, chatId,
      `SYSTEM LOGS\n\nNo ${level || ""} events recorded.`
    );
  }

  return sendChannelMessage(
    env, identity, chatId,
    `SYSTEM LOGS (${events.length} most recent${level ? `, filtered: ${level}` : ""})\n\n` +
    events.map(event =>
      `[${event.level}] ${String(event.created_at).replace("T", " ").slice(0, 16)} UTC ${event.scope}: ${String(event.message).slice(0, 120)}`
    ).join("\n")
  );
}

// =====================================================================
// V6 — TELEGRAM COMMANDS (voice, files, images, graph, skills, email)
// =====================================================================

/** /voice <text> — reply spoken; /voice — toggle voice replies. */
export async function handleVoiceCommand(env, chatId, arg, identity) {
  const settings = await getVoiceSettings(env, identity);
  const argText = arg.trim();

  if (!argText) {
    const next = !settings.voiceReplies;
    await setVoiceSettings(env, identity, { ...settings, voiceReplies: next });
    return sendChannelMessage(
      env, identity, chatId,
      `VOICE

Automatic voice replies: ${next ? "ON" : "OFF"}\n` +
      `Language: ${settings.language}\nSpeed: ${settings.speed}x\n\n` +
      (isTtsConfigured(env)
        ? "Replies will be spoken through your configured self-hosted TTS endpoint."
        : "Note: no TTS endpoint is configured (VOICE_TTS_BASE_URL), so replies stay in text. Voice transcription (/voice_settings) works independently of this.")
    );
  }

  if (!isTtsConfigured(env)) {
    return sendChannelMessage(
      env, identity, chatId,
      "VOICE\n\nSpoken replies need a self-hosted TTS endpoint (open source, on your own machine — e.g. Kokoro-82M or Indic-TTS):\n\n" +
      "1. Run the TTS server on your machine (see VOICE.md).\n" +
      "2. Set VOICE_TTS_BASE_URL (https, reachable from Cloudflare) and optionally VOICE_TTS_SHARED_SECRET.\n\n" +
      "I will not use a paid TTS service. Text replies always remain available."
    );
  }

  // /voice <text> — synthesize arbitrary text.
  const speech = await synthesizeSpeech(env, identity, argText.slice(0, 2000));
  if (!speech) {
    return sendChannelMessage(env, identity, chatId, "VOICE\n\nThe TTS endpoint did not return audio — the text was not spoken. Check /logs.");
  }
  const delivered = await telegramSendVoice(env, chatId, speech.bytes, speech.isOgg).catch(() => false);
  return delivered
    ? sendChannelMessage(env, identity, chatId, "(spoken ✓ — text backup above is not included; ask me to repeat in text anytime)")
    : sendChannelMessage(env, identity, chatId, "VOICE\n\nSending the audio failed — please retry.");
}

export async function handleVoiceSettingsCommand(env, chatId, arg, identity) {
  const settings = await getVoiceSettings(env, identity);
  const [key, value] = arg.trim().split(/\s+/);

  if (!key) {
    return sendChannelMessage(
      env, identity, chatId,
      `VOICE SETTINGS\n\n` +
      `Voice replies: ${settings.voiceReplies ? "on" : "off"}\n` +
      `Language: ${settings.language}\n` +
      `Speed: ${settings.speed}x\n\n` +
      "Change:\n" +
      "1. /voice_settings language en (or hi, ta, auto… as supported by Whisper)\n" +
      "2. /voice_settings speed 1.2 (0.5–2.0)\n" +
      "3. /voice — toggle automatic voice replies\n\n" +
      `Transcription model: ${resolveTranscriptionModel(env)} (Groq free tier).\n` +
      (isTtsConfigured(env)
        ? "TTS: configured (self-hosted)."
        : "TTS: not configured — replies stay in text (see VOICE.md for a free self-hosted setup).")
    );
  }

  switch (key.toLowerCase()) {
    case "language": {
      if (!value || !/^[a-z]{2}(-[a-z]{2})?$|^auto$/i.test(value)) {
        return sendChannelMessage(env, identity, chatId, "VOICE SETTINGS\n\nUsage: /voice_settings language <code> (e.g. en, hi, auto)");
      }
      await setVoiceSettings(env, identity, { ...settings, language: value.toLowerCase() });
      return sendChannelMessage(env, identity, chatId, `Voice language set to ${value.toLowerCase()}.`);
    }
    case "speed": {
      const speed = Number(value);
      if (!Number.isFinite(speed) || speed < 0.5 || speed > 2.0) {
        return sendChannelMessage(env, identity, chatId, "VOICE SETTINGS\n\nUsage: /voice_settings speed <0.5–2.0>");
      }
      await setVoiceSettings(env, identity, { ...settings, speed });
      return sendChannelMessage(env, identity, chatId, `Voice speed set to ${speed}x.`);
    }
    default:
      return sendChannelMessage(env, identity, chatId, "VOICE SETTINGS\n\nUnknown setting. Use: language or speed.");
  }
}

export async function handleFilesCommand(env, chatId, arg, identity) {
  const parts = arg.trim().split(/\s+/);

  // /files delete <id> — ownership-checked hard delete of the file's
  // stored text (the original bytes were never stored).
  if (parts[0]?.toLowerCase() === "delete" && parts[1]) {
    const shortId = parts[1].slice(0, 40);
    const file = await env.DB.prepare(
      `SELECT id, file_name FROM uploaded_files
       WHERE platform = ? AND platform_user_id = ? AND (id = ? OR id LIKE ?)
       ORDER BY created_at DESC LIMIT 1`
    ).bind(identity.platform, identity.platformUserId, `uf-${shortId}`, `uf-%${shortId}`).first();

    if (!file) {
      return sendChannelMessage(env, identity, chatId, `FILES\n\nNo file matches "${shortId}".`);
    }
    await env.DB.batch([
      env.DB.prepare("DELETE FROM document_chunks WHERE file_id = ?").bind(file.id),
      env.DB.prepare("DELETE FROM uploaded_files WHERE id = ?").bind(file.id)
    ]);
    await recordSystemEvent(env, "info", "file.deleted",
      "File deleted by user", { fileId: file.id });
    return sendChannelMessage(env, identity, chatId, `FILE DELETED\n\n"${file.file_name}" and its extracted text were removed. (The uploaded bytes were never stored.)`);
  }

  const files = (await env.DB.prepare(
    `SELECT id, file_name, title, status, size_bytes, chunk_count, created_at
     FROM uploaded_files WHERE platform = ? AND platform_user_id = ?
     ORDER BY created_at DESC LIMIT 15`
  ).bind(identity.platform, identity.platformUserId).all()).results || [];

  if (!files.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "FILES\n\nNo files processed yet.\n\nSend me a document (PDF, DOCX, XLSX, TXT, CSV, JSON, Markdown) — I extract the text locally (no external service), chunk it, and can answer questions about it.\n\nThen ask: /file <id> <question>"
    );
  }

  return sendChannelMessage(
    env, identity, chatId,
    `FILES (${files.length} most recent)\n\n` +
    files.map((file, index) =>
      `${index + 1}. ${file.title || file.file_name} — ${file.status}` +
      ` (${Math.round(file.size_bytes / 1024)} KB, ${file.chunk_count} chunks)` +
      `\n   id: ${file.id.slice(-8)} — ask: /file ${file.id.slice(-8)} <question>`
    ).join("\n\n")
  );
}

export async function handleFileCommand(env, chatId, chatKey, arg, identity) {
  const parts = arg.trim().split(/\s+/);
  const shortId = parts[0] || "";
  const question = parts.slice(1).join(" ").trim();

  if (!shortId) {
    return sendChannelMessage(
      env, identity, chatId,
      "FILE\n\nUsage: /file <id> <question>\n\nExample: /file ab12cd34 What are the totals in this report?\n\nList your files: /files"
    );
  }
  if (!question) {
    return sendChannelMessage(env, identity, chatId, `FILE\n\nAdd a question: /file ${shortId} <question>`);
  }

  return handleFileQuestion(env, chatId, chatKey, identity, shortId.slice(0, 40), question.slice(0, 500));
}

/** /image — usage help (analysis happens on photo messages). */
export async function handleImageCommand(env, chatId, identity) {
  const visionModel = resolveVisionModel(env);
  return sendChannelMessage(
    env, identity, chatId,
    "IMAGE\n\n" +
    (visionModel
      ? `Send a photo (optionally with your question as the caption) and I will analyze it with ${visionModel}.\n\nLimits: ${Math.round(IMAGE_LIMITS.MAX_BYTES / 1024 / 1024)} MB; JPEG/PNG/WebP/GIF. Image content is treated as untrusted data.`
      : "Not configured: no vision-capable model is set, and I never send images to text-only models.\n\nTo enable: set the GROQ_VISION_MODEL variable to a vision model available on your free Groq account (verify availability and free-tier terms first).")
  );
}

/** /graph <name> — knowledge-graph search. */
export async function handleGraphCommand(env, chatId, arg, identity) {
  const query = arg.trim();
  if (!query) {
    const stats = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM knowledge_entities WHERE platform = ? AND platform_user_id = ?) AS entities,
         (SELECT COUNT(*) FROM knowledge_relationships WHERE platform = ? AND platform_user_id = ?) AS relationships`
    ).bind(identity.platform, identity.platformUserId, identity.platform, identity.platformUserId)
      .first().catch(() => ({ entities: 0, relationships: 0 }));

    return sendChannelMessage(
      env, identity, chatId,
      `KNOWLEDGE GRAPH\n\n${stats.entities || 0} entities, ${stats.relationships || 0} relationships.\n\n` +
      "Entities are extracted from your knowledge base, research reports and uploaded files — every entry records its source.\n\nSearch: /graph <name>"
    );
  }

  const { results } = await searchKnowledgeGraph(env, identity, query);
  if (!results.length) {
    return sendChannelMessage(env, identity, chatId, `KNOWLEDGE GRAPH\n\nNothing matches "${query.slice(0, 60)}".\n\nEntities grow as you save knowledge (/kb), run research and upload files.`);
  }

  return sendChannelMessage(
    env, identity, chatId,
    `KNOWLEDGE GRAPH — "${query.slice(0, 60)}"\n\n` +
    results.map(entity =>
      `${entity.name} (${entity.kind})\n   source: ${entity.source}` +
      (entity.related.length ? `\n   related:\n   ${entity.related.join("\n   ")}` : "")
    ).join("\n\n")
  );
}

export async function handleAgentsCommand(env, chatId, identity) {
  return sendChannelMessage(
    env, identity, chatId,
    `AI AGENTS (${AGENTS.length})\n\n` +
    AGENTS.map(agent =>
      `${agent.name} — ${agent.role}\n   tools: ${agent.tools.join(", ")} · model budget: ${agent.modelBudgetPerRequest}/request`
    ).join("\n\n") +
    "\n\nAgents never call each other and cannot grant themselves permissions; the orchestrator (intent detection) delegates each request to exactly one agent.\n\nCreate an automation: /automate <description>"
  );
}

export async function handleSkillsCommand(env, chatId, arg, identity) {
  const [sub, ...rest] = arg.trim().split(/\s+/);
  const skillName = rest[0] || "";

  if (sub === "on" || sub === "off") {
    if (!skillName) {
      return sendChannelMessage(env, identity, chatId, `SKILLS\n\nUsage: /skills ${sub} <name>`);
    }
    const result = await setSkillEnabled(env, skillName, sub === "on");
    return sendChannelMessage(
      env, identity, chatId,
      result.ok ? `Skill "${skillName}" is now ${sub === "on" ? "enabled" : "disabled"}.` : result.error
    );
  }

  if (sub === "create") {
    const result = await createPlanFromSkill(env, identity, String(chatId), skillName);
    return sendChannelMessage(env, identity, chatId, result.ok ? result.message : result.error);
  }

  const skills = await listSkills(env);
  return sendChannelMessage(
    env, identity, chatId,
    `SKILLS (${skills.length} built-in)\n\n` +
    skills.map(skill =>
      `${skill.enabled ? "●" : "○"} ${skill.name} (v${skill.version}, ${skill.risk_level} risk) — ${skill.description}` +
      (skill.requiredIntegrations.length ? `\n   requires: ${skill.requiredIntegrations.join(", ")}` : "")
    ).join("\n\n") +
    "\n\nEnable/disable: /skills on|off <name>\nTurn a skill into an automation: /skills create <name> (always awaiting your approval)"
  );
}

/** /reminders — tasks with due dates (real data only). */
export async function handleRemindersCommand(env, chatId, identity) {
  const tasks = (await env.DB.prepare(
    `SELECT title, due_at, status FROM tasks
     WHERE platform = ? AND platform_user_id = ? AND status = 'open' AND due_at IS NOT NULL
     ORDER BY due_at ASC LIMIT 10`
  ).bind(identity.platform, identity.platformUserId).all()).results || [];

  if (!tasks.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "REMINDERS\n\nNo open tasks with due dates.\n\nCreate: /task add <title>\nSet a due date: /task due <id> <date>\nOr say: remind me tomorrow at 9 to review the report"
    );
  }

  const now = Date.now();
  return sendChannelMessage(
    env, identity, chatId,
    `REMINDERS (${tasks.length} open with dates)\n\n` +
    tasks.map(task => {
      const overdue = Date.parse(task.due_at) < now ? "OVERDUE " : "";
      return `${overdue}${task.title} — due ${String(task.due_at).replace("T", " ").slice(0, 16)} UTC`;
    }).join("\n")
  );
}

/** /ai_status — gateway state incl. free-only policy + circuits. */
export async function handleAiStatusCommand(env, chatId, identity) {
  const [providers, config] = await Promise.all([
    listProviders(env),
    getRoutingConfig(env)
  ]);

  return sendChannelMessage(
    env, identity, chatId,
    "AI STATUS\n\n" +
    `Free-only mode: ${isFreeOnlyStrict(env) ? "STRICT (paid providers excluded)" : "off (FREE_ONLY_STRICT=false)"}\n` +
    `Rotation: ${config.autoRotationEnabled ? "on" : "off"} (${config.strategy})\n\n` +
    "Providers:\n" +
    providers.map(provider =>
      `${provider.display_name}: free-tier=${provider.free_tier || "unknown"}, circuit=${provider.circuit_state || "n/a"}` +
      (provider.circuit_state === "open" ? ` (re-probes after 60s)` : "")
    ).join("\n") +
    `\n\nLegacy Groq secret: ${env.GROQ_API_KEY ? "active fallback" : "not configured"}\n` +
    `Vision model: ${resolveVisionModel(env) || "not configured (images refused honestly)"}\n` +
    `Transcription model: ${resolveTranscriptionModel(env)}\n\n` +
    "Details: /ai_health — /ai_route — /ai_keys"
  );
}

/** /ai_failovers — recent failover history. */
export async function handleAiFailoversCommand(env, chatId, identity) {
  const failovers = (await env.DB.prepare(
    `SELECT created_at, from_credential_id, to_credential_id, provider_id, reason
     FROM ai_provider_failovers ORDER BY created_at DESC LIMIT 10`
  ).all()).results || [];

  if (!failovers.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "AI FAILOVERS\n\nNo failovers recorded. When a key or provider fails, the router switches to the next healthy key and records it here."
    );
  }

  return sendChannelMessage(
    env, identity, chatId,
    `AI FAILOVERS (${failovers.length} most recent)\n\n` +
    failovers.map(failover =>
      `${String(failover.created_at).replace("T", " ").slice(0, 16)} UTC — ${failover.provider_id || "?"}: ${failover.reason}` +
      (failover.from_credential_id ? ` (from key ${failover.from_credential_id.slice(-6)})` : "")
    ).join("\n")
  );
}

/**
 * /draft to: <address> subject: <subject> body: <text> — creates a
 * DRAFT in the user's Gmail through their adapter. A draft is never
 * sent; sending is a separate approval-gated automation action
 * (email_send) — this command alone never sends anything.
 */
export async function handleDraftCommand(env, chatId, arg, identity) {
  const text = arg.trim();
  if (!text) {
    return sendChannelMessage(
      env, identity, chatId,
      "DRAFT\n\nUsage: /draft to: <address> subject: <subject> body: <message>\n\nA DRAFT is created in your Gmail — nothing is sent. Sending email is a separate, approval-gated automation action (email_send)."
    );
  }

  const to = text.match(/to:\s*([^\n]+?)(?:\s+subject:|\s+body:|$)/i)?.[1]?.trim();
  const subject = text.match(/subject:\s*([^\n]+?)(?:\s+body:|$)/i)?.[1]?.trim();
  const body = text.match(/body:\s*([\s\S]+)$/i)?.[1]?.trim();
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
    return sendChannelMessage(env, identity, chatId,
      "DRAFT\n\nMissing or invalid recipient. Start with: /draft to: name@example.com subject: ... body: ...");
  }

  // v8: a connected Google account creates the draft natively.
  const nativeAccount = await resolveGoogleAccount(env, identity, "auth/gmail.compose").catch(() => null);
  if (nativeAccount && !nativeAccount.missingScope) {
    try {
      const result = await GOOGLE_TOOL_DEFS.gmail_create_draft.runNative(env, nativeAccount, {
        to, subject: subject || "(no subject)", body: body || "(empty body)"
      });
      await recordSystemEvent(env, "info", "email.draftCreated",
        "Gmail draft created via native OAuth (not sent)", { to });
      return sendChannelMessage(
        env, identity, chatId,
        `DRAFT CREATED (NOT SENT)\n\nTo: ${to}\nSubject: ${subject || "(no subject)"}\n\nReview and send it yourself from Gmail, or create an approved email_send automation. Draft id: ${String(result.draftId || "n/a").slice(0, 40)}`
      );
    } catch (error) {
      logError("email.draftNative", error);
      return sendChannelMessage(env, identity, chatId,
        `DRAFT\n\nThe Gmail request failed: ${String(error.message || error).slice(0, 140)}`);
    }
  }

  const missing = adapterFunctionsConfigured(env, ["gmailCreateDraft"]);
  if (!isAdapterEnabled(env) || missing.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "DRAFT\n\nNot configured. Connect a Google account (dashboard → OAuth Connections) or implement the adapter op gmailCreateDraft (INTEGRATIONS.md)."
    );
  }

  try {
    const result = await callDriveAdapter(env, "gmailCreateDraft", {
      to, subject: subject || "(no subject)", body: body || "(empty body)"
    });
    await recordSystemEvent(env, "info", "email.draftCreated",
      "Gmail draft created (not sent)", { to });
    return sendChannelMessage(
      env, identity, chatId,
      `DRAFT CREATED (NOT SENT)\n\nTo: ${to}\nSubject: ${subject || "(no subject)"}\n\nReview and send it yourself from Gmail, or create an approved email_send automation. Draft id: ${String(result.draftId || "n/a").slice(0, 40)}`
    );
  } catch (error) {
    logError("email.draft", error);
    return sendChannelMessage(env, identity, chatId,
      `DRAFT\n\nThe adapter request failed: ${String(error.message || error).slice(0, 140)}`);
  }
}

// ---------------------------------------------------------------------
// Telegram command registration (§24): the bot's command menu is kept
// in sync from the scheduler — idempotent, at most once a day.
// ---------------------------------------------------------------------

export const BOT_COMMANDS = [
  ["start", "Introduction and quick start"],
  ["help", "Everything the assistant can do"],
  ["status", "System and automation statistics"],
  ["menu", "Interactive command menu"],
  ["ai", "AI provider and routing status"],
  ["ai_status", "Free-only gateway and circuits"],
  ["models", "Available AI models"],
  ["usage", "Token and quota usage"],
  ["research", "Research a topic with citations"],
  ["search", "Web search (SearXNG or Tavily)"],
  ["extract", "Read a web page"],
  ["screenshot", "Capture a page (needs renderer)"],
  ["browser", "Run page steps on the renderer (goto/type/submit/extract)"],
  ["context", "Current chat window state"],
  ["monitor", "Watch a page for changes"],
  ["monitors", "List page monitors"],
  ["events", "Event-triggered automations"],
  ["tasks", "Manage tasks"],
  ["goals", "Manage goals"],
  ["memory", "Manage long-term memory"],
  ["kb", "Knowledge base"],
  ["files", "List processed files"],
  ["automations", "List automation plans"],
  ["voice", "Voice reply settings"],
  ["calendar", "Today's calendar (adapter)"],
  ["email", "Search your Gmail (adapter)"],
  ["tools", "Registered automation tools"],
  ["weather", "Current weather (free, no key)"],
  ["integrations", "Connected integrations"],
  ["history", "Recent conversation history"],
  ["backup", "Create a data backup (operators)"],
  ["rotate_keys", "Re-encrypt API keys after key rotation (operators)"],
  ["health", "System health summary"],
  ["emergency_stop", "Pause all AI and automations (operators)"],
  ["resume_all", "Resume after emergency stop (operators)"]
];

export async function ensureBotCommands(env) {
  try {
    const lastRun = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'bot_commands_registered_at'"
    ).first();
    const registeredAt = Date.parse(lastRun?.value || "");
    const versionSignature = `${BOT_COMMANDS.length}:${BOT_COMMANDS[0][0]}`;
    const signatureRow = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'bot_commands_signature'"
    ).first();

    if (Number.isFinite(registeredAt) &&
        Date.now() - registeredAt < 20 * 86400000 &&
        signatureRow?.value === versionSignature) {
      return; // registered recently with the same list
    }

    const result = await telegramApi(env, "setMyCommands", {
      commands: BOT_COMMANDS.map(([command, description]) => ({ command, description }))
    });
    if (result?.ok) {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES ('bot_commands_registered_at', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).bind(nowIso(), nowIso()),
        env.DB.prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES ('bot_commands_signature', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).bind(versionSignature, nowIso())
      ]);
    }
  } catch (error) {
    logError("telegram.registerCommands", error);
  }
}

// =====================================================================
// V8 — COMMANDS, DASHBOARD DATA, AGENT ACTIVITY
// =====================================================================

export async function handleWeatherCommand(env, chatId, arg, identity) {
  const location = arg.trim() || await (async () => {
    // Fall back to the remembered location, if the user stored one.
    const row = await env.DB.prepare(
      `SELECT memory_value FROM user_memory
       WHERE platform = ? AND platform_user_id = ? AND memory_key = 'location' AND active = 1
       ORDER BY updated_at DESC LIMIT 1`
    ).bind(identity.platform, identity.platformUserId).first().catch(() => null);
    return row ? String(row.memory_value).trim().slice(0, 80) : "";
  })();

  if (!location) {
    return sendChannelMessage(env, identity, chatId,
      "WEATHER\n\nUsage: /weather <place>\n\nOr store your location once: /remember location: Mumbai\n\n(Open-Meteo — genuinely free, no API key.)");
  }

  let weather;
  try {
    weather = await fetchWeather(env, location);
  } catch (error) {
    logError("weather.command", error);
    return sendChannelMessage(env, identity, chatId,
      `WEATHER\n\nThe weather lookup failed: ${String(error.message || error).slice(0, 120)}`);
  }
  if (!weather.ok) {
    return sendChannelMessage(env, identity, chatId, `WEATHER\n\n${weather.error}`);
  }
  return sendChannelMessage(env, identity, chatId,
    `WEATHER — ${weather.place}\n\n${formatWeather(weather)}\n\n(Source: Open-Meteo, free, no key. Automations can use the weather_forecast tool.)`);
}

export async function handleIntegrationsCommand(env, chatId, identity) {
  const accounts = await listGoogleAccounts(env, identity);
  const integrations = await listIntegrations(env, identity);

  const googlePart = !env.GOOGLE_OAUTH_CLIENT_ID
    ? "Google OAuth: not configured (GOOGLE_OAUTH_CLIENT_ID missing — see INTEGRATIONS.md for the one-time setup)"
    : accounts.length
      ? "Google (native OAuth):\n" + accounts.map(account =>
          `${account.status === "connected" ? "●" : "○"} ${account.email}${account.is_primary ? " (primary)" : ""} — ${account.status}`
        ).join("\n")
      : "Google (native OAuth): configured, no account connected yet (dashboard → OAuth Connections)";

  const integrationPart = integrations.length
    ? "Connected integrations:\n" + integrations.map(integration =>
        `${integration.status === "connected" ? "●" : "○"} ${integration.kindLabel}: ${integration.name}` +
        (integration.last_health_ok === 0 ? " — health check FAILED" : "")
      ).join("\n")
    : "Integrations: none connected (dashboard → Integrations: GitHub, Notion, Todoist, Slack, Discord, webhooks)";

  return sendChannelMessage(env, identity, chatId,
    `INTEGRATIONS\n\n${googlePart}\n\n${integrationPart}\n\nAlways available: /weather (Open-Meteo, keyless) and the Apps Script adapter path.\nNothing is ever shown as connected before it really is.`);
}

export async function handleHistoryCommand(env, chatId, identity) {
  const history = (await env.DB.prepare(
    `SELECT role, content, created_at FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ?
     ORDER BY created_at DESC LIMIT 10`
  ).bind(identity.platform, identity.platformUserId).all()).results || [];

  const total = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM conversation_messages WHERE platform = ? AND platform_user_id = ?"
  ).bind(identity.platform, identity.platformUserId).first();

  if (!history.length) {
    return sendChannelMessage(env, identity, chatId,
      "HISTORY\n\nNo conversation history yet — messages you send are stored (with memory consent) so context carries over. /memory shows what I remember.");
  }

  return sendChannelMessage(env, identity, chatId,
    `HISTORY (last ${history.length} of ${total.c} messages)\n\n` +
    history.reverse().map(entry =>
      `${String(entry.created_at).replace("T", " ").slice(5, 16)} ${entry.role === "user" ? "You" : "Hub"}: ${String(entry.content).slice(0, 120)}`
    ).join("\n"));
}

/** Dashboard data: Agent Activity (suggestions, model usage). */
export async function buildAgentActivity(env, identity) {
  const [suggestions, purposes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, kind, reason, status, created_at FROM agent_suggestions
       WHERE platform = ? AND platform_user_id = ?
       ORDER BY created_at DESC LIMIT 20`
    ).bind(identity.platform, identity.platformUserId).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT purpose, COUNT(*) AS calls, SUM(total_tokens) AS tokens
       FROM ai_usage_events
       GROUP BY purpose ORDER BY calls DESC LIMIT 12`
    ).all().catch(() => ({ results: [] }))
  ]);
  return {
    suggestions: suggestions.results || [],
    modelUsage: purposes.results || []
  };
}

// ---------------------------------------------------------------------
// V8 — /run: manual plan execution from Telegram
// ---------------------------------------------------------------------

export async function findOwnedPlanByRef(env, identity, ref) {
  const clean = String(ref || "").trim();
  if (!clean) return null;
  return (await env.DB.prepare(
    `SELECT * FROM automation_plans
     WHERE platform = ? AND platform_user_id = ?
       AND (id = ? OR id LIKE ? OR LOWER(title) LIKE ?)
     ORDER BY created_at DESC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId,
    clean, `pln-%${clean}`, `%${clean.toLowerCase()}%`).first()) || null;
}

export async function handleRunCommand(env, chatId, arg, identity) {
  const ref = arg.trim();
  if (!ref) {
    return sendChannelMessage(env, identity, chatId,
      "RUN NOW\n\nUsage: /run <plan id or title>\n\nRuns an approved automation immediately (the schedule stays untouched). /automations lists your plans.");
  }
  const plan = await findOwnedPlanByRef(env, identity, ref);
  if (!plan) {
    return sendChannelMessage(env, identity, chatId, "RUN NOW\n\nNo plan matches that id or title. /automations");
  }
  if (plan.status !== "approved" && plan.status !== "paused") {
    return sendChannelMessage(env, identity, chatId,
      `RUN NOW\n\n"${plan.title}" is ${plan.status.replace("_", " ")} — only approved (or paused) plans can run manually.`);
  }

  const emergency = await getEmergencyStop(env);
  if (emergency.active) {
    return sendChannelMessage(env, identity, chatId, emergencyStopMessage(emergency));
  }

  const executionId = generateId("run");
  const now = nowIso();
  try {
    await env.DB.prepare(
      `INSERT INTO automation_execution_runs
         (id, plan_id, schedule_id, platform, platform_user_id, chat_id,
          idempotency_key, action_type, action_payload_json, status,
          attempt_count, max_attempts, available_at, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, 'chain', ?, 'queued', 0, ?, ?, ?, ?)`
    ).bind(executionId, plan.id, plan.platform, plan.platform_user_id, plan.chat_id,
      `manual-${plan.id}-${Date.now()}`, plan.actions_json,
      LIMITS.EXECUTION_MAX_ATTEMPTS, now, now, now).run();
  } catch (error) {
    logError("runNow.insert", error);
    return sendChannelMessage(env, identity, chatId, "RUN NOW\n\nCreating the run failed — please try again.");
  }

  const enqueued = await enqueueExecution(env, executionId);
  await planEventStatementSafe(env, plan.id, "manual_run_started", { executionId, by: "telegram" });
  return sendChannelMessage(env, identity, chatId,
    `RUN STARTED\n\n"${plan.title}" is executing now${enqueued ? "" : " (queue unavailable — the scheduler picks it up on the next tick)"}. /runs shows the progress.`);
}


