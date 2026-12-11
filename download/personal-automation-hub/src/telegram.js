// =====================================================================
// TELEGRAM (module)
// =====================================================================
// Telegram webhook parsing and delivery, WhatsApp channel,
// message chunking and webhook idempotency leases.

import { getChatWindowState } from "./context-window.js";
import { detectIntent, handleAiMessage, handleAttachmentMessage, handleGoalCommand, handleGoalsNl, handleTaskCommand } from "./agent.js";
import { PLAN_CALLBACK_PATTERN, approvePlanByOwner, getToolCatalog, handleAutomationRequest, handleCancelCommand, handleEventsListCommand, handleManagementNl, handlePauseCommand, handlePlansCommand, handleResumeCommand, handleRetryCommand, handleRunsCommand, handleSchedulesCommand, handleStatusCommand, rejectPlanByOwner } from "./automation.js";
import { MENU_CALLBACK_PATTERN, MENU_CALLBACK_PREFIX, answerCallbackQuerySafe, handleAgentsCommand, handleAiCommand, handleAiFailoversCommand, handleAiHealthCommand, handleAiKeysCommand, handleAiModelsCommand, handleAiRouteCommand, handleAiStatusCommand, handleAiTestCommand, handleAlertsCommand, handleBackupCommand, handleBackupStatusCommand, handleClearMemory, handleDraftCommand, handleFileCommand, handleFilesCommand, handleForget, handleGraphCommand, handleHistory, handleHistoryCommand, handleImageCommand, handleIntegrationsCommand, handleLogsCommand, handleMemoryList, handleRemember, handleRemindersCommand, handleRotateKeysCommand, handleRunCommand, handleSettingsCommand, handleSkillsCommand, handleSystemCommand, handleVoiceCommand, handleVoiceSettingsCommand, handleWeatherCommand, menuButton, presentMenu, renderMenuPage, sendMenuCommand, sendTelegramWithKeyboard } from "./commands.js";
import { AI_UNAVAILABLE_MESSAGE, HELP_MESSAGE, LIMITS, MEMORY_DB_ERROR_MESSAGE, RATE_LIMIT_MESSAGE, START_MESSAGE, checkRateLimit, checkUserAndGlobalRateLimit, cleanTelegramText, fetchWithTimeout, isRetriableStatus, logError, logInfo, nowIso, retryDelayMs, sleep, splitMessage } from "./core.js";
import { handleDashboardCommand, handleUsageCommand } from "./dashboard.js";
import { handleEmergencyStopCommand, handleExtractCommand, handleMonitorCommand, handleMonitorsListCommand, handleResumeAllCommand, handleScreenshotCommand, handleSearchCommand, handleStopMonitorCommand } from "./hardening.js";
import { handleBrowserCommand } from "./hardening.js";
import { handleCalendarCommand, handleEmailCommand, handleKbCommand, handleKnowledgeNl, handleMemoryFeedback, handleProfileCommand } from "./memory.js";
import { handleResearchRequest } from "./research.js";

// =====================================================================
// TELEGRAM WEBHOOK
// =====================================================================

export async function handleTelegram(request, env, ctx) {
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

  // Telegram always sends JSON; anything else is rejected early so a
  // oversized or malformed payload never reaches the parser.
  const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return new Response("Unsupported Media Type", {
      status: 415
    });
  }

  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > LIMITS.MAX_WEBHOOK_BODY_BYTES) {
    return new Response("Payload Too Large", {
      status: 413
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

  if (!update || typeof update !== "object" || Array.isArray(update)) {
    return new Response("Invalid JSON", {
      status: 400
    });
  }

  // Interactive dashboard: inline-keyboard callbacks.
  if (update.callback_query) {
    return handleCallbackQueryUpdate(update, env);
  }

  const message = update.message;
  const chatId = message?.chat?.id;
  const userText = typeof message?.text === "string" ? message.text.trim() : "";

  // v6 attachments: voice/audio messages, documents and photos are
  // processed through their dedicated pipelines (with captions as
  // questions where Telegram provides them).
  const hasAttachment = Boolean(
    message && (message.voice || message.audio || message.document || Array.isArray(message.photo))
  );

  if (!chatId || (!userText && !hasAttachment)) {
    return Response.json({
      ok: true,
      ignored: true
    });
  }

  // Telegram chat and user identifiers must be integers; anything else
  // is a malformed update and is ignored without touching the database.
  if (!Number.isSafeInteger(chatId)) {
    return Response.json({
      ok: true,
      ignored: true
    });
  }

  const fromId = message.from?.id ?? chatId;
  if (!Number.isSafeInteger(fromId)) {
    return Response.json({
      ok: true,
      ignored: true
    });
  }

  // History and memory are isolated per platform, user and chat.
  const identity = {
    platform: "telegram",
    platformUserId: String(fromId)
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
    if (hasAttachment) {
      response = await handleAttachmentMessage(
        env, ctx, chatId, chatKey, message, identity, originFromRequest(request)
      );
    } else {
      response = await processUpdate(
        env, ctx, chatId, chatKey, userText, identity, originFromRequest(request)
      );
    }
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
 * Callback query entry: validates the payload shape, applies the same
 * lease-based idempotency as ordinary messages, always answers the
 * callback (so Telegram's loading indicator never stays active) and
 * renders the requested dashboard page.
 */
export async function handleCallbackQueryUpdate(update, env) {
  const callbackQuery = update.callback_query;

  const callbackId = callbackQuery?.id;
  const fromId = callbackQuery?.from?.id;
  const chat = callbackQuery?.message?.chat;
  const chatId = chat?.id;
  const messageId = callbackQuery?.message?.message_id;
  const data = callbackQuery?.data;

  // Malformed callbacks (missing id or sender) are answered when
  // possible and otherwise ignored — they must never throw.
  if (!Number.isSafeInteger(fromId) || typeof callbackId !== "string" || !callbackId) {
    return Response.json({ ok: true, ignored: true });
  }

  const isPlanCallback = typeof data === "string" && data.length <= 64 &&
    PLAN_CALLBACK_PATTERN.test(data);
  const dataIsValid = typeof data === "string" && data.length <= 64 &&
    MENU_CALLBACK_PATTERN.test(data);

  // Always answer, so the loading indicator on the button is cleared.
  await answerCallbackQuerySafe(
    env,
    callbackId,
    (dataIsValid || isPlanCallback) ? undefined : "Unknown or expired menu action."
  );

  if (!dataIsValid && !isPlanCallback) {
    logInfo("dashboard.unknownCallback", { userId: String(fromId) });
    return Response.json({ ok: true, ignored: true });
  }

  // Callbacks need a usable chat to reply into. A callback without a
  // message (too old, or from an inline mode result) cannot render a
  // menu page.
  if (!Number.isSafeInteger(chatId)) {
    logInfo("dashboard.callbackWithoutMessage", { userId: String(fromId) });
    return Response.json({ ok: true, ignored: true });
  }

  const identity = {
    platform: "telegram",
    platformUserId: String(fromId)
  };
  const chatKey = String(chatId);

  // Same lease-based idempotency as ordinary messages: a retried
  // callback update is absorbed, an in-flight one answers 503, and a
  // crashed one is reclaimed after the lease expires.
  const claim = await claimUpdate(env, update.update_id, chatId);

  if (claim === "duplicate") {
    return Response.json({ ok: true, duplicate: true });
  }

  if (claim === "busy") {
    return Response.json({
      ok: false,
      error: "update is already being processed"
    }, {
      status: 503
    });
  }

  let response;

  try {
    response = isPlanCallback
      ? await processPlanCallback(env, chatId, chatKey, messageId, data, identity)
      : await processCallbackUpdate(env, chatId, chatKey, messageId, data, identity);
  } catch (error) {
    // Internal errors are logged but never exposed to the user.
    logError("dashboard.callback", error, { chatId: chatKey, userId: identity.platformUserId });

    response = Response.json({ ok: true, ignored: true });
  }

  if (response.status >= 200 && response.status < 300) {
    await markUpdateDone(env, update.update_id);
  }

  return response;
}

/**
 * Renders and presents a dashboard page for a validated callback.
 * Menu navigation is read-only, so a repeated tap is harmless.
 */
export async function processCallbackUpdate(env, chatId, chatKey, messageId, data, identity) {
  if (!(await checkRateLimit(env, `${identity.platform}:${identity.platformUserId}`))) {
    return Response.json({ ok: true, rateLimited: true });
  }

  const page = data.slice(MENU_CALLBACK_PREFIX.length);
  const menu = await renderMenuPage(env, identity, chatKey, page);

  return presentMenu(env, chatId, messageId, menu.text, menu.keyboard);
}

/**
 * Handles plan approval / rejection inline buttons. Validates the
 * token, plan ownership and expiry; the status transition itself is
 * idempotent (a second tap finds a non-awaiting status and is told so).
 */
export async function processPlanCallback(env, chatId, chatKey, messageId, data, identity) {
  if (!(await checkRateLimit(env, `${identity.platform}:${identity.platformUserId}`))) {
    return Response.json({ ok: true, rateLimited: true });
  }

  const match = data.match(PLAN_CALLBACK_PATTERN);
  const actionCode = match[1]; // a = approve, r = reject, c = cancel
  const planId = match[2];
  const token = match[3];

  const plan = await env.DB.prepare(
    "SELECT id, platform, platform_user_id, status, approval_token, approval_expires_at FROM automation_plans WHERE id = ?"
  ).bind(planId).first();

  // Ownership and token are both required: knowing the plan id alone
  // must never be enough.
  const owned = plan &&
    plan.platform === identity.platform &&
    plan.platform_user_id === identity.platformUserId;
  const tokenValid = owned && plan.approval_token === token;

  if (!tokenValid) {
    logInfo("plan.callbackDenied", { planId, userId: identity.platformUserId });
    return presentMenu(env, chatId, messageId,
      "This approval button is no longer valid.\n\nType /plans to see the current state of your plans.",
      [[menuButton("Home", "home")]]);
  }

  let result;
  if (actionCode === "a") {
    result = await approvePlanByOwner(env, identity, planId);
  } else if (actionCode === "r") {
    result = await rejectPlanByOwner(env, identity, planId);
  } else {
    result = { ok: false, message: "Unknown plan action." };
  }

  return presentMenu(env, chatId, messageId, result.message, [[menuButton("Home", "home")]]);
}

/**
 * The actual update handling, run only after the update was claimed:
 * rate limiting, length limits, bot commands, then intent-based
 * routing (automation planning, management, research, goals, knowledge)
 * with the ordinary AI pipeline as the default and fallback.
 */
export async function processUpdate(env, ctx, chatId, chatKey, userText, identity, origin) {
  // Abuse protection: D1-backed per-user and global limits (with an
  // in-memory fallback when the database is unavailable).
  if (!(await checkUserAndGlobalRateLimit(env, identity))) {
    return sendChannelMessage(env, identity, chatId, RATE_LIMIT_MESSAGE);
  }

  if (userText.length > LIMITS.MAX_USER_MESSAGE_LENGTH) {
    return sendChannelMessage(
      env, identity, chatId,
      "Your message is too long. Please send a shorter message."
    );
  }

  // Bot commands. Unknown slash commands fall through to the AI
  // (existing behavior).
  if (userText.startsWith("/")) {
    const { command, arg } = parseCommand(userText);
    const handled = await handleCommand(env, chatId, chatKey, command, arg, identity, origin);
    if (handled) return handled;
  }

  // Intent routing. A subsystem failure falls back to the ordinary AI
  // pipeline so the user is never left without an answer.
  const intent = detectIntent(userText);

  try {
    switch (intent.kind) {
      case "automation": {
        const planned = await handleAutomationRequest(env, ctx, chatId, chatKey, userText, identity);
        if (planned) return planned;
        return await handleAiMessage(env, ctx, chatId, chatKey, userText, identity);
      }
      case "management":
        return await handleManagementNl(env, chatId, chatKey, userText, identity);
      case "research":
        return await handleResearchRequest(env, ctx, chatId, chatKey, userText, identity);
      case "goals":
        return await handleGoalsNl(env, chatId, chatKey, userText, identity);
      case "knowledge":
        return await handleKnowledgeNl(env, chatId, userText, identity);
      case "memory_feedback":
        return await handleMemoryFeedback(env, chatId, chatKey, userText, identity);
      default:
        return await handleAiMessage(env, ctx, chatId, chatKey, userText, identity);
    }
  } catch (error) {
    logError("intent." + intent.kind, error, { chatId: chatKey, userId: identity.platformUserId });

    return sendChannelMessage(env, identity, chatId, AI_UNAVAILABLE_MESSAGE);
  }
}

export function parseCommand(text) {
  const trimmed = text.trim();
  const spaceIndex = trimmed.search(/\s/);
  let head = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
  const arg = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex).trim();

  // Strip a possible "@botname" suffix (group chats).
  const atSign = head.indexOf("@");
  if (atSign !== -1) head = head.slice(0, atSign);

  return { command: head.toLowerCase(), arg };
}

export async function handleCommand(env, chatId, chatKey, command, arg, identity, origin) {
  switch (command) {
    case "/start":
      return sendTelegram(env, chatId, START_MESSAGE);
    case "/help":
      return sendTelegram(env, chatId, HELP_MESSAGE);
    case "/menu":
      return sendMenuCommand(env, chatId, identity, chatKey);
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
    // -----------------------------------------------------------------
    // Automation platform commands
    // -----------------------------------------------------------------
    case "/plans":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handlePlansCommand(env, chatId, chatKey, arg, identity)
      );
    case "/approve":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleApproveCommand(env, chatId, arg, identity)
      );
    case "/reject":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleRejectCommand(env, chatId, arg, identity)
      );
    case "/pause":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handlePauseCommand(env, chatId, arg, identity)
      );
    case "/resume":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleResumeCommand(env, chatId, arg, identity)
      );
    case "/cancel":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleCancelCommand(env, chatId, arg, identity)
      );
    case "/runs":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleRunsCommand(env, chatId, arg, identity)
      );
    case "/schedules":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleSchedulesCommand(env, chatId, chatKey, identity)
      );
    case "/retry":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleRetryCommand(env, chatId, arg, identity)
      );
    case "/status":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleStatusCommand(env, chatId, chatKey, identity)
      );
    case "/profile":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleProfileCommand(env, chatId, identity)
      );
    case "/goal":
    case "/goals":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleGoalCommand(env, chatId, arg, identity)
      );
    case "/task":
    case "/tasks":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleTaskCommand(env, chatId, arg, identity)
      );
    case "/kb":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleKbCommand(env, chatId, arg, identity)
      );
    case "/research":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleResearchRequest(env, null, chatId, chatKey, `research ${arg}`.trim(), identity)
      );
    case "/usage":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleUsageCommand(env, chatId, identity)
      );
    case "/dashboard":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleDashboardCommand(env, chatId, identity, origin)
      );
    // -----------------------------------------------------------------
    // V6: voice, files, images, graph, agents, skills, integrations
    // -----------------------------------------------------------------
    case "/voice":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleVoiceCommand(env, chatId, arg, identity)
      );
    case "/voice_settings":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleVoiceSettingsCommand(env, chatId, arg, identity)
      );
    case "/files":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleFilesCommand(env, chatId, arg, identity)
      );
    case "/file":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleFileCommand(env, chatId, chatKey, arg, identity)
      );
    case "/image":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleImageCommand(env, chatId, identity)
      );
    case "/graph":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleGraphCommand(env, chatId, arg, identity)
      );
    case "/agents":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAgentsCommand(env, chatId, identity)
      );
    case "/skills":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleSkillsCommand(env, chatId, arg, identity)
      );
    case "/reminders":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleRemindersCommand(env, chatId, identity)
      );
    case "/email":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleEmailCommand(env, chatId, identity, arg)
      );
    case "/calendar":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleCalendarCommand(env, chatId, identity, arg)
      );
    case "/ai_status":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiStatusCommand(env, chatId, identity)
      );
    case "/ai_failovers":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiFailoversCommand(env, chatId, identity)
      );

    // -----------------------------------------------------------------
    // V7: web tools, emergency controls, tool registry, aliases
    // -----------------------------------------------------------------
    case "/search":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleSearchCommand(env, chatId, arg, identity)
      );
    case "/browse":
    case "/extract":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleExtractCommand(env, chatId, arg, identity, arg.startsWith("/") ? "EXTRACT" : "EXTRACT")
      );
    case "/screenshot":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleScreenshotCommand(env, chatId, arg, identity)
      );
    case "/context": {
      return withAutomationDbGuard(env, chatId, identity, async () => {
        const state = await getChatWindowState(env, identity, chatKey);
        const summaryRow = await env.DB.prepare(
          `SELECT summary, updated_at FROM conversation_summaries
           WHERE platform = ? AND platform_user_id = ? AND chat_id = ?`
        ).bind(identity.platform, identity.platformUserId, chatKey).first().catch(() => null);
        const ageMin = state ? Math.round(state.ageMs / 60000) : null;
        return sendChannelMessage(env, identity, chatId,
          "CONTEXT WINDOW\n\n" +
          (state
            ? `Current window: ${state.rawMessageCount} message(s) stored, last activity ${ageMin} min ago.\n` +
              (state.expired
                ? "The window is stale — your next message closes it (2-3 line summary stored, raw messages deleted).\n"
                : `The window closes after 1 hour of silence (now: ${Math.max(0, Math.round((LIMITS.CHAT_WINDOW_MS - state.ageMs) / 60000))} min left).\n`)
            : "Fresh window — nothing stored yet.\n") +
          (summaryRow
            ? `Previous window summary: ${String(summaryRow.summary).slice(0, 300)}`
            : "No previous summary stored."));
      });
    }
    case "/monitor":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleMonitorCommand(env, chatId, arg, identity)
      );
    case "/stop_monitor":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleStopMonitorCommand(env, chatId, arg, identity)
      );
    case "/monitors":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleMonitorsListCommand(env, chatId, identity)
      );
    case "/browser":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleBrowserCommand(env, chatId, arg, identity)
      );
    case "/events":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleEventsListCommand(env, chatId, identity)
      );
    case "/emergency_stop":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleEmergencyStopCommand(env, chatId, arg, identity)
      );

    // -----------------------------------------------------------------
    // V8: weather, integrations, manual plan control, aliases
    // -----------------------------------------------------------------
    case "/weather":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleWeatherCommand(env, chatId, arg, identity)
      );
    case "/integrations":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleIntegrationsCommand(env, chatId, identity)
      );
    case "/history":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleHistoryCommand(env, chatId, identity)
      );
    case "/run":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleRunCommand(env, chatId, arg, identity)
      );
    case "/ask":
      if (!arg.trim()) {
        return sendChannelMessage(env, identity, chatId,
          "ASK\n\nUsage: /ask <question> — or just send the question as a normal message.");
      }
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiMessage(env, null, chatId, chatKey, arg.trim(), identity)
      );
    case "/compare":
    case "/consensus":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleResearchRequest(env, null, chatId, chatKey,
          `research ${arg.trim()} ${command === "/consensus" ? "consensus" : "compare"}`.trim(), identity)
      );
    case "/resume_all":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleResumeAllCommand(env, chatId, arg, identity)
      );
    case "/tools":
      return withAutomationDbGuard(env, chatId, identity, async () => {
        const catalog = await getToolCatalog(env);
        return sendChannelMessage(
          env, identity, chatId,
          `TOOLS (${catalog.length} registered)\n\n` +
          catalog.map(tool =>
            `${tool.enabled ? "●" : "○"} ${tool.name} [${tool.id}] — ${tool.category}, ${tool.risk} risk` +
            (tool.requiresApproval ? ", approval required" : "")
          ).join("\n") +
          "\n\nTools are code-registered and permission-checked — no uploaded code ever runs.\nDisable/enable in the dashboard Tools section."
        );
      });
    case "/inbox":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleEmailCommand(env, chatId, identity, arg)
      );
    case "/draft":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleDraftCommand(env, chatId, arg, identity)
      );
    case "/status":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleSystemCommand(env, chatId, identity)
      );
    case "/models":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiModelsCommand(env, chatId, identity)
      );
    case "/providers":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiStatusCommand(env, chatId, identity)
      );
    case "/provider_test":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiTestCommand(env, chatId, arg, identity)
      );
    case "/usage":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleUsageCommand(env, chatId, identity)
      );
    // -----------------------------------------------------------------
    // V5: AI control center, monitoring, backup, settings
    // -----------------------------------------------------------------
    case "/ai":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiCommand(env, chatId, chatKey, identity)
      );
    case "/ai_keys":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiKeysCommand(env, chatId, identity)
      );
    case "/ai_health":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiHealthCommand(env, chatId, identity)
      );
    case "/ai_models":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiModelsCommand(env, chatId, identity)
      );
    case "/ai_route":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiRouteCommand(env, chatId, identity)
      );
    case "/ai_test":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiTestCommand(env, chatId, arg, identity)
      );
    case "/ai_usage":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleUsageCommand(env, chatId, identity)
      );
    case "/system":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleSystemCommand(env, chatId, identity)
      );
    case "/alerts":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAlertsCommand(env, chatId, identity)
      );
    case "/backup":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleBackupCommand(env, chatId, arg, identity)
      );
    case "/backup_status":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleBackupStatusCommand(env, chatId, identity)
      );
    case "/rotate_keys":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleRotateKeysCommand(env, chatId, arg, identity)
      );
    case "/settings":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleSettingsCommand(env, chatId, chatKey, identity)
      );
    case "/logs":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleLogsCommand(env, chatId, arg, identity)
      );
    default:
      return null;
  }
}

// Same graceful degradation as withMemoryDbGuard, with an
// automation-specific message.
export async function withAutomationDbGuard(env, chatId, identity, operation) {
  try {
    return await operation();
  } catch (error) {
    logError("automation.command", error, { chatId });
    return sendChannelMessage(
      env, identity, chatId,
      "I had trouble accessing the automation database. Please try again in a moment."
    );
  }
}

/** /approve and /reject commands (Telegram and WhatsApp). */
export async function handleApproveCommand(env, chatId, arg, identity) {
  const planId = arg.trim();
  if (!planId) {
    return sendChannelMessage(
      env, identity, chatId,
      "Usage: /approve <plan id>\n\nType /plans to list your plans."
    );
  }
  const result = await approvePlanByOwner(env, identity, planId);
  return sendChannelMessage(env, identity, chatId, result.message);
}

export async function handleRejectCommand(env, chatId, arg, identity) {
  const planId = arg.trim();
  if (!planId) {
    return sendChannelMessage(
      env, identity, chatId,
      "Usage: /reject <plan id>\n\nType /plans to list your plans."
    );
  }
  const result = await rejectPlanByOwner(env, identity, planId);
  return sendChannelMessage(env, identity, chatId, result.message);
}

// A memory-database failure must never break the bot; commands degrade
// gracefully with a clear message instead of a 500 response.
export async function withMemoryDbGuard(env, chatId, operation) {
  try {
    return await operation();
  } catch (error) {
    logError("memory.command", error, { chatId });
    return sendTelegram(env, chatId, MEMORY_DB_ERROR_MESSAGE);
  }
}

// =====================================================================
// TELEGRAM MESSAGE DELIVERY
// =====================================================================

export async function sendTelegram(env, chatId, text) {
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
export async function telegramApi(env, method, payload) {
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
export async function claimUpdate(env, updateId, chatId) {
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
export async function markUpdateDone(env, updateId) {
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

export function maybePruneProcessedUpdates(env) {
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
// MESSAGING CHANNEL ABSTRACTION (Phases 9/10)
// =====================================================================
//
// Telegram remains the primary channel and keeps its exact existing
// delivery behavior. WhatsApp goes through the same application layer
// (commands, memory, planning, execution) with only the transport
// swapped. Identities are never merged: platform + platform_user_id
// stay isolated.

/**
 * Raw transport used by the execution engine. Returns { ok, status }
 * instead of a Response object.
 */
export async function sendChannelRaw(env, identity, chatId, text) {
  if (identity.platform === "whatsapp") {
    return sendWhatsAppRaw(env, chatId, text);
  }
  return sendTelegramRaw(env, chatId, text);
}

export async function sendTelegramRaw(env, chatId, text) {
  const chunks = splitMessage(cleanTelegramText(text), 4000);
  try {
    for (const chunk of chunks) {
      const result = await telegramApi(env, "sendMessage", {
        chat_id: chatId,
        text: chunk,
        disable_web_page_preview: true
      });
      if (!result.ok) {
        return { ok: false, status: result.status };
      }
    }
    return { ok: true, status: 200 };
  } catch (error) {
    logError("telegram.network", error);
    return { ok: false, status: 502 };
  }
}

/** Command-handler transport; mirrors sendTelegram's Response semantics. */
export async function sendChannelMessage(env, identity, chatId, text) {
  if (identity.platform === "whatsapp") {
    const result = await sendWhatsAppRaw(env, chatId, text);
    return Response.json(
      result.ok ? { ok: true } : { ok: false, error: "WhatsApp delivery failed" },
      { status: result.ok ? 200 : 502 }
    );
  }
  return sendTelegram(env, chatId, text);
}

export async function sendChannelMessageWithKeyboard(env, identity, chatId, text, keyboard) {
  if (identity.platform === "whatsapp") {
    // WhatsApp text messages have no inline keyboards; the approval
    // commands are offered instead.
    return sendChannelMessage(
      env, identity, chatId,
      text + "\n\nTo approve, send: /approve <plan id>\nTo reject, send: /reject <plan id>"
    );
  }
  return sendTelegramWithKeyboard(env, chatId, text, keyboard);
}

// =====================================================================
// WHATSAPP CHANNEL (Phase 9) — official WhatsApp Business Cloud API
// =====================================================================
//
// The channel is entirely config-gated: without WHATSAPP_TOKEN,
// WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_VERIFY_TOKEN the webhook
// answers 404 and nothing else changes.

export function isWhatsAppEnabled(env) {
  return Boolean(
    env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_VERIFY_TOKEN
  );
}

export async function handleWhatsAppWebhook(request, env, ctx) {
  if (!isWhatsAppEnabled(env)) {
    return new Response("Not Found", { status: 404 });
  }

  const url = new URL(request.url);

  // Webhook verification handshake (Meta's subscription flow).
  if (request.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    if (mode === "subscribe" && token === env.WHATSAPP_VERIFY_TOKEN &&
        challenge && challenge.length <= 200) {
      return new Response(challenge, {
        status: 200,
        headers: { "Content-Type": "text/plain" }
      });
    }
    return new Response("Forbidden", { status: 403 });
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }

  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > LIMITS.MAX_WEBHOOK_BODY_BYTES) {
    return new Response("Payload Too Large", { status: 413 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  // Delivery receipts and status updates are acknowledged only.
  const messages = [];
  try {
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        for (const message of change.value?.messages || []) {
          messages.push(message);
        }
      }
    }
  } catch {
    // Malformed structures are acknowledged, never processed.
  }

  if (!messages.length) {
    return Response.json({ ok: true, ignored: true });
  }

  for (const message of messages) {
    // Only text messages are supported; other types fail gracefully.
    if (message?.type !== "text" || typeof message?.text?.body !== "string" ||
        typeof message.from !== "string") {
      continue;
    }

    // Idempotency: WhatsApp redelivers webhooks; the same message id is
    // processed exactly once (queue_dedupe is a text-keyed table).
    try {
      const claim = await env.DB.prepare(
        "INSERT OR IGNORE INTO queue_dedupe (message_id, processed_at) VALUES (?, ?)"
      ).bind(`wa:${message.id}`, nowIso()).run();

      if (claim?.meta?.changes === 0) continue;
    } catch (error) {
      logError("whatsapp.dedupe", error, { messageId: message.id });
      // Without dedupe protection, at-least-once is still safe: message
      // processing is idempotent at this level (commands), so continue.
    }

    const identity = { platform: "whatsapp", platformUserId: String(message.from) };
    const text = message.text.body.trim().slice(0, LIMITS.MAX_USER_MESSAGE_LENGTH);
    if (!text) continue;

    try {
      await processUpdate(env, ctx, Number(message.from), String(message.from), text, identity, originFromRequest(request));
    } catch (error) {
      logError("whatsapp.update", error, { userId: identity.platformUserId });
    }
  }

  return Response.json({ ok: true });
}

export async function sendWhatsAppRaw(env, to, text) {
  try {
    const response = await fetchWithTimeout(
      `https://graph.facebook.com/v21.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.WHATSAPP_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: String(to),
          type: "text",
          text: { body: cleanTelegramText(text).slice(0, 4000) }
        })
      },
      LIMITS.WHATSAPP_TIMEOUT_MS
    );

    if (!response.ok) {
      logError("whatsapp.delivery", new Error("WhatsApp delivery failed"), {
        status: response.status
      });
      return { ok: false, status: response.status };
    }
    return { ok: true, status: 200 };
  } catch (error) {
    logError("whatsapp.network", error);
    return { ok: false, status: 502 };
  }
}

export function originFromRequest(request) {
  try {
    const url = new URL(request.url);
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/** Sends a photo through the Bot API (used by /screenshot). */
export async function telegramSendPhoto(env, chatId, imageBytes, caption) {
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("photo", new Blob([imageBytes], { type: "image/png" }), "screenshot.png");
  if (caption) form.append("caption", cleanTelegramText(caption).slice(0, 900));

  const response = await fetchWithTimeout(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`,
    { method: "POST", body: form },
    LIMITS.TELEGRAM_TIMEOUT_MS
  );
  return response.ok;
}
