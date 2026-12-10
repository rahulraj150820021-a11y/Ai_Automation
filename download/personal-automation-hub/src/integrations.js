// =====================================================================
// INTEGRATIONS (module)
// =====================================================================
// Generic integrations: GitHub, Notion, Todoist, Slack,
// Discord, webhooks + keyless Open-Meteo weather.

import { ACTION_REGISTRY, executionError, safeJsonParse } from "./automation.js";
import { LIMITS, fetchWithTimeout, generateId, logError, nowIso } from "./core.js";
import { decryptSecret, encryptSecret, recordSecurityEvent } from "./gateway.js";
import { assertSafeExternalUrl } from "./hardening.js";

// =====================================================================
// V8 — INTEGRATIONS (GitHub, Notion, Todoist, Slack, Discord, webhooks)
//       + keyless weather (Open-Meteo)
// =====================================================================
//
// Every integration stores ONLY encrypted credentials (AES-256-GCM
// envelope, same key system as the AI credentials). An integration that
// has no stored credentials is never shown as connected. Webhook calls
// are SSRF-guarded. Slack/Discord/webhook actions are external
// communications: high risk, approval-gated plans only.

export const INTEGRATION_KINDS = {
  github: {
    label: "GitHub",
    credentialFields: [{ key: "token", label: "Personal access token", required: true }],
    healthCheck: async credentials => {
      const response = await fetchWithTimeout("https://api.github.com/user", {
        headers: { "Authorization": `Bearer ${credentials.token}`, "User-Agent": "PersonalAutomationHub" }
      }, 15000);
      const data = await response.json().catch(() => null);
      return response.ok ? { ok: true, detail: `@${data?.login || "user"}` } :
        { ok: false, detail: `HTTP ${response.status}` };
    }
  },
  notion: {
    label: "Notion",
    credentialFields: [{ key: "token", label: "Internal integration token", required: true }],
    healthCheck: async credentials => {
      const response = await fetchWithTimeout("https://api.notion.com/v1/users/me", {
        headers: {
          "Authorization": `Bearer ${credentials.token}`,
          "Notion-Version": "2022-06-28"
        }
      }, 15000);
      return response.ok ? { ok: true, detail: "workspace reachable" } :
        { ok: false, detail: `HTTP ${response.status}` };
    }
  },
  todoist: {
    label: "Todoist",
    credentialFields: [{ key: "token", label: "API token", required: true }],
    healthCheck: async credentials => {
      const response = await fetchWithTimeout("https://api.todoist.com/rest/v2/projects", {
        headers: { "Authorization": `Bearer ${credentials.token}` }
      }, 15000);
      const data = await response.json().catch(() => null);
      return response.ok ? { ok: true, detail: `${(data || []).length} projects` } :
        { ok: false, detail: `HTTP ${response.status}` };
    }
  },
  slack: {
    label: "Slack",
    credentialFields: [{ key: "token", label: "Bot token (xoxb-...)", required: true }],
    healthCheck: async credentials => {
      const response = await fetchWithTimeout("https://slack.com/api/auth.test", {
        method: "POST",
        headers: { "Authorization": `Bearer ${credentials.token}` }
      }, 15000);
      const data = await response.json().catch(() => null);
      return data?.ok ? { ok: true, detail: `@${data.user || "bot"}` } :
        { ok: false, detail: data?.error || `HTTP ${response.status}` };
    }
  },
  discord: {
    label: "Discord (webhook)",
    credentialFields: [{ key: "webhookUrl", label: "Webhook URL", required: true }],
    healthCheck: async credentials => {
      let url;
      try {
        url = assertSafeExternalUrl(credentials.webhookUrl);
      } catch (error) {
        return { ok: false, detail: String(error.message || error) };
      }
      if (!url.hostname.endsWith("discord.com") && !url.hostname.endsWith("discordapp.com")) {
        return { ok: false, detail: "must be a discord.com/discordapp.com webhook URL" };
      }
      const response = await fetchWithTimeout(url.toString(), { method: "GET" }, 15000);
      return response.ok ? { ok: true, detail: "webhook reachable" } :
        { ok: false, detail: `HTTP ${response.status}` };
    }
  },
  webhook: {
    label: "Generic webhook",
    credentialFields: [
      { key: "url", label: "https endpoint URL", required: true },
      { key: "secret", label: "HMAC-SHA256 secret (optional)", required: false }
    ],
    // Webhooks may have side effects, so health checks never probe them.
    healthCheck: async credentials => {
      try {
        assertSafeExternalUrl(credentials.url);
      } catch (error) {
        return { ok: false, detail: String(error.message || error) };
      }
      return { ok: true, detail: "URL validated (not probed — webhooks can have side effects)" };
    }
  }
};

export async function addIntegration(env, identity, { kind, name, credentials }) {
  const spec = INTEGRATION_KINDS[kind];
  if (!spec) {
    return { ok: false, error: `Unknown integration kind "${kind}" (supported: ${Object.keys(INTEGRATION_KINDS).join(", ")})` };
  }
  const cleanName = String(name || spec.label).trim().slice(0, 60) || spec.label;
  const cleanCredentials = {};
  for (const field of spec.credentialFields) {
    const value = credentials?.[field.key];
    if (field.required && (typeof value !== "string" || value.trim().length < 8)) {
      return { ok: false, error: `The "${field.label}" field is required.` };
    }
    if (typeof value === "string" && value.trim()) {
      cleanCredentials[field.key] = value.trim().slice(0, 500);
    }
  }

  const encrypted = await encryptSecret(env, JSON.stringify(cleanCredentials));
  try {
    await env.DB.prepare(
      `INSERT INTO integrations (id, platform, platform_user_id, kind, name, credentials_encrypted,
         config_json, status, connected_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '{}', 'connected', ?, ?)`
    ).bind(generateId("int"), identity.platform, identity.platformUserId,
      kind, cleanName, encrypted, nowIso(), nowIso()).run();
  } catch (error) {
    if (String(error?.message || "").includes("UNIQUE")) {
      return { ok: false, error: `An integration named "${cleanName}" of this kind already exists.` };
    }
    logError("integration.add", error);
    return { ok: false, error: "Saving the integration failed." };
  }
  await recordSecurityEvent(env, "integration_added", { kind, name: cleanName, by: identity.platformUserId });
  return { ok: true, message: `${spec.label} "${cleanName}" connected (credentials encrypted at rest).` };
}

/** Masked view for the dashboard: never returns credentials. */
export async function listIntegrations(env, identity) {
  const rows = (await env.DB.prepare(
    `SELECT id, kind, name, status, connected_at, updated_at, last_health_check_at, last_health_ok, last_error
     FROM integrations WHERE platform = ? AND platform_user_id = ? AND status != 'disconnected'
     ORDER BY connected_at ASC LIMIT 50`
  ).bind(identity.platform, identity.platformUserId).all()).results || [];
  return rows.map(row => ({
    ...row,
    kindLabel: INTEGRATION_KINDS[row.kind]?.label || row.kind
  }));
}

export async function deleteIntegration(env, identity, integrationId) {
  const row = await env.DB.prepare(
    "SELECT * FROM integrations WHERE id = ? AND platform = ? AND platform_user_id = ?"
  ).bind(integrationId, identity.platform, identity.platformUserId).first();
  if (!row) return { ok: false, error: "Integration not found." };
  await env.DB.prepare("DELETE FROM integrations WHERE id = ?").bind(integrationId).run();
  await recordSecurityEvent(env, "integration_deleted", { kind: row.kind, name: row.name, by: identity.platformUserId });
  return { ok: true, message: `${INTEGRATION_KINDS[row.kind]?.label || row.kind} "${row.name}" removed (credentials deleted).` };
}

/** Runs the kind's health check and persists the outcome. */
export async function checkIntegrationHealth(env, identity, integrationId) {
  const row = await env.DB.prepare(
    "SELECT * FROM integrations WHERE id = ? AND platform = ? AND platform_user_id = ?"
  ).bind(integrationId, identity.platform, identity.platformUserId).first();
  if (!row) return { ok: false, error: "Integration not found." };
  const spec = INTEGRATION_KINDS[row.kind];
  try {
    const credentials = safeJsonParse(await decryptSecret(env, row.credentials_encrypted), {});
    const result = await spec.healthCheck(credentials);
    await env.DB.prepare(
      `UPDATE integrations
       SET last_health_check_at = ?, last_health_ok = ?, status = ?, last_error = ?, updated_at = ?
       WHERE id = ?`
    ).bind(nowIso(), result.ok ? 1 : 0, result.ok ? "connected" : "error",
      result.ok ? null : String(result.detail).slice(0, 200), nowIso(), integrationId).run();
    return { ok: true, healthy: result.ok, detail: result.detail };
  } catch (error) {
    logError("integration.health", error);
    await env.DB.prepare(
      `UPDATE integrations SET last_health_check_at = ?, last_health_ok = 0, status = 'error', last_error = ? WHERE id = ?`
    ).bind(nowIso(), String(error.message || error).slice(0, 200), integrationId).run().catch(() => {});
    return { ok: true, healthy: false, detail: String(error.message || error).slice(0, 120) };
  }
}

/** Loads the (decrypted) credentials of one integration for tool runs. */
export async function integrationCredentials(env, identity, kind, name) {
  const row = await env.DB.prepare(
    `SELECT * FROM integrations
     WHERE platform = ? AND platform_user_id = ? AND kind = ? AND status = 'connected'
     ORDER BY (name = ?) DESC, connected_at ASC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, kind, String(name || "").slice(0, 60) || "\u0000").first();
  if (!row) return null;
  return { id: row.id, name: row.name, credentials: safeJsonParse(await decryptSecret(env, row.credentials_encrypted), {}) };
}

// ---------------------------------------------------------------------
// Weather — Open-Meteo (genuinely free, no API key, no credentials)
// ---------------------------------------------------------------------

export const WEATHER = {
  GEO_URL: "https://geocoding-api.open-meteo.com/v1/search",
  FORECAST_URL: "https://api.open-meteo.com/v1/forecast"
};

/** Current conditions + today's forecast for a location name. */
export async function fetchWeather(env, location) {
  const place = String(location || "").trim().slice(0, 80);
  if (!place) return { ok: false, error: "Tell me a place, for example: /weather Mumbai" };

  const geoResponse = await fetchWithTimeout(
    `${WEATHER.GEO_URL}?name=${encodeURIComponent(place)}&count=1&language=en`,
    {}, 15000
  );
  const geo = await geoResponse.json().catch(() => null);
  const spot = geo?.results?.[0];
  if (!spot) {
    return { ok: false, error: `I could not geocode "${place}" (Open-Meteo, free, no key needed).` };
  }

  const forecastResponse = await fetchWithTimeout(
    `${WEATHER.FORECAST_URL}?latitude=${spot.latitude}&longitude=${spot.longitude}` +
    "&current_weather=true&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&forecast_days=1&timezone=auto",
    {}, 15000
  );
  const forecast = await forecastResponse.json().catch(() => null);
  if (!forecast?.current_weather) {
    return { ok: false, error: "The weather service returned no data (free Open-Meteo endpoint)." };
  }

  return {
    ok: true,
    place: [spot.name, spot.admin1, spot.country].filter(Boolean).join(", "),
    temperatureC: forecast.current_weather.temperature,
    windKph: Math.round(forecast.current_weather.windspeed),
    maxC: forecast.daily?.temperature_2m_max?.[0],
    minC: forecast.daily?.temperature_2m_min?.[0],
    precipitationMm: forecast.daily?.precipitation_sum?.[0]
  };
}

export function formatWeather(weather) {
  return `${weather.place}: ${Math.round(weather.temperatureC)}°C (wind ${weather.windKph} km/h)` +
    (weather.maxC !== undefined ? `, today ${Math.round(weather.minC)}–${Math.round(weather.maxC)}°C` : "") +
    (weather.precipitationMm ? `, ${weather.precipitationMm} mm precipitation` : "");
}

// ---------------------------------------------------------------------
// Integration tools (ACTION_REGISTRY entries, merged in the worker).
// Reads are low risk; writes and external sends are high risk
// (approval-gated plans). Every run refuses honestly when the
// integration is not connected.
// ---------------------------------------------------------------------

export const INTEGRATION_TOOL_SETUP = {
  github: "Connect a GitHub integration first (dashboard → Integrations, personal access token).",
  notion: "Connect a Notion integration first (dashboard → Integrations, internal integration token).",
  todoist: "Connect a Todoist integration first (dashboard → Integrations, API token).",
  slack: "Connect a Slack integration first (dashboard → Integrations, bot token).",
  discord: "Connect a Discord webhook integration first (dashboard → Integrations, webhook URL).",
  webhook: "Register the webhook first (dashboard → Integrations)."
};

export const INTEGRATION_TOOL_DEFS = {
  github_issues_list: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "low", integration: "github",
    validate: a => {
      if (!a.repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(a.repo)) {
        return { ok: false, error: "repo is required as owner/name" };
      }
      return { ok: true, action: { type: "github_issues_list", repo: a.repo,
        state: ["open", "closed", "all"].includes(a.state) ? a.state : "open",
        max: Math.min(Number(a.max) || 10, 25) } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "github");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.github, "permanent");
      const response = await fetchWithTimeout(
        `https://api.github.com/repos/${action.repo}/issues?state=${action.state}&per_page=${action.max}`, {
          headers: { "Authorization": `Bearer ${integration.credentials.token}`, "User-Agent": "PersonalAutomationHub" }
        }, 20000);
      if (!response.ok) throw executionError(`GitHub responded with ${response.status}`, "transient");
      const issues = (await response.json().catch(() => [])).slice(0, action.max)
        .map(issue => ({ number: issue.number, title: issue.title, state: issue.state, url: issue.html_url }));
      return { repo: action.repo, issues };
    }
  },
  github_issue_create: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "medium", integration: "github",
    validate: a => {
      if (!a.repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(a.repo)) {
        return { ok: false, error: "repo is required as owner/name" };
      }
      if (!a.title) return { ok: false, error: "title is required" };
      return { ok: true, action: { type: "github_issue_create", repo: a.repo,
        title: String(a.title).slice(0, 200), body: String(a.body || "").slice(0, 10000) } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "github");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.github, "permanent");
      const response = await fetchWithTimeout(`https://api.github.com/repos/${action.repo}/issues`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${integration.credentials.token}`,
          "User-Agent": "PersonalAutomationHub",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ title: action.title, body: action.body })
      }, 20000);
      if (!response.ok) throw executionError(`GitHub responded with ${response.status}`, "transient");
      const issue = await response.json().catch(() => null);
      return { number: issue?.number, url: issue?.html_url };
    }
  },
  notion_search: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "low", integration: "notion",
    validate: a => {
      if (!a.query) return { ok: false, error: "query is required" };
      return { ok: true, action: { type: "notion_search", query: String(a.query).slice(0, 200),
        max: Math.min(Number(a.max) || 5, 10) } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "notion");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.notion, "permanent");
      const response = await fetchWithTimeout("https://api.notion.com/v1/search", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${integration.credentials.token}`,
          "Notion-Version": "2022-06-28",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ query: action.query, page_size: action.max })
      }, 20000);
      if (!response.ok) throw executionError(`Notion responded with ${response.status}`, "transient");
      const data = await response.json().catch(() => ({}));
      return { results: (data.results || []).slice(0, action.max).map(page => ({
        id: page.id,
        url: page.url || null,
        title: (page.properties?.title?.title || page.properties?.Name?.title || [])
          .map(part => part.plain_text).join("").slice(0, 120) || "(untitled)"
      })) };
    }
  },
  notion_create_page: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "medium", integration: "notion",
    validate: a => {
      if (!a.databaseId || !a.title) {
        return { ok: false, error: "databaseId and title are required (pages need a database parent)" };
      }
      return { ok: true, action: { type: "notion_create_page", databaseId: String(a.databaseId).slice(0, 60),
        title: String(a.title).slice(0, 200), content: String(a.content || "").slice(0, 10000) } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "notion");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.notion, "permanent");
      const response = await fetchWithTimeout("https://api.notion.com/v1/pages", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${integration.credentials.token}`,
          "Notion-Version": "2022-06-28",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          parent: { database_id: action.databaseId },
          properties: { title: { title: [{ text: { content: action.title } }] } }
        })
      }, 20000);
      if (!response.ok) throw executionError(`Notion responded with ${response.status}`, "transient");
      const page = await response.json().catch(() => null);
      return { pageId: page?.id, url: page?.url || null };
    }
  },
  todoist_add_task: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "medium", integration: "todoist",
    validate: a => {
      if (!a.content) return { ok: false, error: "content is required" };
      return { ok: true, action: { type: "todoist_add_task", content: String(a.content).slice(0, 300),
        due: a.due && /^\d{4}-\d{2}-\d{2}$/.test(a.due) ? a.due : null } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "todoist");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.todoist, "permanent");
      const response = await fetchWithTimeout("https://api.todoist.com/rest/v2/tasks", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${integration.credentials.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          content: action.content,
          ...(action.due ? { due_string: action.due, due_lang: "en" } : {})
        })
      }, 20000);
      if (!response.ok) throw executionError(`Todoist responded with ${response.status}`, "transient");
      const task = await response.json().catch(() => null);
      return { taskId: task?.id, url: task?.url || null, content: action.content };
    }
  },
  todoist_list_tasks: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "low", integration: "todoist",
    validate: a => ({ ok: true, action: { type: "todoist_list_tasks",
      filter: String(a.filter || "today | overdue").slice(0, 100) } }),
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "todoist");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.todoist, "permanent");
      const response = await fetchWithTimeout(
        `https://api.todoist.com/rest/v2/tasks?filter=${encodeURIComponent(action.filter)}`, {
          headers: { "Authorization": `Bearer ${integration.credentials.token}` }
        }, 20000);
      if (!response.ok) throw executionError(`Todoist responded with ${response.status}`, "transient");
      const tasks = (await response.json().catch(() => [])).slice(0, 15)
        .map(task => ({ content: task.content, due: task.due?.date || null, priority: task.priority }));
      return { tasks };
    }
  },
  slack_post_message: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "high", integration: "slack",
    validate: a => {
      if (!a.channel || !a.text) return { ok: false, error: "channel and text are required" };
      return { ok: true, action: { type: "slack_post_message", channel: String(a.channel).slice(0, 80),
        text: String(a.text).slice(0, 3000) } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "slack");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.slack, "permanent");
      const response = await fetchWithTimeout("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${integration.credentials.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ channel: action.channel, text: action.text })
      }, 20000);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) {
        throw executionError(`Slack refused: ${data?.error || response.status}`, "permanent");
      }
      return { sent: true, channel: action.channel, ts: data.ts || null };
    }
  },
  discord_send: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "high", integration: "discord",
    validate: a => {
      if (!a.text) return { ok: false, error: "text is required" };
      return { ok: true, action: { type: "discord_send", text: String(a.text).slice(0, 2000) } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "discord");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.discord, "permanent");
      const response = await fetchWithTimeout(integration.credentials.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: action.text })
      }, 20000);
      if (!response.ok) throw executionError(`Discord webhook responded with ${response.status}`, "transient");
      return { sent: true };
    }
  },
  webhook_call: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "high", integration: "webhook",
    validate: a => {
      if (!a.payload || typeof a.payload !== "object") {
        return { ok: false, error: "payload (object) is required" };
      }
      if (a.url) {
        try {
          assertSafeExternalUrl(a.url);
        } catch (error) {
          return { ok: false, error: `URL rejected: ${String(error.message || error)}` };
        }
      }
      return { ok: true, action: { type: "webhook_call",
        url: a.url ? String(a.url).slice(0, 500) : null,
        payload: a.payload } };
    },
    async run(env, ctx, action, execution) {
      const integration = await integrationCredentials(env, execution.identity, "webhook");
      if (!integration) throw executionError(INTEGRATION_TOOL_SETUP.webhook, "permanent");
      const target = action.url || integration.credentials.url;
      // SSRF guard on the effective target, every single time.
      const url = assertSafeExternalUrl(target);
      const body = JSON.stringify(action.payload).slice(0, 100000);
      const headers = { "Content-Type": "application/json" };
      if (integration.credentials.secret) {
        const signature = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
          new TextEncoder().encode(body + integration.credentials.secret))),
          byte => byte.toString(16).padStart(2, "0")).join("");
        headers["X-Hub-Signature"] = `sha256=${signature}`;
      }
      const response = await fetchWithTimeout(url.toString(), { method: "POST", headers, body }, 20000);
      const text = await response.text().catch(() => "");
      return { status: response.status, url: url.toString(), response: text.slice(0, 2000) };
    }
  },
  weather_forecast: {
    timeoutMs: LIMITS.ADAPTER_TIMEOUT_MS,
    risk: "low", integration: null, // keyless Open-Meteo, no credentials
    validate: a => {
      if (!a.location) return { ok: false, error: "location is required" };
      return { ok: true, action: { type: "weather_forecast",
        location: String(a.location).slice(0, 80), days: 1 } };
    },
    async run(env, ctx, action) {
      const weather = await fetchWeather(env, action.location);
      if (!weather.ok) throw executionError(weather.error, "permanent");
      return weather;
    }
  }
};

