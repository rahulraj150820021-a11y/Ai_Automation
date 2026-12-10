#!/usr/bin/env python3
"""v8 recovery: re-applies the full v8 wiring to the v7 worker.js."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "download" / "personal-automation-hub"
worker_path = ROOT / "worker.js"

content = worker_path.read_text()

def patch(old, new, label):
    global content
    count = content.count(old)
    assert count == 1, f"patch {label}: matched {count} times"
    content = content.replace(old, new)

# ---------- 1. Append the two recovery sections before TEST EXPORTS ----------
anchor = "// =====================================================================\n// TEST EXPORTS — used only by the local test suite (local-tests/)."
assert content.count(anchor) == 1
part_a = (ROOT / "v8-recovery-a.js").read_text().rstrip() + "\n\n"
part_b = (ROOT / "v8-recovery-b.js").read_text().rstrip() + "\n\n"
content = content.replace(anchor, part_a + part_b + anchor)

# ---------- 2. Native-first patches for the six adapter actions ----------
patch("""    async run(env, ctx, action) {
      const missing = adapterFunctionsConfigured(env, ["gmailSearch"]);
      if (missing.length) {
        throw executionError(`gmailSearch is not registered in GOOGLE_SCRIPT_FUNCTIONS`, "permanent");
      }
      const result = await callDriveAdapter(env, "gmailSearch", {
        query: action.query,
        maxResults: action.maxResults
      });""",
"""    async run(env, ctx, action, execution) {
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
      });""", "gmail_search")

patch("""    async run(env, ctx, action) {
      const missing = adapterFunctionsConfigured(env, ["calendarList"]);""",
"""    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "calendar_list_events", {
        timeMin: new Date().toISOString(),
        max: 10
      });
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["calendarList"]);""", "calendar_list")

patch("""    async run(env, ctx, action) {
      const missing = adapterFunctionsConfigured(env, ["calendarCreate"]);""",
"""    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "calendar_create_event", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["calendarCreate"]);""", "calendar_create")

patch("""    async run(env, ctx, action) {
      const missing = adapterFunctionsConfigured(env, ["sheetsAppend"]);""",
"""    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "sheets_append", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["sheetsAppend"]);""", "sheets_append")

patch("""    async run(env, ctx, action) {
      const missing = adapterFunctionsConfigured(env, ["docsCreate"]);""",
"""    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "docs_create", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["docsCreate"]);""", "docs_create")

patch("""    async run(env, ctx, action) {
      const missing = adapterFunctionsConfigured(env, ["gmailSend"]);""",
"""    async run(env, ctx, action, execution) {
      // v8: native OAuth first, then the Apps Script adapter.
      const native = await googleNativeFirst(env, execution?.identity, "gmail_send", action);
      if (native) return native;
      const missing = adapterFunctionsConfigured(env, ["gmailSend"]);""", "email_send")

# ---------- 3. OAuth callback route before dashboard routing ----------
patch("""    // Web dashboard (session-link protected).
    if (url.pathname === "/dashboard" || url.pathname === "/dashboard/" ||
        url.pathname.startsWith("/dashboard/api/")) {
      return handleDashboardRequest(request, env, ctx);
    }""",
"""    // Google OAuth callback (single-use state is the proof; no session).
    if (url.pathname === "/dashboard/oauth/google/callback") {
      return handleGoogleOAuthCallback(env, request);
    }

    // Web dashboard (session-link protected).
    if (url.pathname === "/dashboard" || url.pathname === "/dashboard/" ||
        url.pathname.startsWith("/dashboard/api/")) {
      return handleDashboardRequest(request, env, ctx);
    }""", "oauth route")

# ---------- 4. Command cases ----------
patch("""    case "/emergency_stop":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleEmergencyStopCommand(env, chatId, arg, identity)
      );""",
"""    case "/emergency_stop":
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
          "ASK\\n\\nUsage: /ask <question> — or just send the question as a normal message.");
      }
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleAiMessage(env, null, chatId, chatKey, arg.trim(), identity)
      );
    case "/compare":
    case "/consensus":
      return withAutomationDbGuard(env, chatId, identity, () =>
        handleResearchRequest(env, null, chatId, chatKey,
          `research ${arg.trim()} ${command === "/consensus" ? "consensus" : "compare"}`.trim(), identity)
      );""", "command cases")

# ---------- 5. /draft native-first ----------
patch("""  const missing = adapterFunctionsConfigured(env, ["gmailCreateDraft"]);
  if (!isAdapterEnabled(env) || missing.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "DRAFT\\n\\nNot configured. Your Apps Script adapter must implement gmailCreateDraft(to, subject, body), registered in GOOGLE_SCRIPT_FUNCTIONS, with adapter actions enabled (see INTEGRATIONS.md)."
    );
  }""",
"""  // v8: a connected Google account creates the draft natively.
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
        `DRAFT CREATED (NOT SENT)\\n\\nTo: ${to}\\nSubject: ${subject || "(no subject)"}\\n\\nReview and send it yourself from Gmail, or create an approved email_send automation. Draft id: ${String(result.draftId || "n/a").slice(0, 40)}`
      );
    } catch (error) {
      logError("email.draftNative", error);
      return sendChannelMessage(env, identity, chatId,
        `DRAFT\\n\\nThe Gmail request failed: ${String(error.message || error).slice(0, 140)}`);
    }
  }

  const missing = adapterFunctionsConfigured(env, ["gmailCreateDraft"]);
  if (!isAdapterEnabled(env) || missing.length) {
    return sendChannelMessage(
      env, identity, chatId,
      "DRAFT\\n\\nNot configured. Connect a Google account (dashboard → OAuth Connections) or implement the adapter op gmailCreateDraft (INTEGRATIONS.md)."
    );
  }""", "draft native")

# ---------- 6. Dynamic planner menu ----------
patch("""  if (isAdapterEnabled(env)) {
    types.push("google_drive_save", "google_drive_search", "google_apps_script_run");
  }
  return types;
}""",
"""  if (isAdapterEnabled(env)) {
    types.push("google_drive_save", "google_drive_search", "google_apps_script_run");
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
        "sheets_append", "sheets_create", "docs_create", "drive_search"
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
}""", "planner types")

patch("function availableActionTypes(env) {", "async function availableActionTypes(env) {", "planner async")
patch("function plannerSystemPrompt(env, userTimezone) {\n  return (",
      "async function plannerSystemPrompt(env, userTimezone) {\n  const available = await availableActionTypes(env);\n  return (", "planner prompt")
patch("    `Available action types: ${availableActionTypes(env).join(\", \")}.\\n` +",
      "    `Available action types: ${available.join(\", \")}.\\n` +", "planner join")
patch('{ role: "system", content: plannerSystemPrompt(env, userTimezone) }',
      '{ role: "system", content: await plannerSystemPrompt(env, userTimezone) }', "planner await")

# ---------- 7. /email + /calendar native-first ----------
patch("""async function handleEmailCommand(env, chatId, identity, arg) {
  if (!(await isEmailConfigured(env))) {""",
"""async function handleEmailCommand(env, chatId, identity, arg) {
  // v8: native OAuth first — the adapter remains as fallback.
  const nativeAccount = await resolveGoogleAccount(env, identity, "auth/gmail.readonly").catch(() => null);
  if (nativeAccount && !nativeAccount.missingScope) {
    const query = arg.trim().slice(0, 200) || "is:unread";
    try {
      const { messages } = await gmailSearchNative(env, nativeAccount, query, 5);
      await recordSystemEvent(env, "info", "email.nativeSearch",
        "Gmail searched via native OAuth", { query });
      return sendChannelMessage(env, identity, chatId,
        !messages.length
          ? `EMAIL — ${query}\\n\\nNo messages matched.`
          : `EMAIL — ${query}\\n\\n` +
            messages.map(message =>
              `From: ${String(message.from).replace(/</g, "(").replace(/>/g, ")")}\\nSubject: ${message.subject}\\n${message.snippet}`
            ).join("\\n\\n") +
            "\\n\\n(via your connected Google account — /draft prepares replies, sending stays approval-gated)");
    } catch (error) {
      logError("email.native", error);
      return sendChannelMessage(env, identity, chatId,
        `EMAIL\\n\\nThe Gmail lookup failed: ${String(error.message || error).slice(0, 140)}`);
    }
  }
  if (!(await isEmailConfigured(env))) {""", "email native")

patch("""async function handleCalendarCommand(env, chatId, identity, arg) {""",
"""async function handleCalendarCommand(env, chatId, identity, arg) {
  // v8: native OAuth first — the adapter remains as fallback.
  const nativeAccount = await resolveGoogleAccount(env, identity, "auth/calendar").catch(() => null);
  if (nativeAccount && !nativeAccount.missingScope) {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const agenda = await GOOGLE_TOOL_DEFS.calendar_daily_agenda.runNative(env, nativeAccount, { date: today });
      await recordSystemEvent(env, "info", "calendar.nativeAgenda",
        "Calendar read via native OAuth", { date: today });
      return sendChannelMessage(env, identity, chatId,
        !agenda.events.length
          ? `CALENDAR — ${today}\\n\\nNothing scheduled today.`
          : `CALENDAR — ${today}\\n\\n` +
            agenda.events.map(event =>
              `${String(event.start).slice(11, 16)} ${event.title}${event.location ? ` (${event.location})` : ""}`
            ).join("\\n"));
    } catch (error) {
      logError("calendar.native", error);
      return sendChannelMessage(env, identity, chatId,
        `CALENDAR\\n\\nThe calendar lookup failed: ${String(error.message || error).slice(0, 140)}`);
    }
  }""", "calendar native")

# ---------- 8. Briefing weather ----------
briefing_old = """  if (sections.includes("briefing") || sections.includes("evening")) {
    data.tasks = (await env.DB.prepare("""
briefing_new = """  if (sections.includes("briefing") || sections.includes("evening")) {
    // Weather (Open-Meteo, keyless) when the user stored a location.
    const locationRow = await env.DB.prepare(
      `SELECT memory_value FROM user_memory
       WHERE platform = ? AND platform_user_id = ? AND memory_key = 'location' AND active = 1
       ORDER BY updated_at DESC LIMIT 1`
    ).bind(identity.platform, identity.platformUserId).first().catch(() => null);
    if (locationRow) {
      const weather = await fetchWeather(env, String(locationRow.memory_value)).catch(() => null);
      if (weather?.ok) {
        data.weather = formatWeather(weather);
      }
    }

    data.tasks = (await env.DB.prepare("""
patch(briefing_old, briefing_new, "briefing weather")

# ---------- 9. Dashboard GET sections ----------
patch("""    case "emergency": {
      const emergency = await getEmergencyStop(env);
      return { emergency, canControl: isOperator(env, identity) };
    }""",
"""    case "emergency": {
      const emergency = await getEmergencyStop(env);
      return { emergency, canControl: isOperator(env, identity) };
    }
    case "oauth": {
      const accounts = await listGoogleAccounts(env, identity);
      return {
        configured: Boolean(env.GOOGLE_OAUTH_CLIENT_ID),
        redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI ||
          `${new URL(url).origin}/dashboard/oauth/google/callback`,
        scopes: GOOGLE_OAUTH_SCOPES,
        accounts: accounts.map(account => ({
          id: account.id,
          email: account.email,
          displayName: account.display_name,
          status: account.status,
          primary: account.is_primary === 1,
          scopes: account.scopes.split(" ").filter(Boolean),
          connectedAt: account.connected_at,
          lastHealthCheckAt: account.last_health_check_at,
          lastHealthOk: account.last_health_ok
        }))
      };
    }
    case "integrations": {
      return {
        kinds: Object.entries(INTEGRATION_KINDS).map(([kind, spec]) => ({
          kind,
          label: spec.label,
          credentialFields: spec.credentialFields.map(field => ({
            key: field.key, label: field.label, required: field.required
          }))
        })),
        integrations: await listIntegrations(env, identity)
      };
    }
    case "agent-activity":
      return buildAgentActivity(env, identity);""", "dashboard GET")

# ---------- 10. Dashboard POST routes ----------
patch("""    case "ai/quota": {""",
"""    case "google/connect": {
      const consent = await startGoogleOAuth(env, identity, origin || `${new URL(url).origin}`);
      return { status: consent.ok ? 200 : 400, body: consent };
    }
    case "google/disconnect": {
      if (typeof body.accountId !== "string") {
        return { status: 400, body: { ok: false, error: "accountId required" } };
      }
      const result = await disconnectGoogleAccount(env, identity, body.accountId);
      return { status: result.ok ? 200 : 404, body: result };
    }
    case "google/health": {
      const results = await googleConnectionHealth(env, identity);
      return { status: 200, body: { ok: true, results } };
    }
    case "integrations/add": {
      if (typeof body.kind !== "string") {
        return { status: 400, body: { ok: false, error: "kind required" } };
      }
      const result = await addIntegration(env, identity, {
        kind: body.kind,
        name: body.name,
        credentials: body.credentials && typeof body.credentials === "object" ? body.credentials : {}
      });
      return { status: result.ok ? 200 : 400, body: result };
    }
    case "integrations/delete": {
      if (typeof body.integrationId !== "string") {
        return { status: 400, body: { ok: false, error: "integrationId required" } };
      }
      const result = await deleteIntegration(env, identity, body.integrationId);
      return { status: result.ok ? 200 : 404, body: result };
    }
    case "integrations/health": {
      if (typeof body.integrationId !== "string") {
        return { status: 400, body: { ok: false, error: "integrationId required" } };
      }
      const result = await checkIntegrationHealth(env, identity, body.integrationId);
      return { status: result.ok ? 200 : 404, body: result };
    }
    case "tool/test": {
      // Only low-risk read tools can be tested directly; anything that
      // writes goes through the plan-approval flow, never a test button.
      if (typeof body.toolType !== "string") {
        return { status: 400, body: { ok: false, error: "toolType required" } };
      }
      const registry = ACTION_REGISTRY[body.toolType];
      if (!registry) {
        return { status: 404, body: { ok: false, error: `Unknown tool "${body.toolType}".` } };
      }
      if (registry.risk !== "low") {
        return { status: 400, body: { ok: false, error: "Only read-only (low-risk) tools can be tested directly — write tools go through an approved plan." } };
      }
      const validation = registry.validate(body.args && typeof body.args === "object" ? body.args : {});
      if (!validation.ok) {
        return { status: 400, body: { ok: false, error: validation.error } };
      }
      const result = await registry.run(env, null, validation.action, { identity, previousSteps: [] });
      await recordSystemEvent(env, "info", "tool.test",
        `Tool tested: ${body.toolType}`, { by: identity.platformUserId });
      return { status: 200, body: { ok: true, result } };
    }

    case "ai/quota": {""", "dashboard POST")

# ---------- 11. Origin plumbing for the POST handler ----------
patch("      const result = await handleDashboardPost(env, identity, path, body);",
      "      const result = await handleDashboardPost(env, identity, path, body, url.origin);",
      "post call origin")
patch("async function handleDashboardPost(env, identity, path, body) {",
      "async function handleDashboardPost(env, identity, path, body, origin) {",
      "post signature")

# ---------- 12. /help + BOT_COMMANDS ----------
# Index-based insertion (escape-proof): insert the v8 help groups right
# before the "Safety:" group of the /help text.
safety_idx = content.index('  "Safety:')
assert safety_idx > 0 and content.count('  "Safety:') == 1
help_addition = (
    '  "Integrations & web:\\n\\n" +\n' +
    '  "1. /integrations — Google OAuth, GitHub, Notion, Todoist, Slack, Discord, webhooks.\\n" +\n' +
    '  "2. /weather <place> — current conditions (Open-Meteo, free, no key).\\n" +\n' +
    '  "3. /email — Gmail via your connected Google account (or adapter).\\n" +\n' +
    '  "4. /calendar — today\'s agenda via your connected Google account.\\n" +\n' +
    '  "5. /draft to: ... subject: ... body: ... — Gmail draft (never sends).\\n\\n" +\n' +
    '  "Control:\\n\\n" +\n' +
    '  "1. /run <plan> — run an approved automation now.\\n" +\n' +
    '  "2. /pause <plan> / /resume <plan> — pause and resume plans.\\n" +\n' +
    '  "3. /ask <question> — same as just sending a message.\\n" +\n' +
    '  "4. /compare <topic> / /consensus <topic> — multi-model research.\\n" +\n' +
    '  "5. /history — recent conversation history.\\n\\n" +\n'
)
content = content[:safety_idx] + help_addition + content[safety_idx:]

patch("""  ["tools", "Registered automation tools"],
  ["backup", "Create a data backup (operators)"],""",
"""  ["tools", "Registered automation tools"],
  ["weather", "Current weather (free, no key)"],
  ["integrations", "Connected integrations"],
  ["history", "Recent conversation history"],
  ["backup", "Create a data backup (operators)"],""", "bot commands")

# ---------- 13. TEST_EXPORTS ----------
patch("""  // V7 — production hardening
  getEmergencyStop,""",
"""  // V8 — Google OAuth + integrations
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
  // V7 — production hardening
  getEmergencyStop,""", "test exports")

worker_path.write_text(content)
print("recovery complete: all v8 wiring re-applied")
