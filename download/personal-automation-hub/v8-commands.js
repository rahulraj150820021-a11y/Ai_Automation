// =====================================================================
// V8 — COMMANDS, DASHBOARD DATA, AGENT ACTIVITY (wiring lives in the
// worker: handleCommand cases, dashboard API routes, fetch routing)
// =====================================================================

async function handleWeatherCommand(env, chatId, arg, identity) {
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

async function handleIntegrationsCommand(env, chatId, identity) {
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

async function handleHistoryCommand(env, chatId, identity) {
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

async function handleSettingsCommand(env, chatId, identity) {
  const settings = await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key LIKE ?"
  ).bind("voice:%").all().catch(() => ({ results: [] }));

  const memory = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM user_memory WHERE platform = ? AND platform_user_id = ? AND active = 1"
  ).bind(identity.platform, identity.platformUserId).first().catch(() => ({ c: 0 }));

  const quotas = (await env.DB.prepare(
    "SELECT display_name, daily_request_limit, daily_token_limit, quota_state FROM ai_providers WHERE quota_state = 'exhausted'"
  ).first().catch(() => null));

  const voiceOn = settings.results?.some(row => row.key === "voice:reply" && row.value === "on");
  const timezone = await env.DB.prepare(
    "SELECT value FROM settings WHERE key = 'timezone'"
  ).bind().first().catch(() => null);

  return sendChannelMessage(env, identity, chatId,
    "SETTINGS\n\n" +
    `1. Timezone: ${timezone?.value || "UTC (default) — say \"use timezone Asia/Kolkata\""}\n` +
    `2. Memory: ${memory.c} items (/memory, /forget)\n` +
    `3. Voice replies: ${voiceOn ? "spoken + text" : "text only"} (/voice on|off)\n` +
    `4. Quiet hours: dashboard Notification Center\n` +
    `5. AI providers + quotas: /providers (dashboard AI Control Center${quotas ? ` — one provider is quota-paused` : ""})\n` +
    `6. Integrations: /integrations\n` +
    `7. Research sources: /free\n\n` +
    "Operator-only: /emergency_stop, /resume_all, key management (/ai_keys).");
}

/** Dashboard data: Agent Activity (suggestions, model usage, intents). */
async function buildAgentActivity(env, identity) {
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
