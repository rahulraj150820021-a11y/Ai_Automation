// =====================================================================
// AUTOMATION (module)
// =====================================================================
// Automation engine: schedules, planning, approval flow, the
// action registry (tool execution), queues and the builder.

import { sweepStaleChatWindows } from "./context-window.js";
import { MANAGEMENT_SHOW_PATTERN, generateDataReport, handleAiMessage, runProactiveScan } from "./agent.js";
import { ensureBotCommands } from "./commands.js";
import { LIMITS, cleanTelegramText, fetchWithTimeout, generateId, logError, logInfo, nowIso, randomHex, sleep, recordActionLog, pruneActionLog
} from "./core.js";
import { createBackup, getNotificationPref, groqChat, raiseAlert, recordSecurityEvent, recordSystemEvent } from "./gateway.js";
import { googleNativeFirst } from "./google.js";
import { APPS_SCRIPT_TIMEOUT_MS, executeAppsScriptFunction, validateAppsScriptCallInput } from "./appsscript.js";
import { checkWebsiteMonitors, fetchBrowserActionFromService, getEmergencyStop, refreshProviderQuotas, validateBrowserSteps } from "./hardening.js";
import { adapterFunctionsConfigured, escapeLikePattern, getUserTimezone, saveKnowledgeDocument } from "./memory.js";
import { processResearchMessage, runResearchPipeline } from "./research.js";
import { sendChannelMessage, sendChannelMessageWithKeyboard, sendChannelRaw, telegramApi } from "./telegram.js";

// =====================================================================
// QUEUE CONSUMER (JOB_QUEUE)
// =====================================================================

/**
 * Consumer for the JOB_QUEUE binding. It only runs once a consumer is
 * configured for the queue in wrangler (see DEPLOYMENT.md); without
 * that configuration Cloudflare never delivers messages here.
 *
 * Documented message schema (JSON objects):
 *   { "type": "notify", "chatId": <number>, "text": "<plain text>" }
 *     Sends a Telegram notification to chatId. Idempotent per queue
 *     message id via queue_dedupe.
 *   { "type": "execute", "executionId": "<run id>" }
 *     Executes an automation run. The run is claimed atomically in
 *     D1, so duplicate deliveries lose the claim race harmlessly;
 *     completed steps are never repeated on retry.
 *
 * Any other type or a non-object body is acknowledged and logged — it
 * never crashes the consumer and never causes a retry loop.
 *
 * Failure semantics: when processing throws, the message is retried
 * with a bounded delay (message.retry). After the queue's configured
 * max_retries, Cloudflare drops the message or routes it to a
 * dead-letter queue when one is configured. Retrying is safe because
 * the dedupe marker is only kept after successful processing.
 */
export async function handleQueueBatch(batch, env, ctx) {
  for (const message of batch.messages) {
    try {
      await processQueueMessage(env, message);
      if (typeof message.ack === "function") message.ack();
    } catch (error) {
      logError("queue.message", error, { messageId: message.id });
      if (typeof message.retry === "function") {
        message.retry({ delaySeconds: LIMITS.QUEUE_RETRY_DELAY_SECONDS });
      } else {
        throw error;
      }
    }
  }
}

/**
 * Processes one queue message. Invalid bodies and unknown types are
 * permanent no-ops (acknowledged, never retried). A "notify" message
 * sends a Telegram message, deduplicated by queue message id. Throws on
 * transient failures so handleQueueBatch retries the message.
 */
export async function processQueueMessage(env, message) {
  const body = message.body;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    logInfo("queue.ignored", { messageId: message.id, reason: "invalid body" });
    return true;
  }

  if (body.type === "execute") {
    // Execution runs are claimed atomically in the database, so the
    // queue_dedupe marker is not needed for them — duplicate
    // deliveries simply lose the claim race.
    await processExecuteMessage(env, message);
    return true;
  }

  if (body.type === "research") {
    // Async research requested from the dashboard or chat: runs in the
    // background so the webhook response is never blocked by it.
    await processResearchMessage(env, message);
    return true;
  }

  if (body.type !== "notify") {
    logInfo("queue.ignored", { messageId: message.id, reason: `unknown type ${String(body.type).slice(0, 40)}` });
    return true;
  }

  const chatId = Number(body.chatId);
  const text = typeof body.text === "string" ? body.text.trim() : "";

  if (!Number.isSafeInteger(chatId) || !text) {
    logInfo("queue.ignored", { messageId: message.id, reason: "invalid notify payload" });
    return true;
  }

  // Idempotency: claim the message id first; a redelivery of an already
  // processed message is skipped. If the dedupe table is unavailable,
  // the notification is still sent (at-least-once) instead of looping.
  let claimSucceeded = true;
  try {
    const claim = await env.DB.prepare(
      "INSERT OR IGNORE INTO queue_dedupe (message_id, processed_at) VALUES (?, ?)"
    ).bind(String(message.id), nowIso()).run();

    if (claim?.meta?.changes === 0) {
      logInfo("queue.duplicate", { messageId: message.id });
      return;
    }
  } catch (error) {
    logError("queue.dedupe", error, { messageId: message.id });
    claimSucceeded = false;
  }

  try {
    const result = await telegramApi(env, "sendMessage", {
      chat_id: chatId,
      text: cleanTelegramText(text).slice(0, 4000),
      disable_web_page_preview: true
    });

    if (!result.ok) {
      throw new Error(`Telegram notification failed with status ${result.status}`);
    }

    if (claimSucceeded) maybePruneQueueDedupe(env);
    logInfo("queue.notified", { messageId: message.id, chatId: String(chatId) });
  } catch (error) {
    // Release the dedupe marker so the retry can process the message.
    if (claimSucceeded) {
      await env.DB.prepare("DELETE FROM queue_dedupe WHERE message_id = ?")
        .bind(String(message.id))
        .run()
        .catch(() => {});
    }
    throw error;
  }
}

export function maybePruneQueueDedupe(env) {
  if (Math.random() > LIMITS.DEDUPE_PRUNE_PROBABILITY) return;

  const cutoff = new Date(
    Date.now() - LIMITS.QUEUE_DEDUCE_RETENTION_DAYS * 86400000
  ).toISOString();

  env.DB.prepare("DELETE FROM queue_dedupe WHERE processed_at < ?")
    .bind(cutoff)
    .run()
    .catch(error => logError("queue.prune", error));
}

// =====================================================================
// TIMEZONE-AWARE SCHEDULE MATH (IANA timezones, DST-safe)
// =====================================================================

/**
 * Everything below treats instants as epoch ms and wall-clock times as
 * local fields in a named IANA timezone. Conversion between the two uses
 * the two-pass technique on Intl.DateTimeFormat, which is the standard
// way to do timezone arithmetic in a Workers runtime.
 */

export function isValidTimezone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Offset (ms) of the timezone at the given instant. */
export function tzOffsetMs(timeZone, dateMs) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const parts = {};
  for (const part of dtf.formatToParts(new Date(dateMs))) {
    parts[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return asUtc - Math.floor(dateMs / 1000) * 1000;
}

/** Local wall-clock fields of an instant in the timezone. */
export function localFields(timeZone, dateMs) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
  const parts = {};
  for (const part of dtf.formatToParts(new Date(dateMs))) {
    parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute)
  };
}

/**
 * Converts a local wall-clock time in the timezone to a UTC instant.
 * Nonexistent local times (spring-forward gap) resolve to after the
 * transition; ambiguous times (fall-back) resolve deterministically to
 * the first matching instant. Both policies are documented in
 * AUTOMATIONS.md.
 */
export function localToUtcMs(timeZone, year, month, day, hour, minute) {
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = naive - tzOffsetMs(timeZone, naive);
  // One correction pass: DST transitions between the guess and the real
  // instant shift the offset.
  const corrected = naive - tzOffsetMs(timeZone, candidate);
  if (corrected !== candidate) {
    candidate = corrected;
  }
  return candidate;
}

export const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const LOCAL_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

export function parseLocalDateToken(token) {
  const match = typeof token === "string" ? token.match(LOCAL_DATETIME_PATTERN) : null;
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  // Reject impossible calendar dates (e.g. February 31st).
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, hour, minute };
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Computes the next occurrence of a schedule strictly after afterMs.
 * Returns epoch ms, or null when the schedule can never fire again
 * (a one-time schedule already in the past, or a monthly day-of-month
 * that does not exist in the search window).
 *
 * schedule: { kind, config: { time, runAt, days, day }, timezone }
 */
export function nextScheduleOccurrence(schedule, afterMs) {
  const { kind, config, timezone } = schedule;
  if (!isValidTimezone(timezone)) return null;

  if (kind === "once") {
    const local = parseLocalDateToken(config.runAt);
    if (!local) return null;
    const utc = localToUtcMs(
      timezone, local.year, local.month, local.day, local.hour, local.minute
    );
    return utc > afterMs ? utc : null;
  }

  const timeMatch = TIME_PATTERN.test(config.time || "") ? config.time.split(":").map(Number) : null;
  if (!timeMatch) return null;
  const [hour, minute] = timeMatch;

  let allowedDays = null; // null = every day
  if (kind === "weekdays") {
    allowedDays = new Set([1, 2, 3, 4, 5]);
  } else if (kind === "weekly") {
    if (!Array.isArray(config.days) || !config.days.length ||
        !config.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) {
      return null;
    }
    allowedDays = new Set(config.days);
  }

  const monthlyDay = kind === "monthly"
    ? (Number.isInteger(config.day) && config.day >= 1 && config.day <= 31 ? config.day : null)
    : null;
  if (kind === "monthly" && !monthlyDay) return null;

  // Walk local dates forward, bounded, starting at the local "today".
  let { year, month, day } = localFields(timezone, afterMs);

  for (let iteration = 0; iteration < 400; iteration++) {
    const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const dayValid =
      (allowedDays === null || allowedDays.has(dayOfWeek)) &&
      (monthlyDay === null || day === Math.min(monthlyDay, daysInMonth(year, month)));

    if (dayValid) {
      const utc = localToUtcMs(timezone, year, month, day, hour, minute);
      if (utc > afterMs) return utc;
    }

    // Advance one local day.
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }

  return null;
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Human-readable trigger description for messages and plans. */
export function describeSchedule(schedule) {
  const { kind, config, timezone } = schedule;
  const time = config.time || "";
  switch (kind) {
    case "event":
      return `when event "${config.event}" is received` +
        (config.payloadEquals && Object.keys(config.payloadEquals).length
          ? ` with ${Object.keys(config.payloadEquals).join(", ")} matching`
          : "");
    case "once":
      return `once at ${config.runAt} (${timezone})`;
    case "daily":
      return `daily at ${time} (${timezone})`;
    case "weekdays":
      return `weekdays at ${time} (${timezone})`;
    case "weekly": {
      const days = (config.days || [])
        .slice()
        .sort((a, b) => a - b)
        .map(day => WEEKDAY_NAMES[day])
        .join(", ");
      return `weekly on ${days || "?"} at ${time} (${timezone})`;
    }
    case "monthly":
      return `monthly on day ${config.day} at ${time} (${timezone})`;
    default:
      return "invalid schedule";
  }
}

// =====================================================================
// AUTOMATION PLANNING (Phase 2)
// =====================================================================

export const PLAN_CALLBACK_PATTERN = /^plan:([arc]):([a-z0-9_-]+):([0-9a-f]{24})$/;

/**
 * Core approval operations. Both the Telegram inline buttons and the web
 * dashboard call these; they enforce ownership, token validity, expiry
 * and idempotency, and return a user-facing message.
 */
export async function approvePlanByOwner(env, identity, planId) {
  const plan = await loadOwnedPlan(env, identity, planId);
  if (!plan) return { ok: false, message: "Plan not found or not yours." };

  if (plan.status === "approved") {
    return { ok: true, message: "This plan is already approved.", alreadyProcessed: true };
  }
  if (plan.status !== "awaiting_approval") {
    return { ok: false, message: `This plan cannot be approved (status: ${plan.status}).` };
  }
  if (plan.approval_expires_at && Date.parse(plan.approval_expires_at) < Date.now()) {
    await setPlanStatus(env, plan, "expired", "approval_expired");
    return { ok: false, message: "This approval expired. Please create the automation again." };
  }

  const trigger = JSON.parse(plan.trigger_config_json);
  const eventTrigger = normalizeEventTrigger(trigger);

  if (eventTrigger) {
    // v9.2 event-triggered plan: no schedule row — it dispatches when
    // the matching webhook event arrives (POST /events/<token>).
    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE automation_plans
         SET status = 'approved', approval_token = NULL, updated_at = ?
         WHERE id = ? AND status = 'awaiting_approval'`
      ).bind(now, plan.id),
      planEventStatement(env, plan.id, "approved", {}),
      planEventStatement(env, plan.id, "event_trigger_activated", {
        event: eventTrigger.event,
        payloadEquals: eventTrigger.payloadEquals
      })
    ]);
    return {
      ok: true,
      message:
        `PLAN APPROVED\n\n` +
        `"${plan.title}" is active.\n\n` +
        `It runs when the event "${eventTrigger.event}" is received at /events/<token>.`
    };
  }

  const schedule = normalizeScheduleFromTrigger(trigger);

  if (!schedule || !isValidTimezone(schedule.timezone)) {
    await setPlanStatus(env, plan, "rejected", "invalid_trigger_at_approval");
    return { ok: false, message: "The plan's schedule became invalid. Please create it again." };
  }

  const nextAt = nextScheduleOccurrence(schedule, Date.now());
  if (nextAt === null) {
    await setPlanStatus(env, plan, "rejected", "trigger_in_past");
    return {
      ok: false,
      message: "The scheduled time is already in the past, so the plan was not activated."
    };
  }

  const scheduleId = generateId("sch");
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE automation_plans
       SET status = 'approved', approval_token = NULL, updated_at = ?
       WHERE id = ? AND status = 'awaiting_approval'`
    ).bind(now, plan.id),
    planEventStatement(env, plan.id, "approved", {}),
    env.DB.prepare(
      `INSERT INTO automation_runtime_schedules
         (id, plan_id, platform, platform_user_id, chat_id, schedule_kind,
          schedule_config_json, timezone, next_run_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(
      scheduleId,
      plan.id,
      plan.platform,
      plan.platform_user_id,
      plan.chat_id,
      schedule.kind,
      JSON.stringify(schedule.config),
      schedule.timezone,
      new Date(nextAt).toISOString(),
      now,
      now
    ),
    planEventStatement(env, plan.id, "schedule_activated", {
      scheduleId,
      nextRunAt: new Date(nextAt).toISOString()
    })
  ]);

  return {
    ok: true,
    message:
      `PLAN APPROVED\n\n` +
      `"${plan.title}" is active.\n\n` +
      `Next run: ${new Date(nextAt).toISOString().replace("T", " ").slice(0, 16)} UTC\n\n` +
      `You can pause or cancel it anytime with /pause or /cancel.`
  };
}

export async function rejectPlanByOwner(env, identity, planId) {
  const plan = await loadOwnedPlan(env, identity, planId);
  if (!plan) return { ok: false, message: "Plan not found or not yours." };

  if (plan.status !== "awaiting_approval") {
    return { ok: false, message: `This plan cannot be rejected (status: ${plan.status}).` };
  }

  await setPlanStatus(env, plan, "rejected", "rejected");
  return { ok: true, message: `Plan "${plan.title}" was rejected. Nothing was scheduled.` };
}

export async function loadOwnedPlan(env, identity, planId) {
  const plan = await env.DB.prepare(
    "SELECT * FROM automation_plans WHERE id = ?"
  ).bind(planId).first();

  if (!plan) return null;
  if (plan.platform !== identity.platform ||
      plan.platform_user_id !== identity.platformUserId) {
    return null;
  }
  return plan;
}

export async function setPlanStatus(env, plan, status, eventType) {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE automation_plans SET status = ?, updated_at = ? WHERE id = ?"
    ).bind(status, nowIso(), plan.id),
    planEventStatement(env, plan.id, eventType, { status })
  ]);
}

export function planEventStatement(env, planId, eventType, details) {
  return env.DB.prepare(
    `INSERT INTO automation_plan_events (id, plan_id, event_type, details_json, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).bind(generateId("ple"), planId, eventType, JSON.stringify(details), nowIso());
}

/**
 * Normalizes an AI/user-supplied trigger into the internal schedule
 * shape: { kind, config: { time, runAt, days, day }, timezone }.
 * Returns null for anything invalid.
 */
export function normalizeScheduleFromTrigger(trigger) {
  if (!trigger || typeof trigger !== "object") return null;
  const kind = trigger.kind;
  const timezone = trigger.timezone;
  if (!isValidTimezone(timezone)) return null;

  if (kind === "once") {
    if (!parseLocalDateToken(trigger.runAt)) return null;
    return { kind, timezone, config: { runAt: trigger.runAt } };
  }

  if (!TIME_PATTERN.test(trigger.time || "")) return null;

  if (kind === "daily") return { kind, timezone, config: { time: trigger.time } };
  if (kind === "weekdays") return { kind, timezone, config: { time: trigger.time } };
  if (kind === "weekly") {
    if (!Array.isArray(trigger.days) || !trigger.days.length ||
        !trigger.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6)) {
      return null;
    }
    return { kind, timezone, config: { time: trigger.time, days: [...new Set(trigger.days)] } };
  }
  if (kind === "monthly") {
    if (!Number.isInteger(trigger.day) || trigger.day < 1 || trigger.day > 31) return null;
    return { kind, timezone, config: { time: trigger.time, day: trigger.day } };
  }
  return null;
}

// ---------------------------------------------------------------------
// Event-triggered automations (v9.2)
// ---------------------------------------------------------------------

const EVENT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const EVENT_PAYLOAD_MAX_KEYS = 5;

/**
 * Normalizes an event trigger: { kind: "event", event, payloadEquals }.
 * The event name is a short slug the operator chooses; payloadEquals is
 * an optional exact-match filter on the inbound payload (max 5 keys,
 * string values capped at 200 chars). Returns null for anything invalid.
 */
export function normalizeEventTrigger(trigger) {
  if (!trigger || typeof trigger !== "object" || trigger.kind !== "event") return null;
  const eventName = typeof trigger.event === "string" ? trigger.event.trim().toLowerCase() : "";
  if (!EVENT_NAME_PATTERN.test(eventName)) return null;
  let payloadEquals = {};
  if (trigger.payloadEquals && typeof trigger.payloadEquals === "object" &&
      !Array.isArray(trigger.payloadEquals)) {
    payloadEquals = {};
    for (const [key, value] of Object.entries(trigger.payloadEquals).slice(0, EVENT_PAYLOAD_MAX_KEYS)) {
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return null;
      payloadEquals[String(key).slice(0, 40)] =
        typeof value === "string" ? value.slice(0, 200) : value;
    }
  }
  return { kind: "event", event: eventName, payloadEquals };
}

/** True when a payload satisfies an event trigger's payloadEquals filter. */
export function payloadMatchesTrigger(payloadEquals, payload) {
  const filter = payloadEquals && typeof payloadEquals === "object" ? payloadEquals : {};
  if (!Object.keys(filter).length) return true;
  if (!payload || typeof payload !== "object") return false;
  return Object.entries(filter).every(
    ([key, value]) => payload[key] === value
  );
}

/** Constant-time string compare (webhook token check). */
function constantTimeEqual(a, b) {
  const left = typeof a === "string" ? a : "";
  const right = typeof b === "string" ? b : "";
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

/** Lists approved event-triggered plans for the /events command. */
export async function listEventPlans(env) {
  const rows = await env.DB.prepare(
    `SELECT id, title, trigger_config_json FROM automation_plans
     WHERE trigger_type = 'event' AND status IN ('awaiting_approval', 'approved')
     ORDER BY updated_at DESC`
  ).all();
  return (rows.results || []).map(row => {
    const trigger = safeJsonParse(row.trigger_config_json, {});
    return { id: row.id, title: row.title, event: trigger.event, status: "active" };
  });
}

/** /events — event-triggered plans, recent inbound events, and how to send one. */
export async function handleEventsListCommand(env, chatId, identity) {
  const plans = await listEventPlans(env).catch(() => []);
  let recent = [];
  try {
    const rows = await env.DB.prepare(
      `SELECT event_name, matched_plans, received_at FROM inbound_events
       ORDER BY received_at DESC LIMIT 5`
    ).all();
    recent = rows.results || [];
  } catch {
    recent = [];
  }

  const planLines = plans.length
    ? plans.map(plan => `• "${plan.title}" — event "${plan.event}"`).join("\n")
    : "None yet. Ask for one in natural language (\"when the deploy-finished event arrives, notify me\") and approve it.";

  const recentLines = recent.length
    ? recent.map(event =>
        `• ${event.event_name} — ${event.matched_plans} plan(s) dispatched at ${String(event.received_at).slice(0, 19)}Z`
      ).join("\n")
    : "No events received yet.";

  return sendChannelMessage(env, identity, chatId,
    "EVENT-TRIGGERED AUTOMATIONS\n\n" +
    `Plans:\n${planLines}\n\n` +
    `Recent events:\n${recentLines}\n\n` +
    "Send events with: POST /events/<EVENTS_WEBHOOK_TOKEN>?event=<name>\n" +
    "(the token is set with: wrangler secret put EVENTS_WEBHOOK_TOKEN)");
}

/**
 * Inbound event webhook: POST /events/<token>?event=<name> with an
 * optional JSON payload body. Records the event, dispatches every
 * approved event-triggered plan whose name and payloadEquals filter
 * match (idempotently — one run per event per plan), and returns a
 * JSON response. Never echoes the token.
 */
export async function handleInboundEventRequest(request, env) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405, headers: { "Content-Type": "application/json", Allow: "POST" }
    });
  }

  const expected = typeof env.EVENTS_WEBHOOK_TOKEN === "string" ? env.EVENTS_WEBHOOK_TOKEN : "";
  const token = decodeURIComponent(new URL(request.url).pathname.split("/").pop() || "");
  if (expected.length < 32 || !constantTimeEqual(token, expected)) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json" }
    });
  }

  let eventName = "";
  const url = new URL(request.url);
  eventName = String(url.searchParams.get("event") || "").trim().toLowerCase();
  let payload = {};
  let clientEventId = null;
  const rawBody = await request.text().catch(() => "");
  if (rawBody.length > LIMITS.EVENT_PAYLOAD_MAX_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: "payload_too_large" }), {
      status: 413, headers: { "Content-Type": "application/json" }
    });
  }
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed;
        if (!eventName && typeof parsed.event === "string") {
          eventName = parsed.event.trim().toLowerCase();
        }
        // Optional client event id: retried deliveries of the same event
        // never duplicate a run (idempotency key event:<id>:<planId>).
        if (typeof parsed.eventId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(parsed.eventId)) {
          clientEventId = parsed.eventId;
        }
      }
    } catch {
      return new Response(JSON.stringify({ ok: false, error: "invalid_json" }), {
        status: 400, headers: { "Content-Type": "application/json" }
      });
    }
  }

  if (!EVENT_NAME_PATTERN.test(eventName)) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "missing_event_name",
        hint: "POST /events/<token>?event=<name> or a JSON body with an \"event\" field"
      }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const dispatched = await dispatchInboundEvent(env, eventName, payload, clientEventId);
  return new Response(JSON.stringify({ ok: true, event: eventName, dispatched }), {
    status: 200, headers: { "Content-Type": "application/json" }
  });
}

/**
 * Records one inbound event and dispatches matching approved plans.
 * Returns the number of plans dispatched. Each run uses the idempotency
 * key event:<clientEventId|eventId>:<planId> — a retried webhook delivery
 * that re-sends the same client event id never duplicates a run.
 */
export async function dispatchInboundEvent(env, eventName, payload, clientEventId) {
  const eventId = generateId("evt");
  const dedupeBase = typeof clientEventId === "string" && clientEventId.trim()
    ? clientEventId.trim().slice(0, 64)
    : eventId;
  const receivedAt = nowIso();
  const cappedPayload = {};
  for (const [key, value] of Object.entries(payload || {}).slice(0, EVENT_PAYLOAD_MAX_KEYS)) {
    cappedPayload[String(key).slice(0, 40)] =
      typeof value === "string" ? value.slice(0, 200) : value;
  }

  let candidates = [];
  try {
    const rows = await env.DB.prepare(
      `SELECT id, trigger_config_json FROM automation_plans
       WHERE trigger_type = 'event' AND status = 'approved'`
    ).all();
    candidates = (rows.results || []).filter(row => {
      const trigger = safeJsonParse(row.trigger_config_json, {});
      return trigger.event === eventName &&
        payloadMatchesTrigger(trigger.payloadEquals, cappedPayload);
    });
  } catch (error) {
    logError("events.match", error, { eventName });
  }

  await env.DB.prepare(
    `INSERT INTO inbound_events (id, event_name, payload_json, matched_plans, received_at)
     VALUES (?, ?, ?, ?, ?)`
  ).bind(
    eventId, eventName, JSON.stringify(cappedPayload), candidates.length, receivedAt
  ).run().catch(error => logError("events.record", error, { eventName }));

  for (const candidate of candidates) {
    const executionId = generateId("run");
    try {
      const claim = await env.DB.prepare(
        `INSERT INTO automation_execution_runs
           (id, plan_id, platform, platform_user_id, chat_id,
            idempotency_key, action_type, action_payload_json, status,
            attempt_count, max_attempts, available_at, created_at, updated_at)
         SELECT ?, p.id, p.platform, p.platform_user_id, p.chat_id, ?, 'chain',
                p.actions_json, 'queued', 0, ?, ?, ?, ?
         FROM automation_plans p
         WHERE p.id = ? AND p.status = 'approved'
           AND NOT EXISTS (
             SELECT 1 FROM automation_execution_runs r
             WHERE r.idempotency_key = ?
           )`
      ).bind(
        executionId,
        `event:${dedupeBase}:${candidate.id}`,
        LIMITS.EXECUTION_MAX_ATTEMPTS,
        receivedAt, receivedAt, receivedAt,
        candidate.id,
        `event:${dedupeBase}:${candidate.id}`
      ).run();
      if (claim?.meta?.changes !== 1) continue;

      await recordExecutionEvent(env, executionId, "created", { eventId, eventName });
      await recordExecutionEvent(env, executionId, "queued", {});
      await planEventStatementSafe(env, candidate.id, "event_dispatched", { eventId, eventName });
      await enqueueExecution(env, executionId);
    } catch (error) {
      if (/UNIQUE|constraint/i.test(String(error?.message))) continue;
      logError("events.dispatch", error, { planId: candidate.id, eventName });
    }
  }

  await recordActionLog(env, { platform: "webhook", platformUserId: "events" }, "event_received", eventName, true, {
    eventId, dispatched: candidates.length
  }).catch(() => {});

  return candidates.length;
}

/**
 * Extracts the first balanced JSON object from model output. The planner
 * prompts request pure JSON, but the parser tolerates surrounding text.
 */
export function extractJsonObject(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < raw.length; i++) {
    const character = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
      continue;
    }
    if (character === "\"") inString = true;
    else if (character === "{") depth++;
    else if (character === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(raw.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Available action types the planner may use, for prompt building. */
export async function availableActionTypes(env) {
  const types = ["telegram_notify", "report_generate", "research_run"];
  if (isAdapterEnabled(env)) {
    types.push("google_drive_save", "google_drive_search", "google_apps_script_run");
  }
  // v12: Apps Script connector — one universal tool for every
  // dashboard-managed connection. Listed only when a connection
  // actually has an enabled function (honest capability listing).
  if (typeof env?.DB?.prepare === "function") {
    const enabledFn = await env.DB.prepare(
      `SELECT 1 AS ok FROM apps_script_functions WHERE enabled = 1 LIMIT 1`
    ).first().catch(() => null);
    if (enabledFn) types.push("apps_script_call");
  }
  // v8: native Google tools when an OAuth account is connected. The
  // planner only lists names; every action still validates server-side.
  if (typeof env?.DB?.prepare === "function") {
    const googleAccount = await env.DB.prepare(
      "SELECT id FROM google_oauth_accounts WHERE status = 'connected' LIMIT 1"
    ).first().catch(() => null);
    if (googleAccount) {
      types.push(
        "gmail_search", "gmail_summarize", "gmail_create_draft", "gmail_send",
        "calendar_list_events", "calendar_daily_agenda", "calendar_create",
        "sheets_append", "sheets_create", "docs_create", "drive_search",
        "tasks_list", "tasks_create", "tasks_complete"
      );
    }
    const integration = await env.DB.prepare(
      "SELECT kind FROM integrations WHERE status = 'connected' LIMIT 1"
    ).first().catch(() => null);
    if (integration) {
      types.push("todoist_add_task", "notion_search", "github_issues_list");
    }
  }
  types.push("weather_forecast");
  return types;
}

export async function plannerSystemPrompt(env, userTimezone) {
  const available = await availableActionTypes(env);
  return (
    "You are the automation planner of a personal automation hub.\n\n" +
    "The user sends a request. Decide whether it is a request to CREATE a real automation.\n" +
    "If it is just a question or discussion, set isAutomationRequest to false.\n\n" +
    "Respond with ONE JSON object and nothing else:\n" +
    "{\n" +
    "  \"isAutomationRequest\": boolean,\n" +
    "  \"missingInfo\": [\"question\", ...],\n" +
    "  \"plan\": {\n" +
    "    \"title\": string (max 80 chars),\n" +
    "    \"description\": string,\n" +
    "    \"trigger\": {\n" +
    "      \"kind\": \"once\" | \"daily\" | \"weekdays\" | \"weekly\" | \"monthly\",\n" +
    "      \"time\": \"HH:MM\" 24h local (for recurring),\n" +
    "      \"runAt\": \"YYYY-MM-DDTHH:MM\" local (for once),\n" +
    "      \"days\": [0-6, ...] (for weekly, 0=Sunday),\n" +
    "      \"day\": number (for monthly),\n" +
    "      \"timezone\": IANA name like \"Asia/Kolkata\"\n" +
    "    },\n" +
    "    \"actions\": [ { \"type\": \"...\", ...params } ],\n" +
    "    \"riskLevel\": \"low\" | \"medium\" | \"high\",\n" +
    "    \"notifyOnSuccess\": boolean\n" +
    "  }\n" +
    "}\n\n" +
    `Available action types: ${available.join(", ")}.\n` +
    "Action parameter shapes:\n" +
    "- telegram_notify: { \"type\": \"telegram_notify\", \"text\": \"optional message\" } sends a message to the user.\n" +
    "- report_generate: { \"type\": \"report_generate\", \"sections\": [\"briefing\"|\"evening\"|\"weekly_review\"], \"topic\": \"optional focus\" } builds a report from the user's real data.\n" +
    "- research_run: { \"type\": \"research_run\", \"topic\": \"topic to research\" } researches and writes a report.\n" +
    "- google_drive_save: { \"type\": \"google_drive_save\", \"title\": \"file title\" } saves the previous step's text as a document.\n" +
    "- google_drive_search: { \"type\": \"google_drive_search\", \"query\": \"search text\" } searches the user's Drive.\n" +
    "- google_apps_script_run: { \"type\": \"google_apps_script_run\", \"function\": \"registered function name\" } runs a registered script.\n\n" +
    "Rules:\n" +
    "1. For a daily briefing use report_generate followed by telegram_notify (it sends the report).\n" +
    "2. For reminders use telegram_notify with the text.\n" +
    "3. NEVER invent action types or parameters.\n" +
    "4. NEVER guess essential details: if the time, timezone, or topic is unclear, put a focused question into missingInfo and leave the plan out.\n" +
    `5. The user's timezone preference is: ${userTimezone || "unknown"}. If unknown, always ask for the timezone in missingInfo.\n` +
    "6. Max 3 actions. Keep titles short and specific."
  );
}

/**
 * Runs the planning conversation turn for an automation-request
 * message. Returns a Response, or null when the request turned out to
 * be ordinary chat after all (the caller then falls back to the normal
 * AI pipeline).
 */
export async function handleAutomationRequest(env, ctx, chatId, chatKey, userText, identity) {
  const userTimezone = await getUserTimezone(env, identity);

  let modelOutput;
  try {
    modelOutput = await groqChat(env, [
      { role: "system", content: await plannerSystemPrompt(env, userTimezone) },
      { role: "user", content: userText }
    ], { temperature: 0.1, maxCompletionTokens: 900, purpose: "planner" });
  } catch (error) {
    logError("planner.groq", error, { chatId: chatKey });
    // Planning failed: answer through the normal pipeline instead of
    // pretending a plan was created.
    return null;
  }

  const parsed = extractJsonObject(modelOutput);
  if (!parsed || parsed.isAutomationRequest !== true) {
    return null;
  }

  if (Array.isArray(parsed.missingInfo) && parsed.missingInfo.length) {
    const questions = parsed.missingInfo
      .filter(question => typeof question === "string" && question.trim())
      .slice(0, 4)
      .map((question, index) => `${index + 1}. ${question.trim().slice(0, 300)}`)
      .join("\n");

    return sendChannelMessage(
      env, identity, chatId,
      "A FEW DETAILS NEEDED\n\n" +
      "Before I set up this automation, please tell me:\n\n" +
      (questions || "1. What exactly should the automation do, and when?") +
      "\n\nThen send the complete request again."
    );
  }

  const validation = await validatePlanDraft(parsed.plan, env, userTimezone);
  if (!validation.ok) {
    return sendChannelMessage(
      env, identity, chatId,
      "PLAN NOT CREATED\n\n" +
      "I understood the request, but part of it is not supported yet:\n\n" +
      validation.errors.map((error, index) => `${index + 1}. ${error}`).join("\n") +
      "\n\nNothing was saved or scheduled."
    );
  }

  const plan = validation.plan;
  const planId = generateId("pln");
  const approvalToken = randomHex(24);
  const now = nowIso();
  const approvalExpires = new Date(
    Date.now() + LIMITS.PLAN_APPROVAL_EXPIRY_HOURS * 3600000
  ).toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO automation_plans
         (id, platform, platform_user_id, chat_id, title, description,
          trigger_type, trigger_config_json, actions_json,
          required_integrations_json, missing_info_json, risk_level,
          status, approval_token, approval_expires_at, notify_on_success,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, 'awaiting_approval', ?, ?, ?, ?, ?)`
    ).bind(
      planId,
      identity.platform,
      identity.platformUserId,
      String(chatId),
      plan.title,
      plan.description,
      plan.trigger.kind === "event" ? "event" : "schedule",
      JSON.stringify(plan.trigger),
      JSON.stringify(plan.actions),
      plan.riskLevel,
      approvalToken,
      approvalExpires,
      plan.notifyOnSuccess ? 1 : 0,
      now,
      now
    ),
    planEventStatement(env, planId, "created", { riskLevel: plan.riskLevel })
  ]);

  const summary =
    "AUTOMATION PLAN\n\n" +
    `Title: ${plan.title}\n\n` +
    (plan.description ? `What it does: ${plan.description}\n\n` : "") +
    `${plan.trigger.kind === "event" ? "Trigger" : "Schedule"}: ${describeSchedule({ kind: plan.trigger.kind, config: plan.trigger, timezone: plan.trigger.timezone })}\n\n` +
    "Actions:\n" +
    plan.actions.map((action, index) => `${index + 1}. ${describeAction(action)}`).join("\n") +
    "\n\n" +
    `Risk level: ${plan.riskLevel}\n\n` +
    "Approve to activate. This approval expires in " +
    `${LIMITS.PLAN_APPROVAL_EXPIRY_HOURS} hours.\n\n` +
    "Nothing runs until you approve.";

  const keyboard = planApprovalKeyboard(planId, approvalToken);
  if (keyboard) {
    return sendChannelMessageWithKeyboard(env, identity, chatId, summary, keyboard);
  }
  return sendChannelMessage(
    env, identity, chatId,
    summary + `\n\nTo approve, send: /approve ${planId}\nTo reject, send: /reject ${planId}`
  );
}

export function planApprovalKeyboard(planId, approvalToken) {
  const approveData = `plan:a:${planId}:${approvalToken}`;
  const rejectData = `plan:r:${planId}:${approvalToken}`;
  if (approveData.length > 64 || rejectData.length > 64) return null;
  return [
    [{ text: "Approve", callback_data: approveData }, { text: "Reject", callback_data: rejectData }]
  ];
}

/**
 * Validates an AI-generated plan draft. Returns { ok, plan } or
 * { ok: false, errors: [...] }. Never trusts the draft: every field is
 * checked against the same rules the backend enforces at approval time.
 */
export async function validatePlanDraft(draft, env, userTimezone) {
  if (!draft || typeof draft !== "object") {
    return { ok: false, errors: ["The generated plan was empty."] };
  }

  const errors = [];

  const title = typeof draft.title === "string" ? draft.title.trim().slice(0, 80) : "";
  if (!title) errors.push("The plan has no title.");

  const description = typeof draft.description === "string"
    ? draft.description.trim().slice(0, 500)
    : "";

  const rawTimezone = draft.trigger?.timezone || draft.timezone;
  const timezone = isValidTimezone(rawTimezone)
    ? rawTimezone
    : (isValidTimezone(userTimezone) ? userTimezone : null);

  const trigger = { ...draft.trigger, timezone: rawTimezone || timezone };
  // v9.2: an event trigger ({ kind:'event', event, payloadEquals }) needs
  // no time or timezone — it fires when the matching webhook event arrives.
  // Everything else is a time-based schedule.
  const eventTrigger = normalizeEventTrigger(trigger);
  let schedule = null;
  if (!eventTrigger && !timezone) {
    errors.push("The timezone is missing or invalid (IANA names like Asia/Kolkata are required).");
  }
  if (!eventTrigger) {
    schedule = normalizeScheduleFromTrigger(trigger);
    if (!schedule) {
      errors.push("The schedule is invalid (unsupported kind, malformed time, or impossible date).");
    }
  }

  const rawActions = Array.isArray(draft.actions) ? draft.actions : [];
  if (!rawActions.length) errors.push("The plan has no actions.");
  if (rawActions.length > LIMITS.MAX_ACTIONS_PER_PLAN) {
    errors.push(`At most ${LIMITS.MAX_ACTIONS_PER_PLAN} actions are allowed per plan.`);
  }

  const actions = [];
  const adapterActions = ["google_drive_save", "google_drive_search", "google_apps_script_run"];
  for (const rawAction of rawActions.slice(0, LIMITS.MAX_ACTIONS_PER_PLAN)) {
    const registry = rawAction && typeof rawAction.type === "string"
      ? ACTION_REGISTRY[rawAction.type]
      : null;
    // v7 tool registry: a disabled tool cannot enter a NEW plan.
    if (registry && rawAction.type && !(await isToolEnabled(env, rawAction.type))) {
      errors.push(`The tool "${rawAction.type}" is disabled by the operator (/tools).`);
      continue;
    }
    if (!registry) {
      errors.push(`Unsupported action type: ${String(rawAction?.type).slice(0, 40)}`);
      continue;
    }
    // Backend enforcement of the adapter gate, independent of what the
    // planner was told: Drive-backed actions only validate when the
    // operator has enabled and verified the adapter.
    if (adapterActions.includes(rawAction.type) && !isAdapterEnabled(env)) {
      errors.push(
        `Action "${rawAction.type}" is not enabled (the Google adapter must be enabled by the operator)`
      );
      continue;
    }
    const normalized = registry.validate(rawAction);
    if (!normalized.ok) {
      errors.push(`Action "${rawAction.type}": ${normalized.error}`);
      continue;
    }
    actions.push(normalized.action);
  }

  const riskLevel = ["low", "medium", "high"].includes(draft.riskLevel)
    ? draft.riskLevel
    : "medium";

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    plan: {
      title,
      description,
      trigger: eventTrigger
        ? { ...eventTrigger }
        : {
            kind: schedule.kind,
            timezone: schedule.timezone,
            time: schedule.config.time,
            runAt: schedule.config.runAt,
            days: schedule.config.days,
            day: schedule.config.day
          },
      actions,
      riskLevel,
      notifyOnSuccess: draft.notifyOnSuccess === true
    }
  };
}

export function describeAction(action) {
  switch (action.type) {
    case "telegram_notify":
      return `Send a Telegram message${action.text ? `: "${action.text.slice(0, 80)}"` : ""}`;
    case "report_generate":
      return `Generate a report (${(action.sections || []).join(", ")})` +
        (action.topic ? ` about: ${action.topic}` : "");
    case "research_run":
      return `Research a topic: ${action.topic}`;
    case "google_drive_save":
      return `Save the previous step's result to Google Drive as "${action.title}"`;
    case "google_drive_search":
      return `Search Google Drive for "${action.query}"`;
    case "google_apps_script_run":
      return `Run the registered Apps Script function "${action.function}"`;
    case "browser_action":
      return `Run ${action.steps?.length || 0} browser step(s) starting at ${action.steps?.[0]?.url || "(no url)"}`;
    default:
      return action.type;
  }
}

// =====================================================================
// ACTION REGISTRY (Phase 3) — explicit allowlist
// =====================================================================
//
// Every action type is registered here with input validation, a risk
// level, a timeout and an implementation. The planner and the backend
// can never execute an action type that is not in this registry, and
// the AI is never given executable code — only validated parameters.

export function executionError(message, kind) {
  const error = new Error(message);
  error.kind = kind || "transient"; // transient | permanent
  return error;
}

export function isAdapterEnabled(env) {
  return env.DRIVE_ADAPTER_URL && env.DRIVE_SHARED_SECRET &&
    env.ADAPTER_ACTIONS_ENABLED === "true";
}

/**
 * Calls the Google Apps Script adapter. The contract (documented in
 * AUTOMATIONS.md) is: POST DRIVE_ADAPTER_URL with the shared secret in
 * the X-Hub-Secret header and a JSON body { operation, payload }.
 * Drive-backed actions are only registered when
 * ADAPTER_ACTIONS_ENABLED is "true", which the operator sets only
 * after verifying the adapter implements this contract.
 */
export async function callDriveAdapter(env, operation, payload) {
  if (!isAdapterEnabled(env)) {
    throw executionError("Google adapter actions are not enabled", "permanent");
  }

  let url;
  try {
    url = new URL(env.DRIVE_ADAPTER_URL);
    if (url.protocol !== "https:") {
      throw new Error("not https");
    }
  } catch {
    throw executionError("DRIVE_ADAPTER_URL is not a valid https URL", "permanent");
  }

  let response;
  try {
    response = await fetchWithTimeout(url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Secret": env.DRIVE_SHARED_SECRET
      },
      body: JSON.stringify({ operation, payload })
    }, LIMITS.ADAPTER_TIMEOUT_MS);
  } catch (error) {
    throw executionError(`Adapter request failed: ${error.message}`, "transient");
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (response.status === 401 || response.status === 403) {
    throw executionError("Adapter rejected the shared secret", "permanent");
  }
  if (!response.ok) {
    throw executionError(`Adapter responded with status ${response.status}`, "transient");
  }
  if (!data || typeof data !== "object" || data.ok !== true) {
    throw executionError(
      `Adapter operation failed: ${String(data?.error || "unknown error").slice(0, 200)}`,
      "permanent"
    );
  }
  return data;
}

export const ACTION_REGISTRY = {
  telegram_notify: {
    risk: "low",
    timeoutMs: LIMITS.TELEGRAM_TIMEOUT_MS,
    validate(action) {
      const text = typeof action.text === "string" ? action.text.trim() : "";
      if (text.length > 4000) return { ok: false, error: "text is too long (max 4000 chars)" };
      return { ok: true, action: { type: "telegram_notify", text } };
    },
    async run(env, ctx, action, execution) {
      // The final text is either the action's own text or the result of
      // the previous step (report_generate / research_run).
      const text = action.text ||
        (execution.previousSteps.at(-1)?.data?.text ?? "");
      if (!text) {
        throw executionError("telegram_notify has no text and no previous result", "permanent");
      }
      const result = await sendChannelRaw(env, execution.identity, execution.chatId, text);
      if (!result.ok) {
        throw executionError(
          `Message delivery failed with status ${result.status}`,
          result.status && result.status >= 500 ? "transient" : "permanent"
        );
      }
      return { delivered: true };
    }
  },

  // v9.2: scripted page interaction through the external renderer service.
  // HIGH RISK — form submission is an external side effect, so this tool is
  // excluded from the router's low/medium-risk tool list and, like
  // gmail_send, only runs inside a plan whose exact steps were fixed at
  // approval time. The Worker never runs a browser itself; the self-hosted
  // renderer is the trust boundary (same contract as /screenshot).
  browser_action: {
    risk: "high",
    timeoutMs: LIMITS.BROWSER_ACTION_TIMEOUT_MS || 45000,
    validate(action) {
      if (!Array.isArray(action.steps) || !action.steps.length) {
        return { ok: false, error: "steps[] is required (e.g. [\"goto https://…\", \"type #user me@example.com\", \"submit\"])" };
      }
      const validation = validateBrowserSteps(action.steps);
      if (!validation.ok) return { ok: false, error: validation.error };
      return { ok: true, action: { type: "browser_action", steps: validation.steps } };
    },
    async run(env, ctx, action, execution) {
      const result = await fetchBrowserActionFromService(env, action.steps);
      if (!result.ok) {
        const transient = result.error === "timeout" || result.error === "unreachable";
        throw executionError(
          `Browser action failed: ${result.error}`,
          transient ? "transient" : "permanent"
        );
      }
      return {
        text: result.text,
        finalUrl: result.finalUrl,
        title: result.title
      };
    }
  },

  report_generate: {
    risk: "low",
    timeoutMs: LIMITS.GROQ_TIMEOUT_MS,
    validate(action) {
      const allowed = ["briefing", "evening", "weekly_review"];
      const sections = Array.isArray(action.sections)
        ? action.sections.filter(section => allowed.includes(section))
        : [];
      if (!sections.length) sections.push("briefing");
      const topic = typeof action.topic === "string" ? action.topic.trim().slice(0, 200) : "";
      return { ok: true, action: { type: "report_generate", sections, topic } };
    },
    async run(env, ctx, action, execution) {
      const text = await generateDataReport(env, execution.identity, action.sections, action.topic);
      // Reports are saved to the personal knowledge base automatically.
      const docId = await saveKnowledgeDocument(
        env, execution.identity, `Report: ${action.sections.join(", ")}`,
        text, "report", null
      );
      return { text, knowledgeDocId: docId };
    }
  },

  research_run: {
    risk: "low",
    timeoutMs: LIMITS.RESEARCH_TIMEOUT_MS + LIMITS.GROQ_TIMEOUT_MS,
    validate(action) {
      const topic = typeof action.topic === "string" ? action.topic.trim() : "";
      if (!topic) return { ok: false, error: "topic is required" };
      if (topic.length > 200) return { ok: false, error: "topic is too long (max 200 chars)" };
      return { ok: true, action: { type: "research_run", topic } };
    },
    async run(env, ctx, action, execution) {
      const research = await runResearchPipeline(env, execution.identity, action.topic);
      if (!research.ok) {
        throw executionError(research.error, "permanent");
      }
      return { text: research.report, reportId: research.reportId, sources: research.sourceCount };
    }
  },

  google_drive_save: {
    risk: "medium",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const title = typeof action.title === "string" ? action.title.trim() : "";
      if (!title) return { ok: false, error: "title is required" };
      if (title.length > 200) return { ok: false, error: "title is too long" };
      return { ok: true, action: { type: "google_drive_save", title } };
    },
    async run(env, ctx, action, execution) {
      const content = execution.previousSteps.at(-1)?.data?.text || "";
      if (!content) {
        throw executionError("No text from a previous step to save", "permanent");
      }
      const result = await callDriveAdapter(env, "saveDocument", {
        title: action.title,
        content: content.slice(0, 50000)
      });
      return { saved: true, fileId: result.fileId || null };
    }
  },

  google_drive_search: {
    risk: "low",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const query = typeof action.query === "string" ? action.query.trim() : "";
      if (!query) return { ok: false, error: "query is required" };
      if (query.length > 200) return { ok: false, error: "query is too long" };
      return { ok: true, action: { type: "google_drive_search", query } };
    },
    async run(env, ctx, action, execution) {
      const result = await callDriveAdapter(env, "searchFiles", { query: action.query });
      const files = Array.isArray(result.files) ? result.files.slice(0, 10) : [];
      const text = files.length
        ? "Google Drive results:\n\n" +
          files.map((file, index) =>
            `${index + 1}. ${String(file.title || "untitled").slice(0, 120)}`
          ).join("\n")
        : "No matching files were found in Google Drive.";
      return { text, count: files.length };
    }
  },

  /**
   * V12 Apps Script connector tool: calls an allowlisted function on a
   * dashboard-managed Apps Script connection. The same tool serves the
   * chat router, agent plans and the dashboard (universal registry).
   * Allowlisting, HMAC auth, quotas and stats are enforced server-side
   * in executeAppsScriptFunction — high-risk functions additionally
   * require an explicit confirmation.
   */
  apps_script_call: {
    risk: "medium",
    timeoutMs: APPS_SCRIPT_TIMEOUT_MS + 2000,
    validate(action) {
      return validateAppsScriptCallInput(action);
    },
    async run(env, ctx, action, execution) {
      return executeAppsScriptFunction(env, execution?.identity, {
        connectionName: action.connection || null,
        action: action.action,
        args: action.args
      });
    }
  },

  google_apps_script_run: {
    risk: "high",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const fn = typeof action.function === "string" ? action.function.trim() : "";
      if (!fn) return { ok: false, error: "function is required" };
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(fn)) {
        return { ok: false, error: "invalid function name" };
      }
      return { ok: true, action: { type: "google_apps_script_run", function: fn } };
    },
    async run(env, ctx, action) {
      // Only functions explicitly registered by the operator run.
      const allowlist = String(env.GOOGLE_SCRIPT_FUNCTIONS || "")
        .split(",")
        .map(name => name.trim())
        .filter(Boolean);
      if (!allowlist.includes(action.function)) {
        throw executionError(
          `Function "${action.function}" is not registered in GOOGLE_SCRIPT_FUNCTIONS`,
          "permanent"
        );
      }
      const result = await callDriveAdapter(env, "runScript", { function: action.function });
      return { scriptResult: result.result ?? true };
    }
  },

  // -------------------------------------------------------------------
  // V6 actions
  // -------------------------------------------------------------------

  /**
   * Conditional branching (Phase 21). Evaluates a predicate over a
   * previous step's result and splices the chosen branch into the
   * step sequence. Nested conditions are rejected at validation time
   * (the branch depth is bounded to one level by design).
   */
  condition: {
    risk: "low",
    timeoutMs: 1000,
    validate(action) {
      const when = action.when && typeof action.when === "object" ? action.when : null;
      if (!when || !Number.isInteger(when.step) || when.step < 0) {
        return { ok: false, error: "condition needs when: { step: <previous step index>, ... }" };
      }
      const allowedOps = ["succeeded", "failed", "equals", "contains"];
      if (!allowedOps.includes(when.operator)) {
        return { ok: false, error: `condition operator must be one of ${allowedOps.join(", ")}` };
      }
      if (when.operator === "equals" || when.operator === "contains") {
        if (typeof when.value !== "string" || !when.value.length) {
          return { ok: false, error: "equals/contains conditions need a string value" };
        }
      }
      for (const branch of [action.steps, action.elseSteps]) {
        if (branch === undefined || branch === null) continue;
        if (!Array.isArray(branch) || !branch.length) {
          return { ok: false, error: "steps/elseSteps must be a non-empty array" };
        }
        if (branch.length > 5) {
          return { ok: false, error: "condition branches are limited to 5 steps" };
        }
        if (branch.some(step => step?.type === "condition")) {
          return { ok: false, error: "nested conditions are not supported (bounded by design)" };
        }
        // Each branch step is validated against the registry like any
        // top-level action.
        for (const step of branch) {
          const registry = ACTION_REGISTRY[step?.type];
          if (!registry) {
            return { ok: false, error: `Unsupported action type inside branch: ${String(step?.type)}` };
          }
          const validated = registry.validate(step);
          if (!validated.ok) return validated;
        }
      }
      return {
        ok: true,
        action: {
          type: "condition",
          when: { step: when.step, operator: when.operator, value: when.value },
          steps: action.steps || [],
          elseSteps: action.elseSteps || []
        }
      };
    },
    async run(env, ctx, action, execution, stepResults, expandSteps) {
      const target = stepResults.find(step => step.index === action.when.step);
      let predicate = false;
      if (target) {
        const dataText = JSON.stringify(target.data ?? {});
        switch (action.when.operator) {
          case "succeeded": predicate = target.ok; break;
          case "failed": predicate = !target.ok; break;
          case "equals": predicate = String(action.when.value) === dataText; break;
          case "contains": predicate = dataText.includes(action.when.value); break;
        }
      }
      const branch = predicate ? action.steps : action.elseSteps;
      if (branch.length) {
        expandSteps(branch);
      }
      return { conditionMet: predicate, tookBranch: predicate ? "then" : (action.elseSteps.length ? "else" : "none") };
    }
  },

  /** Scheduled backups (Phase 19): create + verify, alert on failure. */
  backup_create: {
    risk: "low",
    timeoutMs: 30000,
    validate() {
      return { ok: true, action: { type: "backup_create" } };
    },
    async run(env) {
      const result = await createBackup(env);
      if (!result.ok) {
        throw executionError("Backup verification failed — nothing was marked successful", "transient");
      }
      return { backupId: result.backupId, verified: true, counts: result.counts };
    }
  },

  /** Gmail search through the user's adapter (allowlisted). */
  gmail_search: {
    risk: "medium",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const query = typeof action.query === "string" ? action.query.trim().slice(0, 200) : "";
      if (!query) return { ok: false, error: "query is required" };
      return { ok: true, action: { type: "gmail_search", query, maxResults: 10 } };
    },
    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "gmail_search", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["gmailSearch"]);
      if (missing.length) {
        throw executionError(`gmailSearch is not registered in GOOGLE_SCRIPT_FUNCTIONS`, "permanent");
      }
      const result = await callDriveAdapter(env, "gmailSearch", {
        query: action.query,
        maxResults: action.maxResults
      });
      return { messages: result.messages || [] };
    }
  },

  /** Calendar listing through the user's adapter (allowlisted). */
  calendar_list: {
    risk: "medium",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const days = Number.isInteger(action.days) && action.days > 0 && action.days <= 31 ? action.days : 1;
      return { ok: true, action: { type: "calendar_list", days } };
    },
    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "calendar_list_events", {
        timeMin: new Date().toISOString(),
        max: 10
      });
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["calendarList"]);
      if (missing.length) {
        throw executionError(`calendarList is not registered in GOOGLE_SCRIPT_FUNCTIONS`, "permanent");
      }
      const result = await callDriveAdapter(env, "calendarList", {
        fromIso: new Date().toISOString(),
        toIso: new Date(Date.now() + action.days * 86400000).toISOString()
      });
      return { events: result.events || [] };
    }
  },

  /**
   * Calendar event creation through the user's adapter. High risk by
   * default: plans containing it always require explicit approval, and
   * essential fields (title, start) are validated before anything is
   * sent to Google.
   */
  calendar_create: {
    risk: "high",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const title = typeof action.title === "string" ? action.title.trim().slice(0, 120) : "";
      const startIso = typeof action.startIso === "string" ? action.startIso : "";
      if (!title) return { ok: false, error: "title is required (never invented)" };
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(startIso)) {
        return { ok: false, error: "startIso is required as YYYY-MM-DDTHH:MM (never invented)" };
      }
      const durationMinutes = Number.isInteger(action.durationMinutes) && action.durationMinutes > 0
        ? Math.min(action.durationMinutes, 24 * 60) : 30;
      return { ok: true, action: { type: "calendar_create", title, startIso, durationMinutes } };
    },
    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "calendar_create_event", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["calendarCreate"]);
      if (missing.length) {
        throw executionError(`calendarCreate is not registered in GOOGLE_SCRIPT_FUNCTIONS`, "permanent");
      }
      const result = await callDriveAdapter(env, "calendarCreate", {
        title: action.title,
        startIso: action.startIso,
        durationMinutes: action.durationMinutes
      });
      return { eventId: result.eventId || "created" };
    }
  },

  // Google Sheets append through the user's adapter (allowlisted).
  sheets_append: {
    risk: "medium",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const spreadsheetId = typeof action.spreadsheetId === "string"
        ? action.spreadsheetId.trim().slice(0, 120) : "";
      const row = Array.isArray(action.row)
        ? action.row.map(cell => String(cell).slice(0, 500)).slice(0, 20)
        : [];
      if (!spreadsheetId) return { ok: false, error: "spreadsheetId is required" };
      if (!row.length) return { ok: false, error: "row (array of cell values) is required" };
      return {
        ok: true,
        action: {
          type: "sheets_append",
          spreadsheetId,
          sheetName: typeof action.sheetName === "string" ? action.sheetName.slice(0, 80) : "Sheet1",
          row
        }
      };
    },
    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "sheets_append", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["sheetsAppend"]);
      if (missing.length) {
        throw executionError("sheetsAppend is not registered in GOOGLE_SCRIPT_FUNCTIONS", "permanent");
      }
      const result = await callDriveAdapter(env, "sheetsAppend", {
        spreadsheetId: action.spreadsheetId,
        sheetName: action.sheetName,
        row: action.row
      });
      return { appended: true, rowNumber: result.rowNumber ?? null };
    }
  },

  // Google Docs creation through the user's adapter (allowlisted).
  docs_create: {
    risk: "low",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const title = typeof action.title === "string" ? action.title.trim().slice(0, 150) : "";
      const body = typeof action.body === "string" ? action.body.slice(0, 20000) : "";
      if (!title) return { ok: false, error: "title is required" };
      if (body.length < 10) return { ok: false, error: "body is required (at least 10 characters)" };
      return { ok: true, action: { type: "docs_create", title, body } };
    },
    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "docs_create", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["docsCreate"]);
      if (missing.length) {
        throw executionError("docsCreate is not registered in GOOGLE_SCRIPT_FUNCTIONS", "permanent");
      }
      const result = await callDriveAdapter(env, "docsCreate", {
        title: action.title,
        body: action.body
      });
      return { docId: result.docId || "created", url: result.url || null };
    }
  },

  /**
   * Sending email (high risk): adapter-backended, allowlisted, and — as a
   * high-risk plan action — only executable inside an approved plan.
   * The adapter creates the draft; this action SENDS it. Never silent.
   */
  email_send: {
    risk: "high",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate(action) {
      const to = typeof action.to === "string" ? action.to.trim().slice(0, 200) : "";
      const subject = typeof action.subject === "string" ? action.subject.trim().slice(0, 200) : "";
      const body = typeof action.body === "string" ? action.body.slice(0, 20000) : "";
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
        return { ok: false, error: "a valid recipient address is required" };
      }
      if (!subject || body.length < 10) {
        return { ok: false, error: "subject and body (min 10 chars) are required" };
      }
      return { ok: true, action: { type: "email_send", to, subject, body } };
    },
    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "gmail_send", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["gmailSend"]);
      if (missing.length) {
        throw executionError("gmailSend is not registered in GOOGLE_SCRIPT_FUNCTIONS", "permanent");
      }
      const result = await callDriveAdapter(env, "gmailSend", {
        to: action.to,
        subject: action.subject,
        body: action.body
      });
      // v9.1 audit: recipient + message id only — never the body.
      await recordActionLog(env, execution?.identity, "email_send", action.to, true,
        { messageId: result.messageId || null, via: "adapter" });
      return { sent: true, messageId: result.messageId || null };
    }
  }
};

// ---------------------------------------------------------------------
// V7 tool registry: the ACTION_REGISTRY IS the tool system — trusted,
// code-registered tools only (no uploaded code ever runs). The catalog
// below adds the management metadata (category, description, permissions,
// approval requirement) and a per-tool enable/disable switch.
// ---------------------------------------------------------------------

export const TOOL_CATALOG_META = {
  telegram_notify: { name: "Send Telegram message", category: "notifications" },
  report_generate: { name: "Generate productivity report", category: "productivity" },
  research_run: { name: "Run cited research", category: "research" },
  google_drive_save: { name: "Save file to Google Drive", category: "drive" },
  google_drive_search: { name: "Search Google Drive", category: "drive" },
  google_apps_script_run: { name: "Run allowlisted Apps Script function (legacy adapter)", category: "documents" },
  apps_script_call: { name: "Call an Apps Script function (dashboard connections)", category: "custom" },
  condition: { name: "Conditional branch (if/else)", category: "scheduling" },
  backup_create: { name: "Create and verify a backup", category: "productivity" },
  gmail_search: { name: "Search Gmail", category: "email" },
  calendar_list: { name: "List calendar events", category: "calendar" },
  calendar_create: { name: "Create calendar event", category: "calendar" },
  sheets_append: { name: "Append row to Google Sheets", category: "spreadsheets" },
  docs_create: { name: "Create Google Doc", category: "documents" },
  email_send: { name: "Send email (approval required)", category: "email" },
  browser_action: { name: "Run browser steps on the renderer (approval required)", category: "browser" }
};

/** Tool catalog with live enablement state for /tools and the dashboard. */
export async function getToolCatalog(env) {
  const disabled = new Set();
  try {
    const rows = await env.DB.prepare(
      "SELECT key FROM settings WHERE key LIKE 'tool:%' AND value = 'disabled'"
    ).all();
    for (const row of rows.results || []) {
      disabled.add(row.key.slice(5));
    }
  } catch {
    // catalog without enablement info on older schemas
  }

  return Object.entries(ACTION_REGISTRY).map(([type, definition]) => {
    const meta = TOOL_CATALOG_META[type] || { name: type, category: "other" };
    return {
      id: type,
      name: meta.name,
      category: meta.category,
      risk: definition.risk,
      requiresApproval: definition.risk !== "low",
      enabled: !disabled.has(type)
    };
  });
}

/** A disabled tool is refused in both validation and execution. */
export async function isToolEnabled(env, toolType) {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = ?"
    ).bind(`tool:${toolType}`).first();
    return row?.value !== "disabled";
  } catch {
    return true;
  }
}

export async function setToolEnabled(env, toolType, enabled) {
  if (!ACTION_REGISTRY[toolType]) {
    return { ok: false, error: `Unknown tool "${toolType}".` };
  }
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(`tool:${toolType}`, enabled ? "enabled" : "disabled", nowIso()).run();
  await recordSecurityEvent(env, "tool_toggled", { tool: toolType, enabled });
  return { ok: true };
}

// =====================================================================
// EXECUTION ENGINE (Phase 3) — queue consumer
// =====================================================================

/**
 * Processes one "execute" queue message. The run is claimed atomically:
 * only the consumer whose conditional UPDATE succeeds executes it, so
 * duplicate queue deliveries and overlapping consumers are safe. The
 * whole action chain of the plan runs in one execution; completed
 * steps are recorded in result_json and never repeated on retry.
 */
export async function processExecuteMessage(env, message) {
  const executionId = typeof message.body?.executionId === "string"
    ? message.body.executionId
    : null;

  if (!executionId || !/^run-\d{13}-\d{4}-[0-9a-f]{6,}$/.test(executionId)) {
    logInfo("execution.ignored", { messageId: message.id, reason: "invalid execution id" });
    return true;
  }

  const now = Date.now();
  const leaseExpiresAt = new Date(now + LIMITS.EXECUTION_LEASE_MS).toISOString();

  // Atomic claim: only a queued run whose availability time has come is
  // transitioned to running. Everything else is a no-op for this
  // delivery (already done, in flight elsewhere, or waiting for its
  // retry delay) and is acknowledged.
  const claim = await env.DB.prepare(
    `UPDATE automation_execution_runs
     SET status = 'running',
         attempt_count = attempt_count + 1,
         lease_expires_at = ?,
         started_at = COALESCE(started_at, ?),
         updated_at = ?
     WHERE id = ? AND status = 'queued' AND available_at <= ?`
  ).bind(leaseExpiresAt, nowIso(), nowIso(), executionId, nowIso()).run();

  if (claim?.meta?.changes !== 1) {
    logInfo("execution.claimSkipped", { executionId });
    return true;
  }

  const run = await env.DB.prepare(
    "SELECT * FROM automation_execution_runs WHERE id = ?"
  ).bind(executionId).first();

  if (!run) return true;

  const plan = await env.DB.prepare(
    "SELECT * FROM automation_plans WHERE id = ?"
  ).bind(run.plan_id).first();

  // An unapproved or cancelled plan never executes.
  if (!plan || plan.status !== "approved") {
    await finishRun(env, run, "cancelled", { steps: [] }, "plan is no longer approved");
    await recordExecutionEvent(env, executionId, "cancelled", {
      reason: "plan is no longer approved"
    });
    return true;
  }

  // Emergency stop: hold this run safely (no execution, no failure) and
  // ack the message — the recovery manager re-dispatches after resume.
  // Checked BEFORE payload validation: while stopped, nothing fails.
  const emergency = await getEmergencyStop(env);
  if (emergency.active) {
    await env.DB.prepare(
      `UPDATE automation_execution_runs
       SET status = 'queued', available_at = ?, lease_expires_at = NULL, updated_at = ? WHERE id = ?`
    ).bind(new Date(Date.now() + 5 * 60000).toISOString(), nowIso(), executionId).run().catch(() => {});
    logInfo("execution.held", { executionId, reason: "emergency_stop" });
    return { held: true };
  }

  let actions;
  try {
    actions = JSON.parse(run.action_payload_json);
    if (!Array.isArray(actions) || !actions.length) throw new Error("empty");
  } catch {
    await finishRun(env, run, "failed", { steps: [] }, "stored action payload is invalid");
    await recordExecutionEvent(env, executionId, "failed", {
      reason: "invalid stored payload"
    });
    return true;
  }

  const execution = {
    identity: { platform: run.platform, platformUserId: run.platform_user_id },
    chatId: run.chat_id,
    plan,
    previousSteps: []
  };

  // Completed steps from a previous attempt are kept and skipped.
  let completedSteps = [];
  try {
    const previous = JSON.parse(run.result_json || "null");
    if (Array.isArray(previous?.steps)) completedSteps = previous.steps;
  } catch {
    completedSteps = [];
  }

  const stepResults = [...completedSteps];

  // Bounded condition expansion: the condition action may splice its
  // chosen branch after itself. The total step count stays bounded
  // (branches are validated to ≤5 steps, no nesting).
  const EXPANDED_STEP_LIMIT = 20;

  try {
    for (let index = 0; index < actions.length; index++) {
      const already = stepResults.find(step => step.index === index && step.ok);
      if (already) {
        execution.previousSteps.push({ data: already.data });
        continue;
      }

      const action = actions[index];
      const registry = ACTION_REGISTRY[action?.type];
      if (!registry) {
        throw executionError(`Unsupported action type: ${String(action?.type)}`, "permanent");
      }
      // v7 tool registry: a tool disabled after approval refuses to run.
      if (!(await isToolEnabled(env, action.type))) {
        throw executionError(`The tool "${action.type}" was disabled by the operator`, "permanent");
      }

      await recordExecutionEvent(env, executionId, "step_started", {
        index,
        type: action.type
      });

      const expandSteps = branch => {
        if (actions.length + branch.length > EXPANDED_STEP_LIMIT) {
          throw executionError("Condition expansion exceeded the step limit", "permanent");
        }
        actions.splice(index + 1, 0, ...branch.map(step => ({ ...step })));
      };

      const stepResult = await withTimeout(
        registry.run(env, null, action, execution, stepResults, expandSteps),
        registry.timeoutMs,
        `action ${action.type} timed out`
      );

      stepResults.push({ index, type: action.type, ok: true, data: stepResult });
      execution.previousSteps.push({ data: stepResult });

      // v9.1 unified audit: the action type and its target (an email
      // recipient, a topic) — never the payload.
      await recordActionLog(env, execution?.identity, `plan:${action.type}`,
        action.to || action.topic || action.query || action.location || null,
        true, { planId: plan.id, executionId });
      await recordExecutionEvent(env, executionId, "step_succeeded", {
        index,
        type: action.type
      });
    }

    await finishRun(env, run, "succeeded", { steps: stepResults }, null);
    await recordActionLog(env, execution?.identity, "plan_run", plan.id, true,
      { executionId, steps: stepResults.length });
    await recordExecutionEvent(env, executionId, "succeeded", {
      steps: stepResults.length,
      attempts: run.attempt_count + 1
    });

    if (plan.notify_on_success === 1 && !actions.some(a => a.type === "telegram_notify")) {
      await notifyRunOutcome(env, execution, plan, true);
    }
    return true;
  } catch (error) {
    const permanent = error.kind === "permanent";
    const attempts = run.attempt_count + 1;
    const exhausted = attempts >= run.max_attempts;

    // v9.1 audit: the failure is recorded (with the error class only,
    // never the payload); retries are visible as later rows.
    await recordActionLog(env, execution?.identity, "plan_run", plan.id, false,
      { executionId, error: String(error.message || error).slice(0, 160), retriable: !permanent });

    if (!permanent && !exhausted) {
      // Transient failure: retry with exponential backoff + jitter. The
      // completed steps are preserved and not repeated.
      const backoffMs =
        LIMITS.EXECUTION_BACKOFF_BASE_MS * attempts * attempts +
        Math.floor(Math.random() * 5000);
      await env.DB.prepare(
        `UPDATE automation_execution_runs
         SET status = 'queued', available_at = ?, lease_expires_at = NULL,
             last_error = ?, result_json = ?, updated_at = ?
         WHERE id = ? AND status = 'running'`
      ).bind(
        new Date(Date.now() + backoffMs).toISOString(),
        String(error.message || error).slice(0, 400),
        JSON.stringify({ steps: stepResults }),
        nowIso(),
        executionId
      ).run();
      await recordExecutionEvent(env, executionId, "retried", {
        attempt: attempts,
        backoffMs,
        error: String(error.message || error).slice(0, 200)
      });
      // The cron dispatcher's redispatch safety net re-enqueues this run
      // once the backoff time has passed.
      return true;
    }

    await finishRun(env, run, "failed", { steps: stepResults }, String(error.message || error));
    await recordExecutionEvent(env, executionId, "failed", {
      attempt: attempts,
      permanent,
      error: String(error.message || error).slice(0, 300)
    });
    await notifyRunOutcome(env, execution, plan, false, error.message);
    return true;
  }
}

export async function finishRun(env, run, status, result, error) {
  await env.DB.prepare(
    `UPDATE automation_execution_runs
     SET status = ?, completed_at = ?, result_json = ?, last_error = ?,
         lease_expires_at = NULL, updated_at = ?
     WHERE id = ? AND status = 'running'`
  ).bind(
    status,
    nowIso(),
    JSON.stringify(result),
    error ? String(error).slice(0, 500) : null,
    nowIso(),
    run.id
  ).run();
}

export async function recordExecutionEvent(env, executionId, eventType, details) {
  try {
    await env.DB.prepare(
      `INSERT INTO automation_execution_events
         (id, execution_id, event_type, details_json, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(generateId("exe"), executionId, eventType, JSON.stringify(details), nowIso()).run();
  } catch (error) {
    logError("execution.event", error, { executionId });
  }
}

/** Notifies the owner about an important execution outcome. */
export async function notifyRunOutcome(env, execution, plan, succeeded, errorMessage) {
  // Notification preferences (Phase 20): each outcome category can be
  // disabled per user. Failures are additionally recorded as alerts
  // (deduplicated per run) so they appear in the dashboard Alerts
  // center even when delivery is disabled.
  const category = succeeded ? "automation_success" : "automation_failure";
  const pref = await getNotificationPref(env, execution.identity, category);

  if (!succeeded) {
    await raiseAlert(env, "automation_failure", "critical",
      `Automation "${plan.title}" failed: ${String(errorMessage || "unknown error").slice(0, 150)}`,
      { planId: plan.id },
      `run-failed:${plan.id}:${Date.now()}`);
    await recordSystemEvent(env, "error", "execution.failed",
      `Automation run failed: ${plan.title}`, { planId: plan.id });
  }

  if (!pref) {
    return; // Suppressed by the user's notification preferences.
  }

  const text = succeeded
    ? `AUTOMATION COMPLETED\n\n"${plan.title}" finished successfully.`
    : `AUTOMATION FAILED\n\n"${plan.title}" could not complete.\n\n` +
      `Reason: ${String(errorMessage || "unknown error").slice(0, 200)}\n\n` +
      `Check /runs for details. You can retry it with /retry <run id>.`;

  try {
    await sendChannelRaw(env, execution.identity, execution.chatId, text);
  } catch (error) {
    logError("execution.notify", error, { planId: plan.id });
  }
}

export function withTimeout(promise, timeoutMs, message) {
  return Promise.race([
    promise,
    sleep(timeoutMs).then(() => {
      throw executionError(message, "transient");
    })
  ]);
}

// =====================================================================
// CRON DISPATCHER (Phase 3/4) — scheduled handler
// =====================================================================

/**
 * The Cron handler. Cloudflare invokes it on the configured schedule
 * (every 5 minutes; see wrangler.toml). All work is guarded so one
 * failure never breaks the rest of the tick:
 *
 *  1. Recover executions whose lease expired (the consumer died).
 *  2. Re-enqueue queued runs that have been available but unclaimed for
 *     a while (lost queue deliveries).
 *  3. Dispatch due schedules: claim atomically, create the execution
 *     run idempotently, advance the schedule, enqueue.
 *  4. Run the daily proactive-agent scan.
 *  5. Probabilistic retention cleanup (events, metrics, old backups).
 */
export async function scheduledHandler(event, env) {
  // v9: close stale chat windows first (summary + raw delete) so raw
  // messages never persist longer than the window limit.
  try {
    const closedWindows = await sweepStaleChatWindows(env);
    if (closedWindows > 0) {
      await recordSystemEvent(env, "info", "window.sweep",
        `Closed ${closedWindows} stale chat window(s)`, {});
    }
  } catch (error) {
    logError("window.sweep.scheduler", error);
  }

  // v9.1: bounded audit trail — actions older than 90 days are pruned.
  try {
    await pruneActionLog(env);
  } catch (error) {
    logError("action_log.prune", error);
  }
  // Bot command menu registration (idempotent, at most daily).
  await ensureBotCommands(env);

  // Quota windows: providers whose UTC-day window rolled over resume
  // automatically (idempotent; nothing to do when none are paused).
  try {
    await refreshProviderQuotas(env);
  } catch (error) {
    logError("cron.quotaRefresh", error);
  }

  // Lease recovery always runs (even during an emergency stop) so no
  // run stays stuck in 'running' forever.
  try {
    await recoverExpiredExecutionLeases(env);
  } catch (error) {
    logError("cron.leaseRecovery", error);
  }

  // Emergency stop: hold scheduling, dispatch, redispatch and monitors.
  // Held queued runs re-dispatch automatically after /resume_all.
  const emergency = await getEmergencyStop(env);
  if (!emergency.active) {
    try {
      await redispatchStaleQueuedRuns(env);
    } catch (error) {
      logError("cron.redispatch", error);
    }

    try {
      await dispatchDueSchedules(env);
    } catch (error) {
      logError("cron.dispatch", error);
    }

    try {
      await checkWebsiteMonitors(env);
    } catch (error) {
      logError("cron.monitors", error);
    }
  }

  try {
    await runProactiveScan(env);
  } catch (error) {
    logError("cron.proactive", error);
  }

  try {
    await maybeRunRetentionCleanup(env);
  } catch (error) {
    logError("cron.cleanup", error);
  }
}

/**
 * Automated cleanup (Phase 15). Runs on ~2% of cron ticks to keep the
 * tables lean without extra scheduling. User data (plans, runs,
 * memories, history) is NEVER deleted automatically — only
 * diagnostics: system events, alerts, usage metrics, provider audit
 * entries and old backups beyond their retention.
 */
export async function maybeRunRetentionCleanup(env) {
  // File retention (§13): when file_retention_days > 0, extracted file
  // text older than that is deleted (0 = keep forever, the default).
  try {
    const setting = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'file_retention_days'"
    ).first();
    const days = Number(setting?.value);
    if (Number.isFinite(days) && days > 0) {
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      await env.DB.prepare(
        "DELETE FROM document_chunks WHERE file_id IN (SELECT id FROM uploaded_files WHERE created_at < ?)"
      ).bind(cutoff).run();
      await env.DB.prepare(
        "DELETE FROM uploaded_files WHERE created_at < ?"
      ).bind(cutoff).run();
    }
  } catch (error) {
    logError("cleanup.fileRetention", error);
  }

  if (Math.random() > 0.02) return;

  const cutoffs = {
    "system_events": 30,
    "ai_usage_events": 90,
    "ai_provider_audit": 180,
    "alerts": 30
  };

  for (const [table, days] of Object.entries(cutoffs)) {
    await env.DB.prepare(
      `DELETE FROM ${table} WHERE created_at < datetime('now', '-' || ? || ' day')`
    ).bind(days).run().catch(() => {});
  }

  // Delivered alerts older than 30 days; undelivered ones are kept.
  await env.DB.prepare(
    "DELETE FROM alerts WHERE delivered_at IS NOT NULL AND created_at < datetime('now', '-30 day')"
  ).run().catch(() => {});

  // Keep the 10 most recent backups.
  await env.DB.prepare(
    `DELETE FROM backups WHERE id NOT IN (
       SELECT id FROM backups ORDER BY created_at DESC LIMIT 10)`
  ).run().catch(() => {});

  logInfo("cron.cleanup", { ranAt: nowIso() });
}

export async function recoverExpiredExecutionLeases(env) {
  const result = await env.DB.prepare(
    `UPDATE automation_execution_runs
     SET status = 'queued', available_at = ?, lease_expires_at = NULL, updated_at = ?
     WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`
  ).bind(nowIso(), nowIso(), nowIso()).run();

  if (result?.meta?.changes > 0) {
    logInfo("cron.leasesRecovered", { count: result.meta.changes });
  }
}

export async function redispatchStaleQueuedRuns(env) {
  const cutoff = new Date(Date.now() - LIMITS.RUN_REDISPATCH_AFTER_MS).toISOString();
  const rows = await env.DB.prepare(
    `SELECT id FROM automation_execution_runs
     WHERE status = 'queued' AND available_at <= ? AND updated_at < ?
     ORDER BY available_at ASC LIMIT ?`
  ).bind(nowIso(), cutoff, LIMITS.SCHEDULE_SCAN_LIMIT).all();

  for (const run of rows.results || []) {
    await enqueueExecution(env, run.id);
    await env.DB.prepare(
      "UPDATE automation_execution_runs SET updated_at = ? WHERE id = ?"
    ).bind(nowIso(), run.id).run();
  }
}

export async function enqueueExecution(env, executionId) {
  if (!env.JOB_QUEUE?.send) {
    logInfo("execution.noQueue", { executionId });
    return false;
  }
  try {
    await env.JOB_QUEUE.send({ type: "execute", executionId });
    return true;
  } catch (error) {
    logError("execution.enqueue", error, { executionId });
    return false;
  }
}

export async function dispatchDueSchedules(env) {
  const now = Date.now();
  const nowIsoValue = new Date(now).toISOString();

  const due = await env.DB.prepare(
    `SELECT id FROM automation_runtime_schedules
     WHERE status = 'active' AND next_run_at <= ?
     ORDER BY next_run_at ASC
     LIMIT ?`
  ).bind(nowIsoValue, LIMITS.SCHEDULE_SCAN_LIMIT).all();

  for (const { id } of due.results || []) {
    try {
      await dispatchSchedule(env, id, now);
    } catch (error) {
      logError("cron.dispatchSchedule", error, { scheduleId: id });
    }
  }
}

export async function dispatchSchedule(env, scheduleId, nowMs) {
  const schedule = await env.DB.prepare(
    "SELECT * FROM automation_runtime_schedules WHERE id = ?"
  ).bind(scheduleId).first();

  if (!schedule || schedule.status !== "active") return;

  const occurrenceMs = Date.parse(schedule.next_run_at);
  if (!Number.isFinite(occurrenceMs) || occurrenceMs > nowMs) return;

  const parsedConfig = safeJsonParse(schedule.schedule_config_json, {});
  const nextAtMs = nextScheduleOccurrence(
    { kind: schedule.schedule_kind, config: parsedConfig, timezone: schedule.timezone },
    occurrenceMs - 1
  );

  // Advance the schedule atomically while claiming the occurrence: the
  // conditional WHERE (live lease check) makes overlapping cron ticks
  // safe — exactly one tick wins.
  const leaseUntil = new Date(nowMs + 300000).toISOString();
  const claim = await env.DB.prepare(
    `UPDATE automation_runtime_schedules
     SET last_run_at = ?,
         next_run_at = ?,
         status = ?,
         lease_until = ?,
         updated_at = ?
     WHERE id = ? AND status = 'active' AND next_run_at = ? AND
       (lease_until IS NULL OR lease_until <= ?)`
  ).bind(
    nowIso(),
    nextAtMs === null ? null : new Date(nextAtMs).toISOString(),
    schedule.schedule_kind === "once" ? "completed" : "active",
    leaseUntil,
    nowIso(),
    scheduleId,
    schedule.next_run_at,
    nowIso()
  ).run();

  if (claim?.meta?.changes !== 1) return;

  const plan = await env.DB.prepare(
    "SELECT * FROM automation_plans WHERE id = ?"
  ).bind(schedule.plan_id).first();

  if (!plan || plan.status !== "approved") {
    // The plan was cancelled or rejected after scheduling.
    await env.DB.prepare(
      "UPDATE automation_runtime_schedules SET status = 'cancelled', updated_at = ? WHERE id = ?"
    ).bind(nowIso(), scheduleId).run();
    await planEventStatementSafe(env, schedule.plan_id, "schedule_cancelled", {
      reason: "plan is no longer approved"
    });
    return;
  }

  // Catch-up policy: a missed recurring occurrence older than the
  // grace window is skipped (no storm of catch-up runs after
  // downtime). One-time schedules are delivered up to a day late, and
  // expired after that.
  const delayMs = nowMs - occurrenceMs;
  if (schedule.schedule_kind !== "once" && delayMs > LIMITS.SCHEDULE_CATCHUP_GRACE_MS) {
    await planEventStatementSafe(env, schedule.plan_id, "missed_occurrence_skipped", {
      occurrence: schedule.next_run_at,
      delayMs
    });
    return;
  }
  if (schedule.schedule_kind === "once" && delayMs > LIMITS.MISSED_ONCE_MAX_DELAY_MS) {
    await planEventStatementSafe(env, schedule.plan_id, "one_time_expired", {
      occurrence: schedule.next_run_at
    });
    return;
  }

  // Idempotent execution creation: one run per schedule occurrence.
  const idempotencyKey = `${scheduleId}:${new Date(occurrenceMs).toISOString()}`;
  const executionId = generateId("run");
  const now = nowIso();

  try {
    const insert = await env.DB.prepare(
      `INSERT INTO automation_execution_runs
         (id, plan_id, schedule_id, platform, platform_user_id, chat_id,
          idempotency_key, action_type, action_payload_json, status,
          attempt_count, max_attempts, available_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'chain', ?, 'queued', 0, ?, ?, ?, ?)`
    ).bind(
      executionId,
      plan.id,
      scheduleId,
      plan.platform,
      plan.platform_user_id,
      plan.chat_id,
      idempotencyKey,
      plan.actions_json,
      LIMITS.EXECUTION_MAX_ATTEMPTS,
      now,
      now,
      now
    ).run();

    if (insert?.meta?.changes !== 1) {
      // Another tick already created the run for this occurrence.
      return;
    }
  } catch (error) {
    // A unique-constraint hit means the same: the occurrence is covered.
    if (!/UNIQUE|constraint/i.test(String(error?.message))) throw error;
    return;
  }

  await recordExecutionEvent(env, executionId, "created", {
    scheduleId,
    occurrence: new Date(occurrenceMs).toISOString()
  });
  await recordExecutionEvent(env, executionId, "queued", {});
  await planEventStatementSafe(env, plan.id, "execution_created", { executionId });

  await enqueueExecution(env, executionId);
}

export function planEventStatementSafe(env, planId, eventType, details) {
  return env.DB.prepare(
    `INSERT INTO automation_plan_events (id, plan_id, event_type, details_json, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).bind(generateId("ple"), planId, eventType, JSON.stringify(details), nowIso())
    .run()
    .catch(error => logError("plan.event", error, { planId }));
}

export function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// =====================================================================
// AUTOMATION MANAGEMENT (Phase 4)
// =====================================================================

export const PLAN_STATUS_LABELS = {
  awaiting_approval: "awaiting your approval",
  approved: "active",
  rejected: "rejected",
  cancelled: "cancelled",
  expired: "expired"
};

export async function handlePlansCommand(env, chatId, chatKey, arg, identity) {
  if (arg) {
    return showPlanDetails(env, chatId, arg.trim(), identity);
  }

  const rows = await env.DB.prepare(
    `SELECT id, title, status FROM automation_plans
     WHERE platform = ? AND platform_user_id = ?
     ORDER BY updated_at DESC LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, LIMITS.DASHBOARD_LIST_LIMIT).all();

  const plans = rows.results || [];

  if (!plans.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "YOUR PLANS\n\nNo automation plans yet.\n\n" +
      "Tell me naturally, for example:\n\n" +
      "1. Remind me every evening at 6 to review my tasks.\n" +
      "2. Send me a daily briefing every morning at 8."
    );
  }

  const lines = await Promise.all(plans.map(async (plan, index) => {
    const schedule = await env.DB.prepare(
      `SELECT status, next_run_at FROM automation_runtime_schedules
       WHERE plan_id = ? ORDER BY updated_at DESC LIMIT 1`
    ).bind(plan.id).first();

    const next = schedule?.status === "active" && schedule.next_run_at
      ? ` — next: ${String(schedule.next_run_at).replace("T", " ").slice(0, 16)} UTC`
      : "";
    return `${index + 1}. ${plan.title} (${PLAN_STATUS_LABELS[plan.status] || plan.status}${next}) — ${plan.id}`;
  }));

  return sendChannelMessage(
    env, identity, chatId,
    `YOUR PLANS (${plans.length} most recent)\n\n` +
    lines.join("\n") +
    "\n\nDetails: /plans <plan id>\nPause: /pause <plan id>\nResume: /resume <plan id>\nCancel: /cancel <plan id> confirm"
  );
}

export async function showPlanDetails(env, chatId, planId, identity) {
  const plan = await loadOwnedPlan(env, identity, planId);
  if (!plan) {
    return sendChannelMessage(env, identity, chatId, "Plan not found or not yours. Type /plans to list your plans.");
  }

  const schedule = await env.DB.prepare(
    `SELECT * FROM automation_runtime_schedules
     WHERE plan_id = ? ORDER BY updated_at DESC LIMIT 1`
  ).bind(plan.id).first();

  const lastRun = await env.DB.prepare(
    `SELECT status, completed_at, last_error FROM automation_execution_runs
     WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1`
  ).bind(plan.id).first();

  const trigger = safeJsonParse(plan.trigger_config_json, {});
  const actions = safeJsonParse(plan.actions_json, []);

  return sendChannelMessage(
    env, identity, chatId,
    `PLAN DETAILS\n\n` +
    `Title: ${plan.title}\n\n` +
    (plan.description ? `What it does: ${plan.description}\n\n` : "") +
    `${trigger.kind === "event" ? "Trigger" : "Schedule"}: ${describeSchedule({
      kind: trigger.kind,
      config: trigger,
      timezone: trigger.timezone || schedule?.timezone || "?"
    })}\n\n` +
    `Status: ${PLAN_STATUS_LABELS[plan.status] || plan.status}\n` +
    (schedule
      ? `Runtime schedule: ${schedule.status}` +
        (schedule.next_run_at ? `, next run ${String(schedule.next_run_at).replace("T", " ").slice(0, 16)} UTC` : "") + "\n"
      : "") +
    (lastRun
      ? `Last execution: ${lastRun.status}` +
        (lastRun.last_error ? ` (${String(lastRun.last_error).slice(0, 120)})` : "") + "\n"
      : "") +
    `Risk level: ${plan.risk_level}\n\n` +
    "Actions:\n" +
    actions.map((action, index) => `${index + 1}. ${describeAction(action)}`).join("\n") +
    `\n\nPlan id: ${plan.id}`
  );
}

/** Finds an owned plan by id prefix or by (partial) title match. */
export async function findOwnedPlanByReference(env, identity, reference) {
  const trimmed = String(reference || "").trim();
  if (!trimmed) return null;

  // Exact id first.
  const byId = await loadOwnedPlan(env, identity, trimmed);
  if (byId) return byId;

  const rows = await env.DB.prepare(
    `SELECT * FROM automation_plans
     WHERE platform = ? AND platform_user_id = ? AND title LIKE ? ESCAPE '\\'
     ORDER BY updated_at DESC LIMIT 5`
  ).bind(
    identity.platform,
    identity.platformUserId,
    `%${escapeLikePattern(trimmed)}%`
  ).all();

  const matches = rows.results || [];
  if (matches.length === 1) return matches[0];
  if (!matches.length) return null;
  return { ambiguous: matches };
}

export async function setScheduleStatusByPlan(env, identity, plan, status, eventType) {
  const now = nowIso();
  const schedule = await env.DB.prepare(
    `SELECT * FROM automation_runtime_schedules
     WHERE plan_id = ? AND status IN ('active', 'paused') ORDER BY updated_at DESC LIMIT 1`
  ).bind(plan.id).first();

  if (!schedule) {
    return { ok: false, message: "This plan has no active runtime schedule." };
  }

  let nextRunAt = schedule.next_run_at;
  if (status === "active") {
    // Recompute the next occurrence so a long-paused schedule does not
    // fire a burst of missed runs on resume.
    const config = safeJsonParse(schedule.schedule_config_json, {});
    const next = nextScheduleOccurrence(
      { kind: schedule.schedule_kind, config, timezone: schedule.timezone },
      Date.now() - 1
    );
    if (next !== null) nextRunAt = new Date(next).toISOString();
  }

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE automation_runtime_schedules SET status = ?, next_run_at = ?, updated_at = ? WHERE id = ?"
    ).bind(status, nextRunAt, now, schedule.id),
    planEventStatement(env, plan.id, eventType, { scheduleId: schedule.id, status })
  ]);

  return {
    ok: true,
    message: status === "paused"
      ? `PAUSED\n\n"${plan.title}" is paused and will not run.\n\nResume it with /resume ${plan.id}.`
      : `RESUMED\n\n"${plan.title}" is active again.` +
        (nextRunAt ? `\n\nNext run: ${nextRunAt.replace("T", " ").slice(0, 16)} UTC` : "")
  };
}

export async function handlePauseCommand(env, chatId, arg, identity) {
  const reference = await findOwnedPlanByReference(env, identity, arg);
  if (!reference) {
    return sendChannelMessage(env, identity, chatId, "Which plan? Type /plans to list your plans, then /pause <plan id>.");
  }
  if (reference.ambiguous) {
    return sendAmbiguousPlans(env, chatId, identity, reference.ambiguous);
  }

  const result = await setScheduleStatusByPlan(env, identity, reference, "paused", "schedule_paused");
  return sendChannelMessage(env, identity, chatId, result.message);
}

export async function handleResumeCommand(env, chatId, arg, identity) {
  const reference = await findOwnedPlanByReference(env, identity, arg);
  if (!reference) {
    return sendChannelMessage(env, identity, chatId, "Which plan? Type /plans to list your plans, then /resume <plan id>.");
  }
  if (reference.ambiguous) {
    return sendAmbiguousPlans(env, chatId, identity, reference.ambiguous);
  }

  const result = await setScheduleStatusByPlan(env, identity, reference, "active", "schedule_resumed");
  return sendChannelMessage(env, identity, chatId, result.message);
}

export async function handleCancelCommand(env, chatId, arg, identity) {
  const [referenceRaw, ...rest] = arg.trim().split(/\s+/);
  const confirmed = rest.join(" ").toLowerCase() === "confirm";

  const reference = await findOwnedPlanByReference(env, identity, referenceRaw);
  if (!reference) {
    return sendChannelMessage(env, identity, chatId, "Which plan? Type /plans to list your plans, then /cancel <plan id> confirm.");
  }
  if (reference.ambiguous) {
    return sendAmbiguousPlans(env, chatId, identity, reference.ambiguous);
  }

  if (!confirmed) {
    return sendChannelMessage(
      env, identity, chatId,
      `CONFIRM CANCELLATION\n\n` +
      `This will permanently stop "${reference.title}" and cancel its schedule.\n\n` +
      `To proceed, send:\n\n/cancel ${reference.id} confirm`
    );
  }

  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE automation_plans SET status = 'cancelled', updated_at = ? WHERE id = ?"
    ).bind(now, reference.id),
    env.DB.prepare(
      "UPDATE automation_runtime_schedules SET status = 'cancelled', updated_at = ? WHERE plan_id = ?"
    ).bind(now, reference.id),
    planEventStatement(env, reference.id, "cancelled", { by: "user_command" })
  ]);

  return sendChannelMessage(
    env, identity, chatId,
    `CANCELLED\n\n"${reference.title}" is cancelled and will not run again.\n\n` +
    "Existing execution history is kept (see /runs)."
  );
}

export function sendAmbiguousPlans(env, chatId, identity, plans) {
  return sendChannelMessage(
    env, identity, chatId,
    "MULTIPLE PLANS MATCH\n\n" +
    plans.map((plan, index) => `${index + 1}. ${plan.title} — ${plan.id}`).join("\n") +
    "\n\nPlease use the exact plan id."
  );
}

export async function handleRunsCommand(env, chatId, arg, identity) {
  const filter = arg.trim().toLowerCase();

  let where = "platform = ? AND platform_user_id = ?";
  const params = [identity.platform, identity.platformUserId];

  if (filter === "failed") where += " AND status = 'failed'";
  if (filter === "succeeded") where += " AND status = 'succeeded'";

  const rows = await env.DB.prepare(
    `SELECT id, plan_id, status, attempt_count, completed_at, last_error
     FROM automation_execution_runs
     WHERE ${where}
     ORDER BY created_at DESC LIMIT ?`
  ).bind(...params, LIMITS.DASHBOARD_LIST_LIMIT).all();

  const runs = rows.results || [];
  if (!runs.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "EXECUTION RUNS\n\nNo execution runs recorded yet.\n\n" +
      "Runs are created when an approved automation's schedule is due.\n\n" +
      "Filters: /runs failed or /runs succeeded"
    );
  }

  const planTitles = new Map();
  for (const run of runs) {
    if (!planTitles.has(run.plan_id)) {
      const plan = await env.DB.prepare(
        "SELECT title FROM automation_plans WHERE id = ?"
      ).bind(run.plan_id).first();
      planTitles.set(run.plan_id, plan?.title || run.plan_id);
    }
  }

  const lines = runs.map((run, index) => {
    const when = run.completed_at || "";
    const error = run.status === "failed" && run.last_error
      ? ` — ${String(run.last_error).slice(0, 100)}`
      : "";
    return `${index + 1}. [${run.status}] ${planTitles.get(run.plan_id)}` +
      (when ? ` (${when.replace("T", " ").slice(0, 16)} UTC)` : "") +
      `${error}\n   run id: ${run.id}`;
  });

  return sendChannelMessage(
    env, identity, chatId,
    `EXECUTION RUNS (${runs.length} most recent${filter ? `, filtered: ${filter}` : ""})\n\n` +
    lines.join("\n") +
    "\n\nRetry a failed run with: /retry <run id>"
  );
}

export async function handleRetryCommand(env, chatId, arg, identity) {
  const runId = arg.trim();
  if (!runId) {
    return sendChannelMessage(env, identity, chatId, "Which run? Type /runs failed, then /retry <run id>.");
  }

  const run = await env.DB.prepare(
    "SELECT * FROM automation_execution_runs WHERE id = ?"
  ).bind(runId).first();

  if (!run || run.platform !== identity.platform ||
      run.platform_user_id !== identity.platformUserId) {
    return sendChannelMessage(env, identity, chatId, "Run not found or not yours. Type /runs to list your runs.");
  }

  if (run.status !== "failed") {
    return sendChannelMessage(env, identity, chatId, `This run cannot be retried (status: ${run.status}).`);
  }

  await env.DB.prepare(
    `UPDATE automation_execution_runs
     SET status = 'queued', available_at = ?, max_attempts = max_attempts + 1,
         last_error = NULL, updated_at = ?
     WHERE id = ? AND status = 'failed'`
  ).bind(nowIso(), nowIso(), run.id).run();

  await recordExecutionEvent(env, run.id, "retried", { by: "user_command" });
  await enqueueExecution(env, run.id);

  return sendChannelMessage(
    env, identity, chatId,
    "RETRY QUEUED\n\nThe failed run was queued again. Completed steps will not be repeated."
  );
}

export async function handleSchedulesCommand(env, chatId, chatKey, identity) {
  const rows = await env.DB.prepare(
    `SELECT s.*, p.title FROM automation_runtime_schedules s
     JOIN automation_plans p ON p.id = s.plan_id
     WHERE s.platform = ? AND s.platform_user_id = ? AND s.status IN ('active', 'paused')
     ORDER BY s.next_run_at ASC LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, LIMITS.DASHBOARD_LIST_LIMIT).all();

  const schedules = rows.results || [];
  if (!schedules.length) {
    return sendChannelMessage(env, identity, chatId, "SCHEDULES\n\nNo runtime schedules yet. Approve a plan to create one (/plans).");
  }

  const lines = schedules.map((schedule, index) => {
    const next = schedule.status === "active" && schedule.next_run_at
      ? `next: ${String(schedule.next_run_at).replace("T", " ").slice(0, 16)} UTC`
      : schedule.status;
    return `${index + 1}. ${schedule.title} (${schedule.schedule_kind}, ${schedule.timezone}) — ${next}`;
  });

  return sendChannelMessage(
    env, identity, chatId,
    `SCHEDULES\n\n` +
    lines.join("\n") +
    "\n\nPause: /pause <plan id> — Resume: /resume <plan id>"
  );
}

export async function handleStatusCommand(env, chatId, chatKey, identity) {
  const counts = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM automation_plans
         WHERE platform = ? AND platform_user_id = ? AND status = 'approved') AS activePlans,
       (SELECT COUNT(*) FROM automation_plans
         WHERE platform = ? AND platform_user_id = ? AND status = 'awaiting_approval') AS pendingPlans,
       (SELECT COUNT(*) FROM automation_runtime_schedules
         WHERE platform = ? AND platform_user_id = ? AND status = 'active') AS activeSchedules,
       (SELECT COUNT(*) FROM automation_runtime_schedules
         WHERE platform = ? AND platform_user_id = ? AND status = 'paused') AS pausedSchedules,
       (SELECT COUNT(*) FROM automation_execution_runs
         WHERE platform = ? AND platform_user_id = ?
           AND created_at > ? AND status = 'succeeded') AS succeeded24h,
       (SELECT COUNT(*) FROM automation_execution_runs
         WHERE platform = ? AND platform_user_id = ?
           AND created_at > ? AND status = 'failed') AS failed24h,
       (SELECT COUNT(*) FROM user_memory
         WHERE platform = ? AND platform_user_id = ? AND active = 1) AS memories,
       (SELECT COUNT(*) FROM tasks
         WHERE platform = ? AND platform_user_id = ? AND status = 'open') AS openTasks,
       (SELECT COUNT(*) FROM goals
         WHERE platform = ? AND platform_user_id = ? AND status = 'active') AS activeGoals`
  ).bind(
    identity.platform, identity.platformUserId,
    identity.platform, identity.platformUserId,
    identity.platform, identity.platformUserId,
    identity.platform, identity.platformUserId,
    identity.platform, identity.platformUserId, new Date(Date.now() - 86400000).toISOString(),
    identity.platform, identity.platformUserId, new Date(Date.now() - 86400000).toISOString(),
    identity.platform, identity.platformUserId,
    identity.platform, identity.platformUserId,
    identity.platform, identity.platformUserId
  ).first();

  const nextRun = await env.DB.prepare(
    `SELECT next_run_at, p.title FROM automation_runtime_schedules s
     JOIN automation_plans p ON p.id = s.plan_id
     WHERE s.platform = ? AND s.platform_user_id = ? AND s.status = 'active'
     ORDER BY s.next_run_at ASC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId).first();

  return sendChannelMessage(
    env, identity, chatId,
    "SYSTEM STATUS\n\n" +
    `Active automations: ${counts?.activePlans ?? 0}\n` +
    `Awaiting approval: ${counts?.pendingPlans ?? 0}\n` +
    `Active schedules: ${counts?.activeSchedules ?? 0}\n` +
    `Paused schedules: ${counts?.pausedSchedules ?? 0}\n` +
    `Executions last 24h: ${counts?.succeeded24h ?? 0} succeeded, ${counts?.failed24h ?? 0} failed\n` +
    `Memories: ${counts?.memories ?? 0}\n` +
    `Open tasks: ${counts?.openTasks ?? 0}\n` +
    `Active goals: ${counts?.activeGoals ?? 0}\n\n` +
    (nextRun?.next_run_at
      ? `Next scheduled run: "${nextRun.title}" at ${String(nextRun.next_run_at).replace("T", " ").slice(0, 16)} UTC`
      : "No upcoming scheduled runs.") +
    "\n\nDetails: /plans — /runs — /schedules"
  );
}

/**
 * Natural-language management: "pause my morning report",
 * "show failed executions", "cancel the weekly research task".
 */
export async function handleManagementNl(env, chatId, chatKey, userText, identity) {
  const text = userText.trim();

  if (MANAGEMENT_SHOW_PATTERN.test(text)) {
    const filter = /failed|failures/i.test(text) ? "failed" : "";
    return handleRunsCommand(env, chatId, filter, identity);
  }

  const verbMatch = text.match(/^(pause|resume|cancel|stop|delete|disable|enable)\b/i);
  if (!verbMatch) {
    return handleAiMessage(env, null, chatId, chatKey, userText, identity);
  }

  const verb = verbMatch[1].toLowerCase();
  // The reference is everything after the verb, minus filler words.
  const reference = text
    .slice(verbMatch[0].length)
    .replace(/\b(my|the|a|an|please|plan|automation|schedule|task|report|briefing|reminder)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (verb === "pause") return handlePauseCommand(env, chatId, reference, identity);
  if (verb === "resume" || verb === "enable") return handleResumeCommand(env, chatId, reference, identity);
  if (verb === "cancel" || verb === "stop" || verb === "delete" || verb === "disable") {
    // Natural-language cancels always require the explicit command with
    // "confirm" — a destructive action is never taken from an implied
    // object alone.
    if (!reference) {
      return sendChannelMessage(
        env, identity, chatId,
        "Which automation should I cancel? Type /plans to see the list, then:\n\n/cancel <plan id> confirm"
      );
    }
    return handleCancelCommand(env, chatId, reference, identity);
  }

  return handleAiMessage(env, null, chatId, chatKey, userText, identity);
}

// =====================================================================
// V6 — PLATFORM SERVICES (builder v2, backups, quiet hours, skills)
// =====================================================================

// ---------------------------------------------------------------------
// Quiet hours (Phase 20): non-critical notifications are suppressed
// (still recorded as alerts); critical ones always get through.
// ---------------------------------------------------------------------

export async function getQuietHours(env, identity) {
  try {
    const row = await env.DB.prepare(
      "SELECT quiet_start, quiet_end FROM user_notification_settings WHERE platform = ? AND platform_user_id = ?"
    ).bind(identity.platform, identity.platformUserId).first();
    if (!row || !row.quiet_start || !row.quiet_end) return null;
    return { start: row.quiet_start, end: row.quiet_end };
  } catch {
    return null;
  }
}

export async function setQuietHours(env, identity, start, end) {
  const quiet = start && end ? { start, end } : { start: null, end: null };
  await env.DB.prepare(
    `INSERT INTO user_notification_settings (platform, platform_user_id, quiet_start, quiet_end, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(platform, platform_user_id) DO UPDATE SET
       quiet_start = excluded.quiet_start,
       quiet_end = excluded.quiet_end,
       updated_at = excluded.updated_at`
  ).bind(identity.platform, identity.platformUserId, quiet.start, quiet.end, nowIso()).run();
}

/** True when the current UTC time falls inside the user's quiet window. */
export function isQuietNow(quietHours, now = new Date()) {
  if (!quietHours) return false;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const parse = value => {
    const [h, m] = value.split(":").map(Number);
    return h * 60 + m;
  };
  const start = parse(quietHours.start);
  const end = parse(quietHours.end);
  if (start === end) return false;
  return start < end
    ? minutes >= start && minutes < end
    : minutes >= start || minutes < end; // window crosses midnight
}

/**
 * Delivery gate: critical alerts bypass quiet hours; everything else is
 * deferred to the dashboard (the alert row is still recorded).
 */
export async function alertDeliveryAllowed(env, identity, severity) {
  if (severity === "critical") return true;
  const quiet = await getQuietHours(env, identity);
  if (isQuietNow(quiet)) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------
// Plan versioning (Phase 21)
// ---------------------------------------------------------------------

export async function recordPlanVersion(env, plan, reason) {
  try {
    await env.DB.prepare(
      `INSERT INTO automation_plan_versions
         (id, plan_id, version, title, description, trigger_config_json, actions_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      generateId("pv"),
      plan.id,
      plan.version || 1,
      plan.title,
      plan.description,
      plan.trigger_config_json,
      plan.actions_json,
      nowIso()
    ).run();
    await env.DB.prepare(
      "UPDATE automation_plans SET version = version + 1 WHERE id = ?"
    ).bind(plan.id).run();
    await planEventStatementSafe(env, plan.id, "version_saved", { reason });
  } catch (error) {
    logError("plan.version", error, { planId: plan.id });
  }
}

// ---------------------------------------------------------------------
// Built-in skill registry helpers (Phase 38)
//
// Skills are trusted, code-registered automation templates — never
// uploaded code. A skill's action_json is validated against the ACTION_
// REGISTRY before it can become a plan (see createPlanFromSkill).
// ---------------------------------------------------------------------

export async function listSkills(env) {
  const rows = await env.DB.prepare(
    "SELECT id, name, description, version, risk_level, enabled, required_integrations_json FROM skills ORDER BY name"
  ).all();
  return (rows.results || []).map(skill => ({
    ...skill,
    requiredIntegrations: safeJsonParse(skill.required_integrations_json, [])
  }));
}

export async function setSkillEnabled(env, skillName, enabled) {
  const result = await env.DB.prepare(
    "UPDATE skills SET enabled = ? WHERE name = ?"
  ).bind(enabled ? 1 : 0, skillName).run();
  if (result?.meta?.changes === 0) {
    return { ok: false, error: `No skill named "${skillName}" exists.` };
  }
  await recordSecurityEvent(env, "skill_toggled", { skillName, enabled });
  return { ok: true };
}

/**
 * Creates an awaiting-approval plan from an enabled built-in skill
 * (the skill system's "install": a validated template instantiation —
 * no arbitrary code is ever executed).
 */
export async function createPlanFromSkill(env, identity, chatId, skillName, trigger) {
  const skill = await env.DB.prepare(
    "SELECT * FROM skills WHERE name = ? AND enabled = 1"
  ).bind(skillName).first();
  if (!skill) {
    return { ok: false, error: `Skill "${skillName}" does not exist or is disabled. See /skills.` };
  }

  const actionSpec = safeJsonParse(skill.action_json, {});
  if (!Array.isArray(actionSpec.actions) || !actionSpec.actions.length) {
    return { ok: false, error: `Skill "${skillName}" has no actions defined.` };
  }

  // Skills drive report_generate/research_run/backup_create — they use
  // the standard plan validation (server-side action registry).
  const validation = await validatePlanDraft({
    title: skillName,
    description: skill.description,
    trigger: trigger || { kind: "daily", time: "08:00", timezone: "Asia/Kolkata" },
    actions: actionSpec.actions,
    riskLevel: skill.risk_level,
    notifyOnSuccess: true
  }, env, null);

  if (!validation.ok) {
    return { ok: false, error: `Skill failed server-side validation: ${validation.errors.join(" ")}` };
  }

  const plan = validation.plan;
  const planId = generateId("pln");
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO automation_plans
         (id, platform, platform_user_id, chat_id, title, description,
          trigger_type, trigger_config_json, actions_json,
          required_integrations_json, missing_info_json, risk_level,
          status, approval_token, approval_expires_at, notify_on_success,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'schedule', ?, ?, '[]', '[]', ?, 'awaiting_approval', NULL, NULL, 1, ?, ?)`
    ).bind(
      planId, identity.platform, identity.platformUserId, chatId,
      plan.title, plan.description,
      JSON.stringify(plan.trigger), JSON.stringify(plan.actions),
      plan.riskLevel, now, now
    ),
    planEventStatement(env, planId, "created", { by: "skill", skill: skillName })
  ]);

  return {
    ok: true,
    planId,
    message: `Automation "${plan.title}" created from the "${skillName}" skill and is awaiting your approval (it runs nothing until then).`
  };
}

// ---------------------------------------------------------------------
// Backup restore (Phase 19) — merge mode, explicit confirmation only
// ---------------------------------------------------------------------

/**
 * Restore preview: what a backup contains and what would be restored.
 * Read-only, no confirmation needed.
 */
export async function backupRestorePreview(env, backupId) {
  const backup = await env.DB.prepare(
    "SELECT id, created_at, kind, size_bytes, verified, status, data_json FROM backups WHERE id = ?"
  ).bind(backupId).first();
  if (!backup) return { ok: false, error: "Backup not found." };

  const data = safeJsonParse(backup.data_json, null);
  if (!data || data.version !== 5) {
    return { ok: false, error: "Backup could not be parsed or has an unsupported version." };
  }

  return {
    ok: true,
    backup: {
      id: backup.id,
      createdAt: backup.created_at,
      verified: backup.verified === 1,
      sizeBytes: backup.size_bytes
    },
    counts: data.counts,
    restoreBehavior: [
      "Automation plans are restored as AWAITING APPROVAL — nothing starts running until you approve it.",
      "Memories, goals, tasks and research reports are merged (existing entries are never overwritten).",
      "Settings and knowledge metadata are merged.",
      "API keys, dashboard sessions and security events are never present in backups and cannot be restored."
    ]
  };
}

/**
 * Confirmed restore (merge semantics, safety-first):
 *  - plans → awaiting_approval (schedules are only created on approval)
 *  - memories → upsert by (platform, user, memory_key)
 *  - goals/tasks → insert only when no same-title row exists
 *  - research reports → insert with new ids (history preserved)
 *  - settings → upsert
 *  Never touches credentials, sessions or security events.
 */
export async function restoreBackup(env, backupId, actor) {
  const backup = await env.DB.prepare(
    "SELECT id, data_json, verified, status FROM backups WHERE id = ?"
  ).bind(backupId).first();
  if (!backup) return { ok: false, error: "Backup not found." };
  if (backup.verified !== 1) {
    return { ok: false, error: "Only verified backups can be restored." };
  }

  const data = safeJsonParse(backup.data_json, null);
  if (!data || data.version !== 5) {
    return { ok: false, error: "Backup data is invalid." };
  }

  const stats = { plans: 0, memories: 0, goals: 0, tasks: 0, research: 0, settings: 0 };

  for (const plan of data.data.plans || []) {
    try {
      const existing = await env.DB.prepare(
        "SELECT id FROM automation_plans WHERE id = ?"
      ).bind(plan.id).first();
      if (existing) continue;
      await env.DB.prepare(
        `INSERT INTO automation_plans
           (id, platform, platform_user_id, chat_id, title, description,
            trigger_type, trigger_config_json, actions_json, required_integrations_json,
            missing_info_json, risk_level, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, 'awaiting_approval', ?, ?)`
      ).bind(
        plan.id, plan.platform, plan.platform_user_id, plan.chat_id,
        plan.title, plan.description, plan.trigger_type || "schedule",
        plan.trigger_config_json, plan.actions_json,
        plan.risk_level || "medium", nowIso(), nowIso()
      ).run();
      stats.plans += 1;
    } catch (error) {
      logError("restore.plan", error, { planId: plan.id });
    }
  }

  for (const memory of data.data.memories || []) {
    try {
      // user_memory has no unique constraint on (platform, user, key):
      // merge = update-in-place or insert, never duplicate.
      const existing = await env.DB.prepare(
        `SELECT id FROM user_memory
         WHERE platform = ? AND platform_user_id = ? AND memory_key = ?`
      ).bind(memory.platform, memory.platform_user_id, memory.memory_key).first();

      if (existing) {
        await env.DB.prepare(
          `UPDATE user_memory
           SET memory_value = ?, active = 1, updated_at = ?
           WHERE id = ?`
        ).bind(memory.memory_value, nowIso(), existing.id).run();
      } else {
        await env.DB.prepare(
          `INSERT INTO user_memory
             (id, platform, platform_user_id, category, memory_key, memory_value,
              source, confidence, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).bind(
          generateId("mem"), memory.platform, memory.platform_user_id,
          memory.category || "fact", memory.memory_key, memory.memory_value,
          memory.source || "backup_restore", memory.confidence ?? 0.9,
          nowIso(), nowIso()
        ).run();
      }
      stats.memories += 1;
    } catch (error) {
      logError("restore.memory", error, { key: memory.memory_key });
    }
  }

  for (const [table, statKey] of [["goals", "goals"], ["tasks", "tasks"]]) {
    for (const row of data.data[table] || []) {
      try {
        const existing = await env.DB.prepare(
          `SELECT id FROM ${table} WHERE platform = ? AND platform_user_id = ? AND title = ?`
        ).bind(row.platform, row.platform_user_id, row.title).first();
        if (existing) continue;
        const columns = Object.keys(row).filter(key =>
          !["id", "created_at", "updated_at"].includes(key));
        await env.DB.prepare(
          `INSERT INTO ${table} (id, ${columns.join(", ")}, created_at, updated_at)
           VALUES (?, ${columns.map(() => "?").join(", ")}, ?, ?)`
        ).bind(
          generateId(table === "goals" ? "goal" : "task"),
          ...columns.map(key => row[key]),
          nowIso(), nowIso()
        ).run();
        stats[statKey] += 1;
      } catch (error) {
        logError(`restore.${table}`, error);
      }
    }
  }

  for (const report of data.data.research || []) {
    try {
      await env.DB.prepare(
        `INSERT INTO research_reports
           (id, platform, platform_user_id, chat_id, topic, query_json, providers_used_json,
            sources_json, report, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        generateId("res"), report.platform, report.platform_user_id, report.chat_id,
        report.topic, report.query_json || "[]", report.providers_used_json || "[]",
        report.sources_json || "[]", report.report, report.status || "completed",
        nowIso()
      ).run();
      stats.research += 1;
    } catch (error) {
      logError("restore.research", error);
    }
  }

  for (const setting of data.data.settings || []) {
    try {
      await env.DB.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).bind(setting.key, setting.value, nowIso()).run();
      stats.settings += 1;
    } catch {
      // settings merge is best effort
    }
  }

  await recordSecurityEvent(env, "backup_restored", { backupId, actor, stats });
  await recordSystemEvent(env, "warn", "backup.restored",
    "Backup restored (merge mode)", { backupId, stats });
  await raiseAlert(env, "backup_restored", "warning",
    `A backup was restored (plans: ${stats.plans} as awaiting approval, memories: ${stats.memories}, goals: ${stats.goals}, tasks: ${stats.tasks}).`,
    { backupId }, null);

  return {
    ok: true,
    stats,
    message: `Restore complete: ${stats.plans} plans (awaiting approval), ${stats.memories} memories, ${stats.goals} goals, ${stats.tasks} tasks, ${stats.research} research reports. No plan runs until you approve it.`
  };
}

// ---------------------------------------------------------------------
// Multi-agent registry (Phase 33)
//
// Formalizes the specialized agents that already exist in the pipeline.
// Every agent has a defined role, allowed tools, permissions and a
// model budget; none of them can grant itself permissions or loop
// unrestricted — the orchestrator (intent detection) delegates, agents
// never call each other.
// ---------------------------------------------------------------------

export const AGENTS = [
  {
    id: "assistant",
    name: "Personal Assistant",
    role: "Conversation, context, memory retrieval and everyday answers.",
    tools: ["memory", "knowledge", "history"],
    permissions: ["read:user_data"],
    modelBudgetPerRequest: 1,
    status: "active"
  },
  {
    id: "research",
    name: "Research Agent",
    role: "Multi-step research: query planning, source collection, cited synthesis.",
    tools: ["research_providers", "knowledge"],
    permissions: ["read:web_sources"],
    modelBudgetPerRequest: LIMITS.AGENT_MAX_MODEL_CALLS,
    status: "active"
  },
  {
    id: "automation",
    name: "Automation Agent",
    role: "Natural-language automation planning with risk classification and approval gating.",
    tools: ["action_registry"],
    permissions: ["propose:plans"],
    modelBudgetPerRequest: 1,
    status: "active"
  },
  {
    id: "productivity",
    name: "Productivity Agent",
    role: "Briefings, evening summaries and weekly reviews from real data only.",
    tools: ["tasks", "goals", "schedules"],
    permissions: ["read:user_data"],
    modelBudgetPerRequest: 2,
    status: "active"
  },
  {
    id: "knowledge",
    name: "Knowledge Agent",
    role: "Knowledge base storage, search and knowledge-graph extraction.",
    tools: ["knowledge", "graph"],
    permissions: ["read:user_data", "write:knowledge"],
    modelBudgetPerRequest: 2,
    status: "active"
  },
  {
    id: "document",
    name: "Document Agent",
    role: "File extraction, chunking and grounded document Q&A.",
    tools: ["files"],
    permissions: ["read:user_files"],
    modelBudgetPerRequest: 1,
    status: "active"
  },
  {
    id: "vision",
    name: "Vision Agent",
    role: "Image understanding through vision-capable models only.",
    tools: ["vision"],
    permissions: ["read:user_images"],
    modelBudgetPerRequest: 1,
    status: "active"
  },
  {
    id: "monitoring",
    name: "Monitoring Agent",
    role: "Proactive scan, failure detection and improvement suggestions.",
    tools: ["executions", "schedules"],
    permissions: ["read:system", "suggest:actions"],
    modelBudgetPerRequest: 1,
    status: "active"
  }
];

