#!/usr/bin/env python3
"""Stage 18: permanent dashboard loading-screen fix.

1. Request-cancellation architecture: replace the single global `inflight`
   with explicit ownership — api() itself never aborts anything; the
   navigation load owns a controller + epoch (stale-response guard);
   background badge/health and action requests are independent; chat
   keeps its per-turn controller.
2. Failure-resistant startup: distinct user-facing error states, Retry +
   Refresh actions, a bounded startup watchdog, and window error /
   unhandled-rejection capture that surfaces silent init failures.
"""

P = "/home/z/my-project/download/personal-automation-hub/src/dashboard-html.js"
s = open(P).read()

def rep(old, new, what):
    global s
    assert old in s and s.count(old) == 1, f"BAD ANCHOR: {what}"
    s = s.replace(old, new)
    print(f"  ok: {what}")

# ---------------------------------------------------------------- 1. api()
rep('''async function api(path, options = {}, body){
  const headers = { "X-Hub-CSRF": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // options.signal wins: the chat Stop button aborts its own turn while
  // section switches still cancel the previous section request.
  if (inflight && !options.signal) inflight.abort();
  const own = options.signal ? null : new AbortController();
  if (own) inflight = own;
  const response = await fetch("/dashboard/api/" + path, {
    ...options, headers, credentials: "same-origin",
    signal: options.signal || (own ? own.signal : undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (own) inflight = null;
  if (response.status === 401) {
    throw Object.assign(new Error("Session expired. Generate a new link with /dashboard in chat."), { unauthorized: true });
  }
  const data = await response.json().catch(() => ({
    ok: false, error: { code: "invalid_response", message: "Invalid server response" }
  }));
  if (!data.ok) {
    const detail = typeof data.error === "string"
      ? data.error
      : (data.error?.message || "Request failed");
    throw new Error(detail + (data.error?.code ? " (code: " + data.error.code + ")" : ""));
  }
  return data;
}''',
'''async function api(path, options = {}, body){
  // Explicit request ownership (Stage 18): api() itself NEVER aborts
  // anything. Callers that need cancellation pass their own controller
  // via options.signal (the section load, the chat turn); every other
  // request — badge/health background polls, form actions, the
  // Promise.all() section fetches — runs independently, so concurrent
  // requests can no longer cancel each other. Caller headers are
  // preserved; CSRF + same-origin credentials always apply.
  const headers = { ...(options.headers || {}), "X-Hub-CSRF": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch("/dashboard/api/" + path, {
      ...options, headers, credentials: "same-origin",
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (error) {
    if (error && (error.name === "AbortError" || error.name === "TimeoutError")) throw error;
    // fetch() itself failed: offline, DNS, connection refused.
    throw Object.assign(new Error("Network request failed"), { kind: "network" });
  }
  if (response.status === 401) {
    throw Object.assign(new Error("Session expired. Generate a new link with /dashboard in chat."), { unauthorized: true });
  }
  if (response.status === 429) {
    throw Object.assign(new Error("Too many requests — please wait a moment and retry."), { kind: "rate_limited" });
  }
  if (response.status >= 500) {
    throw Object.assign(new Error("The server is temporarily unavailable."), { kind: "server" });
  }
  const data = await response.json().catch(() => ({
    ok: false, error: { code: "invalid_response", message: "Invalid server response" }
  }));
  if (!data.ok) {
    const detail = typeof data.error === "string"
      ? data.error
      : (data.error?.message || "Request failed");
    const error = new Error(detail + (data.error?.code ? " (code: " + data.error.code + ")" : ""));
    error.kind = "api";
    throw error;
  }
  return data;
}

// --- User-facing error states (Stage 18) --------------------------------
// One renderer for every deliberate failure state. Inline onclick is used
// on purpose: these buttons must work even when the delegated click
// handler has not been reached yet (function declarations hoist, so
// load() is callable even if a later top-level statement failed).
function renderErrorState(error, opts = {}){
  const content = document.getElementById("content");
  const kind = opts.kind || error?.kind || (error?.unauthorized ? "unauthorized" : "api");
  const titles = {
    unauthorized: "Session expired",
    network: "Network problem",
    rate_limited: "Rate limited",
    server: "Server unavailable",
    timeout: "Request timed out",
    exception: "Unexpected dashboard error",
    api: "Could not load this section"
  };
  const copy = {
    unauthorized: "Your dashboard session is no longer valid. Send /dashboard to the bot in chat and open the fresh link.",
    network: "The dashboard could not reach the server. Check your connection, then retry.",
    rate_limited: "The server asked us to slow down. Retry in a moment.",
    server: "The server returned an error (5xx). It is usually temporary — retry shortly.",
    timeout: "The request did not complete within " + (NAV_TIMEOUT_MS / 1000) + " seconds.",
    exception: "The dashboard stopped loading because of an unexpected error."
  };
  const body = copy[kind] || String(error?.message || "Request failed.");
  const detail = kind === "api" ? String(error?.message || "") : "";
  const diag = (error && !error.unauthorized && error.name && kind !== "api" && kind !== "unauthorized")
    ? String(error.name) : "";
  const retry = (opts.retryable !== false && kind !== "unauthorized")
    ? '<button class="hbtn r-ok" onclick="load()">Retry</button> ' : "";
  content.innerHTML =
    '<div class="err"><p><b>' + esc(titles[kind] || "Could not load this section") + '</b></p>' +
    "<p>" + esc(body) + "</p>" +
    (detail ? "<p class='note'>" + esc(detail) + "</p>" : "") +
    (diag ? "<p class='note'>Diagnostic: " + esc(diag) + "</p>" : "") +
    "<p>" + retry + '<button class="hbtn" onclick="location.reload()">Refresh</button></p></div>';
}''',
   "api(): explicit ownership + error taxonomy + renderErrorState")

# --------------------------------------------- 2. nav controllers (replaces inflight)
rep('''let current = "overview";
let page = 1;
let inflight = null;''',
'''let current = "overview";
let page = 1;
// --- Request cancellation architecture (Stage 18) ----------------------
// Only the SECTION LOAD owns a cancellable request. Background polls
// (badge, health), form actions and concurrent Promise.all() fetches run
// independently and can never abort each other. A late response from an
// old section is discarded by the epoch guard before it can overwrite
// the currently selected section.
let navAbort = null;   // controller of the CURRENT section load only
let navEpoch = 0;       // incremented on every load(); stale responses check it
let navPending = 0;     // how many section loads are in flight right now
let bootSettled = false; // a deliberate state (data or error) was reached
const NAV_TIMEOUT_MS = 30000;''',
   "nav controllers replace inflight")

# ------------------------------------- 3. startup watchdog + error capture
rep('''<script>
"use strict";
const SECTIONS = [''',
'''<script>
"use strict";
// --- Failure-resistant startup (Stage 18): capture silent failures ------
// These run first. Function declarations below (renderErrorState, load)
// are hoisted, so even if a later top-level statement throws, the user
// still gets an actionable error state instead of an eternal Loading… .
let firstBootError = null;
function recordBootError(error){
  firstBootError = firstBootError || error;
  if (typeof renderErrorState === "function" && !bootSettled && navPending === 0) {
    try {
      renderErrorState(Object.assign(
        new Error("Startup failed: " + String(error && error.message || error)),
        { kind: "exception" }), { retryable: true });
    } catch { /* never let error handling throw */ }
  }
}
window.addEventListener("error", event => {
  recordBootError(event.error || new Error(String(event.message || "script error")));
});
window.addEventListener("unhandledrejection", event => {
  recordBootError(event.reason && event.reason.message ? event.reason : new Error(String(event.reason || "unhandled rejection")));
});
setTimeout(() => {
  // Bounded startup watchdog. Fires ONLY when nothing has settled and no
  // navigation request is pending: a pending request is progressing
  // (its own timeout will resolve it eventually), so this never fires a
  // false timeout for a slow-but-progressing load and never launches
  // duplicate requests — it only renders a diagnostic state.
  if (bootSettled || navPending > 0) return;
  recordBootError(new Error("Startup did not complete within 12 seconds"));
}, 12000);
const SECTIONS = [''',
   "startup watchdog + error capture")

# -------------------------------------------------------------- 4. load()
rep('''async function load(){
  const content = document.getElementById("content");
  content.innerHTML = '<div class="loading">Loading…</div>';
  const target = NAV_TARGETS[current];
  try {
    const suffix = current === "runs" ? "?page=" + page : "";
    // The AI Control Center fetches per-tab data itself (loadAi); the
    // search view carries its live query instead of a fixed target.
    const requestPath = current === "search"
      ? "search?q=" + encodeURIComponent(searchQuery)
      : target + suffix;
    const data = current === "ai" ? null : await api(requestPath);''',
'''async function load(){
  // Section loads are the ONLY cancellable requests, and only the
  // newest one wins: starting a navigation aborts the previous
  // NAVIGATION request (never a background/action request), every load
  // gets an epoch, and a late response from an old section is discarded
  // before it can overwrite the current section.
  const epoch = ++navEpoch;
  if (navAbort) navAbort.abort();
  const own = new AbortController();
  navAbort = own;
  navPending += 1;
  const timer = setTimeout(() => own.abort(), NAV_TIMEOUT_MS);
  const content = document.getElementById("content");
  content.innerHTML = '<div class="loading">Loading…</div>';
  const target = NAV_TARGETS[current];
  try {
    const suffix = current === "runs" ? "?page=" + page : "";
    // The AI Control Center fetches per-tab data itself (loadAi); the
    // search view carries its live query instead of a fixed target.
    const requestPath = current === "search"
      ? "search?q=" + encodeURIComponent(searchQuery)
      : target + suffix;
    const data = current === "ai" ? null : await api(requestPath, { signal: own.signal });
    if (epoch !== navEpoch) return; // a newer navigation owns the screen''',
   "load(): epoch + nav controller + timeout")

rep('''    content.innerHTML = html;
    bindSection();
  } catch (error) {
    if (error.unauthorized) {
      content.innerHTML = '<div class="err">Session expired. Generate a new link with /dashboard in chat.</div>';
      return;
    }
    content.innerHTML = '<div class="err">Could not load this section: ' + esc(error.message) + '</div>';
  }
}''',
'''    if (epoch !== navEpoch) return; // re-check after in-switch awaits (loadAi, Promise.all)
    content.innerHTML = html;
    bindSection();
  } catch (error) {
    if (epoch !== navEpoch) return; // superseded: the newer load renders the section
    if (error.unauthorized) {
      renderErrorState(error, { kind: "unauthorized" });
      return;
    }
    if (own.signal.aborted) {
      // Not superseded but aborted: the navigation timeout fired. This
      // is a deliberate state with Retry — never an eternal Loading… .
      renderErrorState(Object.assign(new Error("The section request timed out."), { kind: "timeout" }), { retryable: true });
      return;
    }
    renderErrorState(error, { retryable: true });
  } finally {
    clearTimeout(timer);
    navPending -= 1;
    // A deliberate state was reached for the current section. Note: an
    // OLD request finishing never clears the NEWER controller — navAbort
    // is only ever replaced at the start of a newer load().
    if (epoch === navEpoch) bootSettled = true;
  }
}''',
   "load(): stale guards + deliberate error states + finally")

open(P, "w").write(s)
print("STAGE 18 REQUEST ARCHITECTURE + STARTUP RESILIENCE COMPLETE")
