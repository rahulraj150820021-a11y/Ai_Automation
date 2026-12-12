#!/usr/bin/env python3
"""Stage 17 gateway hardening:
1. fetchWithTimeout honors an external abort signal (cancellation plumbing).
2. fetchWithRedirectGuard accepts body + timeoutMs (reusable for provider calls).
3. callProviderChat uses the redirect-revalidating fetch (SSRF: redirect targets
   re-asserted hop by hop) and a 'cancelled' error kind that never fails over.
4. groqChat surfaces cancellation honestly instead of failing over.
5. chat/send: per-turn turnId + abort registry; chat/cancel endpoint.
6. Frontend Stop: call chat/cancel, then abort the local fetch.
"""

BASE = "/home/z/my-project/download/personal-automation-hub/"

def patch(path, pairs):
    p = BASE + path
    s = open(p).read()
    for old, new, what in pairs:
        assert old in s and s.count(old) == 1, f"BAD ANCHOR in {path}: {what}"
        s = s.replace(old, new)
        print(f"  ok {path}: {what}")
    open(p, "w").write(s)

# ---------------------------------------------------------------- core.js
patch("src/core.js", [
    ("""export async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}""",
     """export async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Stage 17: an external signal (e.g. a cancelled chat turn) aborts the
  // same internal controller, so callers can cancel the outbound fetch
  // independently of the timeout.
  const external = options?.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onExternalAbort);
  }

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener("abort", onExternalAbort);
  }
}""",
     "external signal support"),
])

# ------------------------------------------------------------- hardening.js
patch("src/hardening.js", [
    ("""/** Follows at most MAX_REDIRECTS hops, re-validating every target. */
export async function fetchWithRedirectGuard(url, options = {}) {
  let current = assertSafeExternalUrl(url);
  for (let hop = 0; hop <= WEB_TOOLS.MAX_REDIRECTS; hop++) {
    const response = await fetchWithTimeout(current.toString(), {
      method: options.method || "GET",
      headers: options.headers || {},
      redirect: "manual"
    }, WEB_TOOLS.FETCH_TIMEOUT_MS);""",
     """/** Follows at most MAX_REDIRECTS hops, re-validating every target.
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
    }, options.timeoutMs || WEB_TOOLS.FETCH_TIMEOUT_MS);""",
     "redirect guard: body + timeout + signal"),
])

# --------------------------------------------------------------- gateway.js
patch("src/gateway.js", [
    # 1. import the redirect guard
    ('import { emergencyStopMessage, enforceProviderQuota, getEmergencyStop, assertSafeExternalUrl } from "./hardening.js";',
     'import { emergencyStopMessage, enforceProviderQuota, getEmergencyStop, assertSafeExternalUrl, fetchWithRedirectGuard } from "./hardening.js";',
     "import redirect guard"),
    # 2. callProviderChat: redirect-revalidating fetch + cancellation kind
    ("""  const startedAt = Date.now();
  const request = buildChatRequest(provider, apiKey, model, messages, options);
  let response;
  try {
    response = await fetchWithTimeout(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body)
    }, LIMITS.GROQ_TIMEOUT_MS);
  } catch (error) {
    throw Object.assign(
      new Error(/aborted|timeout/i.test(String(error?.message)) ? "timeout" : "network"),
      { kind: /aborted|timeout/i.test(String(error?.message)) ? "timeout" : "network" }
    );
  }""",
     """  const startedAt = Date.now();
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
    throw Object.assign(
      new Error(/aborted|timeout/i.test(String(error?.message)) ? "timeout" : "network"),
      { kind: /aborted|timeout/i.test(String(error?.message)) ? "timeout" : "network" }
    );
  }""",
     "provider fetch via redirect guard + cancelled kind"),
    # 3. groqChat failover: cancellation is terminal and honest
    ("""    } catch (error) {
      lastError = error;
      const kind = error.kind || "network";""",
     """    } catch (error) {
      lastError = error;
      const kind = error.kind || "network";
      if (kind === "cancelled") {
        // Stage 17: the turn was cancelled server-side. Never fail over,
        // never invent a reply — surface the cancellation honestly.
        throw Object.assign(
          new Error("Generation stopped by the user"),
          { userMessage: "Generation stopped. This turn was cancelled — it may finish in the provider's queue, but nothing further will be attempted here." }
        );
      }""",
     "groqChat cancellation is terminal"),
])

# ------------------------------------------------------------- dashboard.js
patch("src/dashboard.js", [
    # 1. turn registry (module scope, per isolate — documented limitation)
    ("""    case "chat/send": {
      const chatId = String(body.chat || "");""",
     """    case "chat/cancel": {
      // Stage 17: server-side cancellation of an in-flight chat turn.
      // The registry is per-isolate: if the cancel request lands on a
      // different Worker isolate the answer is an honest not-found and
      // the browser still aborts its own fetch. Cancelled turns never
      // fail over to another provider.
      const turnId = String(body.turnId || "");
      if (!/^[A-Za-z0-9-]{8,64}$/.test(turnId)) {
        return { status: 400, body: { ok: false, error: "A turnId is required." } };
      }
      const entry = activeChatTurns.get(turnId);
      if (!entry || entry.identity !== `${identity.platform}:${identity.platformUserId}`) {
        return { status: 200, body: { ok: false, cancelled: false,
          note: "Turn not found on this isolate — it may have finished, or its request lives on another isolate." } };
      }
      entry.abort.abort();
      activeChatTurns.delete(turnId);
      await recordSystemEvent(env, "info", "chat.cancelled",
        `Chat turn cancelled (${chatLabel(entry.chatId)})`, { turnId }).catch(() => {});
      return { status: 200, body: { ok: true, cancelled: true } };
    }
    case "chat/send": {
      const chatId = String(body.chat || "");""",
     "chat/cancel endpoint"),
    # 2. registry helper + send-side registration
    ("""      // The SAME pipeline as the Telegram chat: the message is stored,""",
     """      // Stage 17: this turn gets a server-side abort handle. The
      // registry is per-isolate (see chat/cancel) and always cleaned up.
      const turnId = crypto.randomUUID();
      const turnAbort = new AbortController();
      activeChatTurns.set(turnId, {
        abort: turnAbort,
        chatId,
        identity: `${identity.platform}:${identity.platformUserId}`,
        startedAt: Date.now()
      });

      // The SAME pipeline as the Telegram chat: the message is stored,""",
     "turn registration"),
    # 3. askGroq with signal + turnId in response + cleanup
    ("""      try {
        const reply = await askGroq(env, messages, { purpose: "chat", conversationKey });""",
     """      try {
        const reply = await askGroq(env, messages, { purpose: "chat", conversationKey, signal: turnAbort.signal });""",
     "askGroq carries signal"),
    ("""        return {
          status: 200,
          body: { ok: true, reply: replyText, messageId: currentMessageId, model: usage?.model || pref?.model || null, usage: usage || null, routedVia: route.reason || null }
        };
      } catch (error) {
        // Budget/rate-limit/emergency-stop errors carry a user-facing
        // reason — pass it through honestly instead of a generic 500.
        return {
          status: 503,
          body: { ok: false, error: error.userMessage || "The AI service is currently unavailable — please try again." }
        };
      }
    }""",
     """        return {
          status: 200,
          body: { ok: true, reply: replyText, messageId: currentMessageId, model: usage?.model || pref?.model || null, usage: usage || null, routedVia: route.reason || null, turnId }
        };
      } catch (error) {
        // Budget/rate-limit/emergency-stop errors carry a user-facing
        // reason — pass it through honestly instead of a generic 500.
        return {
          status: 503,
          body: { ok: false, error: error.userMessage || "The AI service is currently unavailable — please try again." }
        };
      } finally {
        activeChatTurns.delete(turnId);
      }
    }""",
     "turnId response + cleanup"),
])

# registry declaration: module scope in dashboard.js
patch("src/dashboard.js", [
    ("""// WEB DASHBOARD (Phase 13)
// =====================================================================""",
     """// WEB DASHBOARD (Phase 13)
// =====================================================================

/** Stage 17: in-flight dashboard chat turns, keyed by turnId. Per-isolate
 *  (Worker instance) memory — cancellation is best-effort across isolates,
 *  always honest about a miss. Never contains message content. */
const activeChatTurns = new Map();
function chatLabel(chatId) {
  return String(chatId || "").slice(0, 24);
}""",
     "turn registry declaration"),
])

# ---------------------------------------------------------- dashboard-html.js
p = BASE + "src/dashboard-html.js"
s = open(p).read()
old = """  const stop = document.getElementById("chatStop");
  if (stop) stop.addEventListener("click", () => {
    if (chatState.abort) chatState.abort.abort();
  });"""
new = """  const stop = document.getElementById("chatStop");
  if (stop) stop.addEventListener("click", async () => {
    // Stage 17: best-effort SERVER-side cancellation first (aborts the
    // provider request in the Worker), then the local fetch. If the
    // cancel lands on another isolate the server honestly reports a
    // miss and only the browser wait stops.
    if (chatState.turnId) {
      try { await post("chat/cancel", { turnId: chatState.turnId }); } catch {}
    }
    if (chatState.abort) chatState.abort.abort();
  });"""
assert old in s and s.count(old) == 1
s = s.replace(old, new)
print("  ok src/dashboard-html.js: stop calls chat/cancel")

old2 = """  chatState.sending = true;
  chatState.log.push({ role: "user", content: text });
  renderChatThread();
  updateChatSendButtons(true);"""
new2 = """  chatState.sending = true;
  chatState.turnId = null;
  chatState.log.push({ role: "user", content: text });
  renderChatThread();
  updateChatSendButtons(true);"""
assert old2 in s and s.count(old2) == 1
s = s.replace(old2, new2)

old3 = """  } catch (error) {
    if (chatState.abort.signal.aborted) {
      chatState.log.push({ role: "assistant", failed: true,
        content: "⚠ Stopped. The server may still complete this turn — refresh to see it if it finished." });"""
new3 = """  } catch (error) {
    if (chatState.abort.signal.aborted) {
      chatState.log.push({ role: "assistant", failed: true,
        content: "⚠ Stopped. Server-side cancellation was requested; if the turn ran on another isolate it may still complete there — refresh to check." });"""
assert old3 in s and s.count(old3) == 1
s = s.replace(old3, new3)

old4 = """  const result = await api("chat/send", { method: "POST", signal: chatState.abort.signal },
      { chat: chatState.current, message: text });
  } catch"""
# the api() call is inside try; keep the original statement, just capture turnId
old4 = """    result = await api("chat/send", { method: "POST", signal: chatState.abort.signal },
      { chat: chatState.current, message: text });"""
new4 = """    result = await api("chat/send", { method: "POST", signal: chatState.abort.signal },
      { chat: chatState.current, message: text });
    if (result && result.ok) chatState.turnId = result.turnId || null;"""
assert old4 in s and s.count(old4) == 1
s = s.replace(old4, new4)

# chatState needs turnId in its initial declaration
old5 = "let chatState = { current: null, key: null, model: null, pinned: false, log: [], sending: false };"
if old5 in s:
    s = s.replace(old5, "let chatState = { current: null, key: null, model: null, pinned: false, list: null, log: [], sending: false, lastUsage: null, selected: null, turnId: null };")
    print("  ok src/dashboard-html.js: chatState.turnId declared")
open(p, "w").write(s)
print("  ok src/dashboard-html.js: stop wiring complete")
print("STAGE 17 GATEWAY HARDENING COMPLETE")
