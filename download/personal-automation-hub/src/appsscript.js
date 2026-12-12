/**
 * V12 — Google Apps Script connector.
 *
 * Lets the operator connect user-deployed Apps Script Web Apps and call
 * their allowlisted functions as tools through the universal
 * ACTION_REGISTRY (chat router, agent plans and the dashboard all use
 * the same `apps_script_call` tool — no separate execution engines).
 *
 * Security model (docs/APPS_SCRIPT_SETUP.md):
 *   - Only https://script.google.com/... Web App URLs are accepted
 *     (SSRF: no private hosts, no query-string credentials, no proxies).
 *   - Every request is HMAC-SHA256 signed with a per-connection secret
 *     (AES-256-GCM encrypted at rest, like every other credential).
 *     Apps Script Web Apps cannot read custom HTTP headers in doPost,
 *     so the signature + timestamp travel INSIDE the JSON body and the
 *     secret never leaves the worker. The template verifies:
 *     timestamp window (±5 min) + monotonic replay guard + signature.
 *   - Actions run ONLY if the connection's apps_script_functions row is
 *     enabled (synced from the deployment's list_functions action).
 *   - Bounded: 25 s timeout, 32 KB request cap, 512 KB response cap.
 *
 * The v8 env-var adapter (GOOGLE_SCRIPT_FUNCTIONS + DRIVE_ADAPTER_URL)
 * keeps working untouched — this is the multi-connection successor, not
 * a replacement.
 */
import { fetchWithTimeout, generateId, logError, nowIso } from "./core.js";
import { decryptSecret, encryptSecret, envCacheDelete, envCacheGet, envCacheSet, recordSystemEvent } from "./gateway.js";
import { executionError } from "./automation.js";

export const APPS_SCRIPT_PROTOCOL_VERSION = 1;
export const APPS_SCRIPT_TIMEOUT_MS = 25000;
export const APPS_SCRIPT_MAX_ARGS_BYTES = 32 * 1024;
export const APPS_SCRIPT_MAX_RESPONSE_BYTES = 512 * 1024;
export const APPS_SCRIPT_TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;

export const APPS_SCRIPT_NAME_PATTERN = /^[\w .:-]{1,60}$/;
export const APPS_SCRIPT_ACTION_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/** SSRF-safe endpoint validation: a real Apps Script Web App URL only. */
export function normalizeAppsScriptEndpoint(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    return { ok: false, error: "The deployment URL is not a valid URL." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "Only https:// deployment URLs are accepted." };
  }
  if (url.username || url.password || url.hash) {
    return { ok: false, error: "The deployment URL must not contain credentials or fragments." };
  }
  const host = url.hostname.toLowerCase();
  if (host !== "script.google.com" && host !== "script.googleusercontent.com") {
    return {
      ok: false,
      error: "The URL must be an Apps Script Web App deployment on script.google.com (…/macros/s/…/exec)."
    };
  }
  if (!/^\/macros\/s\//.test(url.pathname)) {
    return { ok: false, error: "The URL must be a Web App deployment URL ending in /exec (Deploy → New deployment → Web app)." };
  }
  url.search = "";
  return { ok: true, url: url.toString() };
}

/**
 * The signed canonical form. Both this worker and the starter template
 * compute it the same way; args must be a plain JSON object so the
 * round-trip through JSON parse/stringify is stable.
 */
export function appsScriptCanonicalPayload(timestampMs, action, args) {
  return `${timestampMs}|${action}|${JSON.stringify(args ?? {})}`;
}

export async function computeAppsScriptSignature(secret, timestampMs, action, args) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC", key, encoder.encode(appsScriptCanonicalPayload(timestampMs, action, args)));
  return Array.from(new Uint8Array(signature))
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------
// Connections CRUD (secrets encrypted; dashboard sees masked rows only)
// ---------------------------------------------------------------------

export function appsScriptConnectionPublicView(row) {
  return {
    id: row.id,
    name: row.name,
    endpointUrl: row.endpoint_url,
    status: row.status,
    enabled: row.enabled === 1,
    deploymentVersion: row.deployment_version || null,
    lastCheckAt: row.last_check_at || null,
    lastCheckOk: row.last_check_ok === 1,
    lastError: row.last_error || null,
    createdAt: row.created_at
  };
}

export async function listAppsScriptConnections(env) {
  const rows = (await env.DB.prepare(
    `SELECT * FROM apps_script_connections ORDER BY created_at ASC LIMIT 50`
  ).all()).results || [];
  const functionCounts = (await env.DB.prepare(
    `SELECT connection_id, COUNT(*) AS total, SUM(enabled) AS enabled
     FROM apps_script_functions GROUP BY connection_id`
  ).all()).results || [];
  const counts = new Map(functionCounts.map(row => [row.connection_id, row]));
  return rows.map(row => ({
    ...appsScriptConnectionPublicView(row),
    functionsTotal: counts.get(row.id)?.total || 0,
    functionsEnabled: counts.get(row.id)?.enabled || 0
  }));
}

export async function getAppsScriptConnection(env, connectionId) {
  return env.DB.prepare(
    "SELECT * FROM apps_script_connections WHERE id = ?"
  ).bind(connectionId).first();
}

export async function listAppsScriptFunctions(env, connectionId) {
  return (await env.DB.prepare(
    `SELECT * FROM apps_script_functions WHERE connection_id = ? ORDER BY action ASC`
  ).bind(connectionId).all()).results || [];
}

export async function addAppsScriptConnection(env, input, actor) {
  const name = String(input?.name || "").trim();
  if (!APPS_SCRIPT_NAME_PATTERN.test(name)) {
    return { ok: false, error: "Name is required (letters, digits, space . : - _, max 60 chars)." };
  }
  const endpoint = normalizeAppsScriptEndpoint(input?.endpointUrl);
  if (!endpoint.ok) return endpoint;
  const secret = String(input?.secret || "");
  if (secret.length < 16 || secret.length > 200) {
    return { ok: false, error: "The connection secret must be 16-200 characters (set the SAME value in the starter template)." };
  }
  const existing = await env.DB.prepare(
    "SELECT id FROM apps_script_connections WHERE name = ?"
  ).bind(name).first();
  if (existing) return { ok: false, error: `A connection named "${name}" already exists.` };

  const id = generateId("asc");
  const now = nowIso();
  await env.DB.prepare(
    `INSERT INTO apps_script_connections
       (id, name, endpoint_url, secret_encrypted, status, enabled, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, 'connected', 1, ?, ?, ?)`
  ).bind(id, name, endpoint.url, await encryptSecret(env, secret), now, now, actor).run();
  await recordSystemEvent(env, "info", "appsscript.add",
    `Apps Script connection "${name}" added`, { connectionId: id });
  return { ok: true, id };
}

export async function updateAppsScriptConnection(env, connectionId, input, actor) {
  const connection = await getAppsScriptConnection(env, connectionId);
  if (!connection) return { ok: false, error: "Connection not found." };
  const updates = {};
  if (input?.name !== undefined) {
    const name = String(input.name).trim();
    if (!APPS_SCRIPT_NAME_PATTERN.test(name)) return { ok: false, error: "Invalid name." };
    updates.name = name;
  }
  if (input?.endpointUrl !== undefined) {
    const endpoint = normalizeAppsScriptEndpoint(input.endpointUrl);
    if (!endpoint.ok) return endpoint;
    updates.endpoint_url = endpoint.url;
  }
  if (input?.secret !== undefined) {
    const secret = String(input.secret);
    if (secret && (secret.length < 16 || secret.length > 200)) {
      return { ok: false, error: "The connection secret must be 16-200 characters." };
    }
    if (secret) updates.secret_encrypted = await encryptSecret(env, secret);
  }
  if (input?.enabled !== undefined) updates.enabled = input.enabled ? 1 : 0;
  const keys = Object.keys(updates);
  if (!keys.length) return { ok: false, error: "Nothing to update." };
  await env.DB.prepare(
    `UPDATE apps_script_connections SET ${keys.map(key => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`
  ).bind(...keys.map(key => updates[key]), nowIso(), connectionId).run();
  await recordSystemEvent(env, "info", "appsscript.update",
    `Apps Script connection "${updates.name || connection.name}" updated`, { connectionId });
  return { ok: true };
}

export async function deleteAppsScriptConnection(env, connectionId, actor) {
  const connection = await getAppsScriptConnection(env, connectionId);
  if (!connection) return { ok: false, error: "Connection not found." };
  await env.DB.prepare("DELETE FROM apps_script_functions WHERE connection_id = ?").bind(connectionId).run();
  await env.DB.prepare("DELETE FROM apps_script_connections WHERE id = ?").bind(connectionId).run();
  await recordSystemEvent(env, "info", "appsscript.delete",
    `Apps Script connection "${connection.name}" deleted`, { connectionId });
  return { ok: true };
}

// ---------------------------------------------------------------------
// The signed call
// ---------------------------------------------------------------------

/**
 * Calls an allowlisted action on a connection. The Apps Script side
 * verifies the timestamp window, rejects replays (monotonic last-seen
 * in PropertiesService) and checks the HMAC-SHA256 signature of
 * ts|action|args. Everything here is bounded and error-normalized.
 */
export async function callAppsScript(env, connection, action, args = {}) {
  if (!APPS_SCRIPT_ACTION_PATTERN.test(String(action))) {
    throw executionError(`Invalid Apps Script action name "${String(action).slice(0, 40)}".`, "permanent");
  }
  if (!connection || connection.enabled !== 1) {
    throw executionError("This Apps Script connection is disabled.", "permanent");
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw executionError("Apps Script args must be a JSON object.", "permanent");
  }
  const argsJson = JSON.stringify(args);
  if (argsJson.length > APPS_SCRIPT_MAX_ARGS_BYTES) {
    throw executionError(`Apps Script args are too large (${argsJson.length} bytes, max ${APPS_SCRIPT_MAX_ARGS_BYTES}).`, "permanent");
  }

  const secret = await decryptSecret(env, connection.secret_encrypted);
  const timestampMs = Date.now();
  const signature = await computeAppsScriptSignature(secret, timestampMs, action, args);
  const requestId = generateId("asr");

  let response;
  try {
    response = await fetchWithTimeout(connection.endpoint_url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        v: APPS_SCRIPT_PROTOCOL_VERSION, action, args,
        ts: timestampMs, sig: signature, rid: requestId
      })
    }, APPS_SCRIPT_TIMEOUT_MS);
  } catch (error) {
    throw executionError(
      `Apps Script request failed: ${error.message || "network error"}`, "transient");
  }

  let text = "";
  try {
    text = await response.text();
  } catch (error) {
    throw executionError(`Apps Script response could not be read: ${error.message}`, "transient");
  }
  if (text.length > APPS_SCRIPT_MAX_RESPONSE_BYTES) {
    throw executionError(
      `Apps Script response too large (${text.length} bytes, max ${APPS_SCRIPT_MAX_RESPONSE_BYTES}).`, "permanent");
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    throw executionError("Apps Script returned a non-JSON response (is the deployment URL an /exec Web App?).", "permanent");
  }

  if (response.status === 401 || response.status === 403) {
    throw executionError("Apps Script rejected the authentication (secret or signature mismatch).", "permanent");
  }
  if (!response.ok) {
    throw executionError(`Apps Script responded with status ${response.status}.`, "transient");
  }
  if (!data || typeof data !== "object" || data.ok !== true) {
    const code = data?.error?.code || "SCRIPT_ERROR";
    const message = String(data?.error?.message || "unknown Apps Script error").slice(0, 300);
    throw executionError(`Apps Script error ${code}: ${message}`, "permanent");
  }
  return { data: data.data ?? null, version: data.version || null, requestId };
}

// ---------------------------------------------------------------------
// Health, discovery and allowlist execution
// ---------------------------------------------------------------------

export async function testAppsScriptConnection(env, connectionId) {
  const connection = await getAppsScriptConnection(env, connectionId);
  if (!connection) return { ok: false, error: "Connection not found." };
  try {
    const result = await callAppsScript(env, connection, "health", {});
    await env.DB.prepare(
      `UPDATE apps_script_connections
       SET status = 'connected', last_check_at = ?, last_check_ok = 1, last_error = NULL,
           deployment_version = COALESCE(?, deployment_version), updated_at = ?
       WHERE id = ?`
    ).bind(nowIso(), result.version || null, nowIso(), connectionId).run();
    return { ok: true, version: result.version || null };
  } catch (error) {
    const message = String(error.message || error).slice(0, 300);
    await env.DB.prepare(
      `UPDATE apps_script_connections
       SET status = 'failed', last_check_at = ?, last_check_ok = 0, last_error = ?, updated_at = ?
       WHERE id = ?`
    ).bind(nowIso(), message, nowIso(), connectionId).run();
    return { ok: false, error: message };
  }
}

/**
 * Syncs the connection's function allowlist from the deployment's own
 * list_functions action. Actions not listed by the deployment are
 * disabled (never silently enabled); stats survive the sync.
 */
export async function syncAppsScriptFunctions(env, connectionId) {
  const connection = await getAppsScriptConnection(env, connectionId);
  if (!connection) return { ok: false, error: "Connection not found." };
  const result = await callAppsScript(env, connection, "list_functions", {});
  const functions = Array.isArray(result.data) ? result.data : [];
  const valid = functions.filter(entry =>
    entry && APPS_SCRIPT_ACTION_PATTERN.test(String(entry.action)) &&
    !["health"].includes(String(entry.action)));
  if (!valid.length) {
    return { ok: false, error: "The deployment listed no callable functions." };
  }

  const existing = new Map((await listAppsScriptFunctions(env, connectionId))
    .map(row => [row.action, row]));
  for (const entry of valid) {
    const risk = ["low", "medium", "high"].includes(entry.risk) ? entry.risk : "medium";
    const requiresApproval = risk === "high" || entry.requires_approval === true;
    const prior = existing.get(entry.action);
    if (prior) {
      await env.DB.prepare(
        `UPDATE apps_script_functions
         SET description = ?, risk = ?, requires_approval = ? WHERE connection_id = ? AND action = ?`
      ).bind(String(entry.description || "").slice(0, 300), risk, requiresApproval ? 1 : 0, connectionId, entry.action).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO apps_script_functions
           (connection_id, action, description, risk, requires_approval, enabled)
         VALUES (?, ?, ?, ?, ?, 0)`
      ).bind(connectionId, entry.action, String(entry.description || "").slice(0, 300), risk, requiresApproval ? 1 : 0).run();
    }
  }
  // Disable rows the deployment no longer lists (allowlist stays honest).
  const listed = valid.map(entry => entry.action);
  if (listed.length) {
    await env.DB.prepare(
      `UPDATE apps_script_functions SET enabled = 0
       WHERE connection_id = ? AND action NOT IN (${listed.map(() => "?").join(",")})`
    ).bind(connectionId, ...listed).run();
  }
  return { ok: true, count: valid.length };
}

/**
 * Executes an allowlisted function on a connection. Server-side
 * enforcement: the action must have an ENABLED allowlist row; high-risk
 * actions need an explicit confirmation. Stats and audit follow.
 */
export async function executeAppsScriptFunction(env, identity, { connectionId = null, connectionName = null, action, args = {}, confirmed = false }) {
  if (!APPS_SCRIPT_ACTION_PATTERN.test(String(action || ""))) {
    throw executionError("Invalid Apps Script action name.", "permanent");
  }
  let connection = null;
  if (connectionId) {
    connection = await getAppsScriptConnection(env, connectionId);
  } else if (connectionName) {
    connection = await env.DB.prepare(
      "SELECT * FROM apps_script_connections WHERE name = ?"
    ).bind(String(connectionName).trim()).first();
  } else {
    connection = await env.DB.prepare(
      `SELECT c.* FROM apps_script_connections c
       JOIN apps_script_functions f ON f.connection_id = c.id
       WHERE f.action = ? AND f.enabled = 1 AND c.enabled = 1
       ORDER BY c.created_at ASC LIMIT 1`
    ).bind(action).first();
  }
  if (!connection) {
    throw executionError(
      "No Apps Script connection provides this function (connect one in the dashboard and enable it first).", "permanent");
  }

  const functionRow = await env.DB.prepare(
    "SELECT * FROM apps_script_functions WHERE connection_id = ? AND action = ?"
  ).bind(connection.id, action).first();
  if (!functionRow || functionRow.enabled !== 1) {
    throw executionError(
      `Function "${action}" is not enabled on connection "${connection.name}" (sync and enable it in the dashboard).`, "permanent");
  }
  if (functionRow.requires_approval === 1 && confirmed !== true) {
    throw executionError(
      `Function "${action}" on "${connection.name}" is high-risk and requires an explicit confirmation.`, "permanent");
  }

  try {
    const result = await callAppsScript(env, connection, action, args);
    await env.DB.prepare(
      `UPDATE apps_script_functions
       SET call_count = call_count + 1, last_executed_at = ?, last_error = NULL
       WHERE connection_id = ? AND action = ?`
    ).bind(nowIso(), connection.id, action).run();
    await recordSystemEvent(env, "info", "appsscript.call",
      `Apps Script function "${action}" executed on "${connection.name}"`,
      { connectionId: connection.id, action, by: identity?.platformUserId || "dashboard" });
    return {
      connection: connection.name,
      action,
      version: result.version,
      requestId: result.requestId,
      data: result.data
    };
  } catch (error) {
    await env.DB.prepare(
      `UPDATE apps_script_functions
       SET call_count = call_count + 1, fail_count = fail_count + 1, last_executed_at = ?, last_error = ?
       WHERE connection_id = ? AND action = ?`
    ).bind(nowIso(), String(error.message || error).slice(0, 300), connection.id, action).run();
    throw error;
  }
}

// ---------------------------------------------------------------------
// Universal tool registry entry (chat router + plans + dashboard all
// use this ONE tool — apps_script.* never gets a second engine).
// Registered in automation.js's ACTION_REGISTRY via registerAppsScriptTool.
// ---------------------------------------------------------------------

export function validateAppsScriptCallInput(action) {
  const name = typeof action.action === "string" ? action.action.trim() : "";
  if (!APPS_SCRIPT_ACTION_PATTERN.test(name)) {
    return { ok: false, error: "action is required (lowercase letters, digits, underscore)" };
  }
  const args = action.args && typeof action.args === "object" && !Array.isArray(action.args)
    ? action.args : {};
  const argsJson = JSON.stringify(args);
  if (argsJson.length > APPS_SCRIPT_MAX_ARGS_BYTES) {
    return { ok: false, error: "args are too large (max 32 KB)" };
  }
  const connection = (typeof action.connection === "string" ? action.connection.trim() : "").slice(0, 60);
  return {
    ok: true,
    action: {
      type: "apps_script_call",
      action: name,
      args,
      ...(connection ? { connection } : {})
    }
  };
}

// ---------------------------------------------------------------------
// The ready-to-copy starter template the dashboard serves. The template
// is the OTHER half of the protocol: it verifies the timestamp window,
// rejects replays (monotonic last-seen in PropertiesService), checks the
// HMAC signature over ts|action|args and executes ONLY registered
// actions — no eval, no arbitrary invocation.
// ---------------------------------------------------------------------

export const APPS_SCRIPT_STARTER_TEMPLATE_VERSION = "1.0.0";

export const APPS_SCRIPT_STARTER_TEMPLATE = `/**
 * Personal Automation Hub — Apps Script starter template (v1.0.0)
 *
 * SETUP
 *  1. Open script.google.com → New project. Paste this whole file.
 *  2. Set SECRET below to a long random string (the SAME value you paste
 *     into the dashboard's Apps Script "connection secret" field).
 *  3. Deploy → New deployment → type: Web app →
 *     Execute as: Me; Who has access: Anyone → Deploy.
 *     (The HMAC secret protects the endpoint — "Anyone" only means the
 *     URL is reachable, not that requests are accepted.)
 *  4. Copy the /exec URL and paste it into the dashboard → Apps Script.
 *  5. Click "Test connection" — the Hub lists your functions; enable the
 *     ones you want to expose as tools.
 *
 * HOW TO ADD YOUR OWN FUNCTION: register it in ACTIONS below. Only
 * listed functions are ever callable. Read actions = low risk, writes
 * or sends = medium, destructive/external = high (needs confirmation).
 */

var SECRET = 'PASTE_THE_SAME_SECRET_YOU_SET_IN_THE_DASHBOARD';
var VERSION = '1.0.0';
var MAX_BODY_BYTES = 65536;
var TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;

var ACTIONS = {
  health: {
    description: 'Connectivity and version check',
    risk: 'low',
    handler: function () {
      return { ok: true, version: VERSION, time: new Date().toISOString() };
    }
  },

  list_functions: {
    description: 'List the functions this deployment offers',
    risk: 'low',
    handler: function () {
      return Object.keys(ACTIONS)
        .filter(function (name) { return name !== 'list_functions' && name !== 'health'; })
        .map(function (name) {
          return { action: name, description: ACTIONS[name].description, risk: ACTIONS[name].risk };
        });
    }
  },

  // ---- Ready-to-use Google Workspace examples (edit freely) ----
  gmail_search: {
    description: 'Search Gmail messages (read-only)',
    risk: 'low',
    handler: function (args) {
      var q = String(args && args.query || 'is:unread').slice(0, 200);
      var max = Math.min(parseInt(args && args.max, 10) || 5, 10);
      var threads = GmailApp.search(q, 0, max);
      return { results: threads.map(function (t) {
        var m = t.getMessages()[0];
        return {
          threadId: t.getId(),
          subject: m.getSubject(),
          from: m.getFrom(),
          date: m.getDate().toISOString(),
          snippet: m.getPlainBody().slice(0, 400)
        };
      }) };
    }
  },

  calendar_events: {
    description: 'List calendar events for the next N hours',
    risk: 'low',
    handler: function (args) {
      var hours = Math.min(parseInt(args && args.hours, 10) || 24, 72);
      var events = CalendarApp.getDefaultCalendar()
        .getEvents(new Date(), new Date(Date.now() + hours * 3600000));
      return { events: events.slice(0, 25).map(function (e) {
        return {
          title: e.getTitle(),
          start: e.getStartTime().toISOString(),
          end: e.getEndTime().toISOString(),
          location: e.getLocation() || null
        };
      }) };
    }
  },

  drive_search: {
    description: 'Search Google Drive file names',
    risk: 'low',
    handler: function (args) {
      var q = String(args && args.query || '').replace(/"/g, '').slice(0, 120);
      var it = DriveApp.searchFiles(q ? ('title contains "' + q + '"') : '');
      var files = [];
      while (it.hasNext() && files.length < 20) {
        var f = it.next();
        files.push({ name: f.getName(), url: f.getUrl() });
      }
      return { files: files };
    }
  },

  sheets_read: {
    description: 'Read a range from a Google Sheet (spreadsheetId + A1 range)',
    risk: 'low',
    handler: function (args) {
      if (!args || !args.spreadsheetId || !args.range) {
        throw new Error('spreadsheetId and range (A1) are required');
      }
      var ss = SpreadsheetApp.openById(String(args.spreadsheetId));
      var values = ss.getRange(String(args.range)).getValues();
      return { values: values.slice(0, 100) };
    }
  },

  sheets_write: {
    description: 'Append rows to a sheet (spreadsheetId, sheet, rows)',
    risk: 'medium',
    handler: function (args) {
      if (!args || !args.spreadsheetId || !Array.isArray(args.rows) || !args.rows.length) {
        throw new Error('spreadsheetId and rows (array of arrays) are required');
      }
      var ss = SpreadsheetApp.openById(String(args.spreadsheetId));
      var sheet = ss.getSheetByName(String(args.sheet || 'Sheet1')) || ss.getSheets()[0];
      var rows = args.rows.slice(0, 100);
      sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
      return { appended: rows.length };
    }
  }

  // ---- Add your own functions here, for example: ----
  // , my_report: {
  //     description: 'Build the weekly numbers report',
  //     risk: 'medium',
  //     handler: function (args) { /* your logic */ return { done: true }; }
  //   }
};

// =====================  Hub protocol (do not edit)  =====================

function hex_(bytes) {
  return bytes.map(function (b) {
    return ('0' + (b & 0xff).toString(16)).slice(-2);
  }).join('');
}

function verify_(body) {
  if (String(body).length > MAX_BODY_BYTES) return { error: 'payload_too_large' };
  var ts = Number(body.ts) || 0;
  var now = Date.now();
  if (Math.abs(now - ts) > TIMESTAMP_WINDOW_MS) return { error: 'stale_timestamp' };

  var props = PropertiesService.getScriptProperties();
  var lastSeen = Number(props.getProperty('hub.lastSeenTs')) || 0;
  if (ts <= lastSeen) return { error: 'replayed_request' };
  props.setProperty('hub.lastSeenTs', String(ts));

  if (!body.action || !ACTIONS[body.action]) return { error: 'unknown_action' };
  var args = (body.args && typeof body.args === 'object') ? body.args : {};
  var canonical = body.ts + '|' + body.action + '|' + JSON.stringify(args);
  var expected = hex_(Utilities.computeHmacSha256Signature(canonical, SECRET));
  if (!expected || expected !== String(body.sig || '')) return { error: 'bad_signature' };
  return {};
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var check = verify_(body);
    if (check.error) {
      return ContentService.createTextOutput(JSON.stringify({
        ok: false, version: VERSION, error: { code: check.error, message: check.error }
      })).setMimeType(ContentService.MimeType.JSON);
    }
    var fn = ACTIONS[body.action];
    var args = (body.args && typeof body.args === 'object') ? body.args : {};
    var data = fn.handler(args);
    return ContentService.createTextOutput(JSON.stringify({
      ok: true, version: VERSION, data: data
    })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      ok: false, version: VERSION,
      error: { code: 'script_error', message: String(err && err.message || err).slice(0, 300) }
    })).setMimeType(ContentService.MimeType.JSON);
  }
}`;
