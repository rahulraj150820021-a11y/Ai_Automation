/**
 * Personal Automation Hub — Cloudflare Worker
 *
 * Upgraded with persistent AI memory:
 *  - Persistent conversation history (conversation_messages)
 *  - Long-term user memory with audit trail (user_memory, memory_audit)
 *  - Rolling conversation summaries (conversation_summaries)
 *  - Telegram memory commands (/remember, /memory, /forget, /clear_memory, /history)
 *  - Interactive Telegram dashboard (/menu) with inline keyboards and
 *    callback query handling (Home, AI Chat, Memory, Automations,
 *    Schedules, Jobs, History, Settings, Help)
 *  - Webhook idempotency with a processing lease (processed_updates):
 *    an update is only marked done after its response succeeded, and
 *    failed or crashed deliveries are retried or reclaimed, never
 *    silently lost
 *  - Explicit lexicographically sortable ids for every insert into the
 *    TEXT-primary-key memory tables (legacy NULL-id rows are handled
 *    safely; schema-upgrades.sql backfills them)
 *  - D1-backed per-user and global rate limiting (in-memory fallback)
 *  - Idempotent queue consumer for JOB_QUEUE with a documented
 *    message schema
 *
 * The existing architecture is fully preserved: Telegram webhook with secret
 * validation, Groq integration (openai/gpt-oss-120b by default, optionally
 * GROQ_MODEL), D1, Cloudflare Queues, professional plain-text Telegram
 * formatting, message chunking, the /health endpoint and all existing
 * secrets, tables and automation infrastructure.
 *
 * All tunable limits are collected in the exported LIMITS object.
 */

export { LIMITS } from "./src/core.js";

import { decideRoute, executeRoutedTool } from "./src/router.js";
import {
  getChatWindowState, closeChatWindow, sweepStaleChatWindows,
  MEMORY_DISCIPLINE, validateMemoryValue
} from "./src/context-window.js";
import { detectIntent, generateDataReport, isTtsConfigured } from "./src/agent.js";
import { ACTION_REGISTRY, TOOL_CATALOG_META, describeSchedule, executionError, extractJsonObject, handleEventsListCommand, handleInboundEventRequest, handleQueueBatch, isAdapterEnabled, isValidTimezone, localFields, localToUtcMs, nextScheduleOccurrence, normalizeEventTrigger, normalizeScheduleFromTrigger, payloadMatchesTrigger, plannerSystemPrompt, processQueueMessage, scheduledHandler, validatePlanDraft, listEventPlans, dispatchInboundEvent } from "./src/automation.js";
import { buildAgentActivity } from "./src/commands.js";
import { GROQ_MODEL_PATTERN, LIMITS, REQUIRED_IDEMPOTENCY_TABLES, REQUIRED_INDEXES, REQUIRED_MEMORY_TABLES, REQUIRED_SECRETS, REQUIRED_TABLES, REQUIRED_V4_TABLES, logError, nowIso, recordActionLog, pruneActionLog } from "./src/core.js";
import { handleDashboardRequest } from "./src/dashboard.js";
import { chunkDocumentText, extractFileText, extractPdfText, inflateRaw, parseZip } from "./src/files-engine.js";
import { addCredential, buildChatRequest, callProviderChat, decryptSecret, deleteCredential, encryptSecret, getRoutingConfig, isEncryptionConfigured, isFreeOnlyStrict, isOperator, keyTestResultLabel, maskApiKey, modelPriceClass, normalizeChatResponse, parseOperatorIds, previewNextCredential, providerKind, raiseAlert, resolveGroqModel, resolveVisionModel, SELECTABLE_PROVIDER_KINDS, selectCredential, setCredentialStatus, testCredential, updateRoutingConfig } from "./src/gateway.js";
import { GOOGLE_TOOL_ACTIONS, GOOGLE_TOOL_DEFS, GOOGLE_TOOL_SETUP_HINT, disconnectGoogleAccount, googleApiCall, googleConnectionHealth, handleGoogleOAuthCallback, listGoogleAccounts, resolveGoogleAccount, startGoogleOAuth, tryGoogleNative } from "./src/google.js";
import { PROVIDER_QUOTA, assertSafeExternalUrl, getEmergencyStop, refreshProviderQuotas, searxngSearch, fetchScreenshotFromService, BROWSER_ACTION_LIMITS, fetchBrowserActionFromService, handleBrowserCommand, validateBrowserSteps
} from "./src/hardening.js";
import { INTEGRATION_TOOL_DEFS, addIntegration, checkIntegrationHealth, deleteIntegration, fetchWeather, integrationCredentials, listIntegrations } from "./src/integrations.js";
import { extractKnowledgeGraph } from "./src/memory.js";
import { extractReportClaims, distinctiveTerms, factCheckBlock, researchProviders, runResearchPipeline, verifyReportClaims, withFactCheck } from "./src/research.js";
import { handleTelegram, handleWhatsAppWebhook, isWhatsAppEnabled } from "./src/telegram.js";

// =====================================================================
// WORKER ENTRY
// =====================================================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === "/health") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET" }
        });
      }
      return healthCheck(env);
    }

    // Telegram webhook
    if (url.pathname === "/telegram") {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "POST" }
        });
      }
      return handleTelegram(request, env, ctx);
    }

    // WhatsApp Business Cloud API webhook (404 until configured).
    if (url.pathname === "/whatsapp") {
      return handleWhatsAppWebhook(request, env, ctx);
    }

    // External event webhook (v9.2): POST /events/<token>?event=<name>
    // dispatches approved event-triggered plans. Token-authenticated,
    // constant-time compared, payload-capped; never echoes the token.
    if (url.pathname.startsWith("/events/")) {
      return handleInboundEventRequest(request, env);
    }

    // Google OAuth callback (single-use state is the proof; no session).
    if (url.pathname === "/dashboard/oauth/google/callback") {
      return handleGoogleOAuthCallback(env, request);
    }

    // Web dashboard (session-link protected).
    if (url.pathname === "/dashboard" || url.pathname === "/dashboard/" ||
        url.pathname.startsWith("/dashboard/api/")) {
      return handleDashboardRequest(request, env, ctx);
    }

    return new Response("Not Found", { status: 404 });
  },

  /**
   * Cloudflare Queues consumer for the JOB_QUEUE binding. Only active
   * once a consumer is configured for the queue (see DEPLOYMENT.md);
   * without it this handler is never invoked. Processing is idempotent
   * via the queue_dedupe table, unknown message types are acknowledged
   * and logged, and failures are retried with a bounded delay.
   */
  async queue(batch, env, ctx) {
    return handleQueueBatch(batch, env, ctx);
  },

  /**
   * Cron Triggers entry point (every 5 minutes; see wrangler.toml).
   * Dispatches due schedules, recovers expired execution leases,
   * re-dispatches lost queue deliveries and runs the daily proactive
   * scan. Every step is guarded, so one failure never breaks the tick.
   */
  async scheduled(event, env, ctx) {
    const run = scheduledHandler(event, env)
      // v12: retention cleanup piggybacks on the daily cron trigger.
      // Self-guarding (durable ~20h marker; double-runs are harmless
      // because the deletes are idempotent), and never throws into the
      // automation tick.
      .then(async () => {
        try {
          const last = await env.DB.prepare(
            `SELECT created_at FROM system_events
             WHERE scope = 'retention.cleanup'
               AND created_at > datetime('now', '-20 hours') LIMIT 1`
          ).first();
          if (!last) {
            const { runRetentionCleanup } = await import("./src/retention.js");
            await runRetentionCleanup(env, { actor: "cron" });
          }
        } catch (error) {
          console.error(JSON.stringify({ level: "error", scope: "retention.schedule", name: "RetentionPolicyError", message: String(error?.message || error) }));
        }
      })
      .catch(() => {});
    if (ctx?.waitUntil) {
      ctx.waitUntil(run);
      return;
    }
    await run;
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

    // Optional GROQ_MODEL override: validated shape only, never a value
    // that could leak configuration details.
    const model = env.GROQ_MODEL;
    if (model !== undefined && model !== null && model !== "" &&
        !(typeof model === "string" && GROQ_MODEL_PATTERN.test(model))) {
      return Response.json({
        ok: false,
        service: "personal-automation-hub",
        error: "GROQ_MODEL is malformed; remove it or set a valid model id"
      }, {
        status: 503
      });
    }

    const missingIdempotencyTables = REQUIRED_IDEMPOTENCY_TABLES.filter(
      name => !existing.has(name)
    );

    // Tables added by the latest migration: persistent rate limiting and
    // queue-message dedupe. The worker degrades gracefully without them,
    // but /health reports the migration state.
    const missingAddonTables = ["rate_limit_counters", "queue_dedupe"].filter(
      name => !existing.has(name)
    );

    // Hot-path indexes (see schema-upgrades.sql). The unique summary
    // index is functionally required by the summary upsert.
    const indexRows = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='index'"
    ).all();
    const existingIndexes = new Set((indexRows.results || []).map(row => row.name));
    const missingIndexes = REQUIRED_INDEXES.filter(name => !existingIndexes.has(name));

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

    // v4 platform tables. The optional user_memory tracking columns are
    // reported separately (see DATABASE.md for the guarded procedure).
    const missingV4Tables = REQUIRED_V4_TABLES.filter(name => !existing.has(name));

    // v5 AI control center tables.
    const REQUIRED_V5_TABLES = [
      "ai_providers",
      "ai_api_credentials",
      "ai_routing_config",
      "ai_usage_events",
      "ai_provider_audit",
      "system_events",
      "alerts",
      "notification_preferences",
      "security_events",
      "backups",
      "settings"
    ];
    const missingV5Tables = REQUIRED_V5_TABLES.filter(name => !existing.has(name));

    // v6 platform tables (free AI OS).
    const REQUIRED_V6_TABLES = [
      "automation_plan_versions",
      "voice_settings",
      "user_notification_settings",
      "uploaded_files",
      "document_chunks",
      "knowledge_entities",
      "knowledge_relationships",
      "skills"
    ];
    const missingV6Tables = REQUIRED_V6_TABLES.filter(name => !existing.has(name));

    // The router reports its live state when the tables exist.
    let aiRouting;
    try {
      const config = await getRoutingConfig(env);
      const eligible = await env.DB.prepare(
        `SELECT COUNT(*) AS c FROM ai_api_credentials
         WHERE enabled = 1 AND status IN ('valid', 'untested')
           AND (rate_limit_reset_at IS NULL OR rate_limit_reset_at <= ?)`
      ).bind(nowIso()).first();
      aiRouting = {
        autoRotation: config.autoRotationEnabled ? "enabled" : "disabled",
        strategy: config.strategy,
        eligibleKeys: eligible?.c ?? 0,
        legacySecret: env.GROQ_API_KEY ? "configured (fallback)" : "missing"
      };
    } catch {
      aiRouting = missingV5Tables.length ? "missing" : "unavailable";
    }

    let memoryTrackingColumns = "verified";
    if (!missingMemoryTables.length) {
      try {
        await env.DB.prepare("SELECT last_used_at FROM user_memory LIMIT 1").all();
      } catch {
        memoryTrackingColumns = "optional (not applied — see DATABASE.md)";
      }
    }

    const checks = {
      database: "connected",
      databaseTables: missingTables.length ? "missing" : "verified",
      memoryTables: missingMemoryTables.length ? "missing" : "verified",
      webhookIdempotency,
      indexes: missingIndexes.length ? "missing" : "verified",
      rateLimiting: missingAddonTables.includes("rate_limit_counters")
        ? "degraded (in-memory only)"
        : "verified",
      queueConsumer: missingAddonTables.includes("queue_dedupe")
        ? "degraded"
        : "verified",
      queue: env.JOB_QUEUE?.send ? "configured" : "missing",
      secrets: missingSecrets.length ? "missing" : "configured",

      // v4 platform subsystems
      automationPlanning: missingV4Tables.includes("automation_plans") ||
        missingV4Tables.includes("automation_plan_events")
        ? "missing"
        : "verified",
      executionEngine: missingV4Tables.includes("automation_execution_runs") ||
        missingV4Tables.includes("automation_execution_events") ||
        missingV4Tables.includes("automation_runtime_schedules")
        ? "missing"
        : (env.JOB_QUEUE?.send ? "verified" : "degraded (queue missing)"),
      // Cron Triggers cannot be verified from runtime; the scheduled
      // handler exists and reports this honestly.
      scheduler: "implemented (verify the cron trigger in wrangler.toml)",
      goalsTasks: missingV4Tables.includes("goals") || missingV4Tables.includes("tasks")
        ? "missing"
        : "verified",
      knowledgeBase: missingV4Tables.includes("knowledge_documents") ? "missing" : "verified",
      researchStorage: missingV4Tables.includes("research_reports") ? "missing" : "verified",
      proactiveAgent: missingV4Tables.includes("agent_suggestions") ? "missing" : "verified",
      webDashboard: missingV4Tables.includes("dashboard_sessions") ? "missing" : "verified",
      aiUsageMetrics: missingV4Tables.includes("ai_usage") ? "missing" : "verified",
      memoryTrackingColumns,

      // v5 AI control center and platform services
      aiControlCenter: missingV5Tables.length ? "missing" : "verified",
      credentialEncryption: isEncryptionConfigured(env)
        ? "configured (AES-256-GCM)"
        : "not configured (dashboard key storage disabled; legacy secret path only)",
      aiRouting,
      systemMonitoring: missingV5Tables.includes("system_events") ? "missing" : "verified",
      alerting: missingV5Tables.includes("alerts") ? "missing" : "verified",
      backups: missingV5Tables.includes("backups") ? "missing" : "verified",
      operatorRestriction: parseOperatorIds(env).length
        ? "configured"
        : "not set (any dashboard user can manage keys — see SECURITY.md)",

      // v8 integrations
      googleOauth: (await env.DB.prepare(
        "SELECT COUNT(*) AS c FROM google_oauth_accounts WHERE status = 'connected'"
      ).first().catch(() => ({ c: 0 }))).c > 0
        ? "connected (native Google Workspace active)"
        : (env.GOOGLE_OAUTH_CLIENT_ID ? "configured, no account connected" : "not configured"),
      integrations: (await env.DB.prepare(
        "SELECT COUNT(*) AS c FROM integrations WHERE status = 'connected'"
      ).first().catch(() => ({ c: 0 }))).c,

      // v7 production hardening
      emergencyStop: (await getEmergencyStop(env)).active
        ? "ACTIVE — all AI work and automations are paused (/resume_all to release)"
        : "inactive",
      providerQuotaEngine: {
        configured: (await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM ai_providers WHERE daily_request_limit IS NOT NULL OR daily_token_limit IS NOT NULL"
        ).first().catch(() => ({ c: 0 }))).c,
        paused: (await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM ai_providers WHERE quota_state = 'exhausted'"
        ).first().catch(() => ({ c: 0 }))).c,
        safetyMargin: (() => {
          const configured = Number(env.PROVIDER_QUOTA_SAFETY_MARGIN);
          return Number.isFinite(configured) && configured > 0 && configured <= 1
            ? configured : PROVIDER_QUOTA.SAFETY_MARGIN;
        })()
      },
      webTools: {
        pageExtraction: "implemented (direct fetch + Jina Reader fallback, SSRF-guarded)",
        websiteMonitoring: "implemented (/monitor, scheduler-checked)",
        screenshots: "blocked without SCREENSHOT_API_URL (see TOOLS docs)"
      },

      // v6 free AI OS
      freeOnlyGateway: isFreeOnlyStrict(env)
        ? "strict (paid providers excluded from routing)"
        : "off (FREE_ONLY_STRICT=false)",
      circuitBreakers: "implemented (3 failures → 60s cooldown, half-open probes)",
      voiceAssistant: {
        transcription: "configured (Groq Whisper free tier)",
        tts: isTtsConfigured(env)
          ? "configured (self-hosted endpoint)"
          : "not configured — text replies (free self-hosted TTS optional, see VOICE.md)"
      },
      fileIntelligence: missingV6Tables.includes("uploaded_files")
        ? "missing"
        : "implemented (PDF/DOCX/XLSX/TXT/CSV/JSON/MD, local extraction)",
      imageIntelligence: resolveVisionModel(env)
        ? `configured (${resolveVisionModel(env)})`
        : "not configured (images refused honestly — never sent to text-only models)",
      knowledgeGraph: missingV6Tables.includes("knowledge_entities")
        ? "missing"
        : "verified (traceable sources)",
      skillRegistry: missingV6Tables.includes("skills")
        ? "missing"
        : `verified (built-in skills seeded)`,
      ...(!missingV6Tables.length ? {} : { missingV6Tables }),

      // Optional integrations: configured is deliberately NOT
      // "verified" — a secret's existence proves nothing about the
      // external service.
      researchProviders: {
        tavily: env.TAVILY_API_KEY ? "configured (not verified)" : "not configured",
        rss: String(env.RESEARCH_RSS_FEEDS || "").trim()
          ? "configured (not verified)"
          : "not configured"
      },
      whatsapp: isWhatsAppEnabled(env) ? "configured (not verified)" : "not configured",
      driveAdapter: isAdapterEnabled(env)
        ? "enabled (contract verification required)"
        : "configured (actions disabled)"
    };

    const ok =
      missingSecrets.length === 0 &&
      missingTables.length === 0 &&
      missingMemoryTables.length === 0 &&
      missingIdempotencyTables.length === 0 &&
      missingIdempotencyColumns.length === 0 &&
      missingAddonTables.length === 0 &&
      missingIndexes.length === 0 &&
      missingV4Tables.length === 0 &&
      missingV5Tables.length === 0 &&
      missingV6Tables.length === 0 &&
      !!env.JOB_QUEUE?.send;

    return Response.json({
      ok,
      service: "personal-automation-hub",
      model: resolveGroqModel(env),
      checks,
      ...(missingSecrets.length ? { missingSecrets } : {}),
      ...(missingTables.length ? { missingTables } : {}),
      ...(missingMemoryTables.length ? { missingMemoryTables } : {}),
      ...(missingIdempotencyTables.length ? { missingIdempotencyTables } : {}),
      ...(missingIdempotencyColumns.length ? { missingIdempotencyColumns } : {}),
      ...(missingAddonTables.length ? { missingAddonTables } : {}),
      ...(missingIndexes.length ? { missingIndexes } : {}),
      ...(missingV4Tables.length ? { missingV4Tables } : {}),
      ...(missingV5Tables.length ? { missingV5Tables } : {}),
      ...(missingV6Tables.length ? { missingV6Tables } : {})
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
// TEST EXPORTS — used only by the local test suite (local-tests/).
// The Cloudflare deployment imports only the default export.
// =====================================================================

// ---------------------------------------------------------------------
// V8 registry merge: Google tools (native OAuth, approval-gated by
// risk) + integration tools + keyless weather. Registered tools only —
// the model can never execute code, SQL or shell commands.
// ---------------------------------------------------------------------
for (const [name, spec] of Object.entries(GOOGLE_TOOL_ACTIONS)) {
  const def = GOOGLE_TOOL_DEFS[name];
  if (!def?.runNative) continue;
  ACTION_REGISTRY[name] = {
    risk: spec.risk,
    integration: "google",
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    validate: spec.validate,
    async run(env, ctx, action, execution) {
      const identity = execution?.identity;
      if (!identity) throw executionError("execution context missing", "permanent");
      const native = await tryGoogleNative(env, identity, name, action);
      if (native.handled) return native.result;
      throw executionError(GOOGLE_TOOL_SETUP_HINT, "permanent");
    }
  };
  TOOL_CATALOG_META[name] = { name: `Google ${name.replace(/_/g, " ")}`, category: "google" };
}
for (const [name, def] of Object.entries(INTEGRATION_TOOL_DEFS)) {
  ACTION_REGISTRY[name] = def;
  TOOL_CATALOG_META[name] = {
    name: def.integration ? `${def.integration} ${name.replace(/_/g, " ")}` : `Weather ${name.replace(/_/g, " ")}`,
    category: def.integration || "web"
  };
}

export const TEST_EXPORTS = {
  detectIntent,
  isValidTimezone,
  localToUtcMs,
  localFields,
  nextScheduleOccurrence,
  normalizeScheduleFromTrigger,
  describeSchedule,
  extractJsonObject,
  validatePlanDraft,
  researchProviders,
  isAdapterEnabled,
  // V5 — AI provider control center
  isEncryptionConfigured,
  encryptSecret,
  decryptSecret,
  maskApiKey,
  selectCredential,
  getRoutingConfig,
  addCredential,
  testCredential,
  deleteCredential,
  setCredentialStatus,
  previewNextCredential,
  isOperator,
  keyTestResultLabel,
  // V6 — file intelligence engine
  extractFileText,
  raiseAlert,
  extractKnowledgeGraph,
  // V8 — Google OAuth + integrations
  startGoogleOAuth,
  handleGoogleOAuthCallback,
  listGoogleAccounts,
  resolveGoogleAccount,
  disconnectGoogleAccount,
  googleConnectionHealth,
  googleApiCall,
  GOOGLE_TOOL_DEFS,
  tryGoogleNative,
  addIntegration,
  listIntegrations,
  deleteIntegration,
  checkIntegrationHealth,
  integrationCredentials,
  fetchWeather,
  buildAgentActivity,
  plannerSystemPrompt,
  generateDataReport,
  // V9 — router + context windows
  decideRoute,
  executeRoutedTool,
  getChatWindowState,
  closeChatWindow,
  sweepStaleChatWindows,
  MEMORY_DISCIPLINE,
  validateMemoryValue,
  recordActionLog,
  pruneActionLog,
  searxngSearch,
  fetchScreenshotFromService,
  // V7 — production hardening
  getEmergencyStop,
  refreshProviderQuotas,
  selectCredential,
  assertSafeExternalUrl,
  runResearchPipeline,
  processQueueMessage,
  ACTION_REGISTRY,
  chunkDocumentText,
  parseZip,
  inflateRaw,
  extractPdfText,
  // V9.2 — provider-native adapters + cost routing
  providerKind,
  buildChatRequest,
  normalizeChatResponse,
  modelPriceClass,
  SELECTABLE_PROVIDER_KINDS,
  callProviderChat,
  updateRoutingConfig,
  // V9.2 — fact-checking pipeline
  extractReportClaims,
  distinctiveTerms,
  verifyReportClaims,
  factCheckBlock,
  withFactCheck,
  // V9.2 — event-triggered automations
  normalizeEventTrigger,
  payloadMatchesTrigger,
  listEventPlans,
  handleInboundEventRequest,
  dispatchInboundEvent,
  handleEventsListCommand,
  // V9.2 — browser actions
  validateBrowserSteps,
  fetchBrowserActionFromService,
  handleBrowserCommand,
  BROWSER_ACTION_LIMITS
};
