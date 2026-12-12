// =====================================================================
// HARDENING (module)
// =====================================================================
// Production hardening: emergency stop, provider quota
// hard stops, SSRF-guarded web tools, website monitors.

import { safeJsonParse } from "./automation.js";
import { LIMITS, fetchWithTimeout, generateId, logError, logInfo, nowIso } from "./core.js";
import { decodeXmlEntities } from "./files-engine.js";
import { envCacheDelete, getMultiModelConfig, groqChat, isOperator, raiseAlert, recordSecurityEvent, recordSystemEvent, resolveGroqModel } from "./gateway.js";
import { fetchTavily } from "./research.js";
import { sendChannelMessage, telegramSendPhoto } from "./telegram.js";

// =====================================================================
// V7 — PRODUCTION HARDENING (emergency stop, quota engine, web tools)
// =====================================================================
//
// Emergency stop: a single settings-backed switch (survives deploys)
// that pauses AI requests, schedule dispatch and queued execution work.
// Quota engine: per-provider daily request/token hard stops BEFORE the
// free allowance can be exceeded, with auto-resume at the next UTC day.
// Web tools: SSRF-guarded page extraction and website change monitoring.

// ---------------------------------------------------------------------
// Emergency stop
// ---------------------------------------------------------------------

export const EMERGENCY_STOP_KEY = "emergency_stop";

export async function getEmergencyStop(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = ?"
    ).bind(EMERGENCY_STOP_KEY).first();
    if (!row) return { active: false };
    const parsed = safeJsonParse(row.value, null);
    return parsed && typeof parsed === "object" && parsed.active
      ? { active: true, reason: String(parsed.reason || "").slice(0, 200), by: String(parsed.by || "unknown").slice(0, 80), at: parsed.at || null }
      : { active: false };
  } catch {
    return { active: false };
  }
}

export async function setEmergencyStop(env, { active, reason, by }) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(EMERGENCY_STOP_KEY, JSON.stringify({
    active: Boolean(active),
    reason: String(reason || "").slice(0, 200),
    by: String(by || "unknown").slice(0, 80),
    at: nowIso()
  }), nowIso()).run();
}

/** The user-facing refusal while the stop is engaged. */
export function emergencyStopMessage(state) {
  return "EMERGENCY STOP ACTIVE\n\n" +
    `All AI requests and automations are paused${state?.reason ? ` (${state.reason})` : ""}.\n\n` +
    "Nothing was executed and nothing was billed. Resume with /resume_all (operators) or the dashboard Security Center.";
}

export async function handleEmergencyStopCommand(env, chatId, arg, identity) {
  if (!isOperator(env, identity)) {
    return sendChannelMessage(env, identity, chatId,
      "EMERGENCY STOP\n\nOnly configured operators can engage the emergency stop (AI_OPERATOR_USER_IDS).");
  }

  const state = await getEmergencyStop(env);
  if (state.active) {
    return sendChannelMessage(env, identity, chatId,
      `EMERGENCY STOP\n\nAlready active${state.reason ? ` (${state.reason})` : ""} since ${String(state.at || "?").replace("T", " ").slice(0, 16)} UTC.\n\n/resume_all lifts it.`);
  }

  const reason = arg.trim().slice(0, 200) || "engaged via Telegram";
  await setEmergencyStop(env, { active: true, reason, by: `${identity.platform}:${identity.platformUserId}` });
  await recordSecurityEvent(env, "emergency_stop_engaged", { reason, by: identity.platformUserId });
  await raiseAlert(env, "emergency_stop", "critical",
    `EMERGENCY STOP engaged: ${reason}. AI requests, scheduled automations and queued work are paused. Resume with /resume_all.`,
    {}, "emergency-stop-engaged");
  await envCacheDelete(env, "schedules:due");
  return sendChannelMessage(env, identity, chatId,
    `EMERGENCY STOP ENGAGED\n\nReason: ${reason}\n\nWhat is paused:\n1. All AI model requests (chat, research, voice, vision)\n2. All scheduled automation dispatch\n3. All queued execution work (held, not lost — resumed after /resume_all)\n\nIn-flight HTTP requests already sent cannot be recalled, but no new work starts. Use /resume_all to lift the stop.`);
}

export async function handleResumeAllCommand(env, chatId, arg, identity) {
  if (!isOperator(env, identity)) {
    return sendChannelMessage(env, identity, chatId,
      "RESUME\n\nOnly configured operators can lift the emergency stop.");
  }

  const state = await getEmergencyStop(env);
  if (!state.active) {
    return sendChannelMessage(env, identity, chatId,
      "RESUME\n\nThe emergency stop is not active — the system is running normally.");
  }

  const reason = arg.trim().slice(0, 200) || "resumed after inspection";
  await setEmergencyStop(env, { active: false, reason, by: `${identity.platform}:${identity.platformUserId}` });
  await recordSecurityEvent(env, "emergency_stop_released", { reason, by: identity.platformUserId });
  await raiseAlert(env, "emergency_stop_released", "warning",
    `Emergency stop released: ${reason}. AI requests and automations resume; held queued runs re-dispatch on the next scheduler tick.`,
    {}, "emergency-stop-released");
  await envCacheDelete(env, "schedules:due");
  return sendChannelMessage(env, identity, chatId,
    "EMERGENCY STOP RELEASED\n\nThe system resumes normal operation:\n1. AI requests work again\n2. Scheduled automations dispatch on the next tick\n3. Held queued runs re-dispatch automatically\n\nCheck /logs and /runs if you want to review what happened while stopped.");
}

// ---------------------------------------------------------------------
// Provider quota engine (₹0 hard stops)
// ---------------------------------------------------------------------

export const PROVIDER_QUOTA = {
  SAFETY_MARGIN: 0.9, // stop at 90% of the configured limit by default
  MAX_MONITORS_PER_USER: 10,
  MONITOR_CHECK_BATCH: 20
};

/**
 * Auto-resumes providers whose quota window has reset. Idempotent; runs
 * on the scheduler tick and before routing.
 */
export async function refreshProviderQuotas(env) {
  try {
    await env.DB.prepare(
      `UPDATE ai_providers
       SET quota_state = 'ok', quota_resets_at = NULL
       WHERE quota_state = 'exhausted'
         AND quota_resets_at IS NOT NULL AND quota_resets_at <= ?`
    ).bind(nowIso()).run();
  } catch (error) {
    logError("quota.refresh", error);
  }
}

/** Today's request and token counts for one provider (our own records). */
export async function providerUsageToday(env, providerId) {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens
     FROM ai_usage_events WHERE provider_id = ? AND created_at >= ?`
  ).bind(providerId, dayStart.toISOString()).first();
  return { requests: row?.requests ?? 0, tokens: row?.tokens ?? 0 };
}

/**
 * Pre-request hard stop: if the provider already reached its configured
 * daily request or token limit (scaled by the safety margin), it is
 * marked exhausted, paused for the rest of the UTC day, and the operator
 * is told. The provider itself is paused — no key rotation can bypass it.
 */
export async function enforceProviderQuota(env, credential) {
  let provider = null;
  try {
    provider = await env.DB.prepare(
      "SELECT id, display_name, daily_request_limit, daily_token_limit, quota_state FROM ai_providers WHERE id = ?"
    ).bind(credential.provider_id).first();
  } catch {
    return null; // quota columns unavailable → nothing to enforce
  }
  if (!provider) return null;
  if (provider.quota_state === "exhausted") {
    return `Provider "${provider.display_name}" is paused for today: its configured free-quota limit was reached. It resumes automatically after the reset.`;
  }
  if (!provider.daily_request_limit && !provider.daily_token_limit) return null;

  const configured = Number(env.PROVIDER_QUOTA_SAFETY_MARGIN);
  const margin = Number.isFinite(configured) && configured > 0 && configured <= 1
    ? configured : PROVIDER_QUOTA.SAFETY_MARGIN;
  const usage = await providerUsageToday(env, provider.id);

  const requestLimit = provider.daily_request_limit
    ? Math.floor(provider.daily_request_limit * margin) : null;
  const tokenLimit = provider.daily_token_limit
    ? Math.floor(provider.daily_token_limit * margin) : null;

  const overRequests = requestLimit !== null && usage.requests >= requestLimit;
  const overTokens = tokenLimit !== null && usage.tokens >= tokenLimit;

  if (!overRequests && !overTokens) return null;

  const nextMidnight = new Date();
  nextMidnight.setUTCHours(24, 0, 0, 0);
  await env.DB.prepare(
    "UPDATE ai_providers SET quota_state = 'exhausted', quota_resets_at = ? WHERE id = ?"
  ).bind(nextMidnight.toISOString(), provider.id).run();

  const what = overRequests
    ? `${usage.requests} requests (limit ${provider.daily_request_limit})`
    : `${usage.tokens} tokens (limit ${provider.daily_token_limit})`;
  await raiseAlert(env, "provider_quota_exhausted", "warning",
    `Provider "${provider.display_name}" reached its daily free-quota limit — ${what} today. It is paused until ${nextMidnight.toISOString().slice(11, 16)} UTC to keep operating cost at ₹0. No paid fallback was used.`,
    { providerId: provider.id },
    `quota-exhausted:${provider.id}:${new Date().toISOString().slice(0, 10)}`);
  await recordSystemEvent(env, "warn", "quota.exhausted",
    `Provider quota reached: ${provider.display_name}`, { providerId: provider.id, usage });

  return `Provider "${provider.display_name}" just reached its daily free-quota limit (${what}) and was paused until ${nextMidnight.toISOString().slice(11, 16)} UTC.`;
}

// ---------------------------------------------------------------------
// SSRF-guarded web tools
// ---------------------------------------------------------------------

export const WEB_TOOLS = {
  FETCH_TIMEOUT_MS: 15000,
  MAX_PAGE_BYTES: 512 * 1024,
  MAX_REDIRECTS: 3
};

export const BLOCKED_HOSTNAME_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.home\.arpa$/i,
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^198\.18\./
];

/**
 * Validates an outbound URL for the web tools. Blocks non-http(s)
 * schemes, credentials in URLs, unusual ports, oversized URLs and
 * private/reserved hostnames. Cloudflare's fetch resolves DNS remotely,
 * so the practical SSRF surface is IP literals and well-known private
 * names; redirects are re-validated hop by hop in fetchWithRedirectGuard.
 */
export function assertSafeExternalUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new Error("not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("only http(s) URLs are allowed");
  }
  if (url.username || url.password) {
    throw new Error("credentials in URLs are not allowed");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new Error("only ports 80 and 443 are allowed");
  }
  if (url.href.length > 2000) {
    throw new Error("URL is too long");
  }
  const host = url.hostname.toLowerCase();
  const isIpv4Literal = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isIpv6Literal = host.startsWith("[") || host.includes(":");
  if (isIpv4Literal || isIpv6Literal) {
    throw new Error("IP-literal URLs are blocked (SSRF protection)");
  }
  if (BLOCKED_HOSTNAME_PATTERNS.some(pattern => pattern.test(host))) {
    throw new Error(`the host "${host}" is blocked (private or reserved range)`);
  }
  return url;
}

/** Follows at most MAX_REDIRECTS hops, re-validating every target.
 * Stage 17: also forwards the request body (POST bodies re-sent on every
 * hop) and accepts a caller timeout, so the AI gateway can route provider
 * chat requests through the same redirect-revalidating path. */
export async function fetchWithRedirectGuard(url, options = {}) {
  let current = assertSafeExternalUrl(url);
  for (let hop = 0; hop <= WEB_TOOLS.MAX_REDIRECTS; hop++) {
    const response = await fetchWithTimeout(current.toString(), {
      method: options.method || "GET",
      headers: options.headers || {},
      redirect: "manual",
      body: options.body,
      signal: options.signal
    }, options.timeoutMs || WEB_TOOLS.FETCH_TIMEOUT_MS);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location");
      if (!location) return response;
      if (hop === WEB_TOOLS.MAX_REDIRECTS) {
        throw new Error("too many redirects");
      }
      current = assertSafeExternalUrl(new URL(location, current).toString());
      continue;
    }
    return response;
  }
  throw new Error("too many redirects");
}

/** Crude but bounded HTML → text conversion (no DOM in Workers). */
export function htmlToText(html) {
  return decodeXmlEntities(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]*>/g, " "))
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts readable text from a page. Direct fetch first (bounded,
 * content-type checked); Jina Reader (r.jina.ai — free, no key, rate
 * limited by the service) as the fallback for JS-heavy pages. Returns
 * which method produced the text — never a fabricated summary.
 */
export async function extractPageContent(rawUrl) {
  const url = assertSafeExternalUrl(rawUrl);

  // 1. Direct fetch.
  try {
    const response = await fetchWithRedirectGuard(url.toString(), {
      headers: { "User-Agent": "PersonalAutomationHub/7.0 (+personal bot)" }
    });
    const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
    if (response.ok && (contentType.includes("text/") || contentType.includes("json") || contentType.includes("xml"))) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > WEB_TOOLS.MAX_PAGE_BYTES) {
        throw new Error("page exceeds the size limit");
      }
      const body = new TextDecoder("utf-8").decode(buffer);
      const text = contentType.includes("html") ? htmlToText(body) : body;
      if (text.length >= 60) {
        return { ok: true, url: url.toString(), text: text.slice(0, 30000), method: "direct" };
      }
    }
  } catch (error) {
    if (/SSRF|not a valid URL|blocked|too long|only http|only ports|credentials|too many redirects/.test(String(error?.message))) {
      throw error; // security rejections are final — no fallback fetch
    }
    // Transient or other failures fall through to the reader.
  }

  // 2. Jina Reader fallback (free, no key; rate-limited by the service).
  const readerUrl = `https://r.jina.ai/${url.toString()}`;
  const response = await fetchWithTimeout(readerUrl, {
    method: "GET",
    headers: { "Accept": "text/plain" }
  }, WEB_TOOLS.FETCH_TIMEOUT_MS);
  if (!response.ok) {
    throw new Error(`page extraction failed (reader responded with ${response.status})`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > WEB_TOOLS.MAX_PAGE_BYTES) {
    throw new Error("page exceeds the size limit");
  }
  const text = new TextDecoder("utf-8").decode(buffer).trim();
  if (text.length < 60) {
    throw new Error("no readable text was found on this page");
  }
  return { ok: true, url: url.toString(), text: text.slice(0, 30000), method: "jina-reader" };
}

export async function hashBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------
// Website change monitoring
// ---------------------------------------------------------------------

export async function handleMonitorCommand(env, chatId, arg, identity) {
  const rawUrl = arg.trim();
  if (!rawUrl) {
    return sendChannelMessage(env, identity, chatId,
      "MONITOR\n\nUsage: /monitor <https url>\n\nThe page is fetched, hashed and re-checked automatically; you get one message when it changes.\n\nList: /monitors — stop: /stop_monitor <id>");
  }

  let url;
  try {
    url = assertSafeExternalUrl(rawUrl);
  } catch (error) {
    return sendChannelMessage(env, identity, chatId, `MONITOR\n\n${String(error.message || error)}`);
  }

  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM website_monitors WHERE platform = ? AND platform_user_id = ? AND active = 1"
  ).bind(identity.platform, identity.platformUserId).first();
  if ((count?.c ?? 0) >= PROVIDER_QUOTA.MAX_MONITORS_PER_USER) {
    return sendChannelMessage(env, identity, chatId,
      `MONITOR\n\nYou already have ${PROVIDER_QUOTA.MAX_MONITORS_PER_USER} active monitors (the free limit). Stop one first: /stop_monitor <id>`);
  }

  let extraction;
  try {
    extraction = await extractPageContent(url.toString());
  } catch (error) {
    return sendChannelMessage(env, identity, chatId,
      `MONITOR\n\nI could not read this page: ${String(error.message || error).slice(0, 140)}`);
  }

  const contentHash = await hashBytes(new TextEncoder().encode(extraction.text));
  try {
    await env.DB.prepare(
      `INSERT INTO website_monitors (id, platform, platform_user_id, url, content_hash, last_checked_at, last_changed_at, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?)`
    ).bind(generateId("wm"), identity.platform, identity.platformUserId,
      url.toString(), contentHash, nowIso(), nowIso()).run();
  } catch (error) {
    if (String(error?.message || "").includes("UNIQUE")) {
      return sendChannelMessage(env, identity, chatId,
        "MONITOR\n\nYou are already monitoring this URL. See /monitors.");
    }
    logError("monitor.insert", error);
    return sendChannelMessage(env, identity, chatId, "MONITOR\n\nSaving the monitor failed — please try again.");
  }

  return sendChannelMessage(env, identity, chatId,
    `MONITORING\n\n${url.toString()}\n\nBaseline saved (${extraction.method === "direct" ? "direct fetch" : "reader"}, ${extraction.text.length.toLocaleString()} chars). I re-check it on the scheduler and message you when the content changes. List: /monitors — stop: /stop_monitor <id>`);
}

export async function handleStopMonitorCommand(env, chatId, arg, identity) {
  const target = arg.trim();
  if (!target) {
    return sendChannelMessage(env, identity, chatId, "MONITOR\n\nUsage: /stop_monitor <id or url>");
  }

  const monitors = (await env.DB.prepare(
    "SELECT id, url FROM website_monitors WHERE platform = ? AND platform_user_id = ? AND active = 1"
  ).bind(identity.platform, identity.platformUserId).all()).results || [];
  const match = monitors.find(monitor => monitor.id === target) ||
    monitors.find(monitor => monitor.url === target) ||
    monitors.find(monitor => target.length >= 6 && monitor.url.includes(target)) ||
    monitors.find(monitor => target.length >= 6 && monitor.id.endsWith(target));
  if (!match) {
    return sendChannelMessage(env, identity, chatId, "MONITOR\n\nNo active monitor matches. See /monitors.");
  }

  await env.DB.prepare("UPDATE website_monitors SET active = 0 WHERE id = ?").bind(match.id).run();
  return sendChannelMessage(env, identity, chatId, `MONITOR STOPPED\n\n${match.url}`);
}

export async function handleMonitorsListCommand(env, chatId, identity) {
  const monitors = (await env.DB.prepare(
    `SELECT id, url, last_checked_at, last_changed_at FROM website_monitors
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY created_at DESC LIMIT ${PROVIDER_QUOTA.MAX_MONITORS_PER_USER}`
  ).bind(identity.platform, identity.platformUserId).all()).results || [];

  if (!monitors.length) {
    return sendChannelMessage(env, identity, chatId,
      "MONITORS\n\nNo active monitors. Start one: /monitor <https url>");
  }
  return sendChannelMessage(env, identity, chatId,
    `MONITORS (${monitors.length} active)\n\n` +
    monitors.map((monitor, index) => {
      const checked = monitor.last_checked_at ? String(monitor.last_checked_at).replace("T", " ").slice(0, 16) : "never";
      const changed = monitor.last_changed_at ? ` · changed ${String(monitor.last_changed_at).replace("T", " ").slice(5, 16)}` : "";
      return `${index + 1}. ${monitor.url}\n   checked ${checked} UTC${changed}\n   id: ${monitor.id.slice(-8)} — /stop_monitor ${monitor.id.slice(-8)}`;
    }).join("\n\n"));
}

/** Cron-side check: fetch each due monitor, hash, notify on change. */
export async function checkWebsiteMonitors(env) {
  let monitors = [];
  try {
    monitors = (await env.DB.prepare(
      `SELECT * FROM website_monitors
       WHERE active = 1 AND (last_checked_at IS NULL OR last_checked_at <= ?)
       ORDER BY last_checked_at ASC LIMIT ${PROVIDER_QUOTA.MONITOR_CHECK_BATCH}`
    ).bind(new Date(Date.now() - 30 * 60000).toISOString()).all()).results || [];
  } catch (error) {
    logError("monitor.list", error);
    return;
  }

  for (const monitor of monitors) {
    try {
      const extraction = await extractPageContent(monitor.url);
      const contentHash = await hashBytes(new TextEncoder().encode(extraction.text));

      if (contentHash !== monitor.content_hash) {
        await env.DB.prepare(
          "UPDATE website_monitors SET content_hash = ?, last_checked_at = ?, last_changed_at = ? WHERE id = ?"
        ).bind(contentHash, nowIso(), nowIso(), monitor.id).run();
        await recordSystemEvent(env, "info", "monitor.changed",
          "Monitored page changed", { url: monitor.url, monitorId: monitor.id });
        // Website changes are not critical → quiet hours apply.
        await raiseAlert(env, "website_changed", "warning",
          `MONITORED PAGE CHANGED\n\n${monitor.url}\n\nRe-checked automatically; the stored content hash no longer matches. /extract ${monitor.url} to read the new content.`,
          { monitorId: monitor.id, url: monitor.url },
          `monitor-change:${monitor.id}:${new Date().toISOString().slice(0, 10)}`);
      } else {
        await env.DB.prepare(
          "UPDATE website_monitors SET last_checked_at = ? WHERE id = ?"
        ).bind(nowIso(), monitor.id).run();
      }
    } catch (error) {
      // Record the failure honestly and continue with other monitors.
      await env.DB.prepare(
        "UPDATE website_monitors SET last_checked_at = ? WHERE id = ?"
      ).bind(nowIso(), monitor.id).run().catch(() => {});
      await recordSystemEvent(env, "error", "monitor.check",
        "Monitor check failed", { url: monitor.url, error: String(error?.message || error).slice(0, 120) });
    }
  }
}

// ---------------------------------------------------------------------
// Web tool commands
// ---------------------------------------------------------------------

export async function handleExtractCommand(env, chatId, arg, identity, label) {
  const rawUrl = arg.trim().split(/\s+/)[0];
  if (!rawUrl) {
    return sendChannelMessage(env, identity, chatId,
      `${label}\n\nUsage: /${label.toLowerCase()} <https url>\n\nI fetch the page myself (SSRF-guarded, size-limited) and show the readable text — no external scraping service by default.`);
  }

  let extraction;
  try {
    extraction = await extractPageContent(rawUrl);
  } catch (error) {
    return sendChannelMessage(env, identity, chatId,
      `${label}\n\n${String(error.message || error).slice(0, 160)}`);
  }

  const text = extraction.text.slice(0, 3500);
  return sendChannelMessage(env, identity, chatId,
    `EXTRACTED — ${extraction.url}\n(via ${extraction.method === "direct" ? "direct fetch" : "Jina Reader (free)"})\n\n${text}${extraction.text.length > 3500 ? "\n\n(truncated)" : ""}`);
}

export async function handleSearchCommand(env, chatId, arg, identity) {
  const query = arg.trim();
  if (!query) {
    return sendChannelMessage(env, identity, chatId,
      "SEARCH\n\nUsage: /search <query>\n\nUses SearXNG (self-hosted, no key) when configured, otherwise Tavily (TAVILY_API_KEY). /research also works without any key — it uses your RSS feeds and cites real sources.");
  }

  if (!env.TAVILY_API_KEY && !env.SEARXNG_URL) {
    return sendChannelMessage(env, identity, chatId,
      "SEARCH\n\nNo search provider is configured — set SEARXNG_URL (self-hosted, free, no key) or TAVILY_API_KEY.\n\n/research <topic> still works with your RSS feeds and cites real sources.");
  }

  try {
    // SearXNG (self-hosted, free) first; Tavily when configured.
    const results = env.SEARXNG_URL
      ? await searxngSearch(env, query)
      : await fetchTavily(env, query);
    if (!results.length) {
      return sendChannelMessage(env, identity, chatId, `SEARCH\n\nNo results for "${query.slice(0, 60)}".`);
    }
    return sendChannelMessage(env, identity, chatId,
      `SEARCH — "${query.slice(0, 60)}"\n\n` +
      results.map((result, index) =>
        `${index + 1}. ${String(result.title || "(untitled)").slice(0, 90)}\n   ${result.url}\n   ${String(result.snippet || "").slice(0, 120)}`
      ).join("\n\n"));
  } catch (error) {
    logError("search.command", error);
    return sendChannelMessage(env, identity, chatId, `SEARCH\n\nThe search request failed: ${String(error.message || error).slice(0, 120)}`);
  }
}

export async function handleScreenshotCommand(env, chatId, arg, identity) {
  // Honest-off without the renderer.
  if (!resolveScreenshotServiceUrl(env)) {
    return sendChannelMessage(env, identity, chatId,
      "SCREENSHOT\n\nNot configured — a self-hosted rendering service is needed first (SCREENSHOT_API_URL + SCREENSHOT_SHARED_SECRET; Cloudflare Browser Rendering is not on the free Workers plan — see TOOLS.md).\n\n/extract <url> reads page content today, and /monitor <url> watches a page for changes.");
  }

  const rawUrl = String(arg || "").trim().split(/\s+/)[0];
  if (!rawUrl) {
    return sendChannelMessage(env, identity, chatId,
      "SCREENSHOT\n\nUsage: /screenshot <https url>\n\nThe page is rendered by your self-hosted service and returned as a photo.");
  }
  if (rawUrl.length > SCREENSHOT_LIMITS.MAX_URL_LENGTH) {
    return sendChannelMessage(env, identity, chatId, "SCREENSHOT\n\nThat URL is too long.");
  }

  // Target validation happens here AND inside the renderer (defense in
  // depth); the renderer must apply the same private-IP blocking.
  let target;
  try {
    target = assertSafeExternalUrl(rawUrl);
  } catch (error) {
    return sendChannelMessage(env, identity, chatId,
      `SCREENSHOT\n\nI can't screenshot that: ${String(error.message || error).slice(0, 120)}`);
  }

  if (typeof env.SCREENSHOT_SHARED_SECRET !== "string" || env.SCREENSHOT_SHARED_SECRET.length < 16) {
    return sendChannelMessage(env, identity, chatId,
      "SCREENSHOT\n\nThe renderer is configured but SCREENSHOT_SHARED_SECRET is missing or too short (≥ 16 chars). Set it with: wrangler secret put SCREENSHOT_SHARED_SECRET");
  }

  const result = await fetchScreenshotFromService(env, target.toString());
  if (!result.ok) {
    const messages = {
      "not-configured": "The renderer is no longer configured (SCREENSHOT_API_URL).",
      "bad-secret": "SCREENSHOT_SHARED_SECRET is missing or too short (≥ 16 chars).",
      timeout: "The renderer timed out (30 s budget).",
      unreachable: "The renderer is unreachable right now."
    };
    logError("screenshot.service", null, { error: result.error });
    return sendChannelMessage(env, identity, chatId,
      `SCREENSHOT\n\nThe screenshot could not be taken: ${messages[result.error] || result.error}`);
  }

  // Telegram-only: photo delivery uses the Bot API. Other channels
  // get an honest refusal instead of a silent no-op.
  if (identity.platform !== "telegram") {
    return sendChannelMessage(env, identity, chatId,
      `SCREENSHOT\n\nCaptured ${result.imageBytes.length.toLocaleString()} bytes from ${target.hostname}, but this channel (${identity.platform}) cannot deliver photos. Use /screenshot in Telegram.`);
  }

  const delivered = await telegramSendPhoto(
    env, chatId, result.imageBytes,
    `Screenshot of ${target.hostname} — ${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC`
  ).catch(() => false);
  if (!delivered) {
    return sendChannelMessage(env, identity, chatId,
      "SCREENSHOT\n\nCapture succeeded but the Telegram photo upload failed — please try again.");
  }
  return sendChannelMessage(env, identity, chatId,
    `SCREENSHOT\n\nCaptured ${target.hostname} (${result.imageBytes.length.toLocaleString()} bytes) via your rendering service.`);
}

// ---------------------------------------------------------------------
// Multi-model research (compare / consensus)
// ---------------------------------------------------------------------

export const RESEARCH_MODES = ["fast", "compare", "consensus", "deep"];

/** Distinct (provider, model) pairs available right now (legacy counts as one). */
export async function availableDistinctModels(env) {
  const models = [];
  try {
    const rows = await env.DB.prepare(
      `SELECT DISTINCT c.provider_id, COALESCE(c.default_model, '') AS model
       FROM ai_api_credentials c
       JOIN ai_providers p ON p.id = c.provider_id
       WHERE c.enabled = 1 AND c.status = 'valid'
         AND (p.quota_state IS NULL OR p.quota_state != 'exhausted')
         AND (p.circuit_state IS NULL OR p.circuit_state != 'open')`
    ).all();
    for (const row of rows.results || []) {
      models.push({ providerId: row.provider_id, model: row.model });
    }
  } catch {
    // fall through to legacy
  }
  if (env.GROQ_API_KEY) {
    models.push({ providerId: "groq", model: resolveGroqModel(env) });
  }
  // Deduplicate by (provider, model) and keep only usable entries.
  const seen = new Set();
  return models.filter(entry => {
    const key = `${entry.providerId}:${entry.model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Independent analysis of the same source material by several models.
 * Every analyst gets identical sources; the judge compares the results
 * WITHOUT treating majority agreement as proof of truth. With one
 * configured model the modes degrade honestly instead of pretending.
 */
export async function multiModelResearch(env, identity, topic, mode, sources, providerUsage) {
  const models = await availableDistinctModels(env);
  const distinct = models.filter(entry => entry.model);

  if (distinct.length < 2) {
    return {
      ok: false,
      message: `The "${mode}" research mode needs at least two DIFFERENT models configured (for example two providers, or two dashboard keys with different default models). Right now ${distinct.length === 1 ? "only one model is" : "no models are"} available, so comparing would add cost without insight.\n\nAdd another free provider in the dashboard (see PROVIDERS.md), or use /research <topic> fast.`
    };
  }

  // v10: the control-center multi-model config caps how many models
  // collaborate. The stored config can only LOWER the limit — the hard
  // per-task ceiling (LIMITS.AGENT_MAX_MODEL_CALLS) always applies on
  // top, so the dashboard can never raise it past the safe maximum.
  const mmConfig = await getMultiModelConfig(env);
  if (!mmConfig.enabled) {
    return { ok: false, message: "Multi-model research is currently disabled in the AI Control Center (Advanced Settings). Use fast mode." };
  }
  const modeCeiling = mode === "consensus" ? 3 : 2;
  const allowed = Math.min(mmConfig.maxModels, modeCeiling, LIMITS.AGENT_MAX_MODEL_CALLS);
  if (allowed < 2) {
    return { ok: false, message: "Multi-model research is configured for fewer than 2 models. Raise max models in the AI Control Center (Multi-Model tab) or use fast mode." };
  }
  const analysts = distinct.slice(0, allowed);
  const totalCalls = analysts.length + (mode === "consensus" ? 1 : 0);
  if (totalCalls > LIMITS.AGENT_MAX_MODEL_CALLS) {
    return { ok: false, message: `This mode needs ${totalCalls} model calls, above the per-task budget of ${LIMITS.AGENT_MAX_MODEL_CALLS}. Use fast mode or raise the budget in settings.` };
  }

  const sourceMaterial = sources.slice(0, 8).map((source, index) =>
    `[${index + 1}] ${source.title || source.url}\n${source.url}\n${String(source.snippet || source.content || "").slice(0, 1200)}`
  ).join("\n\n");

  const analystPrompt = mode === "consensus"
    ? "Analyze the source material and respond with labeled sections: MAIN CONCLUSION, SUPPORTING EVIDENCE, UNSUPPORTED ASSUMPTIONS, MISSING INFORMATION, CONTRADICTIONS, CONFIDENCE (low/medium/high), SOURCES (numbers only). Use only the material; write 'not found in sources' when something is missing."
    : "Summarize the source material in your own words with numbered citations like [2]. Use only the material.";

  const analyses = await Promise.allSettled(analysts.map(entry =>
    groqChat(env, [
      { role: "system", content: analystPrompt },
      { role: "user", content: `Topic: ${topic}\n\nSources:\n${sourceMaterial}` }
    ], { temperature: 0.2, maxCompletionTokens: 900, purpose: "research_analyst" })
  ));

  const outputs = [];
  analyses.forEach((settled, index) => {
    if (settled.status === "fulfilled" && settled.value) {
      outputs.push({ model: analysts[index].model, providerId: analysts[index].providerId, output: settled.value });
      providerUsage.push({ model: analysts[index].model, providerId: analysts[index].providerId });
    }
  });

  if (!outputs.length) {
    return { ok: false, message: "All analysis models failed for this topic — nothing was fabricated. Try again or use /research <topic> fast." };
  }

  if (mode === "compare") {
    return {
      ok: true,
      report: `COMPARISON REPORT — "${topic}"\n\n` +
        outputs.map(output => `== ${output.model} (${output.providerId}) ==\n\n${output.output}`).join("\n\n") +
        `\n\n(${outputs.length} independent analyses of the same ${sources.length} sources)`,
      modelsOutput: outputs
    };
  }

  // consensus: a separate judge model compares the analyses.
  const judgeModel = distinct[0];
  const judged = await groqChat(env, [
    {
      role: "system",
      content:
        "You are a judge comparing independent AI analyses of the same sources. " +
        "Identify: AGREEMENTS (stated by all), DISAGREEMENTS (state each side), UNSUPPORTED CLAIMS, and a final VERDICT. " +
        "Majority agreement is NOT proof of truth — say so explicitly when a claim is only supported by repetition, not by the sources. " +
        "Cite source numbers. Never invent citations."
    },
    {
      role: "user",
      content: `Topic: ${topic}\n\nSources:\n${sourceMaterial}\n\nAnalyses to compare:\n\n` +
        outputs.map(output => `== ${output.model} ==\n${output.output}`).join("\n\n")
    }
  ], { temperature: 0.1, maxCompletionTokens: 1200, purpose: "research_judge" });
  providerUsage.push({ model: judgeModel.model, providerId: judgeModel.providerId });

  return {
    ok: true,
    report: `CONSENSUS REPORT — "${topic}"\n\nJudge: ${judgeModel.model}\n\n${judged}\n\n== Individual analyses ==\n\n` +
      outputs.map(output => `-- ${output.model} (${output.providerId}) --\n${output.output}`).join("\n\n") +
      `\n\n(${outputs.length} independent analyses, 1 judge, ${sources.length} sources)`,
    modelsOutput: outputs
  };
}

// =====================================================================
// V9 — SEARXNG + SELF-HOSTED SCREENSHOT SERVICE (ported from the
// user's fork, hardened: the SEARXNG base URL itself is SSRF-guarded)
// =====================================================================

/**
 * Self-hosted SearXNG meta-search (no API key, no quota). The base
 * URL must be a public https endpoint; private ranges are refused.
 */
export async function searxngSearch(env, query, options = {}) {
  const baseUrl = String(env.SEARXNG_URL || "").trim();
  if (!baseUrl) {
    return [];
  }
  const safeBase = assertSafeExternalUrl(baseUrl.replace(/\/+$/, ""));
  const limit = Math.min(options.limit || LIMITS.RESEARCH_MAX_SOURCES, 20);
  const url = `${safeBase.toString()}/search?q=${encodeURIComponent(query)}&format=json&limit=${limit}`;

  const startedAt = Date.now();
  const response = await fetchWithTimeout(url, {
    headers: { "Accept": "application/json" }
  }, LIMITS.RESEARCH_TIMEOUT_MS);
  if (!response.ok) {
    throw Object.assign(new Error(`SearXNG responded with status ${response.status}`), {
      userMessage: "Web search is temporarily unavailable. Please try again shortly."
    });
  }
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data?.results) ? data.results : [];
  logInfo("searxng.search", {
    query: String(query).slice(0, 80),
    resultCount: results.length,
    latencyMs: Date.now() - startedAt
  });
  return results.map(result => ({
    title: String(result.title || "").slice(0, 200),
    url: String(result.url || ""),
    snippet: String(result.content || "").slice(0, 800),
    engine: String(result.engine || ""),
    score: Number(result.score) || 0
  }));
}

export const SCREENSHOT_LIMITS = {
  TIMEOUT_MS: 30000,
  MAX_IMAGE_BYTES: 5 * 1024 * 1024,
  MAX_URL_LENGTH: 2000
};

/** Normalizes the configured renderer endpoint (public https only). */
export function resolveScreenshotServiceUrl(env) {
  const raw = typeof env.SCREENSHOT_API_URL === "string" ? env.SCREENSHOT_API_URL.trim() : "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Calls the self-hosted renderer once: POST {url} → image bytes.
 * Returns { ok, imageBytes?, error? } — never throws. The response is
 * capped and magic-byte checked so the renderer cannot push arbitrary
 * files into the chat.
 */
export async function fetchScreenshotFromService(env, targetUrl) {
  const serviceUrl = resolveScreenshotServiceUrl(env);
  if (!serviceUrl) {
    return { ok: false, error: "not-configured" };
  }
  if (typeof env.SCREENSHOT_SHARED_SECRET !== "string" || env.SCREENSHOT_SHARED_SECRET.length < 16) {
    return { ok: false, error: "bad-secret" };
  }
  const safeService = assertSafeExternalUrl(serviceUrl.toString());

  let response;
  try {
    response = await fetchWithTimeout(
      safeService.toString(),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${env.SCREENSHOT_SHARED_SECRET}`
        },
        body: JSON.stringify({ url: targetUrl })
      },
      SCREENSHOT_LIMITS.TIMEOUT_MS
    );
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    return { ok: false, error: timedOut ? "timeout" : "unreachable" };
  }

  if (!response.ok) {
    return { ok: false, error: `renderer responded ${response.status}` };
  }
  const declaredLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > SCREENSHOT_LIMITS.MAX_IMAGE_BYTES) {
    return { ok: false, error: "image too large" };
  }

  let imageBytes;
  try {
    imageBytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    return { ok: false, error: "invalid image payload" };
  }
  if (!imageBytes.length) return { ok: false, error: "empty response" };
  if (imageBytes.length > SCREENSHOT_LIMITS.MAX_IMAGE_BYTES) {
    return { ok: false, error: "image too large" };
  }

  const b = imageBytes;
  const looksLikeImage =
    (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) ||
    (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) ||
    (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50);
  if (!looksLikeImage) return { ok: false, error: "not an image" };

  return { ok: true, imageBytes };
}

// ---------------------------------------------------------------------
// Browser actions (v9.2): page interaction through the external renderer
// ---------------------------------------------------------------------

export const BROWSER_ACTION_LIMITS = {
  MAX_STEPS: 12,
  TIMEOUT_MS: 45000,
  MAX_URL_LENGTH: 2000,
  MAX_SELECTOR_LENGTH: 200,
  MAX_VALUE_LENGTH: 500,
  MAX_RESPONSE_TEXT_BYTES: 512 * 1024,
  MAX_RESPONSE_TEXT_CHARS: 20000
};

const BROWSER_STEP_PATTERNS = [
  /^goto\s+(\S{1,2000})$/i,
  /^click\s+(\S{1,200})$/i,
  /^type\s+(\S{1,200})\s+([\s\S]{1,500})$/i,
  /^submit$/i,
  /^extract$/i,
  /^extract\s+(\S{1,200})$/i
];

/**
 * Parses and validates a "goto <url> then click <sel> then type <sel> <value>
 * then submit then extract [<sel>]" step string into a validated action list.
 * The goto URL must pass the same SSRF guard as /screenshot and /extract
 * (defense in depth: the renderer must block private IPs too).
 * Returns { ok, steps, error? }.
 */
export function validateBrowserSteps(rawSteps) {
  const steps = Array.isArray(rawSteps) ? rawSteps : [];
  if (!steps.length) {
    return { ok: false, error: "no steps given" };
  }
  if (steps.length > BROWSER_ACTION_LIMITS.MAX_STEPS) {
    return { ok: false, error: `at most ${BROWSER_ACTION_LIMITS.MAX_STEPS} steps are allowed` };
  }
  const parsed = [];
  for (const step of steps) {
    const text = String(step || "").trim();
    if (!text) continue;
    let matched = null;
    for (const pattern of BROWSER_STEP_PATTERNS) {
      const match = text.match(pattern);
      if (match) { matched = match; break; }
    }
    if (!matched) {
      return { ok: false, error: `unrecognized step: "${text.slice(0, 80)}"` };
    }
    const keyword = matched[0].split(/\s+/)[0].toLowerCase();
    if (keyword === "goto") {
      let url;
      try {
        url = assertSafeExternalUrl(matched[1]);
      } catch (error) {
        return { ok: false, error: `blocked URL in step "${text.slice(0, 60)}": ${String(error.message || error).slice(0, 100)}` };
      }
      parsed.push({ type: "goto", url: url.toString() });
    } else if (keyword === "click") {
      parsed.push({ type: "click", selector: matched[1] });
    } else if (keyword === "type") {
      parsed.push({ type: "type", selector: matched[1], value: matched[2].trim() });
    } else if (keyword === "submit") {
      parsed.push({ type: "submit" });
    } else if (keyword === "extract") {
      // "extract" alone, or "extract <selector>".
      parsed.push({ type: "extract", selector: matched[1] });
    }
  }
  if (!parsed.length) return { ok: false, error: "no valid steps given" };
  if (parsed[0].type !== "goto") {
    return { ok: false, error: "the first step must be: goto <url>" };
  }
  return { ok: true, steps: parsed };
}

/**
 * Runs a validated step list through the external renderer service:
 * POST {actions} to <SCREENSHOT_API_URL>/browser → JSON
 * { ok, finalUrl?, title?, text? }. The Worker never executes a browser
 * itself; the self-hosted service is the trust boundary and must apply
 * the same private-IP blocking. Returns { ok, ... } — never throws.
 */
export async function fetchBrowserActionFromService(env, validatedSteps) {
  const serviceUrl = resolveScreenshotServiceUrl(env);
  if (!serviceUrl) return { ok: false, error: "not-configured" };
  if (typeof env.SCREENSHOT_SHARED_SECRET !== "string" || env.SCREENSHOT_SHARED_SECRET.length < 16) {
    return { ok: false, error: "bad-secret" };
  }
  const validation = validateBrowserSteps(validatedSteps);
  if (!validation.ok) return { ok: false, error: validation.error };

  const safeService = assertSafeExternalUrl(serviceUrl.toString());
  let response;
  try {
    response = await fetchWithTimeout(
      `${safeService.toString().replace(/\/$/, "")}/browser`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${env.SCREENSHOT_SHARED_SECRET}`
        },
        body: JSON.stringify({ actions: validation.steps })
      },
      BROWSER_ACTION_LIMITS.TIMEOUT_MS
    );
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    return { ok: false, error: timedOut ? "timeout" : "unreachable" };
  }

  if (!response.ok) {
    return { ok: false, error: `renderer responded ${response.status}` };
  }
  const declaredLength = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > BROWSER_ACTION_LIMITS.MAX_RESPONSE_TEXT_BYTES) {
    return { ok: false, error: "response too large" };
  }

  let data;
  try {
    const bodyText = await response.text();
    if (bodyText.length > BROWSER_ACTION_LIMITS.MAX_RESPONSE_TEXT_BYTES) {
      return { ok: false, error: "response too large" };
    }
    data = JSON.parse(bodyText);
  } catch {
    return { ok: false, error: "invalid renderer response" };
  }
  if (!data || typeof data !== "object" || data.ok !== true) {
    return { ok: false, error: `renderer reported: ${String(data?.error || "unknown failure").slice(0, 120)}` };
  }
  return {
    ok: true,
    finalUrl: typeof data.finalUrl === "string" ? data.finalUrl.slice(0, BROWSER_ACTION_LIMITS.MAX_URL_LENGTH) : "",
    title: typeof data.title === "string" ? data.title.slice(0, 300) : "",
    text: typeof data.text === "string" ? data.text.slice(0, BROWSER_ACTION_LIMITS.MAX_RESPONSE_TEXT_CHARS) : ""
  };
}

/** /browser <url> then click #sel then type #sel value then submit then extract */
export async function handleBrowserCommand(env, chatId, arg, identity) {
  if (!resolveScreenshotServiceUrl(env)) {
    return sendChannelMessage(env, identity, chatId,
      "BROWSER\n\nNot configured — a self-hosted rendering service is needed first (SCREENSHOT_API_URL + SCREENSHOT_SHARED_SECRET; see TOOLS.md). Cloudflare Workers do not provide a persistent graphical browser, and I never pretend otherwise.\n\n/extract <url> reads page content today.");
  }

  const raw = String(arg || "").trim();
  if (!raw) {
    return sendChannelMessage(env, identity, chatId,
      "BROWSER\n\nUsage: /browser <https url> then click <selector> then type <selector> <value> then submit then extract\n\nExample: /browser https://example.com/login then type #user me@example.com then type #pass hunter2 then submit then extract\n\nSteps run on your self-hosted renderer, in order, capped at 12. Private/internal addresses are blocked here AND must be blocked by the renderer.");
  }

  const steps = raw.split(/\s+then\s+/i).map(part => part.trim()).filter(Boolean);
  const result = await fetchBrowserActionFromService(env, steps);
  if (!result.ok) {
    const messages = {
      "not-configured": "The renderer is no longer configured (SCREENSHOT_API_URL).",
      "bad-secret": "SCREENSHOT_SHARED_SECRET is missing or too short (≥ 16 chars).",
      timeout: "The renderer timed out (45 s budget).",
      unreachable: "The renderer is unreachable right now."
    };
    logError("browser.service", null, { error: result.error });
    return sendChannelMessage(env, identity, chatId,
      `BROWSER\n\nThe steps could not run: ${messages[result.error] || result.error}`);
  }

  const text = result.text.slice(0, 3500);
  return sendChannelMessage(env, identity, chatId,
    `BROWSER — done\n\nFinal page: ${result.finalUrl}\n${result.title ? `Title: ${result.title}\n` : ""}\n${text}${result.text.length > 3500 ? "\n\n(extracted text truncated)" : ""}`);
}
