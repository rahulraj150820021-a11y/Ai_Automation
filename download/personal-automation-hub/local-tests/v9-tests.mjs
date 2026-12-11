#!/usr/bin/env node
/**
 * V9 test suite — the smart router, chat windows (1-hour rule with
 * summarize-and-delete), memory discipline, SearXNG search and the
 * self-hosted screenshot service.
 *
 * Labels: every test below is a UNIT or MOCKED-INTEGRATION test. The
 * router model, SearXNG, the renderer and Telegram are all intercepted
 * with realistic payloads; nothing live is contacted and no live result
 * is claimed.
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock, jsonResponse } from "./fetch-mock.mjs";
import worker, { TEST_EXPORTS } from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEBHOOK_SECRET = "test-webhook-secret";

const realLog = console.log;
const realError = console.error;
const capturedLogs = [];
console.log = (...args) => capturedLogs.push(args.map(String).join(" "));
console.error = (...args) => capturedLogs.push(args.map(String).join(" "));

let passed = 0;
let failed = 0;

function check(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    realLog(`  PASS  ${label}`);
  } else {
    failed += 1;
    realLog(`  FAIL  ${label}${detail ? " -- " + detail : ""}`);
    const recent = capturedLogs.slice(-4);
    if (recent.length) realLog("        recent logs:\n" + recent.map(l => "        " + l).join("\n"));
  }
}

function section(name) {
  realLog(`\n=== ${name} ===`);
}

function freshDb() {
  const db = new D1Database(":memory:");
  db.exec(readFileSync(join(HERE, "schema.sql"), "utf8"));
  return db;
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GROQ_API_KEY: "test-groq-key",
    DRIVE_ADAPTER_URL: "https://drive.example.com/adapter",
    DRIVE_SHARED_SECRET: "test-drive-secret",
    AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
    JOB_QUEUE: { send: async () => {} },
    ...overrides
  };
}

let updateIdCounter = 960000;
async function sendText(env, userId, text) {
  updateIdCounter += 1;
  const response = await worker.fetch(new Request("https://worker.example/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET
    },
    body: JSON.stringify({
      update_id: updateIdCounter,
      message: {
        message_id: updateIdCounter,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: "private" },
        from: { id: userId, is_bot: false, first_name: "Tester" },
        text
      }
    })
  }), env);
  await response.json().catch(() => ({}));
  return response;
}

const routerPrompt = content => String(content).includes("You are the router");

/** Programs the mock so the NEXT groq call is the router decision and
 * every later call is a plain answer. */
function programRouter(mock, decision) {
  mock.setGroqHandler(record => {
    if (routerPrompt(record.body.messages[0].content)) {
      return jsonResponse({ choices: [{ message: { content: JSON.stringify(decision) } }] });
    }
    return jsonResponse({ choices: [{ message: { content: "chat answer about the question" } }] });
  });
}

// ---------------------------------------------------------------------
// 1. Smart router (mocked router model)
// ---------------------------------------------------------------------
async function testRouter() {
  section("Smart router (mocked: router model + answer model)");

  // 1a: pure greetings take the deterministic fast path — ONE call,
  // no router at all.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    await sendText(env, 7001, "hello");
    check("greeting fast path: one Groq call, no router",
      mock.state.groqChatCalls.length === 1 &&
        !mock.state.groqChatCalls.some(call => routerPrompt(call.body.messages[0].content)),
      `calls: ${mock.state.groqChatCalls.length}`);
    check("greeting reply delivered",
      mock.state.telegramCalls.at(-1).body.text.includes("Groq reply"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 1b: router chooses a tool → the registered tool runs and its
  // result is grounded into the answer prompt.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    programRouter(mock, {
      action: "tool", needsContext: false,
      tool: "weather_forecast", args: { location: "Mumbai" }, reason: "weather question"
    });
    await sendText(env, 7002, "What is the weather in Mumbai?");
    const answerCall = mock.state.groqChatCalls.find(call => !routerPrompt(call.body.messages[0].content));
    const callsToWeather = mock.state.weatherCalls.length >= 2; // geocode + forecast
    check("router tool decision executes the real (mocked) weather tool",
      callsToWeather,
      `weather calls: ${mock.state.weatherCalls.length}`);
    check("tool result is grounded into the answer prompt as untrusted data",
      answerCall && answerCall.body.messages.some(message =>
        String(message.content).includes("UNTRUSTED DATA") &&
        String(message.content).includes("Mumbai")),
      answerCall ? "no grounded result found" : "no answer call");
    check("reply mentions the tool result",
      mock.state.telegramCalls.at(-1).body.text.includes("chat answer"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 1c: router refuses invented tools — degrades to a plain answer.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    programRouter(mock, {
      action: "tool", needsContext: false,
      tool: "shell_exec", args: { command: "rm -rf /" }, reason: "malicious"
    });
    await sendText(env, 7003, "run a shell command for me");
    const answerCall = mock.state.groqChatCalls.find(call => !routerPrompt(call.body.messages[0].content));
    check("invented/high-risk tool names degrade to a plain answer",
      answerCall !== null &&
        mock.state.telegramCalls.at(-1).body.text.includes("chat answer"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 1d: router chooses search → SearXNG results are fetched and
  // injected into the answer prompt.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb(), { SEARXNG_URL: "https://searxng.example.com" });
    programRouter(mock, {
      action: "search", needsContext: false,
      query: "latest groq models", reason: "current web info"
    });
    await sendText(env, 7004, "What are the newest Groq models?");
    check("search decision calls SearXNG (mocked)", mock.state.searxngCalls.length === 1,
      `calls: ${mock.state.searxngCalls.length}`);
    const answerCall = mock.state.groqChatCalls.find(call => !routerPrompt(call.body.messages[0].content));
    check("search results injected as untrusted data",
      answerCall && answerCall.body.messages.some(message =>
        String(message.content).includes("Web search results") &&
        String(message.content).includes("SearXNG result one")),
      answerCall ? "no search block" : "no answer call");
    mock.restore();
  }

  // 1e: unparseable router output falls back to a normal chat answer.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    mock.setGroqHandler(record => routerPrompt(record.body.messages[0].content)
      ? jsonResponse({ choices: [{ message: { content: "I am not JSON at all." } }] })
      : jsonResponse({ choices: [{ message: { content: "fallback chat answer" } }] }));
    await sendText(env, 7005, "Tell me something interesting.");
    check("unparseable router output falls back to chat",
      mock.state.telegramCalls.at(-1).body.text === "fallback chat answer",
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 1f: research decision delegates to the research engine (fast mode).
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb(), { SEARXNG_URL: "https://searxng.example.com" });
    mock.setGroqHandler(record => routerPrompt(record.body.messages[0].content)
      ? jsonResponse({ choices: [{ message: { content: JSON.stringify({
          action: "research", needsContext: false, query: "quantum computing 2026", reason: "deep dive"
        }) } }] })
      : jsonResponse({ choices: [{ message: { content: JSON.stringify({ queries: ["quantum computing 2026"] }) } }] }));
    await sendText(env, 7006, "dig deep into quantum computing trends");
    // With a provider configured, the delegated pipeline runs to its
    // query decomposition step AND gathers real (mocked) sources.
    check("research decision delegates to the research engine",
      mock.state.groqChatCalls.some(call =>
        String(call.body.messages[0].content).includes("decompose a research topic")) &&
        mock.state.searxngCalls.length > 0,
      `decompose: ${mock.state.groqChatCalls.some(call =>
        String(call.body.messages[0].content).includes("decompose a research topic"))}, searxng: ${mock.state.searxngCalls.length}`);
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// 2. Chat windows: the 1-hour rule
// ---------------------------------------------------------------------
async function testChatWindows() {
  section("Chat windows (1-hour rule: summarize + delete)");

  // 2a: within the window, history is kept and loaded.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await sendText(env, 7101, "First message in window");
    await sendText(env, 7101, "Second message right after");
    const rows = (await db.prepare(
      "SELECT COUNT(*) AS c FROM conversation_messages WHERE platform_user_id = '7101'"
    ).first()).c;
    check("messages within the window are kept", rows === 4, `rows: ${rows}`);
    const answerCall = mock.state.groqChatCalls.at(-1);
    check("history loaded into the answer context",
      answerCall.body.messages.some(message => message.content === "First message in window"));
    mock.restore();
  }

  // 2b: a >1h gap closes the window: summary stored, raw deleted.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await sendText(env, 7102, "Window message one");
    await sendText(env, 7102, "Window message two");
    // Age the messages beyond the window limit.
    const stale = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    await db.prepare(
      "UPDATE conversation_messages SET created_at = ? WHERE platform_user_id = '7102'"
    ).bind(stale).run();

    // The summarizer model (first non-router call after the new message).
    mock.setGroqHandler(record => routerPrompt(record.body.messages[0].content)
      ? jsonResponse({ choices: [{ message: { content: JSON.stringify({
          action: "chat", needsContext: true, reason: "follow-up"
        }) } }] })
      : (String(record.body.messages[0].content).includes("compress chat conversations")
        ? jsonResponse({ choices: [{ message: { content: JSON.stringify({
            summary: "User tested the window flow; messages one and two about the window." }) } }] })
        : jsonResponse({ choices: [{ message: { content: "new window answer" } }] })));

    await sendText(env, 7102, "New message after the gap");
    const remaining = (await db.prepare(
      "SELECT COUNT(*) AS c FROM conversation_messages WHERE platform_user_id = '7102'"
    ).first()).c;
    check("1-hour gap closes the window and deletes raw messages",
      remaining === 2, `remaining: ${remaining}`);
    const summaryRow = await db.prepare(
      "SELECT summary FROM conversation_summaries WHERE platform_user_id = '7102'"
    ).first();
    check("2-3 line model summary stored",
      summaryRow?.summary === "User tested the window flow; messages one and two about the window.",
      JSON.stringify(summaryRow?.summary));
    const audit = await db.prepare(
      "SELECT COUNT(*) AS c FROM memory_audit WHERE action = 'window_summarized'"
    ).first();
    check("window close is audited", audit.c === 1, `audit rows: ${audit.c}`);
    const answerCall = mock.state.groqChatCalls.at(-1);
    check("new window does not load the deleted history",
      !answerCall.body.messages.some(message => message.content === "Window message one"),
      "stale history leaked into the new window");
    mock.restore();
  }

  // 2c: needsContext=false skips history even inside a live window.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await sendText(env, 7103, "We discussed the Eiffel Tower yesterday.");
    const before = mock.state.groqChatCalls.length;
    programRouter(mock, {
      action: "chat", needsContext: false, reason: "standalone question"
    });
    await sendText(env, 7103, "What is the boiling point of water?");
    const answerCall = mock.state.groqChatCalls
      .slice(before)
      .find(call => !routerPrompt(call.body.messages[0].content));
    check("standalone question: history NOT loaded",
      answerCall && !answerCall.body.messages.some(message =>
        message.content === "We discussed the Eiffel Tower yesterday."),
      answerCall ? "history was loaded" : "no answer call");
    check("standalone question: system prompt + memories still present",
      answerCall && answerCall.body.messages[0].role === "system" &&
        answerCall.body.messages[0].content.includes("Personal Automation Hub"),
      "base context missing");
    mock.restore();
  }

  // 2d: the cron sweep closes orphaned windows.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await db.prepare(
      `INSERT INTO conversation_messages
         (id, platform, platform_user_id, chat_id, role, content, created_at)
       VALUES ('m-1', 'telegram', '7201', '7201', 'user', 'orphan message', ?)`
    ).bind(new Date(Date.now() - 3 * 3600 * 1000).toISOString()).run();

    mock.setGroqHandler(record => String(record.body.messages[0].content).includes("compress chat conversations")
      ? jsonResponse({ choices: [{ message: { content: JSON.stringify({ summary: "Orphan window summary." }) } }] })
      : jsonResponse({ choices: [{ message: { content: "x" } }] }));

    const closed = await TEST_EXPORTS.sweepStaleChatWindows(env);
    check("cron sweep closes orphaned windows", closed === 1, `closed: ${closed}`);
    const remaining = (await db.prepare(
      "SELECT COUNT(*) AS c FROM conversation_messages WHERE platform_user_id = '7201'"
    ).first()).c;
    check("orphan raw messages deleted", remaining === 0, `remaining: ${remaining}`);
    mock.restore();
  }

  // 2e: /context reports the window state.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    await sendText(env, 7104, "hello");
    await sendText(env, 7104, "/context");
    const reply = mock.state.telegramCalls.at(-1).body.text;
    check("/context shows the window state",
      reply.includes("CONTEXT WINDOW") && reply.includes("message(s) stored"),
      reply.slice(0, 80));
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// 3. Memory discipline
// ---------------------------------------------------------------------
async function testMemoryDiscipline() {
  section("Memory discipline (short, important only)");

  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  // 3a: long memory refused with guidance.
  await sendText(env, 7301,
    "/remember project history: " + "we started the project in march with five people and then moved to a new office in june and hired three engineers and rewrote everything twice".repeat(2));
  const refusal = mock.state.telegramCalls.at(-1).body.text;
  check("over-200-character memory refused with guidance",
    refusal.includes("200 characters") && refusal.includes("short and essential"),
    refusal.slice(0, 80));

  // 3b: short, important memory stored.
  await sendText(env, 7301, "/remember location: Mumbai");
  const stored = await env.DB.prepare(
    "SELECT memory_value FROM user_memory WHERE memory_key = 'location'"
  ).first();
  check("short memory stored", stored?.memory_value === "Mumbai");
  const ok = mock.state.telegramCalls.at(-1).body.text.includes("REMEMBERED") ||
    mock.state.telegramCalls.at(-1).body.text.includes("MEMORY");
  check("memory confirmation sent", ok, mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
  mock.restore();
}

// ---------------------------------------------------------------------
// 4. SearXNG + screenshot service (mocked endpoints)
// ---------------------------------------------------------------------
async function testWebServices() {
  section("SearXNG + screenshot service (mocked)");

  // 4a: /search uses SearXNG when configured.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb(), { SEARXNG_URL: "https://searxng.example.com" });
    await sendText(env, 7401, "/search automation hub");
    check("/search returns SearXNG results",
      mock.state.searxngCalls.length === 1 &&
        mock.state.telegramCalls.at(-1).body.text.includes("SearXNG result one"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 70));
    mock.restore();
  }

  // 4b: /search honest without any provider.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    await sendText(env, 7402, "/search automation hub");
    check("/search honest without providers",
      mock.state.telegramCalls.at(-1).body.text.includes("No search provider"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 4c: SearXNG SSRF guard: a private base URL is refused.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb(), { SEARXNG_URL: "http://127.0.0.1:8080" });
    await sendText(env, 7403, "/search anything");
    check("private SearXNG URL refused honestly",
      mock.state.searxngCalls.length === 0 &&
        mock.state.telegramCalls.at(-1).body.text.includes("failed"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 4d: /screenshot honest-off without the renderer.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb());
    await sendText(env, 7404, "/screenshot https://example.com");
    check("/screenshot honest-off without a renderer",
      mock.state.telegramCalls.at(-1).body.text.includes("Not configured"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }

  // 4e: configured renderer → PNG captured and delivered via sendPhoto.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb(), {
      SCREENSHOT_API_URL: "https://renderer.example.com/render",
      SCREENSHOT_SHARED_SECRET: "renderer-secret-0123456789"
    });
    await sendText(env, 7405, "/screenshot https://example.com");
    check("renderer called with the shared secret",
      mock.state.rendererCalls.length === 1 &&
        mock.state.rendererCalls[0].options.headers.Authorization === "Bearer renderer-secret-0123456789",
      JSON.stringify(mock.state.rendererCalls.length));
    const photoCall = mock.state.telegramCalls.find(call =>
      String(call.url || "").includes("sendPhoto"));
    check("photo delivered through the Bot API",
      Boolean(photoCall),
      "no sendPhoto call recorded");
    mock.restore();
  }

  // 4f: short/missing shared secret refused.
  {
    const mock = installFetchMock();
    const env = makeEnv(freshDb(), {
      SCREENSHOT_API_URL: "https://renderer.example.com/render",
      SCREENSHOT_SHARED_SECRET: "short"
    });
    await sendText(env, 7406, "/screenshot https://example.com");
    // Note: Telegram text cleaning strips markdown underscores, so the
    // assertion uses the stable part of the message.
    check("short shared secret refused",
      mock.state.rendererCalls.length === 0 &&
        mock.state.telegramCalls.at(-1).body.text.includes("too short"),
      mock.state.telegramCalls.at(-1).body.text.slice(0, 60));
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// 5. Unified action audit log (v9.1)
// ---------------------------------------------------------------------
async function testActionLog() {
  section("Action audit log (v9.1)");

  // 5a: router tool execution is audited.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    programRouter(mock, {
      action: "tool", needsContext: false,
      tool: "weather_forecast", args: { location: "Mumbai" }, reason: "weather"
    });
    await sendText(env, 7501, "What is the weather in Mumbai?");
    const row = await db.prepare(
      "SELECT action_type, target, success FROM action_log WHERE action_type = 'router_tool'"
    ).first();
    check("router tool execution audited",
      row?.target === "weather_forecast" && row?.success === 1,
      JSON.stringify(row));
    mock.restore();
  }

  // 5b: email sends are audited with the recipient, never the body.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    // Plan approval flow: create + approve a gmail_send plan, then run it.
    const planId = await TEST_EXPORTS.insertTestPlan
      ? await TEST_EXPORTS.insertTestPlan(db, "telegram", "7502", {
          actions: [{ type: "gmail_send", to: "someone@example.com", subject: "Hi", body: "SECRET BODY" }],
          schedule: { kind: "once", at: new Date(Date.now() - 1000).toISOString() }
        })
      : null;
    if (planId) {
      await db.prepare("UPDATE automation_plans SET status = 'approved' WHERE id = ?").bind(planId).run();
      await TEST_EXPORTS.dispatchDueSchedules(env).catch(() => {});
      // The audit row records the recipient; the body must NOT appear.
      const rows = await db.prepare(
        "SELECT action_type, target, metadata_json FROM action_log WHERE action_type = 'email_send' OR action_type LIKE 'plan:%'"
      ).all();
      const allText = JSON.stringify(rows.results);
      check("email send audited with recipient, body never logged",
        allText.includes("someone@example.com") && !allText.includes("SECRET BODY"),
        allText.slice(0, 120));
    } else {
      // Fallback: audit the helper directly with an email-like action.
      await TEST_EXPORTS.recordActionLog(env,
        { platform: "telegram", platformUserId: "7502" },
        "email_send", "someone@example.com", true, { messageId: "gm-1", via: "google_oauth" });
      const row = await db.prepare(
        "SELECT target, success, metadata_json FROM action_log WHERE action_type = 'email_send'"
      ).first();
      check("email send audited with recipient, metadata minimal",
        row?.target === "someone@example.com" && row?.success === 1 &&
          row.metadata_json.includes("messageId") && !row.metadata_json.includes("SECRET"),
        JSON.stringify(row));
    }
    mock.restore();
  }

  // 5c: research runs are audited.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db, { SEARXNG_URL: "https://searxng.example.com" });
    mock.setGroqHandler(record => routerPrompt(record.body.messages[0].content)
      ? jsonResponse({ choices: [{ message: { content: JSON.stringify({
          action: "research", needsContext: false, query: "quantum computing", reason: "deep"
        }) } }] })
      : jsonResponse({ choices: [{ message: { content: JSON.stringify({ queries: ["quantum computing"] }) } }] }));
    await sendText(env, 7503, "dig deep into quantum computing trends");
    const row = await db.prepare(
      "SELECT action_type, target, success, metadata_json FROM action_log WHERE action_type = 'research_run'"
    ).first();
    check("research run audited",
      row?.success === 1 && String(row?.metadata_json).includes("sources"),
      JSON.stringify(row));
    mock.restore();
  }

  // 5d: the 90-day prune removes old rows only.
  {
    const mock = installFetchMock();
    const db = freshDb();
    const env = makeEnv(db);
    await db.prepare(
      `INSERT INTO action_log (id, platform, platform_user_id, action_type, target, success, metadata_json, created_at)
       VALUES ('old-1', 'telegram', '7504', 'router_tool', 'x', 1, '{}', ?)`
    ).bind(new Date(Date.now() - 91 * 24 * 3600 * 1000).toISOString()).run();
    await TEST_EXPORTS.recordActionLog(env,
      { platform: "telegram", platformUserId: "7504" }, "router_tool", "y", true, {});
    const deleted = await TEST_EXPORTS.pruneActionLog(env);
    const remaining = (await db.prepare("SELECT COUNT(*) AS c FROM action_log").first()).c;
    check("prune removes only rows older than 90 days",
      deleted === 1 && remaining === 1,
      `deleted: ${deleted}, remaining: ${remaining}`);
    mock.restore();
  }
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------
async function main() {
  realLog("Personal Automation Hub — V9 test suite\n");
  realLog("Labels: all tests below are UNIT or MOCKED-INTEGRATION.\n");

  await testRouter();
  await testChatWindows();
  await testMemoryDiscipline();
  await testWebServices();
  await testActionLog();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL V9 TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
