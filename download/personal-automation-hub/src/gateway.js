// =====================================================================
// GATEWAY (module)
// =====================================================================
// AI provider control center: credentials (AES-256-GCM),
// routing, circuit breakers, quotas, the free-only gateway.

import { alertDeliveryAllowed } from "./automation.js";
import { DEFAULT_GROQ_MODEL, GROQ_MODEL_PATTERN, LIMITS, fetchWithTimeout, generateId, isRetriableStatus, logError, nowIso, retryDelayMs, sleep } from "./core.js";
import { sha256Hex } from "./dashboard.js";
import { emergencyStopMessage, enforceProviderQuota, getEmergencyStop, assertSafeExternalUrl, fetchWithRedirectGuard } from "./hardening.js";
import { sendChannelRaw } from "./telegram.js";

// =====================================================================
// GROQ AI
// =====================================================================

export async function askGroq(env, messages, options = {}) {
  return groqChat(env, messages, {
    temperature: 0.4,
    maxCompletionTokens: 1200,
    ...options
  });
}

/**
 * Resolves the model to use: the optional GROQ_MODEL variable when set
 * and well-formed, otherwise the default openai/gpt-oss-120b. A malformed
 * value never reaches the API request; it is logged once per call and
 * the default is used instead.
 */
export function resolveGroqModel(env) {
  const configured = env.GROQ_MODEL;
  if (!configured) return DEFAULT_GROQ_MODEL;
  if (typeof configured === "string" && GROQ_MODEL_PATTERN.test(configured)) {
    return configured;
  }
  logError("groq.model.invalid", new Error("GROQ_MODEL is malformed; using the default model"));
  return DEFAULT_GROQ_MODEL;
}

/**
 * Low-level Groq chat completion with a timeout and bounded retries for
 * transient failures (429, 5xx, timeouts, invalid JSON bodies). Permanent
 * errors fail fast, Retry-After is honored when it is short, and every
 * retry uses exponential backoff with jitter.
 */
/**
 * Unified AI chat entry point (V5).
 *
 * 1. Enforces the configurable daily token budget (soft alert, hard
 *    refusal with a friendly message).
 * 2. Uses a managed, encrypted, dashboard-configured API key through
 *    the health-aware rotation router when one is eligible.
 * 3. Falls back to the legacy GROQ_API_KEY Worker secret (unchanged
 *    v4 behavior) when no managed key is available — unless the
 *    provider itself is rate-limited, in which case the cooldown is
 *    respected instead of being bypassed.
 */
export async function groqChat(env, messages, options = {}) {
  // Emergency stop: one settings-backed switch that pauses ALL AI work
  // (chat, research, voice, vision, file QA) while engaged.
  const emergency = await getEmergencyStop(env);
  if (emergency.active) {
    throw Object.assign(new Error("emergency stop active"), {
      userMessage: emergencyStopMessage(emergency)
    });
  }

  const budget = await checkDailyTokenBudget(env);
  if (!budget.allowed) {
    throw Object.assign(new Error(budget.reason), { userMessage: budget.reason });
  }

  try {
    const managed = await groqChatWithCredentials(env, messages, options);
    if (managed !== null) return managed;
  } catch (error) {
    // Budget/rate-limit errors are user-facing; rethrow as-is.
    throw error;
  }

  return groqChatLegacy(env, messages, options);
}

/**
 * Managed-credential path. Returns the model output, or null when no
 * eligible managed credential exists (caller falls back to legacy).
 * Failover is bounded (at most 3 credentials per request) and quota
 * aware: a 429 never moves the request to another key of the same
 * provider — only to a genuinely separate configured provider.
 */
export async function groqChatWithCredentials(env, messages, options) {
  const excludeIds = [];
  const rateLimitedProviders = [];
  let sawEligibleCredential = false;
  let lastError = null;

  // v10 task profile (docs/AI_ROUTING.md): a per-task preference that
  // BIASES routing — preferred provider first, preferred model, and
  // task-scoped free-only / token / temperature limits. It is never an
  // override: if the preferred key is ineligible the request continues
  // with normal routing, and the global strict free-only policy,
  // quotas and circuit breakers always apply.
  const profile = options.purpose ? await getTaskProfile(env, options.purpose) : null;
  const effectiveOptions = { ...options };

  // v12 sticky routing (docs/AI_ROUTING.md): a pinned conversation
  // model wins, then the task's sticky assignment, then the task-type
  // profile, then rotation. The pinned provider is tried FIRST; if it
  // is ineligible the request falls back to normal routing and the
  // switch is recorded (never silent).
  const conversationPref = options.conversationKey
    ? await getConversationModelPref(env, options.conversationKey) : null;
  const taskAssignment = options.taskId
    ? await getTaskAssignment(env, options.taskId) : null;
  const pinned = (conversationPref && (conversationPref.pinned || !taskAssignment))
    ? conversationPref
    : (taskAssignment || conversationPref);
  let pinnedFailureReason = null;
  if (profile) {
    if (!effectiveOptions.model && profile.model) effectiveOptions.model = profile.model;
    if (effectiveOptions.maxCompletionTokens === undefined && profile.maxTokens) {
      effectiveOptions.maxCompletionTokens = profile.maxTokens;
    }
    if (effectiveOptions.temperature === undefined && profile.temperature !== null) {
      effectiveOptions.temperature = profile.temperature;
    }
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    let credential = null;
    if (attempt === 0 && !excludeIds.length) {
      // First attempt: the pinned model (conversation pin or sticky task
      // assignment), if its provider has an eligible key. Falls through
      // to the task profile and then to normal rotation when it does not.
      if (pinned?.provider_id && !rateLimitedProviders.includes(pinned.provider_id)) {
        credential = await selectCredential(env, {
          excludeIds, excludeProviders: rateLimitedProviders,
          providerId: pinned.provider_id
        });
        if (credential && pinned.model) {
          // A pinned assignment also pins the model: a sticky task must
          // not drift to the provider's default model between messages.
          effectiveOptions.model = pinned.model;
        }
      }
      if (!credential && profile?.providerId &&
          !rateLimitedProviders.includes(profile.providerId)) {
        credential = await selectCredential(env, {
          excludeIds, excludeProviders: rateLimitedProviders,
          providerId: profile.providerId
        });
      }
    }
    if (!credential) {
      credential = await selectCredential(env, {
        excludeIds,
        excludeProviders: rateLimitedProviders
      });
    }
    if (!credential) break;

    // Task-scoped free-only: a profile may refuse paid providers for
    // its task even when the global strict policy is off. Both paid AND
    // unknown-cost providers are skipped — unknown pricing is never
    // treated as free (v16).
    if (profile?.freeOnly) {
      const provider = await getProviderById(env, credential.provider_id).catch(() => null);
      if (provider && provider.free_tier !== "free") {
        excludeIds.push(credential.id);
        continue;
      }
    }
    sawEligibleCredential = true;
    excludeIds.push(credential.id);

    // ₹0 policy: pre-request hard stop when the provider's daily free
    // allowance (request or token limit, scaled by the safety margin)
    // is already used up. The provider itself is paused — no key
    // rotation can bypass this.
    const quotaHold = await enforceProviderQuota(env, credential);
    if (quotaHold) {
      await recordSystemEvent(env, "warn", "quota.routerSkip",
        "Provider paused by quota", { providerId: credential.provider_id });
      continue;
    }

    // Per-credential daily request limit (free-quota-aware routing):
    // an exhausted key gets a cooldown until 00:00 UTC and the router
    // moves on — never bypassing a provider quota with extra keys of
    // the same provider is not a concern here: this is the operator's
    // own configured limit per key.
    if (credential.daily_request_limit) {
      const usedToday = await credentialRequestsToday(env, credential.id).catch(() => 0);
      if (usedToday >= credential.daily_request_limit) {
        const nextUtcMidnight = new Date();
        nextUtcMidnight.setUTCHours(24, 0, 0, 0);
        await env.DB.prepare(
          "UPDATE ai_api_credentials SET rate_limit_reset_at = ? WHERE id = ?"
        ).bind(nextUtcMidnight.toISOString(), credential.id).run().catch(() => {});
        continue; // next key
      }
    }

    let apiKey;
    try {
      apiKey = await decryptSecret(env, credential.encrypted_key);
    } catch {
      // Fail closed for stored credentials: this key cannot be used,
      // and the reason is recorded (never the key material).
      await recordSystemEvent(env, "error", "router.decrypt",
        "Stored credential could not be decrypted", { credentialId: credential.id });
      continue;
    }

    try {
      const result = await callProviderChat(env, credential, apiKey, messages, effectiveOptions);
      await recordCredentialResult(env, credential, { ok: true, latencyMs: result.latencyMs });
      await recordProviderCircuitOutcome(env, credential.provider_id, true);
      await recordAiUsage(env, {
        purpose: options.purpose || "chat",
        model: result.model,
        usage: result.usage,
        credentialId: credential.id,
        providerId: credential.provider_id,
        latencyMs: result.latencyMs,
        success: true,
        taskId: options.taskId || null,
        conversationKey: options.conversationKey || null
      });

      // v12: persist what routing actually chose. First success creates
      // the sticky assignment; a fallback from the pinned provider
      // switches it (and records why). Conversation prefs follow the
      // routing but a user pin is never silently changed — only alerted.
      const reason = pinnedFailureReason
        ? `fallback: ${pinnedFailureReason}` : "initial assignment";
      if (options.taskId) {
        if (taskAssignment &&
            (taskAssignment.provider_id !== credential.provider_id ||
             taskAssignment.model !== result.model)) {
          await switchTaskAssignment(env, options.taskId, {
            providerId: credential.provider_id, model: result.model, reason
          }).catch(() => {});
        } else if (!taskAssignment) {
          await createTaskAssignment(env, options.taskId, {
            providerId: credential.provider_id, model: result.model, reason
          }).catch(() => {});
        }
      }
      if (options.conversationKey) {
        if (!conversationPref) {
          await setConversationModelPref(env, options.conversationKey, {
            providerId: credential.provider_id, model: result.model, pinned: 0
          }).catch(() => {});
        } else if (conversationPref.pinned) {
          if (conversationPref.provider_id !== credential.provider_id) {
            // The pinned provider was unavailable; the request was served
            // by a fallback. Record + alert — never silently change the pin.
            await switchTaskAssignment(env, `conv:${options.conversationKey}`, {
              providerId: credential.provider_id, model: result.model,
              reason: `pinned provider unavailable (${pinnedFailureReason || "failure"}); fallback served this request`
            }).catch(() => {});
            await raiseAlert(env, "model_fallback", "warning",
              `Pinned model was unavailable (${pinnedFailureReason || "failure"}); the request was answered by ${result.model || credential.provider_id}. The pin stays for the next message.`,
              { conversationKey: options.conversationKey }, `conv-fallback:${options.conversationKey}`).catch(() => {});
          }
        } else if (conversationPref.provider_id !== credential.provider_id ||
                   conversationPref.model !== result.model) {
          await setConversationModelPref(env, options.conversationKey, {
            providerId: credential.provider_id, model: result.model, pinned: 0
          }).catch(() => {});
        }
      }
      envCacheDelete(env, "ai:tokens:today");
      return result.content;
    } catch (error) {
      lastError = error;
      const kind = error.kind || "network";
      if (kind === "cancelled") {
        // Stage 17: the turn was cancelled server-side. Never fail over,
        // never invent a reply — surface the cancellation honestly.
        throw Object.assign(
          new Error("Generation stopped by the user"),
          { userMessage: "Generation stopped. This turn was cancelled — it may finish in the provider's queue, but nothing further will be attempted here." }
        );
      }
      if (pinned?.provider_id && credential?.provider_id === pinned.provider_id && !pinnedFailureReason) {
        pinnedFailureReason = kind;
      }
      await recordCredentialResult(env, credential, {
        ok: false,
        result: kind,
        latencyMs: null,
        rateLimitResetAt: error.rateLimitResetAt || null
      });
      await recordAiUsage(env, {
        purpose: options.purpose || "chat",
        model: effectiveOptions.model || resolveGroqModel(env),
        credentialId: credential.id,
        providerId: credential.provider_id,
        success: false,
        errorKind: kind,
        taskId: options.taskId || null,
        conversationKey: options.conversationKey || null
      });
      envCacheDelete(env, "ai:tokens:today");

      if (kind === "auth_failed") {
        await raiseAlert(env, "key_invalid", "critical",
          `API key "${credential.name}" failed authentication and was marked invalid.`,
          { credentialId: credential.id },
          `key-invalid:${credential.id}`);
        await recordFailover(env, credential.id, null, credential.provider_id, "auth_failed");
        continue; // A key problem: the next key is a legitimate failover.
      }

      if (kind === "payment_required") {
        // Free-only policy: the provider started demanding payment.
        await markProviderPaid(env, credential.provider_id, error.message?.slice(0, 100) || "402");
        continue;
      }

      if (kind === "rate_limited") {
        // Provider-level quota: never retry this request on another key
        // of the same provider. Only a genuinely separate provider may
        // take over.
        //
        // v16: the cooldown is written to EVERY credential of the
        // provider (bounded to 15 min even without a Retry-After), so a
        // later request cannot rotate to a sibling key of the same
        // provider to evade the provider's rate limit either.
        rateLimitedProviders.push(credential.provider_id);
        const providerCooldown = error.rateLimitResetAt
          ? new Date(Math.min(
              new Date(error.rateLimitResetAt).getTime(),
              Date.now() + 15 * 60 * 1000))
          : new Date(Date.now() + 15 * 60 * 1000);
        if (providerCooldown.getTime() > Date.now()) {
          await env.DB.prepare(
            `UPDATE ai_api_credentials SET rate_limit_reset_at = ?
             WHERE provider_id = ? AND enabled = 1`
          ).bind(providerCooldown.toISOString(), credential.provider_id).run().catch(() => {});
          await recordSystemEvent(env, "warn", "quota.providerCooldown",
            `Provider ${credential.provider_id} rate limited — all of its keys cool down until ${providerCooldown.toISOString()}`,
            { providerId: credential.provider_id }).catch(() => {});
        }
        await recordFailover(env, credential.id, null, credential.provider_id, "rate_limited");
        continue;
      }

      // Transient (timeout / 5xx / network): provider-level circuit
      // accounting, then failover to the next key.
      await recordProviderCircuitOutcome(env, credential.provider_id, false);
      await recordFailover(env, credential.id, null, credential.provider_id, kind);
      continue;
    }
  }

  // Every eligible managed provider is rate-limited. If the legacy
  // secret belongs to one of those providers, respect the cooldown
  // instead of bypassing it.
  if (rateLimitedProviders.length && rateLimitedProviders.includes("groq") && env.GROQ_API_KEY) {
    throw Object.assign(
      new Error("AI provider is rate limited"),
      { userMessage: "The AI provider is rate limited right now. The cooldown is being respected — please try again shortly." }
    );
  }

  // Auth/transient failures (or no decryptable key): let the caller
  // fall back to the legacy secret.
  if (sawEligibleCredential && lastError) {
    await recordFailover(env, null, null, lastError.kind || "network",
      "managed credentials exhausted; falling back to legacy secret");
  }
  return null;
}

/**
 * Legacy path: the GROQ_API_KEY Worker secret, exactly as before (same
 * retry, timeout and error semantics — the v4 regression suite pins
 * this behavior).
 */
export async function groqChatLegacy(env, messages, { temperature, maxCompletionTokens, purpose = "chat", model, signal } = {}) {
  if (!env.GROQ_API_KEY || typeof env.GROQ_API_KEY !== "string") {
    throw new Error("GROQ_API_KEY is not configured");
  }

  const url = "https://api.groq.com/openai/v1/chat/completions";
  const body = JSON.stringify({
    // options.model allows task-aware overrides (e.g. vision) through
    // the legacy secret path too.
    model: (typeof model === "string" && model) || resolveGroqModel(env),
    messages,
    temperature,
    max_completion_tokens: maxCompletionTokens
  });

  let lastError = null;

  for (let attempt = 0; attempt <= LIMITS.GROQ_RETRY_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(retryDelayMs(attempt));

    const startedAt = Date.now();

    try {
      const response = await fetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body,
        signal
      }, LIMITS.GROQ_TIMEOUT_MS);

      if (!response.ok) {
        const errorText = await response.text();
        logError("groq.http", new Error("Groq API request failed"), {
          status: response.status,
          body: errorText.slice(0, 500)
        });
        await recordSystemEvent(env, "error", "groq.http",
          "Groq legacy request failed", { status: response.status });

        const error = new Error("Groq API request failed");
        error.status = response.status;

        if (!isRetriableStatus(response.status)) throw error;

        // Respect a short Retry-After on 429 responses; longer values
        // cannot be slept on within a request, so the normal backoff
        // applies instead of blocking the worker.
        if (response.status === 429) {
          const retryAfterSeconds = Number(response.headers.get("Retry-After"));
          if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 && retryAfterSeconds <= 3) {
            await sleep(retryAfterSeconds * 1000);
          }
        }

        lastError = error;
        continue;
      }

      let data;
      try {
        data = await response.json();
      } catch {
        // Invalid JSON from the API (or a proxy): retriable, since it
        // is usually a transient gateway problem.
        const error = new Error("Invalid JSON response from Groq API");
        if (attempt === LIMITS.GROQ_RETRY_ATTEMPTS) throw error;
        lastError = error;
        continue;
      }

      // Malformed or empty model output degrades to an empty answer,
      // which the caller reports to the user as "no response".
      const content = data?.choices?.[0]?.message?.content;

      // Usage metrics: legacy table (v4 /usage) + attributed events
      // (v5 provider metrics). Fully best effort.
      await recordAiUsage(env, {
        purpose,
        model: resolveGroqModel(env),
        usage: data?.usage,
        providerId: "groq",
        latencyMs: Date.now() - startedAt,
        success: true
      });

      return typeof content === "string" ? content.trim() : "";
    } catch (error) {
      // Stage 17: a cancelled turn is terminal on the legacy path too —
      // never retried, surfaced honestly.
      if (signal?.aborted) {
        throw Object.assign(
          new Error("Generation stopped by the user"),
          { userMessage: "Generation stopped. This turn was cancelled — it may finish in the provider's queue, but nothing further will be attempted here." }
        );
      }
      // Permanent HTTP errors carry a status and are rethrown.
      if (error.status !== undefined) throw error;
      // Timeouts and network failures are retried if attempts remain.
      if (attempt === LIMITS.GROQ_RETRY_ATTEMPTS) throw error;
      lastError = error;
    }
  }

  throw lastError || new Error("Groq API request failed");
}

/**
 * Central usage recording (Phase 15/23). Writes the v4 ai_usage
 * table (only when the provider reported usage — /usage totals stay
 * honest, never invented) and the v5 ai_usage_events table (always,
 * with credential attribution, latency and success). Best effort: a
 * metrics failure never breaks a response.
 */
export async function recordAiUsage(env, { purpose, model, usage, credentialId = null, providerId = null, latencyMs = null, success = true, errorKind = null, taskId = null, conversationKey = null }) {
  try {
    if (!env?.DB?.prepare) return;

    const hasUsage = usage &&
      (usage.prompt_tokens || usage.completion_tokens || usage.total_tokens);

    if (hasUsage) {
      await env.DB.prepare(
        `INSERT INTO ai_usage
           (id, purpose, model, prompt_tokens, completion_tokens, total_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        generateId("use"),
        String(purpose || "chat").slice(0, 40),
        String(model || "unknown").slice(0, 120),
        Number(usage.prompt_tokens) || 0,
        Number(usage.completion_tokens) || 0,
        Number(usage.total_tokens) || 0,
        nowIso()
      ).run();
    }

    await env.DB.prepare(
      `INSERT INTO ai_usage_events
         (id, created_at, credential_id, provider_id, purpose, model,
          prompt_tokens, completion_tokens, total_tokens, latency_ms, success, error_kind, task_id, conversation_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      generateId("aue"),
      nowIso(),
      credentialId,
      providerId,
      String(purpose || "chat").slice(0, 40),
      String(model || "unknown").slice(0, 120),
      Number(usage?.prompt_tokens) || 0,
      Number(usage?.completion_tokens) || 0,
      Number(usage?.total_tokens) || 0,
      Number.isFinite(latencyMs) ? Math.round(latencyMs) : null,
      success ? 1 : 0,
      errorKind ? String(errorKind).slice(0, 40) : null,
      taskId ? String(taskId).slice(0, 120) : null,
      conversationKey ? String(conversationKey).slice(0, 160) : null
    ).run();

    // The daily-token counter just changed: drop its cache so budget
    // checks on the next request see the real value.
    envCacheDelete(env, "ai:tokens:today");
  } catch {
    // Metrics are never worth failing a response over.
  }
}

// =====================================================================
// V5 — AI PROVIDER CONTROL CENTER
// =====================================================================
//
// Multiple providers, dashboard-managed API keys encrypted at rest
// (AES-256-GCM with the AI_CREDENTIAL_ENCRYPTION_KEY Worker secret),
// health-aware automatic key rotation with priority + round-robin,
// provider failover that respects quotas, usage attribution, alerts
// and audit. The existing GROQ_API_KEY secret keeps working as the
// legacy fallback credential — no redeploy needed to add a key.

// ---------------------------------------------------------------------
// Micro-caches (per isolate, short TTL).
//   - moduleCache: process-global values (nothing user-specific).
//   - envCache: values derived from a specific environment (routing
//     config, providers, usage counters). Keyed by the env object via
//     WeakMap so different configurations never contaminate each other.
// ---------------------------------------------------------------------
export const moduleCache = new Map();
export const envCache = new WeakMap();

export function cacheGet(key) {
  const entry = moduleCache.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    moduleCache.delete(key);
    return undefined;
  }
  return entry.value;
}

export function cacheSet(key, value, ttlMs) {
  // Bound the cache so it can never grow without limit.
  if (moduleCache.size > 200) {
    const oldest = moduleCache.keys().next().value;
    moduleCache.delete(oldest);
  }
  moduleCache.set(key, { value, expires: Date.now() + ttlMs });
}

export function envCacheGet(env, key) {
  const store = envCache.get(env);
  if (!store) return undefined;
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

export function envCacheSet(env, key, value, ttlMs) {
  let store = envCache.get(env);
  if (!store) {
    store = new Map();
    envCache.set(env, store);
  }
  if (store.size > 50) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
  store.set(key, { value, expires: Date.now() + ttlMs });
}

export function envCacheDelete(env, key) {
  const store = envCache.get(env);
  if (store) store.delete(key);
}

// ---------------------------------------------------------------------
// Task model profiles + routing strategies + control-center queries
// (v10 — AI API Control Center)
// ---------------------------------------------------------------------

/** Routing strategies the engine understands (see docs/AI_ROUTING.md). */
export const ROUTING_STRATEGIES = [
  "priority-rr",       // priority tiers, round-robin within a tier (default)
  "strict-priority",   // best key reused until ineligible — never rotated
  "free-first",        // known-free models before priority tiers
  "lowest-latency",    // priority tier, then fastest recorded avg latency
  "lowest-cost"        // free/unknown cost split first, then priority+latency
];

/** Task keys with per-task model overrides consumed by the router. */
export const TASK_PROFILE_KEYS = [
  ["chat", "Normal chat"],
  ["research", "Research"],
  ["web_search", "Web search synthesis"],
  ["summarization", "Summarization"],
  ["document", "Document analysis"],
  ["coding", "Coding"],
  ["code_review", "Code review"],
  ["planning", "Planning"],
  ["goal_decomposition", "Goal decomposition"],
  ["translation", "Translation"],
  ["classification", "Classification"],
  ["fact_check", "Fact checking"],
  ["vision", "Image understanding"],
  ["transcription", "Voice transcription"],
  ["tts", "Voice generation"],
  ["image_gen", "Image generation"],
  ["data_analysis", "Data analysis"],
  ["multi_eval", "Multi-model evaluation"]
];

// ---------------------------------------------------------------------
// Credential encryption (AES-256-GCM, versioned envelope)
// ---------------------------------------------------------------------
//
// Envelope format: "v1:<base64(iv)>:<base64(ciphertext+tag)>".
// The AES key is derived from the AI_CREDENTIAL_ENCRYPTION_KEY Worker
// secret (SHA-256 → 256-bit key). Plaintext keys are never written to
// D1, never logged, never returned by any API. If the secret is
// missing the credential system fails closed: adding keys is refused
// and stored keys cannot be decrypted (the legacy GROQ_API_KEY path
// still works because it is a Worker secret, not a stored credential).

export const ENCRYPTION_ENVELOPE_PATTERN = /^v1:([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/;
export const encryptionKeyCache = new Map();

export function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isEncryptionConfigured(env) {
  return typeof env.AI_CREDENTIAL_ENCRYPTION_KEY === "string" &&
    env.AI_CREDENTIAL_ENCRYPTION_KEY.length >= 16;
}

/** Derives (and caches per isolate) the AES-GCM key from a secret string. */
async function deriveCredentialEncryptionKey(secret) {
  let key = encryptionKeyCache.get(secret);
  if (key) return key;

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt", "decrypt"
  ]);
  encryptionKeyCache.set(secret, key);
  return key;
}

export async function getCredentialEncryptionKey(env) {
  if (!isEncryptionConfigured(env)) return null;
  return deriveCredentialEncryptionKey(env.AI_CREDENTIAL_ENCRYPTION_KEY);
}

export async function encryptSecret(env, plaintext) {
  const key = await getCredentialEncryptionKey(env);
  if (!key) {
    throw new Error("AI_CREDENTIAL_ENCRYPTION_KEY is not configured");
  }

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext)
  );

  // Versioned envelope so the scheme can be rotated safely later.
  return `v1:${bytesToBase64(iv)}:${bytesToBase64(ciphertext)}`;
}

export async function decryptSecret(env, envelope) {
  // Rotation support: try the current key first, then the configured
  // previous key (AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS). See
  // SECURITY.md "Rotating the encryption key".
  try {
    return await decryptSecretWithKey(env, envelope, env.AI_CREDENTIAL_ENCRYPTION_KEY);
  } catch (error) {
    if (env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS) {
      return await decryptSecretWithKey(env, envelope, env.AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS);
    }
    throw error;
  }
}

export async function decryptSecretWithKey(env, envelope, encryptionKey) {
  const match = typeof envelope === "string" ? envelope.match(ENCRYPTION_ENVELOPE_PATTERN) : null;
  if (!match) {
    throw new Error("unsupported credential envelope");
  }

  if (typeof encryptionKey !== "string" || encryptionKey.length < 16) {
    throw new Error("AI_CREDENTIAL_ENCRYPTION_KEY is not configured");
  }

  // v9.3 fix: derive the AES key from the PASSED secret (current or
  // previous), not from env.AI_CREDENTIAL_ENCRYPTION_KEY — the old
  // code ignored its argument, so the documented rotation procedure
  // (AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS) could never decrypt
  // anything and stored keys became unreadable after rotation.
  const key = await deriveCredentialEncryptionKey(encryptionKey);

  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(match[1]) },
    key,
    base64ToBytes(match[2])
  );
  return new TextDecoder().decode(plaintext);
}

/** Constant, non-reversible display form: `gsk_••••••••7x2p`. */
export function maskApiKey(key) {
  const value = String(key || "");
  if (value.length < 12) return "••••••••";
  return `${value.slice(0, 4)}••••••••${value.slice(-4)}`;
}

// ---------------------------------------------------------------------
// Providers and routing configuration (cached briefly)
// ---------------------------------------------------------------------

export async function getProviderById(env, providerId) {
  try {
    return await env.DB.prepare(
      "SELECT * FROM ai_providers WHERE id = ?"
    ).bind(String(providerId)).first();
  } catch (error) {
    logError("providers.lookup", error, { providerId });
    return null;
  }
}

export async function listProviders(env) {
  const cached = envCacheGet(env, "ai:providers");
  if (cached) return cached;
  const rows = await env.DB.prepare(
    `SELECT id, display_name, base_url, status, last_checked_at, free_tier, kind,
            circuit_state, circuit_opened_at
     FROM ai_providers ORDER BY id`
  ).all();
  const providers = rows.results || [];
  envCacheSet(env, "ai:providers", providers, 5000);
  return providers;
}

export const DEFAULT_ROUTING_CONFIG = Object.freeze({
  autoRotationEnabled: true,
  strategy: "priority-rr",
  preferFree: true,
  dailySoftTokenLimit: null,
  dailyHardTokenLimit: null
});

export async function getRoutingConfig(env) {
  try {
    const cached = envCacheGet(env, "ai:routing");
    if (cached) return cached;

    const row = await env.DB.prepare(
      "SELECT * FROM ai_routing_config WHERE id = 'global'"
    ).first();

    const config = row
      ? {
          autoRotationEnabled: row.auto_rotation_enabled === 1,
          strategy: ROUTING_STRATEGIES.includes(row.strategy) ? row.strategy : "priority-rr",
          // Cost-aware routing (v9.2): free-model preference is ON unless
          // the operator explicitly turned it off (0). Absent/null → ON.
          preferFree: row.prefer_free_models === 0 ? false : true,
          dailySoftTokenLimit: row.daily_soft_token_limit ?? null,
          dailyHardTokenLimit: row.daily_hard_token_limit ?? null
        }
      : { ...DEFAULT_ROUTING_CONFIG };
    envCacheSet(env, "ai:routing", config, 5000);
    return config;
  } catch (error) {
    logError("routing.config", error);
    return { ...DEFAULT_ROUTING_CONFIG };
  }
}

export async function updateRoutingConfig(env, updates) {
  const current = await getRoutingConfig(env);
  const next = {
    autoRotationEnabled: typeof updates.autoRotationEnabled === "boolean"
      ? updates.autoRotationEnabled
      : current.autoRotationEnabled,
    strategy: ROUTING_STRATEGIES.includes(updates.strategy)
      ? updates.strategy
      : current.strategy,
    preferFree: typeof updates.preferFree === "boolean"
      ? updates.preferFree
      : current.preferFree,
    dailySoftTokenLimit: Number.isInteger(updates.dailySoftTokenLimit) && updates.dailySoftTokenLimit > 0
      ? updates.dailySoftTokenLimit
      : (updates.dailySoftTokenLimit === null ? null : current.dailySoftTokenLimit),
    dailyHardTokenLimit: Number.isInteger(updates.dailyHardTokenLimit) && updates.dailyHardTokenLimit > 0
      ? updates.dailyHardTokenLimit
      : (updates.dailyHardTokenLimit === null ? null : current.dailyHardTokenLimit)
  };

  await env.DB.prepare(
    `UPDATE ai_routing_config
     SET auto_rotation_enabled = ?, strategy = ?, prefer_free_models = ?,
         daily_soft_token_limit = ?, daily_hard_token_limit = ?, updated_at = ?
     WHERE id = 'global'`
  ).bind(
    next.autoRotationEnabled ? 1 : 0,
    next.strategy,
    next.preferFree ? 1 : 0,
    next.dailySoftTokenLimit,
    next.dailyHardTokenLimit,
    nowIso()
  ).run();

  envCacheDelete(env, "ai:routing");
  await credentialAudit(env, "dashboard", "routing_config_changed", null, null, {
    autoRotationEnabled: next.autoRotationEnabled,
    strategy: next.strategy,
    preferFree: next.preferFree,
    dailySoftTokenLimit: next.dailySoftTokenLimit,
    dailyHardTokenLimit: next.dailyHardTokenLimit
  });
  return next;
}

// ---------------------------------------------------------------------
// Task model profiles (v10) — per-task provider/model preferences that
// the REAL router consumes. A profile biases selection; it never
// bypasses the free-only policy, quotas or circuit breakers: if the
// preferred key is ineligible the request falls back to normal
// routing (documented in docs/AI_ROUTING.md).
// ---------------------------------------------------------------------

const TASK_PROFILE_CACHE_MS = 4000;

function normalizeTaskProfileRow(row) {
  let fallbackModels = [];
  try {
    const parsed = JSON.parse(row.fallback_models_json || "[]");
    if (Array.isArray(parsed)) fallbackModels = parsed.filter(m => typeof m === "string").slice(0, 3);
  } catch { /* keep [] */ }
  return {
    task: row.task,
    providerId: row.provider_id || null,
    model: row.model || null,
    fallbackModels,
    freeOnly: row.free_only === 1,
    maxTokens: row.max_tokens ?? null,
    temperature: row.temperature ?? null,
    timeoutMs: row.timeout_ms ?? null,
    updatedAt: row.updated_at
  };
}

export async function listTaskProfiles(env) {
  try {
    const rows = await env.DB.prepare("SELECT * FROM ai_task_profiles").all();
    const byTask = new Map((rows.results || []).map(row => [row.task, normalizeTaskProfileRow(row)]));
    // Every defined task key is returned, filled in with defaults where
    // unset — the UI never invents a profile that is not stored.
    return TASK_PROFILE_KEYS.map(([task, label]) => ({
      label,
      ...(byTask.get(task) || {
        task, providerId: null, model: null, fallbackModels: [],
        freeOnly: false, maxTokens: null, temperature: null, timeoutMs: null, updatedAt: null
      })
    }));
  } catch (error) {
    logError("taskProfiles.list", error);
    return TASK_PROFILE_KEYS.map(([task, label]) => ({
      label, task, providerId: null, model: null, fallbackModels: [],
      freeOnly: null, maxTokens: null, temperature: null, timeoutMs: null, updatedAt: null
    }));
  }
}

/** Runtime lookup used on every routed request (cached briefly). */
export async function getTaskProfile(env, task) {
  if (typeof task !== "string" || !TASK_PROFILE_KEYS.some(([key]) => key === task)) return null;
  const cached = envCacheGet(env, `ai:taskProfile:${task}`);
  if (cached !== undefined) return cached;
  try {
    const row = await env.DB.prepare(
      "SELECT * FROM ai_task_profiles WHERE task = ?"
    ).bind(task).first();
    const profile = row ? normalizeTaskProfileRow(row) : null;
    envCacheSet(env, `ai:taskProfile:${task}`, profile, TASK_PROFILE_CACHE_MS);
    return profile;
  } catch {
    return null;
  }
}

export async function setTaskProfile(env, task, input, actor) {
  if (!TASK_PROFILE_KEYS.some(([key]) => key === task)) {
    return { ok: false, error: "Unknown task. Use one of the defined task profiles." };
  }
  const providerId = typeof input.providerId === "string" && input.providerId
    ? input.providerId : null;
  if (providerId) {
    const provider = await getProviderById(env, providerId);
    if (!provider) return { ok: false, error: "Unknown provider." };
  }
  const model = typeof input.model === "string" && input.model.trim()
    ? input.model.trim().slice(0, 120) : null;
  if (model && !MODEL_NAME_PATTERN.test(model)) {
    return { ok: false, error: "Invalid model name." };
  }
  const fallbackModels = Array.isArray(input.fallbackModels)
    ? input.fallbackModels.filter(m => typeof m === "string" && m.trim()).map(m => m.trim().slice(0, 120)).slice(0, 3)
    : [];
  const maxTokens = Number.isInteger(input.maxTokens) && input.maxTokens >= 0 && input.maxTokens <= 8192
    ? (input.maxTokens === 0 ? null : input.maxTokens) : null;
  const temperature = typeof input.temperature === "number" && input.temperature >= 0 && input.temperature <= 2
    ? input.temperature : null;
  const timeoutMs = Number.isInteger(input.timeoutMs) && input.timeoutMs >= 1000 && input.timeoutMs <= 120000
    ? input.timeoutMs : null;

  // "Clear" (all null) deletes the override so routing falls back to
  // the global strategy — there is no way to store a no-op profile.
  const empty = !providerId && !model && fallbackModels.length === 0 && !input.freeOnly &&
    !maxTokens && !temperature && !timeoutMs;
  if (empty) {
    await env.DB.prepare("DELETE FROM ai_task_profiles WHERE task = ?").bind(task).run();
    envCacheDelete(env, `ai:taskProfile:${task}`);
    await credentialAudit(env, actor, "task_profile_cleared", null, null, { task });
    return { ok: true, cleared: true };
  }

  await env.DB.prepare(
    `INSERT INTO ai_task_profiles
       (task, provider_id, model, fallback_models_json, free_only, max_tokens,
        temperature, timeout_ms, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(task) DO UPDATE SET
       provider_id = excluded.provider_id, model = excluded.model,
       fallback_models_json = excluded.fallback_models_json,
       free_only = excluded.free_only, max_tokens = excluded.max_tokens,
       temperature = excluded.temperature, timeout_ms = excluded.timeout_ms,
       updated_at = excluded.updated_at`
  ).bind(
    task, providerId, model, JSON.stringify(fallbackModels),
    input.freeOnly === true ? 1 : 0, maxTokens, temperature, timeoutMs, nowIso()
  ).run();
  envCacheDelete(env, `ai:taskProfile:${task}`);
  await credentialAudit(env, actor, "task_profile_set", null, providerId, {
    task, model, fallbackModels, freeOnly: input.freeOnly === true, maxTokens
  });
  return { ok: true };
}

// ---------------------------------------------------------------------
// Model favorites (v10) — quick-access pinning in the Model Explorer.
// Favorites never influence routing; they are a UI affordance only.
// ---------------------------------------------------------------------

export async function listModelFavorites(env) {
  try {
    const rows = await env.DB.prepare(
      "SELECT provider_id, model FROM ai_model_favorites ORDER BY provider_id, model LIMIT 200"
    ).all();
    return (rows.results || []).map(row => ({ providerId: row.provider_id, model: row.model }));
  } catch (error) {
    logError("favorites.list", error);
    return [];
  }
}

export async function toggleModelFavorite(env, providerId, model, actor) {
  if (typeof providerId !== "string" || typeof model !== "string" || !model || model.length > 120) {
    return { ok: false, error: "providerId and model are required." };
  }
  try {
    const existing = await env.DB.prepare(
      "SELECT 1 AS present FROM ai_model_favorites WHERE provider_id = ? AND model = ?"
    ).bind(providerId, model).first();
    if (existing) {
      await env.DB.prepare(
        "DELETE FROM ai_model_favorites WHERE provider_id = ? AND model = ?"
      ).bind(providerId, model).run();
      await credentialAudit(env, actor, "model_unfavorited", null, providerId, { model });
      return { ok: true, favorite: false };
    }
    await env.DB.prepare(
      "INSERT INTO ai_model_favorites (provider_id, model) VALUES (?, ?)"
    ).bind(providerId, model).run();
    await credentialAudit(env, actor, "model_favorited", null, providerId, { model });
    return { ok: true, favorite: true };
  } catch (error) {
    logError("favorites.toggle", error);
    return { ok: false, error: "The favorite could not be saved." };
  }
}

// ---------------------------------------------------------------------
// Testing playground (v10) — one real, capped model call through the
// SAME gateway as every other request: quotas, free-only policy,
// circuit breakers and usage recording all apply. No tools are
// executed, the prompt is capped, and the response reports exactly what
// happened (latency, tokens, provider, model, cost class).
// ---------------------------------------------------------------------

// =====================================================================
// V12 — STICKY TASK ASSIGNMENTS + CONVERSATION MODEL PERSISTENCE
// =====================================================================
//
// A task keeps its assigned provider+model until it completes, the user
// changes it, or a fallback condition fires — no silent per-message
// rotation. Every switch is recorded in ai_assignment_history with the
// reason. Conversations additionally support a user-pinned model; when
// a pinned provider is unavailable the request falls back but the
// switch is recorded AND alerted, never silent.

export const ASSIGNMENT_POLICY_VALUES = ["sticky", "rotating"];

/** Reads the sticky assignment for a task (5s micro-cache, D1-optional). */
export async function getTaskAssignment(env, taskId) {
  const key = `ai:assign:${taskId}`;
  const cached = envCacheGet(env, key);
  if (cached !== undefined) return cached;
  let row = null;
  try {
    row = await env.DB.prepare(
      "SELECT * FROM ai_task_assignments WHERE task_id = ?"
    ).bind(taskId).first();
  } catch {
    row = null; // D1 unavailable: routing continues without the pin
  }
  envCacheSet(env, key, row || null, 5000);
  return row || null;
}

/** Persists the initial sticky assignment for a task. */
export async function createTaskAssignment(env, taskId, { providerId, model, reason = "initial assignment", policy = "sticky" }) {
  const now = nowIso();
  await env.DB.prepare(
    `INSERT INTO ai_task_assignments (task_id, provider_id, model, assignment_policy, fallback_allowed, reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(task_id) DO NOTHING`
  ).bind(taskId, providerId || null, model || null, policy, String(reason).slice(0, 200), now, now).run();
  envCacheDelete(env, `ai:assign:${taskId}`);
}

/** Records a provider/model switch for a task (update + history row). */
export async function switchTaskAssignment(env, taskId, { providerId, model, reason }) {
  const now = nowIso();
  const existing = await getTaskAssignment(env, taskId);
  await env.DB.prepare(
    `UPDATE ai_task_assignments
     SET provider_id = ?, model = ?, reason = ?, updated_at = ? WHERE task_id = ?`
  ).bind(providerId || null, model || null, String(reason).slice(0, 200), now, taskId).run();
  await env.DB.prepare(
    `INSERT INTO ai_assignment_history (task_id, from_provider_id, from_model, to_provider_id, to_model, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    taskId, existing?.provider_id || null, existing?.model || null,
    providerId || null, model || null, String(reason).slice(0, 200), now
  ).run();
  envCacheDelete(env, `ai:assign:${taskId}`);
}

/** Dashboard: current assignments + their switch history. */
export async function listTaskAssignments(env, { limit = 50 } = {}) {
  const assignments = (await env.DB.prepare(
    `SELECT * FROM ai_task_assignments ORDER BY updated_at DESC LIMIT ?`
  ).bind(Math.min(limit, 200)).all()).results || [];
  const history = (await env.DB.prepare(
    `SELECT * FROM ai_assignment_history ORDER BY created_at DESC, id DESC LIMIT ?`
  ).bind(Math.min(limit, 200)).all()).results || [];
  return { assignments, history };
}

/** Dashboard: drop a sticky assignment so the next request re-routes. */
export async function clearTaskAssignment(env, taskId, actor) {
  await env.DB.prepare("DELETE FROM ai_task_assignments WHERE task_id = ?").bind(taskId).run();
  envCacheDelete(env, `ai:assign:${taskId}`);
  await credentialAudit(env, actor, "assignment_clear", null, null, { taskId });
}

/**
 * Conversation model prefs. conversationKey is the composite
 * "platform:userId:chatId" (chatId may itself contain colons).
 */
export function parseConversationKey(conversationKey) {
  const parts = String(conversationKey || "").split(":");
  if (parts.length < 3) return null;
  return { platform: parts[0], platformUserId: parts[1], chatId: parts.slice(2).join(":") };
}

export async function getConversationModelPref(env, conversationKey) {
  const parsed = parseConversationKey(conversationKey);
  if (!parsed) return null;
  const key = `ai:convpref:${conversationKey}`;
  const cached = envCacheGet(env, key);
  if (cached !== undefined) return cached;
  let row = null;
  try {
    row = await env.DB.prepare(
      `SELECT provider_id, model, pinned FROM conversation_model_prefs
       WHERE platform = ? AND platform_user_id = ? AND chat_id = ?`
    ).bind(parsed.platform, parsed.platformUserId, parsed.chatId).first();
  } catch {
    row = null; // D1 unavailable: routing continues without the pref
  }
  envCacheSet(env, key, row || null, 5000);
  return row || null;
}

export async function setConversationModelPref(env, conversationKey, { providerId, model, pinned = 0 }) {
  const parsed = parseConversationKey(conversationKey);
  if (!parsed) return;
  await env.DB.prepare(
    `INSERT INTO conversation_model_prefs (platform, platform_user_id, chat_id, provider_id, model, pinned, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(platform, platform_user_id, chat_id) DO UPDATE SET
       provider_id = excluded.provider_id,
       model = excluded.model,
       pinned = excluded.pinned,
       updated_at = excluded.updated_at`
  ).bind(parsed.platform, parsed.platformUserId, parsed.chatId, providerId || null, model || null, pinned ? 1 : 0, nowIso()).run();
  envCacheDelete(env, `ai:convpref:${conversationKey}`);
}

export async function listConversationModelPrefs(env, { limit = 50 } = {}) {
  return (await env.DB.prepare(
    `SELECT platform, platform_user_id, chat_id, provider_id, model, pinned, updated_at
     FROM conversation_model_prefs ORDER BY updated_at DESC LIMIT ?`
  ).bind(Math.min(limit, 200)).all()).results || [];
}

export async function playgroundRun(env, { providerId = null, model = null, prompt = "" } = {}) {
  const trimmed = String(prompt || "").slice(0, 2000).trim();
  if (!trimmed) return { ok: false, error: "A prompt is required (max 2000 characters)." };

  const freeOnly = isFreeOnlyStrict(env);
  const credential = await selectCredential(env, { providerId });
  if (!credential) {
    return {
      ok: false,
      error: freeOnly
        ? "No eligible credential is available right now (strict free-only policy active: paid providers are excluded)."
        : "No eligible credential is available right now. Add or enable a key first."
    };
  }

  const provider = await getProviderById(env, credential.provider_id).catch(() => null);
  const costClass = provider?.free_tier === "free" ? "free" : "unknown";
  let apiKey;
  try {
    apiKey = await decryptSecret(env, credential.encrypted_key);
  } catch {
    return { ok: false, error: "The selected key could not be decrypted (encryption misconfigured)." };
  }

  const messages = [{ role: "user", content: trimmed }];
  const started = Date.now();
  try {
    const result = await callProviderChat(env, credential, apiKey, messages, {
      purpose: "playground",
      model: typeof model === "string" && model.trim() ? model.trim().slice(0, 120) : undefined,
      maxCompletionTokens: 300,
      temperature: 0.2
    });
    const latencyMs = Date.now() - started;
    await recordCredentialResult(env, credential, { ok: true, latencyMs });
    await recordAiUsage(env, {
      purpose: "playground",
      model: result.model,
      usage: result.usage,
      credentialId: credential.id,
      providerId: credential.provider_id,
      latencyMs,
      success: true
    });
    return {
      ok: true,
      response: String(result.content || "").slice(0, 4000),
      model: result.model,
      providerId: credential.provider_id,
      keyName: credential.name,
      latencyMs,
      tokens: result.usage || null,
      costClass,
      freeOnlyStrict: freeOnly
    };
  } catch (error) {
    const latencyMs = Date.now() - started;
    const kind = error.kind || "network";
    await recordCredentialResult(env, credential, {
      ok: false, result: kind, latencyMs: null,
      rateLimitResetAt: error.rateLimitResetAt || null
    });
    await recordAiUsage(env, {
      purpose: "playground",
      model: model || credential.default_model || "unknown",
      credentialId: credential.id,
      providerId: credential.provider_id,
      latencyMs, success: false, errorKind: kind
    });
    return {
      ok: false,
      error: `The call failed (${kind}). No tools were executed.`,
      latencyMs
    };
  }
}

// ---------------------------------------------------------------------
// Control-center overview + request logs (v10) — every number comes
// from real records; unavailable metrics are null, never invented.
// ---------------------------------------------------------------------

export async function getAiOverview(env) {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  try {
    const [providers, keys, models, today, month, failovers, config] = await Promise.all([
      env.DB.prepare(
        "SELECT id, status, free_tier, circuit_state, quota_state FROM ai_providers"
      ).all(),
      env.DB.prepare(
        "SELECT status, enabled, rate_limit_reset_at FROM ai_api_credentials"
      ).all(),
      env.DB.prepare(
        `SELECT provider_id, model FROM ai_model_catalog LIMIT 500`
      ).all(),
      env.DB.prepare(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
                COALESCE(SUM(completion_tokens), 0) AS completionTokens,
                SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failures,
                AVG(latency_ms) AS avgLatencyMs
         FROM ai_usage_events WHERE created_at >= ?`
      ).bind(dayStart.toISOString()).first(),
      env.DB.prepare(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
                COALESCE(SUM(completion_tokens), 0) AS completionTokens,
                SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failures
         FROM ai_usage_events WHERE created_at >= ?`
      ).bind(monthStart.toISOString()).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS failovers FROM ai_provider_failovers WHERE created_at >= ?"
      ).bind(dayStart.toISOString()).first(),
      getRoutingConfig(env)
    ]);

    const providerRows = providers.results || [];
    const keyRows = keys.results || [];
    const modelRows = models.results || [];
    const now = nowIso();
    const freeProviders = new Set(
      providerRows.filter(p => p.free_tier === "free").map(p => p.id)
    );

    return {
      providers: {
        total: providerRows.length,
        healthy: providerRows.filter(p => p.circuit_state !== "open" && p.quota_state !== "exhausted").length,
        quotaExhausted: providerRows.filter(p => p.quota_state === "exhausted").length,
        circuitOpen: providerRows.filter(p => p.circuit_state === "open").length
      },
      keys: {
        total: keyRows.length,
        valid: keyRows.filter(k => k.status === "valid" && k.enabled === 1).length,
        invalid: keyRows.filter(k => k.status === "invalid").length,
        disabled: keyRows.filter(k => k.enabled === 0).length,
        quarantined: keyRows.filter(k => k.status === "quarantined").length,
        untested: keyRows.filter(k => k.status === "untested").length,
        rateLimitedNow: keyRows.filter(k => k.rate_limit_reset_at && k.rate_limit_reset_at > now).length
      },
      models: {
        total: modelRows.length,
        freeKnown: modelRows.filter(m => freeProviders.has(m.provider_id) || m.model.includes(":free")).length,
        unknownCost: modelRows.filter(m => !freeProviders.has(m.provider_id) && !m.model.includes(":free")).length
      },
      usage: {
        today: {
          requests: today?.requests ?? 0,
          promptTokens: today?.promptTokens ?? 0,
          completionTokens: today?.completionTokens ?? 0,
          failures: today?.failures ?? 0,
          avgLatencyMs: today?.avgLatencyMs ?? null
        },
        month: {
          requests: month?.requests ?? 0,
          promptTokens: month?.promptTokens ?? 0,
          completionTokens: month?.completionTokens ?? 0,
          failures: month?.failures ?? 0
        }
      },
      failoversToday: failovers?.failovers ?? 0,
      routing: {
        strategy: config.strategy,
        autoRotationEnabled: config.autoRotationEnabled,
        preferFree: config.preferFree,
        freeOnlyStrict: isFreeOnlyStrict(env),
        legacySecretActive: Boolean(env.GROQ_API_KEY)
      },
      // Cost estimate: honestly null until verified per-model pricing
      // exists (docs/AI_ROUTING.md "Cost accounting").
      estimatedCost: null
    };
  } catch (error) {
    logError("aiOverview", error);
    return null;
  }
}

/** Filtered, paginated request log from ai_usage_events (secret-free). */
export async function getAiRequestLogs(env, { providerId, model, purpose, success, page = 1 } = {}) {
  const pageNum = Number.isInteger(page) && page > 0 ? Math.min(page, 50) : 1;
  const where = [];
  const params = [];
  if (typeof providerId === "string" && providerId) { where.push("e.provider_id = ?"); params.push(providerId); }
  if (typeof model === "string" && model) { where.push("e.model LIKE ?"); params.push(`%${model.slice(0, 80)}%`); }
  if (typeof purpose === "string" && purpose) { where.push("e.purpose = ?"); params.push(purpose.slice(0, 40)); }
  if (success === true || success === false) { where.push("e.success = ?"); params.push(success ? 1 : 0); }
  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  try {
    const [rows, total] = await Promise.all([
      env.DB.prepare(
        `SELECT e.id, e.created_at, e.purpose, e.provider_id, e.model,
                e.prompt_tokens, e.completion_tokens, e.total_tokens,
                e.latency_ms, e.success, e.error_kind, e.credential_id,
                k.name AS credential_name, k.masked_hint
         FROM ai_usage_events e
         LEFT JOIN ai_api_credentials k ON k.id = e.credential_id
         ${whereClause}
         ORDER BY e.created_at DESC
         LIMIT 25 OFFSET ?`
      ).bind(...params, (pageNum - 1) * 25).all(),
      env.DB.prepare(
        `SELECT COUNT(*) AS total FROM ai_usage_events e ${whereClause}`
      ).bind(...params).first()
    ]);
    const count = total?.total ?? 0;
    return {
      rows: (rows.results || []).map(row => ({
        id: row.id,
        createdAt: row.created_at,
        purpose: row.purpose,
        providerId: row.provider_id,
        model: row.model,
        promptTokens: row.prompt_tokens,
        completionTokens: row.completion_tokens,
        totalTokens: row.total_tokens,
        latencyMs: row.latency_ms,
        success: row.success === 1,
        errorKind: row.error_kind,
        credentialName: row.credential_name || null,
        maskedHint: row.masked_hint || null
      })),
      total: count,
      page: pageNum,
      pages: Math.max(1, Math.ceil(count / 25))
    };
  } catch (error) {
    logError("aiLogs", error);
    return { rows: [], total: 0, page: 1, pages: 1 };
  }
}

// ---------------------------------------------------------------------
// Multi-model collaboration config (v10) — caps for the multi-model
// research modes (compare/consensus). The stored values are clamped by
// the hard per-task ceiling when consumed; the config can only lower
// the limit, never lift the ceiling.
// ---------------------------------------------------------------------

export const MULTI_MODEL_HARD_LIMITS = { maxModels: 3, maxRounds: 2, maxTokens: 24000, timeoutMs: 120000 };

export async function getMultiModelConfig(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT * FROM ai_multi_model_config WHERE id = 'global'"
    ).first();
    if (!row) {
      return {
        enabled: true, maxModels: 2, maxRounds: 1, maxTokens: 12000, timeoutMs: 60000,
        updatedAt: null, defaults: true
      };
    }
    return {
      enabled: row.enabled === 1,
      maxModels: row.max_models, maxRounds: row.max_rounds,
      maxTokens: row.max_tokens, timeoutMs: row.timeout_ms,
      updatedAt: row.updated_at, defaults: false
    };
  } catch {
    return { enabled: true, maxModels: 2, maxRounds: 1, maxTokens: 12000, timeoutMs: 60000, updatedAt: null, defaults: true };
  }
}

export async function setMultiModelConfig(env, input, actor) {
  // True clamping: out-of-range values are brought INTO range, not
  // silently dropped — the config can never exceed the hard ceiling.
  const clamp = (value, min, max, fallback) =>
    !Number.isInteger(value) ? fallback : Math.max(min, Math.min(max, value));
  const current = await getMultiModelConfig(env);
  const next = {
    enabled: typeof input.enabled === "boolean" ? input.enabled : current.enabled,
    maxModels: clamp(input.maxModels, 1, MULTI_MODEL_HARD_LIMITS.maxModels, current.maxModels),
    maxRounds: clamp(input.maxRounds, 1, MULTI_MODEL_HARD_LIMITS.maxRounds, current.maxRounds),
    maxTokens: clamp(input.maxTokens, 500, MULTI_MODEL_HARD_LIMITS.maxTokens, current.maxTokens),
    timeoutMs: clamp(input.timeoutMs, 5000, MULTI_MODEL_HARD_LIMITS.timeoutMs, current.timeoutMs)
  };
  await env.DB.prepare(
    `INSERT INTO ai_multi_model_config
       (id, enabled, max_models, max_rounds, max_tokens, timeout_ms, updated_at)
     VALUES ('global', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled, max_models = excluded.max_models,
       max_rounds = excluded.max_rounds, max_tokens = excluded.max_tokens,
       timeout_ms = excluded.timeout_ms, updated_at = excluded.updated_at`
  ).bind(next.enabled ? 1 : 0, next.maxModels, next.maxRounds, next.maxTokens, next.timeoutMs, nowIso()).run();
  await credentialAudit(env, actor, "multi_model_config_set", null, null, next);
  return { ok: true, ...next };
}

// ---------------------------------------------------------------------
// Audit trail (no sensitive values, ever)
// ---------------------------------------------------------------------

export async function credentialAudit(env, actor, action, credentialId, providerId, details) {
  try {
    await env.DB.prepare(
      `INSERT INTO ai_provider_audit
         (id, created_at, actor, action, credential_id, provider_id, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      generateId("aud"),
      nowIso(),
      actor,
      action,
      credentialId || null,
      providerId || null,
      JSON.stringify(details || {})
    ).run();
  } catch (error) {
    logError("ai.audit", error, { action });
  }
}

export async function recordFailover(env, fromCredentialId, toCredentialId, providerId, reason) {
  try {
    await env.DB.prepare(
      `INSERT INTO ai_provider_failovers
         (id, created_at, from_credential_id, to_credential_id, provider_id, reason)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(generateId("fao"), nowIso(), fromCredentialId, toCredentialId, providerId, reason.slice(0, 200)).run();
  } catch (error) {
    logError("ai.failover.record", error);
  }
}

// ---------------------------------------------------------------------
// Operator authorization (management of API keys is sensitive)
// ---------------------------------------------------------------------
//
// AI_OPERATOR_USER_IDS (optional Worker var): comma-separated
// "<platform>:<platform_user_id>" entries, e.g.
// "telegram:123456789,whatsapp:919999999999". When unset, any
// authenticated dashboard session may manage keys (single-user
// default — documented in SECURITY.md).

export function parseOperatorIds(env) {
  return String(env.AI_OPERATOR_USER_IDS || "")
    .split(",")
    .map(entry => entry.trim())
    .filter(Boolean)
    .map(entry => {
      const [platform, ...rest] = entry.split(":");
      return { platform, platformUserId: rest.join(":") };
    });
}

export function isOperator(env, identity) {
  const operators = parseOperatorIds(env);
  if (!operators.length) return true; // single-user default
  return operators.some(operator =>
    operator.platform === identity.platform &&
    operator.platformUserId === identity.platformUserId
  );
}

// ---------------------------------------------------------------------
// Credential CRUD
// ---------------------------------------------------------------------

export const CREDENTIAL_NAME_PATTERN = /^[\w .:-]{1,60}$/;
export const MODEL_NAME_PATTERN = /^[A-Za-z0-9._/-]{1,120}$/;

export function validateCredentialInput(input) {
  const errors = [];

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!CREDENTIAL_NAME_PATTERN.test(name)) {
    errors.push("Name is required (1-60 characters, letters/digits/space .:-_).");
  }

  const apiKey = typeof input.apiKey === "string" ? input.apiKey : "";
  if (apiKey.length < 8 || apiKey.length > 500 || /\s/.test(apiKey) || /[\u0000-\u001f]/.test(apiKey)) {
    errors.push("API key must be 8-500 characters without whitespace or control characters.");
  }

  const priority = input.priority === undefined || input.priority === null ? 100 : input.priority;
  if (!Number.isInteger(priority) || priority < 0 || priority > 1000) {
    errors.push("Priority must be an integer between 0 (highest) and 1000.");
  }

  const defaultModel = typeof input.defaultModel === "string" && input.defaultModel.trim()
    ? input.defaultModel.trim()
    : null;
  if (defaultModel && !MODEL_NAME_PATTERN.test(defaultModel)) {
    errors.push("Default model looks invalid.");
  }

  return { errors, name, apiKey, priority, defaultModel };
}

/** Public (safe) representation of a credential — never the key. */
export function credentialPublicView(row) {
  return {
    id: row.id,
    providerId: row.provider_id,
    name: row.name,
    maskedHint: row.masked_hint,
    defaultModel: row.default_model,
    priority: row.priority,
    enabled: row.enabled === 1,
    status: row.status,
    rateLimitedUntil: row.rate_limit_reset_at,
    lastUsedAt: row.last_used_at,
    lastTestedAt: row.last_tested_at,
    lastError: row.last_error,
    requestCount: row.request_count,
    errorCount: row.error_count,
    avgLatencyMs: row.avg_latency_ms,
    createdAt: row.created_at
  };
}

export async function addCredential(env, input, actor) {
  // Fail closed: without the encryption secret no key is ever stored.
  if (!isEncryptionConfigured(env)) {
    return {
      ok: false,
      error: "Credential encryption is not configured. Set the AI_CREDENTIAL_ENCRYPTION_KEY Worker secret first (see DEPLOYMENT.md). No key was stored."
    };
  }

  const provider = await getProviderById(env, input.providerId);
  if (!provider || !/^https:\/\//.test(provider.base_url)) {
    return { ok: false, error: "Unknown provider." };
  }

  const { errors, name, apiKey, priority, defaultModel } = validateCredentialInput(input);
  if (errors.length) return { ok: false, error: errors.join(" ") };

  const credentialId = generateId("crd");
  const now = nowIso();

  try {
    await env.DB.prepare(
      `INSERT INTO ai_api_credentials
         (id, provider_id, name, masked_hint, encrypted_key, default_model,
          priority, enabled, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`
    ).bind(
      credentialId,
      provider.id,
      name,
      maskApiKey(apiKey),
      await encryptSecret(env, apiKey),
      defaultModel,
      priority,
      input.enabled === false ? 0 : 1,
      now,
      now
    ).run();
  } catch (error) {
    logError("ai.key.add", error, { providerId: provider.id });
    return { ok: false, error: "The key could not be stored. Nothing was saved." };
  }

  await credentialAudit(env, actor, "key_added", credentialId, provider.id, {
    name,
    priority,
    masked: maskApiKey(apiKey)
  });

  return { ok: true, credentialId };
}

export async function loadCredential(env, credentialId) {
  if (!credentialId || typeof credentialId !== "string" || credentialId.length > 80) return null;
  return env.DB.prepare(
    "SELECT * FROM ai_api_credentials WHERE id = ?"
  ).bind(credentialId).first();
}

export async function renameCredential(env, credentialId, updates, actor) {
  const credential = await loadCredential(env, credentialId);
  if (!credential) return { ok: false, error: "Key not found." };

  const next = {};
  if (updates.name !== undefined) {
    if (!CREDENTIAL_NAME_PATTERN.test(String(updates.name).trim())) {
      return { ok: false, error: "Invalid name." };
    }
    next.name = String(updates.name).trim();
  }
  if (updates.priority !== undefined) {
    if (!Number.isInteger(updates.priority) || updates.priority < 0 || updates.priority > 1000) {
      return { ok: false, error: "Priority must be 0-1000." };
    }
    next.priority = updates.priority;
  }
  if (updates.defaultModel !== undefined) {
    const model = updates.defaultModel === null || updates.defaultModel === ""
      ? null
      : String(updates.defaultModel).trim();
    if (model && !MODEL_NAME_PATTERN.test(model)) {
      return { ok: false, error: "Invalid model name." };
    }
    next.default_model = model;
  }

  if (!Object.keys(next).length) return { ok: false, error: "Nothing to update." };

  await env.DB.prepare(
    `UPDATE ai_api_credentials
     SET name = COALESCE(?, name), priority = COALESCE(?, priority),
         default_model = COALESCE(?, default_model), updated_at = ?
     WHERE id = ?`
  ).bind(next.name ?? null, next.priority ?? null, next.default_model ?? null, nowIso(), credentialId).run();

  await credentialAudit(env, actor, "key_updated", credentialId, credential.provider_id, {
    fields: Object.keys(next)
  });
  return { ok: true };
}

/** enable / disable / quarantine transitions (validated, audited). */
export async function setCredentialStatus(env, credentialId, action, actor) {
  const credential = await loadCredential(env, credentialId);
  if (!credential) return { ok: false, error: "Key not found." };

  const transitions = {
    enable: { enabled: 1, status: credential.status === "quarantined" ? "untested" : credential.status },
    disable: { enabled: 0, status: credential.status },
    quarantine: { enabled: credential.enabled, status: "quarantined" },
    // Quarantine lift: an explicit test re-validates the key.
    unquarantine: { enabled: credential.enabled, status: "untested" }
  };

  const transition = transitions[action];
  if (!transition) return { ok: false, error: "Unknown status action." };

  await env.DB.prepare(
    "UPDATE ai_api_credentials SET enabled = ?, status = ?, updated_at = ? WHERE id = ?"
  ).bind(transition.enabled, transition.status, nowIso(), credentialId).run();

  await credentialAudit(env, actor, `key_${action}d`, credentialId, credential.provider_id, {});
  return { ok: true };
}

/**
 * Deleting a key removes the encrypted credential and its selection
 * eligibility immediately. Non-sensitive audit history is preserved
 * (credential ids remain, but no key material ever existed in it).
 */
export async function deleteCredential(env, credentialId, actor) {
  const credential = await loadCredential(env, credentialId);
  if (!credential) return { ok: false, error: "Key not found." };

  await env.DB.batch([
    env.DB.prepare("DELETE FROM ai_api_credentials WHERE id = ?").bind(credentialId),
    // Anonymize usage attribution for the deleted credential while
    // keeping the aggregate metrics intact.
    env.DB.prepare(
      "UPDATE ai_usage_events SET credential_id = NULL WHERE credential_id = ?"
    ).bind(credentialId)
  ]);

  await credentialAudit(env, actor, "key_deleted", null, credential.provider_id, {
    deletedCredentialId: credentialId,
    name: credential.name
  });

  return { ok: true, message: `Key "${credential.name}" deleted. It can no longer be selected.` };
}

// ---------------------------------------------------------------------
// Key testing — minimal cost: GET /models, never a generation call
// ---------------------------------------------------------------------

export const KEY_TEST_TIMEOUT_MS = 10000;
export const RATE_LIMIT_DEFAULT_COOLDOWN_MS = 60000;

/** Maps an HTTP outcome to a test result label. */
export function keyTestResultLabel(status) {
  return {
    valid: "Valid",
    invalid: "Invalid",
    rate_limited: "Rate limited",
    provider_unavailable: "Provider unavailable",
    model_unavailable: "Model unavailable",
    timeout: "Timeout",
    unknown: "Unknown"
  }[status] || "Unknown";
}

export async function testCredential(env, credentialId, actor) {
  const credential = await loadCredential(env, credentialId);
  if (!credential) return { ok: false, error: "Key not found." };

  if (!isEncryptionConfigured(env)) {
    return { ok: false, error: "Credential encryption is not configured; stored keys cannot be tested." };
  }

  let apiKey;
  try {
    apiKey = await decryptSecret(env, credential.encrypted_key);
  } catch (error) {
    logError("ai.key.decrypt", error, { credentialId });
    return { ok: false, error: "The stored key could not be decrypted (encryption key changed?)." };
  }

  const provider = await getProviderById(env, credential.provider_id);
  if (!provider) return { ok: false, error: "Provider not found." };

  const startedAt = Date.now();
  let result = "unknown";
  let sanitizedError = null;
  let models = null;
  let rateLimitResetAt = null;

  try {
    const response = await fetchWithTimeout(`${provider.base_url.replace(/\/$/, "")}/models`, {
      method: "GET",
      headers: { "Authorization": `Bearer ${apiKey}` }
    }, KEY_TEST_TIMEOUT_MS);

    const latencyMs = Date.now() - startedAt;

    if (response.status === 402) {
      result = "provider_unavailable";
      sanitizedError = "Provider now requires payment (marked paid, disabled under the free-only policy)";
      await markProviderPaid(env, credential.provider_id, `HTTP ${response.status} during key test`);
    } else if (response.status === 401 || response.status === 403) {
      result = "invalid";
      sanitizedError = "Authentication failed (invalid credential)";
    } else if (response.status === 429) {
      result = "rate_limited";
      sanitizedError = "Rate limited during test";
      rateLimitResetAt = rateLimitResetFromResponse(response);
    } else if (response.status >= 500) {
      result = "provider_unavailable";
      sanitizedError = `Provider responded with ${response.status}`;
    } else if (response.ok) {
      const data = await response.json().catch(() => null);
      models = Array.isArray(data?.data)
        ? data.data.map(entry => entry.id).filter(id => typeof id === "string")
        : [];
      if (credential.default_model && models.length && !models.includes(credential.default_model)) {
        result = "model_unavailable";
        sanitizedError = `Model "${credential.default_model}" is not available for this key`;
      } else {
        result = "valid";
      }
    } else {
      result = "unknown";
      sanitizedError = `Provider responded with ${response.status}`;
    }

    await applyKeyTestResult(env, credential, provider, {
      result, latencyMs, sanitizedError, rateLimitResetAt, models
    });
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    result = error?.name === "TimeoutError" || /aborted|timeout/i.test(String(error?.message))
      ? "timeout"
      : "provider_unavailable";
    sanitizedError = "Provider unreachable";
    await applyKeyTestResult(env, credential, provider, {
      result, latencyMs, sanitizedError, rateLimitResetAt: null, models: null
    });
  }

  await credentialAudit(env, actor, "key_tested", credential.id, credential.provider_id, {
    result,
    latencyMs: Date.now() - startedAt
  });

  if (result === "invalid") {
    await raiseAlert(env, "key_invalid", "critical",
      `API key "${credential.name}" (${provider.display_name}) failed authentication and was marked invalid.`,
      { credentialId: credential.id, providerId: provider.id },
      `key-invalid:${credential.id}`);
  } else if (result === "provider_unavailable") {
    await raiseAlert(env, "provider_unavailable", "warning",
      `Provider ${provider.display_name} was unreachable during a key test.`,
      { providerId: provider.id },
      `provider-down:${provider.id}:${new Date().toISOString().slice(0, 10)}`);
  } else if (result === "rate_limited") {
    await raiseAlert(env, "rate_limited", "warning",
      `API key "${credential.name}" hit a rate limit during testing; cooling down.`,
      { credentialId: credential.id },
      `key-ratelimit:${credential.id}:${new Date().toISOString().slice(0, 10)}`);
  }

  return { ok: true, result, label: keyTestResultLabel(result) };
}

export function rateLimitResetFromResponse(response) {
  const retryAfter = Number(response.headers.get("Retry-After"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return new Date(Date.now() + retryAfter * 1000).toISOString();
  }
  // Some providers expose a unix-epoch reset header.
  const resetEpoch = Number(response.headers.get("x-ratelimit-reset-requests") ||
    response.headers.get("x-ratelimit-reset-tokens"));
  if (Number.isFinite(resetEpoch) && resetEpoch > Date.now() / 1000 && resetEpoch < 1e12) {
    return new Date(resetEpoch * 1000).toISOString();
  }
  return new Date(Date.now() + RATE_LIMIT_DEFAULT_COOLDOWN_MS).toISOString();
}

export async function applyKeyTestResult(env, credential, provider, { result, latencyMs, sanitizedError, rateLimitResetAt, models }) {
  const updates = {
    last_tested_at: nowIso(),
    last_error: sanitizedError,
    avg_latency_ms: latencyMs,
    rate_limit_reset_at: rateLimitResetAt
  };

  if (result === "valid") {
    updates.status = "valid";
    updates.consecutive_failures = 0;
    updates.last_error = null;
    updates.rate_limit_reset_at = null;
  } else if (result === "invalid") {
    updates.status = "invalid";
    updates.error_count = credential.error_count + 1;
  } else if (result === "model_unavailable") {
    // The key authenticates; only the configured model is missing.
    updates.status = "valid";
  } else if (result === "timeout" || result === "provider_unavailable") {
    updates.consecutive_failures = credential.consecutive_failures + 1;
    if (credential.consecutive_failures + 1 >= 5 && credential.status !== "quarantined") {
      updates.status = "quarantined";
      await raiseAlert(env, "key_quarantined", "warning",
        `API key "${credential.name}" was auto-quarantined after repeated failures.`,
        { credentialId: credential.id },
        `key-quarantined:${credential.id}`);
    }
  }

  const setClause = Object.keys(updates).map(key => `${key} = ?`).join(", ");
  await env.DB.prepare(
    `UPDATE ai_api_credentials SET ${setClause}, updated_at = ? WHERE id = ?`
  ).bind(...Object.values(updates), nowIso(), credential.id).run();

  // Provider status reflects the test outcome (ok / down / degraded).
  const providerStatus = result === "valid" || result === "model_unavailable"
    ? "ok"
    : result === "rate_limited"
      ? "degraded"
      : result === "invalid"
        ? "ok" // The provider is fine; this key is not.
        : "down";
  await env.DB.prepare(
    "UPDATE ai_providers SET status = ?, last_checked_at = ? WHERE id = ?"
  ).bind(providerStatus, nowIso(), provider.id).run().catch(() => {});
  envCacheDelete(env, "ai:providers");

  // Provider-level circuit: a successful test closes it, a failed one
  // feeds the failure counter.
  await recordProviderCircuitOutcome(env, provider.id,
    result === "valid" || result === "model_unavailable");

  // Model catalog (best effort, bounded), with conservative capability
  // labels from the known-pattern registry.
  if (Array.isArray(models) && models.length) {
    const values = models.slice(0, 100).map(() => `(?, ?, ?, ?)`);
    await env.DB.prepare(
      `INSERT OR IGNORE INTO ai_model_catalog (provider_id, model, seen_at, capabilities) VALUES ${values.join(",")}`
    ).bind(...models.slice(0, 100).flatMap(model => {
      const known = KNOWN_MODEL_CAPABILITY_PATTERNS.find(entry => entry.pattern.test(model));
      return [provider.id, model, nowIso(), known ? known.capabilities.join(",") : "text"];
    })).run().catch(() => {});
  }
}

/** Tests every enabled key. Deliberately bounded: no parallelism. */
export async function testAllEnabledCredentials(env, actor) {
  const rows = await env.DB.prepare(
    "SELECT id FROM ai_api_credentials WHERE enabled = 1 ORDER BY priority ASC"
  ).all();

  const results = [];
  for (const row of rows.results || []) {
    const test = await testCredential(env, row.id, actor);
    results.push({ credentialId: row.id, ok: test.ok, result: test.result, label: test.label });
  }
  return results;
}

// ---------------------------------------------------------------------
// Intelligent routing (automatic key rotation)
// ---------------------------------------------------------------------

/**
 * Atomically claims the best eligible credential. One conditional
 * UPDATE with a subquery and RETURNING: two concurrent requests can
 * never claim the same row unnoticed, and the claim itself records
 * the selection (request_count + last_used_at) — no read-modify-write
 * race, no duplicate queries.
 *
 * Eligibility: enabled, status valid or untested (never invalid or
 * quarantined), rate-limit cooldown expired, provider not excluded.
 * Ordering: priority first, then least-recently-used (round-robin
 * within a priority tier), then least-used, then id for determinism.
 */
/**
 * Shared ordering for credential selection (v10). Used by the real
 * claim (selectCredential) AND the read-only preview so the preview
 * always shows what the router would actually pick.
 */
function routingOrderClause(strategy, preferFree, autoRotation) {
  // The free-first and lowest-cost strategies imply the cost split —
  // choosing them means free-class keys go first even when the
  // separate preferFree toggle is OFF (docs/AI_ROUTING.md).
  const costAware = preferFree || strategy === "free-first" || strategy === "lowest-cost";
  const costClause = costAware
    ? `CASE WHEN p.free_tier = 'free' OR c.default_model LIKE '%:free'
              THEN 0 ELSE 1 END ASC, `
    : "";
  const lru = "COALESCE(c.last_used_at, c.created_at) ASC, c.request_count ASC, c.id ASC";
  const latency = "(c.avg_latency_ms IS NULL) ASC, c.avg_latency_ms ASC, c.id ASC";
  const rotationLive = strategy !== "strict-priority" && autoRotation;
  return {
    "priority-rr": `c.priority ASC, ${costClause}${rotationLive ? lru : "c.id ASC"}`,
    "strict-priority": `c.priority ASC, ${costClause}c.id ASC`,
    "free-first": `${costClause}c.priority ASC, ${rotationLive ? lru : "c.id ASC"}`,
    "lowest-latency": `c.priority ASC, ${costClause}${latency}`,
    "lowest-cost": `${costClause}c.priority ASC, ${latency}`
  }[strategy] || `c.priority ASC, ${costClause}${lru}`;
}

export async function selectCredential(env, { excludeIds = [], excludeProviders = [], providerId = null } = {}) {
  const excludeIdList = excludeIds.filter(id => typeof id === "string");
  const excludeProviderList = excludeProviders.filter(id => typeof id === "string");

  // Strategy + free-preference (v10): the five supported strategies map
  // to different ORDER BY shapes below. Cost-aware routing (v9.2): when
  // free-model preference is ON, keys whose model is KNOWN free are
  // tried before cost-unknown keys. A model is known-free only by an
  // explicit signal — the operator-flagged provider (free_tier =
  // 'free') or OpenRouter's "<model>:free" naming convention.
  // Everything else is honestly "unknown cost" and never guessed.
  let strategy = "priority-rr";
  let preferFree = true;
  let autoRotation = true;
  try {
    const config = await getRoutingConfig(env);
    strategy = ROUTING_STRATEGIES.includes(config.strategy) ? config.strategy : "priority-rr";
    preferFree = config.preferFree !== false;
    autoRotation = config.autoRotationEnabled !== false;
  } catch {
    strategy = "priority-rr";
  }

  // Shared with the read-only preview so both always agree.
  const ordering = routingOrderClause(strategy, preferFree, autoRotation);

  // Free-only policy: in strict mode, paid providers never serve a
  // request. Circuit breakers: a provider that failed repeatedly is
  // excluded until its cooldown passes (then it gets half-open probes).
  const strictFreeOnly = isFreeOnlyStrict(env);
  // v16: strict free-only serves ONLY verified-free providers. Paid AND
  // unknown-cost rows are excluded — an unclassified provider is never
  // silently treated as free.
  const freeOnlyClause = strictFreeOnly ? "AND p.free_tier = 'free'" : "";
  const circuitCutoff = new Date(Date.now() - CIRCUIT_BREAKER.COOLDOWN_MS).toISOString();

  try {
    return await env.DB.prepare(
      `UPDATE ai_api_credentials
       SET last_used_at = ?, request_count = request_count + 1
       WHERE id = (
         SELECT c.id FROM ai_api_credentials c
         JOIN ai_providers p ON p.id = c.provider_id
         WHERE c.enabled = 1
           AND c.status IN ('valid', 'untested')
           AND (c.rate_limit_reset_at IS NULL OR c.rate_limit_reset_at <= ?)
           ${freeOnlyClause}
           AND (p.circuit_state IS NULL OR p.circuit_state != 'open'
                OR p.circuit_opened_at IS NULL OR p.circuit_opened_at <= ?)
           AND (p.quota_state IS NULL OR p.quota_state != 'exhausted')
           AND c.provider_id NOT IN (${excludeProviderList.map(() => "?").join(",") || "''"})
           ${excludeIdList.length ? `AND c.id NOT IN (${excludeIdList.map(() => "?").join(",")})` : ""}
           ${providerId ? "AND c.provider_id = ?" : ""}
         ORDER BY ${ordering}
         LIMIT 1
       )
       RETURNING *`
    ).bind(
      nowIso(),
      nowIso(),
      circuitCutoff,
      ...excludeProviderList,
      ...excludeIdList,
      ...(providerId ? [providerId] : [])
    ).first();
  } catch (error) {
    logError("router.select", error);
    return null;
  }
}

/** Read-only preview of the next eligible key (no claim). */
export async function previewNextCredential(env) {
  // v10: the preview mirrors the REAL router — same eligibility
  // (free-only strict, circuit breakers, quotas, rate-limit cooldown)
  // and the same strategy ordering — so "next eligible key" is what
  // the router would actually claim next, never a simplified guess.
  try {
    const config = await getRoutingConfig(env);
    const strategy = ROUTING_STRATEGIES.includes(config.strategy) ? config.strategy : "priority-rr";
    const ordering = routingOrderClause(
      strategy, config.preferFree !== false, config.autoRotationEnabled !== false);
    const freeOnlyClause = isFreeOnlyStrict(env)
      ? "AND p.free_tier = 'free'" : "";
    const circuitCutoff = new Date(Date.now() - CIRCUIT_BREAKER.COOLDOWN_MS).toISOString();
    return await env.DB.prepare(
      `SELECT c.id, c.name, c.provider_id, c.masked_hint, c.priority, c.status
       FROM ai_api_credentials c
       JOIN ai_providers p ON p.id = c.provider_id
       WHERE c.enabled = 1 AND c.status IN ('valid', 'untested')
         AND (c.rate_limit_reset_at IS NULL OR c.rate_limit_reset_at <= ?)
         ${freeOnlyClause}
         AND (p.circuit_state IS NULL OR p.circuit_state != 'open'
              OR p.circuit_opened_at IS NULL OR p.circuit_opened_at <= ?)
         AND (p.quota_state IS NULL OR p.quota_state != 'exhausted')
       ORDER BY ${ordering}
       LIMIT 1`
    ).bind(nowIso(), circuitCutoff).first();
  } catch {
    return null;
  }
}

/**
 * v9.3 — bulk re-encryption after an encryption-key rotation.
 *
 * SECURITY.md "Rotating the encryption key": set
 * AI_CREDENTIAL_ENCRYPTION_KEY to the new secret and
 * AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS to the old one, deploy, then
 * run this migration. Every stored credential that is not yet
 * decryptable with the CURRENT key is decrypted via the previous-key
 * fallback and rewritten with the current key, so the PREVIOUS secret
 * can be dropped afterwards. Rows already on the current key are left
 * untouched (the run is idempotent); rows neither key can decrypt are
 * reported — never guessed at, never deleted.
 */
export async function reencryptAllCredentials(env, actor = "dashboard") {
  if (!isEncryptionConfigured(env)) {
    return { ok: false, error: "AI_CREDENTIAL_ENCRYPTION_KEY is not configured" };
  }

  let rows = [];
  try {
    const result = await env.DB.prepare(
      "SELECT id, name, encrypted_key FROM ai_api_credentials ORDER BY id"
    ).all();
    rows = result.results || [];
  } catch (error) {
    logError("credentials.reencrypt.list", error);
    return { ok: false, error: "database_unavailable" };
  }

  let migrated = 0;
  let unchanged = 0;
  const failed = [];
  for (const row of rows) {
    try {
      // Already decryptable with the current key → nothing to migrate.
      await decryptSecretWithKey(env, row.encrypted_key, env.AI_CREDENTIAL_ENCRYPTION_KEY);
      unchanged += 1;
      continue;
    } catch {
      // Not on the current key: needs the previous key (or is broken).
    }
    try {
      const plaintext = await decryptSecret(env, row.encrypted_key);
      const freshEnvelope = await encryptSecret(env, plaintext);
      await env.DB.prepare(
        "UPDATE ai_api_credentials SET encrypted_key = ?, updated_at = ? WHERE id = ?"
      ).bind(freshEnvelope, nowIso(), row.id).run();
      migrated += 1;
    } catch (error) {
      failed.push({ id: row.id, name: row.name, reason: String(error?.message || error) });
    }
  }

  await credentialAudit(env, actor, "credentials_reencrypted", null, null, {
    total: rows.length,
    migrated,
    unchanged,
    failed: failed.length
  });
  return { ok: failed.length === 0, total: rows.length, migrated, unchanged, failed };
}

/** Records the outcome of an attempt with a claimed credential. */
export async function recordCredentialResult(env, credential, { ok, result, latencyMs, rateLimitResetAt }) {
  try {
    const updates = { avg_latency_ms: latencyMs ?? null };
    if (ok) {
      updates.status = "valid";
      updates.consecutive_failures = 0;
      updates.last_error = null;
    } else {
      updates.error_count = credential.error_count + 1;
      updates.last_error = ({
        auth_failed: "Authentication failed",
        rate_limited: "Rate limited (cooling down)",
        provider_error: "Provider error",
        timeout: "Request timed out",
        network: "Network failure",
        model_unavailable: "Model unavailable"
      })[result] || "Request failed";

      if (result === "auth_failed") {
        updates.status = "invalid";
      } else if (result === "rate_limited") {
        updates.rate_limit_reset_at = rateLimitResetAt || new Date(Date.now() + RATE_LIMIT_DEFAULT_COOLDOWN_MS).toISOString();
      } else {
        updates.consecutive_failures = credential.consecutive_failures + 1;
        if (credential.consecutive_failures + 1 >= 5 && credential.status !== "quarantined") {
          updates.status = "quarantined";
          await raiseAlert(env, "key_quarantined", "warning",
            `API key "${credential.name}" was auto-quarantined after repeated failures.`,
            { credentialId: credential.id },
            `key-quarantined:${credential.id}`);
        }
      }
    }

    const setClause = Object.keys(updates).map(key => `${key} = ?`).join(", ");
    await env.DB.prepare(
      `UPDATE ai_api_credentials SET ${setClause}, updated_at = ? WHERE id = ?`
    ).bind(...Object.values(updates), nowIso(), credential.id).run();
  } catch (error) {
    logError("router.record", error, { credentialId: credential?.id });
  }
}

// ---------------------------------------------------------------------
// Provider-native adapters (v9.2)
// ---------------------------------------------------------------------

const PROVIDER_KINDS = new Set(["remote", "openai", "gemini_native", "cloudflare_native"]);

/** Kinds a user may pick when registering a provider (remote = legacy default). */
export const SELECTABLE_PROVIDER_KINDS = ["openai", "gemini_native", "cloudflare_native"];

/** Validated provider kind; anything unexpected falls back to the
 *  OpenAI-compatible default (the pre-v9.2 behaviour for every row). */
export function providerKind(provider) {
  const kind = provider?.kind;
  return PROVIDER_KINDS.has(kind) ? kind : "remote";
}

/**
 * Builds the HTTP request for one chat completion for the provider's
 * native protocol:
 *  - remote / openai       — OpenAI-compatible /chat/completions (default)
 *  - gemini_native          — Google generateContent REST format
 *  - cloudflare_native      — Workers AI REST /accounts/<id>/ai/run/<model>
 *    (base_url ends with .../ai, e.g.
 *     https://api.cloudflare.com/client/v4/accounts/<account_id>/ai)
 */
export function buildChatRequest(provider, apiKey, model, messages, options) {
  const kind = providerKind(provider);
  const base = String(provider.base_url || "").replace(/\/$/, "");

  if (kind === "gemini_native") {
    const systemTexts = [];
    const contents = [];
    for (const message of messages) {
      const text = typeof message?.content === "string" ? message.content : "";
      if (message.role === "system") {
        if (text) systemTexts.push(text);
      } else {
        contents.push({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text }]
        });
      }
    }
    const body = {
      contents,
      generationConfig: {
        temperature: options.temperature,
        maxOutputTokens: options.maxCompletionTokens
      }
    };
    if (systemTexts.length) body.systemInstruction = { parts: [{ text: systemTexts.join("\n\n") }] };
    return {
      url: `${base}/models/${encodeURIComponent(model)}:generateContent`,
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body
    };
  }

  if (kind === "cloudflare_native") {
    return {
      url: `${base}/run/${encodeURIComponent(model)}`,
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
      body: {
        messages,
        temperature: options.temperature,
        max_tokens: options.maxCompletionTokens
      }
    };
  }

  return {
    url: `${base}/chat/completions`,
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
    body: {
      model,
      messages,
      temperature: options.temperature,
      max_completion_tokens: options.maxCompletionTokens
    }
  };
}

/** Normalizes a native response body to { content, usage }. */
export function normalizeChatResponse(provider, data) {
  const kind = providerKind(provider);

  if (kind === "gemini_native") {
    const parts = Array.isArray(data?.candidates?.[0]?.content?.parts)
      ? data.candidates[0].content.parts
      : [];
    const content = parts
      .map(part => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
    const meta = data?.usageMetadata;
    const usage = meta && Number.isFinite(meta.promptTokenCount)
      ? {
          prompt_tokens: meta.promptTokenCount,
          completion_tokens: Number.isFinite(meta.candidatesTokenCount) ? meta.candidatesTokenCount : 0,
          total_tokens: Number.isFinite(meta.totalTokenCount)
            ? meta.totalTokenCount
            : meta.promptTokenCount + (Number.isFinite(meta.candidatesTokenCount) ? meta.candidatesTokenCount : 0)
        }
      : null;
    return { content, usage };
  }

  if (kind === "cloudflare_native") {
    const result = data?.result;
    const raw = typeof result?.response === "string"
      ? result.response
      : result?.choices?.[0]?.message?.content;
    return {
      content: typeof raw === "string" ? raw.trim() : "",
      usage: data?.usage || result?.usage || null
    };
  }

  const content = data?.choices?.[0]?.message?.content;
  return { content: typeof content === "string" ? content.trim() : "", usage: data?.usage || null };
}

/**
 * Cost class of one model — honest by construction: "free" requires an
 * explicit signal (operator-flagged free_tier provider or OpenRouter's
 * "<model>:free" convention); everything else is "unknown" (never a
 * guessed price, and never silently treated as free).
 */
export function modelPriceClass(provider, model) {
  if (provider?.free_tier === "free") return "free";
  if (typeof model === "string" && /:free$/i.test(model)) return "free";
  return "unknown";
}

/** v16: a provider base URL must be https and pass the external-URL
 *  SSRF rules (no IP literals, private hosts, odd ports, embedded
 *  credentials). Shared by the dashboard registration and the request
 *  path so both always agree. */
export function isSafeProviderBaseUrl(rawUrl) {
  try {
    const url = assertSafeExternalUrl(rawUrl);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

/** One chat-completions call through a claimed credential. */
export async function callProviderChat(env, credential, apiKey, messages, options) {
  const provider = await getProviderById(env, credential.provider_id);
  if (!provider) throw Object.assign(new Error("provider_missing"), { kind: "provider_error" });

  const model = options.model ||
    credential.default_model ||
    (credential.provider_id === "groq" ? resolveGroqModel(env) : null);
  if (!model) {
    throw Object.assign(new Error("no model configured for this key"), { kind: "model_unavailable" });
  }

  // v16 SSRF guard: the stored base URL must be https AND pass the
  // same validation as at registration (no IP literals, no private
  // hosts, no odd ports, no embedded credentials) — even if the row was
  // modified directly in D1.
  if (!/^https:\/\//.test(String(provider.base_url || "")) ||
      !isSafeProviderBaseUrl(provider.base_url)) {
    throw Object.assign(
      new Error("provider base URL rejected (SSRF protection)"),
      { kind: "provider_error" }
    );
  }

  const startedAt = Date.now();
  const request = buildChatRequest(provider, apiKey, model, messages, options);
  let response;
  try {
    // Stage 17 SSRF: redirects are followed MANUALLY with every target
    // re-asserted (no IP literals, private hosts, odd ports, embedded
    // credentials) — a provider endpoint can no longer bounce the
    // request to an internal destination.
    response = await fetchWithRedirectGuard(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: options.signal,
      timeoutMs: LIMITS.GROQ_TIMEOUT_MS
    });
  } catch (error) {
    // Stage 17: an explicitly cancelled turn is terminal — never retried
    // on another provider (the user asked to stop, not to fail over).
    if (options.signal?.aborted) {
      throw Object.assign(new Error("cancelled"), { kind: "cancelled" });
    }
    if (/blocked|SSRF|not a valid URL|URL is too long|redirect/i.test(String(error?.message))) {
      // Redirect/SSRF refusal from the guard: terminal for this
      // credential, honestly classifiable, never retried on the same URL.
      throw Object.assign(
        new Error("provider request blocked (SSRF redirect protection)"),
        { kind: "provider_error" }
      );
    }
    throw Object.assign(
      new Error(/aborted|timeout/i.test(String(error?.message)) ? "timeout" : "network"),
      { kind: /aborted|timeout/i.test(String(error?.message)) ? "timeout" : "network" }
    );
  }

  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error("Authentication failed"), { kind: "auth_failed", status: response.status });
  }
  if (response.status === 429) {
    throw Object.assign(new Error("Rate limited"), {
      kind: "rate_limited",
      rateLimitResetAt: rateLimitResetFromResponse(response)
    });
  }
  if (response.status === 402) {
    throw Object.assign(new Error("Payment required"), { kind: "payment_required" });
  }
  if (response.status >= 500) {
    throw Object.assign(new Error(`Provider error ${response.status}`), { kind: "provider_error" });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Provider error ${response.status}`), { kind: "provider_error" });
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw Object.assign(new Error("Invalid JSON response"), { kind: "provider_error" });
  }

  const { content, usage } = normalizeChatResponse(provider, data);
  return {
    content,
    usage,
    latencyMs: Date.now() - startedAt,
    model
  };
}

// ---------------------------------------------------------------------
// Daily token budgets (Phase 23)
// ---------------------------------------------------------------------

export async function getTodayTokenUsage(env) {
  const cached = envCacheGet(env, "ai:tokens:today");
  if (cached !== undefined) return cached;

  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(total_tokens), 0) AS tokens FROM ai_usage_events WHERE created_at >= ?"
  ).bind(dayStart.toISOString()).first();

  const tokens = row?.tokens ?? 0;
  envCacheSet(env, "ai:tokens:today", tokens, 30000);
  return tokens;
}

/**
 * Soft limit: one alert per day. Hard limit: the request is refused
 * with a friendly message. Both are configurable (dashboard AI Control
 * Center); null means unlimited.
 */
export async function checkDailyTokenBudget(env) {
  const config = await getRoutingConfig(env);
  if (!config.dailySoftTokenLimit && !config.dailyHardTokenLimit) {
    return { allowed: true };
  }

  let used;
  try {
    used = await getTodayTokenUsage(env);
  } catch (error) {
    logError("budget.usage", error);
    return { allowed: true }; // DB unavailable: never block the app
  }

  if (config.dailyHardTokenLimit && used >= config.dailyHardTokenLimit) {
    return {
      allowed: false,
      reason:
        "AI usage limit reached for today (hard limit). The limit resets at 00:00 UTC and can be changed in the dashboard AI Control Center."
    };
  }

  if (config.dailySoftTokenLimit && used >= config.dailySoftTokenLimit) {
    await raiseAlert(env, "usage_soft_limit", "warning",
      `Daily soft AI usage limit reached (${used} tokens today).`,
      { used, limit: config.dailySoftTokenLimit },
      `budget-soft:${new Date().toISOString().slice(0, 10)}`);
  }

  return { allowed: true, used };
}

// ---------------------------------------------------------------------
// Alerts and notification preferences (Phase 20)
// ---------------------------------------------------------------------

export const ALERT_CATEGORIES = ["automation_success", "automation_failure", "alerts", "proactive"];

/** Alert targets: configured operators, or dashboard-only if none. */
export function alertTargets(env) {
  return parseOperatorIds(env);
}

export async function raiseAlert(env, kind, severity, message, details, dedupeKey) {
  try {
    const insert = await env.DB.prepare(
      `INSERT OR IGNORE INTO alerts
         (id, created_at, kind, severity, message, details_json, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      generateId("alr"), nowIso(), kind, severity,
      String(message).slice(0, 500), JSON.stringify(details || {}),
      dedupeKey || null
    ).run();

    if (insert?.meta?.changes !== 1) {
      return null; // duplicate suppressed
    }

    const alert = {
      id: null, kind, severity, message,
      details_json: JSON.stringify(details || {})
    };

    // Deliver to operators (when configured) unless suppressed by
    // their notification preferences or deferred by quiet hours
    // (critical alerts always bypass quiet hours).
    for (const target of alertTargets(env)) {
      if (!(await getNotificationPref(env, target, "alerts"))) continue;
      if (!(await alertDeliveryAllowed(env, target, severity))) continue;
      const delivered = await sendChannelRaw(
        env, target, target.platformUserId,
        `ALERT (${severity.toUpperCase()})\n\n${message}`
      ).catch(() => ({ ok: false }));
      if (delivered?.ok) {
        await env.DB.prepare(
          "UPDATE alerts SET delivered_at = ? WHERE id IS NULL OR dedupe_key = ?"
        ).bind(nowIso(), dedupeKey || "").run().catch(() => {});
        break;
      }
    }
    return alert;
  } catch (error) {
    logError("alerts.raise", error, { kind });
    return null;
  }
}

export async function getNotificationPref(env, identity, category) {
  try {
    const row = await env.DB.prepare(
      `SELECT enabled FROM notification_preferences
       WHERE platform = ? AND platform_user_id = ? AND category = ?`
    ).bind(identity.platform, identity.platformUserId, category).first();
    return row ? row.enabled === 1 : true; // default: enabled
  } catch {
    return true;
  }
}

export async function setNotificationPref(env, identity, category, enabled) {
  await env.DB.prepare(
    `INSERT INTO notification_preferences
       (platform, platform_user_id, category, enabled, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(platform, platform_user_id, category) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`
  ).bind(identity.platform, identity.platformUserId, category, enabled ? 1 : 0, nowIso()).run();
}

// ---------------------------------------------------------------------
// System monitoring events (Phase 18)
// ---------------------------------------------------------------------
//
// Event-driven (recorded where errors happen), never polling. All
// entries are sanitized: level, scope, short message, ids only.

export async function recordSystemEvent(env, level, scope, message, details) {
  try {
    await env.DB.prepare(
      `INSERT INTO system_events (id, created_at, level, scope, message, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      generateId("sev"), nowIso(), level, scope,
      String(message).slice(0, 300), JSON.stringify(details || {})
    ).run();
  } catch {
    // Monitoring must never break the monitored path.
  }
}

export async function recordSecurityEvent(env, kind, details) {
  try {
    await env.DB.prepare(
      `INSERT INTO security_events (id, created_at, kind, details_json)
       VALUES (?, ?, ?, ?)`
    ).bind(generateId("sec"), nowIso(), kind, JSON.stringify(details || {})).run();
  } catch {
    // Same rule.
  }
}

/** Aggregated monitoring summary (one query per metric, parallelized). */
export async function monitoringSummary(env) {
  const dayAgo = new Date(Date.now() - 86400000).toISOString();
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();

  const [
    errorsDay, warnDay, telegramErrorsDay, providerFailuresDay,
    failedRunsDay, queuedRuns, providerLatency, rateLimitEventsDay
  ] = await Promise.all([
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM system_events WHERE level = 'error' AND created_at >= ?"
    ).bind(dayAgo).first().catch(() => ({ c: 0 })),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM system_events WHERE level = 'warn' AND created_at >= ?"
    ).bind(dayAgo).first().catch(() => ({ c: 0 })),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM system_events WHERE scope = 'telegram.delivery' AND created_at >= ?"
    ).bind(dayAgo).first().catch(() => ({ c: 0 })),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM ai_provider_failovers WHERE created_at >= ?"
    ).bind(weekAgo).first().catch(() => ({ c: 0 })),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM automation_execution_runs WHERE status = 'failed' AND created_at >= ?"
    ).bind(dayAgo).first().catch(() => ({ c: 0 })),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM automation_execution_runs WHERE status = 'queued'"
    ).first().catch(() => ({ c: 0 })),
    env.DB.prepare(
      `SELECT provider_id, AVG(latency_ms) AS latency, COUNT(*) AS requests
       FROM ai_usage_events WHERE created_at >= ? AND provider_id IS NOT NULL
       GROUP BY provider_id`
    ).bind(weekAgo).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      "SELECT COUNT(*) AS c FROM alerts WHERE kind = 'rate_limited' AND created_at >= ?"
    ).bind(dayAgo).first().catch(() => ({ c: 0 }))
  ]);

  return {
    errors24h: errorsDay?.c ?? 0,
    warnings24h: warnDay?.c ?? 0,
    telegramErrors24h: telegramErrorsDay?.c ?? 0,
    providerFailures7d: providerFailuresDay?.c ?? 0,
    failedRuns24h: failedRunsDay?.c ?? 0,
    queuedRuns: queuedRuns?.c ?? 0,
    rateLimitEvents24h: rateLimitEventsDay?.c ?? 0,
    providerLatency: providerLatency.results || []
  };
}

export async function recentSystemEvents(env, limit, level) {
  const cappedLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const where = level && ["error", "warn", "info"].includes(level)
    ? "WHERE level = ?" : "";
  const params = where ? [level, cappedLimit] : [cappedLimit];
  const rows = await env.DB.prepare(
    `SELECT id, created_at, level, scope, message FROM system_events
     ${where} ORDER BY created_at DESC LIMIT ?`
  ).bind(...params).all();
  return rows.results || [];
}

// ---------------------------------------------------------------------
// Backup and disaster recovery (Phase 19)
// ---------------------------------------------------------------------
//
// Verified user-data exports. Never includes credentials (encrypted or
// otherwise), sessions or security events — those stay in D1 only.

export async function createBackup(env) {
  const [
    plans, schedules, runs, memories, goals, tasks, knowledge,
    research, usage, settings, alerts, audit
  ] = await Promise.all([
    env.DB.prepare("SELECT * FROM automation_plans ORDER BY created_at").all(),
    env.DB.prepare("SELECT * FROM automation_runtime_schedules ORDER BY created_at").all(),
    env.DB.prepare(
      "SELECT id, plan_id, status, attempt_count, max_attempts, created_at, completed_at, last_error, result_json FROM automation_execution_runs ORDER BY created_at DESC LIMIT 500"
    ).all(),
    env.DB.prepare("SELECT * FROM user_memory WHERE active = 1 ORDER BY updated_at").all(),
    env.DB.prepare("SELECT * FROM goals ORDER BY created_at").all(),
    env.DB.prepare("SELECT * FROM tasks ORDER BY created_at").all(),
    env.DB.prepare(
      "SELECT id, title, source_type, source_ref, tags_json, active, created_at, updated_at FROM knowledge_documents ORDER BY updated_at"
    ).all(),
    env.DB.prepare(
      "SELECT id, topic, providers_used_json, sources_json, report, status, created_at FROM research_reports ORDER BY created_at DESC LIMIT 200"
    ).all(),
    env.DB.prepare(
      "SELECT substr(created_at,1,10) AS day, purpose, SUM(total_tokens) AS tokens, COUNT(*) AS calls FROM ai_usage_events GROUP BY day, purpose ORDER BY day DESC LIMIT 500"
    ).all(),
    env.DB.prepare("SELECT key, value FROM settings").all(),
    env.DB.prepare("SELECT id, kind, severity, message, created_at FROM alerts ORDER BY created_at DESC LIMIT 200").all(),
    env.DB.prepare("SELECT id, created_at, actor, action, credential_id, provider_id FROM ai_provider_audit ORDER BY created_at DESC LIMIT 200").all()
  ]);

  const data = {
    version: 5,
    createdAt: nowIso(),
    counts: {},
    data: {
      plans: plans.results || [],
      schedules: schedules.results || [],
      runs: runs.results || [],
      memories: memories.results || [],
      goals: goals.results || [],
      tasks: tasks.results || [],
      knowledgeMetadata: knowledge.results || [],
      research: research.results || [],
      usageAggregates: usage.results || [],
      settings: settings.results || [],
      alerts: alerts.results || [],
      providerAudit: audit.results || []
    }
  };
  data.counts = Object.fromEntries(
    Object.entries(data.data).map(([key, rows]) => [key, rows.length])
  );

  // Verification: the export must parse and contain what it claims.
  const serialized = JSON.stringify(data);
  let verified = false;
  try {
    const reparsed = JSON.parse(serialized);
    verified = reparsed.version === 5 &&
      Object.entries(reparsed.counts).every(([key, count]) =>
        Array.isArray(reparsed.data[key]) && reparsed.data[key].length === count);
  } catch {
    verified = false;
  }

  const backupId = generateId("bkp");
  await env.DB.prepare(
    `INSERT INTO backups (id, created_at, kind, size_bytes, checksum, verified, status, data_json)
     VALUES (?, ?, 'full_user_data', ?, ?, ?, ?, ?)`
  ).bind(
    backupId, nowIso(),
    serialized.length,
    await sha256Hex(serialized),
    verified ? 1 : 0,
    verified ? "verified" : "failed",
    serialized
  ).run();

  return { ok: verified, backupId, verified, sizeBytes: serialized.length, counts: data.counts };
}

export async function listBackups(env) {
  const rows = await env.DB.prepare(
    `SELECT id, created_at, kind, size_bytes, checksum, verified, status
     FROM backups ORDER BY created_at DESC LIMIT 20`
  ).all();
  return rows.results || [];
}

// =====================================================================
// V6 — FREE-ONLY AI GATEWAY (policy, circuit breakers, task routing)
// =====================================================================
//
// Rule 1 of the project: strictly free infrastructure. Providers carry
// a free_tier label ('free' | 'paid' | 'unknown'). In strict mode
// (default, FREE_ONLY_STRICT=false to opt out) paid providers are
// excluded from routing entirely. A provider that starts answering
// 402 Payment Required is labeled paid automatically, its keys are
// withdrawn from selection, and an alert explains why. Nothing is ever
// upgraded to a paid plan automatically, and unknown providers remain
// selectable but are clearly flagged in /ai_status until verified.

export const CIRCUIT_BREAKER = {
  FAILURE_THRESHOLD: 3,      // consecutive provider-level failures → open
  COOLDOWN_MS: 60000         // open → eligible again (half-open probe)
};

export function isFreeOnlyStrict(env) {
  return env.FREE_ONLY_STRICT !== "false"; // default: strict
}

/** Records a provider-level success/failure on the circuit breaker. */
export async function recordProviderCircuitOutcome(env, providerId, ok) {
  if (!providerId) return;
  try {
    if (ok) {
      await env.DB.prepare(
        `UPDATE ai_providers
         SET circuit_state = 'closed', circuit_opened_at = NULL,
             consecutive_provider_failures = 0
         WHERE id = ?`
      ).bind(providerId).run();
      return;
    }

    const provider = await env.DB.prepare(
      "SELECT consecutive_provider_failures, circuit_state FROM ai_providers WHERE id = ?"
    ).bind(providerId).first();
    if (!provider) return;

    const failures = (provider.consecutive_provider_failures || 0) + 1;
    if (failures >= CIRCUIT_BREAKER.FAILURE_THRESHOLD &&
        provider.circuit_state !== "open") {
      await env.DB.prepare(
        `UPDATE ai_providers
         SET consecutive_provider_failures = ?, circuit_state = 'open', circuit_opened_at = ?
         WHERE id = ?`
      ).bind(failures, nowIso(), providerId).run();
      await recordSystemEvent(env, "error", "circuit.open",
        `Provider circuit breaker opened: ${providerId}`, { providerId });
      await raiseAlert(env, "provider_outage", "warning",
        `AI provider "${providerId}" failed ${failures} times in a row and its circuit breaker opened. It will be probed again in 60 seconds.`,
        { providerId },
        `circuit-open:${providerId}:${new Date().toISOString().slice(0, 10)}`);
    } else {
      await env.DB.prepare(
        "UPDATE ai_providers SET consecutive_provider_failures = ? WHERE id = ?"
      ).bind(failures, providerId).run();
    }
  } catch (error) {
    logError("circuit.record", error, { providerId });
  }
}

/**
 * A provider that starts demanding payment loses free-tier eligibility:
 * it is labeled paid, excluded from strict-mode routing, and the reason
 * is reported to the user (Rule 1: never silently send users to a paid
 * service).
 */
export async function markProviderPaid(env, providerId, reason) {
  if (!providerId) return;
  try {
    await env.DB.prepare(
      "UPDATE ai_providers SET free_tier = 'paid', status = 'degraded' WHERE id = ?"
    ).bind(providerId).run();
  } catch (error) {
    logError("gateway.markPaid", error, { providerId });
  }
  await credentialAudit(env, "router", "provider_marked_paid", null, providerId, { reason });
  await raiseAlert(env, "provider_paid", "critical",
    `AI provider "${providerId}" started requiring payment (${reason}) and was disabled under the free-only policy. Re-enable it only after verifying its free terms.`,
    { providerId },
    `provider-paid:${providerId}`);
  await recordSystemEvent(env, "warn", "gateway.freeOnly",
    "Provider marked paid and auto-disabled", { providerId, reason });
}

// ---------------------------------------------------------------------
// Task-aware model routing (capability registry)
// ---------------------------------------------------------------------

export const AI_TASKS = [
  "chat", "reasoning", "coding", "research", "summarization",
  "translation", "document", "vision", "transcription", "embeddings"
];

/** Known capability patterns; the catalog table always wins over these. */
export const KNOWN_MODEL_CAPABILITY_PATTERNS = [
  { pattern: /whisper|stt|deepspeech/i, capabilities: ["audio"] },
  { pattern: /llama-4-(scout|maverick)|llava|vision|pixtral|qwen.*vl/i, capabilities: ["text", "vision"] },
  { pattern: /embed|gte-|bge-|nomic-embed/i, capabilities: ["embeddings"] },
  { pattern: /tts|orpheus|kokoro/i, capabilities: ["audio-out"] }
];

/**
 * Resolves the capabilities of a model. The catalog (populated from
 * provider responses) is authoritative; unknown models conservatively
 * report text-only so images/audio are never sent to them.
 */
export async function getModelCapabilities(env, providerId, model) {
  try {
    const row = await env.DB.prepare(
      "SELECT capabilities FROM ai_model_catalog WHERE provider_id = ? AND model = ?"
    ).bind(providerId || "groq", model).first();
    if (row?.capabilities) {
      return row.capabilities.split(",").map(item => item.trim()).filter(Boolean);
    }
  } catch {
    // catalog unavailable → fall through to known patterns
  }
  const known = KNOWN_MODEL_CAPABILITY_PATTERNS.find(entry => entry.pattern.test(model));
  return known ? known.capabilities : ["text"];
}

/** The vision model: only ever an explicitly configured value. */
export function resolveVisionModel(env) {
  const model = typeof env.GROQ_VISION_MODEL === "string" ? env.GROQ_VISION_MODEL.trim() : "";
  return model || null;
}

/** The transcription model (Groq Whisper free tier). */
export function resolveTranscriptionModel(env) {
  const model = typeof env.GROQ_STT_MODEL === "string" && env.GROQ_STT_MODEL.trim()
    ? env.GROQ_STT_MODEL.trim()
    : "whisper-large-v3-turbo";
  return model;
}

/**
 * Task-aware model resolution. Text tasks use the configured model;
 * vision tasks refuse to run without a vision-capable model instead of
 * silently sending an image to a text-only model; transcription uses
 * the dedicated STT model. Paid providers are excluded earlier, at
 * routing level.
 */
export function resolveModelForTask(env, task, { visionModel = null } = {}) {
  switch (task) {
    case "vision":
      return visionModel;
    case "transcription":
      return resolveTranscriptionModel(env);
    default:
      return resolveGroqModel(env);
  }
}

/** Today's request count for one credential (free-quota-aware routing). */
export async function credentialRequestsToday(env, credentialId) {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM ai_usage_events
     WHERE credential_id = ? AND created_at >= ?`
  ).bind(credentialId, dayStart.toISOString()).first();
  return row?.c ?? 0;
}


