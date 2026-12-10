#!/usr/bin/env node
/**
 * Local test suite for the upgraded Personal Automation Hub worker.
 *
 * Runs the real worker code against a real SQLite database exposed
 * through a D1-compatible adapter, with mocked Groq and Telegram APIs.
 * No network access and no Cloudflare account are required.
 *
 * Covers all 15 required test scenarios plus regression tests for the
 * preserved behavior (chunking, long input, unknown commands, /start,
 * /help, rate limiting, secret refusal, history window cap).
 *
 * Usage (from this directory):   node worker-tests.mjs
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock, jsonResponse, SUMMARY_REPLY } from "./fetch-mock.mjs";
import worker, { LIMITS } from "../worker.js";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");
const WEBHOOK_SECRET = "test-webhook-secret";

// ---------------------------------------------------------------------
// Output helpers: worker logs are captured and only shown on failures.
// ---------------------------------------------------------------------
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
    const recent = capturedLogs.slice(-5);
    if (recent.length) realLog("        recent worker logs:\n" + recent.map(l => "        " + l).join("\n"));
  }
}

function section(name) {
  realLog(`\n=== ${name} ===`);
}

// ---------------------------------------------------------------------
// Environment helpers
// ---------------------------------------------------------------------
function freshDb() {
  const db = new D1Database(":memory:");
  db.exec(SCHEMA);
  return db;
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: "test-bot-token",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    GROQ_API_KEY: "test-groq-key",
    DRIVE_ADAPTER_URL: "https://drive.example.com",
    DRIVE_SHARED_SECRET: "test-drive-secret",
    JOB_QUEUE: { send: async () => {} },
    ...overrides
  };
}

let updateIdCounter = 100000;

async function sendTelegramMessage(env, { chatId, userId, text }, options = {}) {
  const updateId = options.forceUpdateId ?? ++updateIdCounter;
  const request = new Request("https://worker.example/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET
    },
    body: JSON.stringify({
      update_id: updateId,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: chatId < 0 ? "group" : "private" },
        from: { id: userId, is_bot: false, first_name: "Tester" },
        text
      }
    })
  });
  const response = await worker.fetch(request, env);
  const textBody = await response.text();
  let body;
  try {
    body = JSON.parse(textBody);
  } catch {
    body = textBody;
  }
  return { updateId, response, body };
}

// Shared environments for multi-scenario lifecycles: scenarios 1-2 build
// one conversation, scenarios 4-7 walk one memory lifecycle.
const chatEnv = makeEnv(freshDb());
const memoryEnv = makeEnv(freshDb());

class BrokenDb {
  prepare() {
    throw new Error("simulated D1 outage");
  }
  async batch() {
    throw new Error("simulated D1 outage");
  }
}

// ---------------------------------------------------------------------
// Scenario 1: New Telegram user conversation
// ---------------------------------------------------------------------
async function scenario1() {
  section("Scenario 1: new Telegram user conversation");
  const mock = installFetchMock();
  const env = chatEnv;

  const { body } = await sendTelegramMessage(env, {
    chatId: 5001, userId: 5001, text: "Hello, what can you do?"
  });

  check("webhook returns ok", body.ok === true, JSON.stringify(body));
  check("exactly one Groq call", mock.state.groqChatCalls.length === 1);

  const payload = mock.state.groqChatCalls[0].body;
  check("model preserved", payload.model === "openai/gpt-oss-120b", payload.model);
  check(
    "context is system prompt + current user message only",
    payload.messages.length === 2,
    `length ${payload.messages.length}`
  );
  check(
    "main system instructions come first",
    payload.messages[0].role === "system" &&
      payload.messages[0].content.includes("Personal Automation Hub")
  );
  check(
    "current message is last and not duplicated",
    payload.messages[1].role === "user" &&
      payload.messages[1].content === "Hello, what can you do?"
  );
  check(
    "telegram reply delivered",
    mock.state.telegramCalls.length === 1 &&
      mock.state.telegramCalls[0].body.text === "Groq reply #1"
  );

  const rows = await env.DB.prepare(
    "SELECT role, content FROM conversation_messages ORDER BY id"
  ).all();
  check(
    "user + assistant messages persisted",
    rows.results.length === 2 &&
      rows.results[0].role === "user" &&
      rows.results[1].role === "assistant",
    JSON.stringify(rows.results.map(r => r.role))
  );
  check(
    "assistant row stores the generated answer",
    rows.results[1].content === "Groq reply #1"
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 2: Multiple consecutive messages
// ---------------------------------------------------------------------
async function scenario2() {
  section("Scenario 2: multiple consecutive messages");
  const mock = installFetchMock();
  const env = chatEnv;
  const user = { chatId: 5001, userId: 5001 };

  await sendTelegramMessage(env, { ...user, text: "Suggest an automation for morning briefings." });

  const secondPayload = mock.state.groqChatCalls.at(-1).body;
  check(
    "second message includes prior exchange in order",
    secondPayload.messages.length === 4 &&
      secondPayload.messages[1].role === "user" &&
      secondPayload.messages[1].content === "Hello, what can you do?" &&
      secondPayload.messages[2].role === "assistant" &&
      secondPayload.messages[2].content === "Groq reply #1" &&
      secondPayload.messages[3].role === "user",
    JSON.stringify(secondPayload.messages.map(m => m.role))
  );

  await sendTelegramMessage(env, { ...user, text: "Explain how the queue works." });

  const thirdPayload = mock.state.groqChatCalls.at(-1).body;
  const roles = thirdPayload.messages.map(m => m.role).join(",");
  check(
    "third message includes full chronological history",
    thirdPayload.messages.length === 6 &&
      roles === "system,user,assistant,user,assistant,user",
    roles
  );

  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM conversation_messages"
  ).first();
  check("six messages stored after three exchanges", count.count === 6, String(count.count));

  // Explicit text ids: timestamp-prefixed, lexicographically sortable.
  const idRows = await env.DB.prepare(
    "SELECT id FROM conversation_messages ORDER BY rowid"
  ).all();
  const idList = idRows.results.map(row => row.id);
  check(
    "message ids are explicit timestamp-prefixed text ids",
    idList.every(id => /^\d{13}-\d{4}-[0-9a-f]{6}$/.test(id)),
    JSON.stringify(idList.slice(0, 2))
  );
  check(
    "lexical id order equals chronological insertion order",
    [...idList].sort().every((id, index) => id === idList[index]),
    JSON.stringify(idList)
  );
  check(
    "no NULL ids were inserted",
    idList.every(id => id !== null)
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 3: History retrieval after Worker restart (fresh process)
// ---------------------------------------------------------------------
async function scenario3() {
  section("Scenario 3: history persists across a Worker restart");
  const mock = installFetchMock();

  const artifactsDir = join(HERE, "artifacts");
  mkdirSync(artifactsDir, { recursive: true });
  const dbPath = join(artifactsDir, "restart-test.db");
  rmSync(dbPath, { force: true });

  const fileDb = new D1Database(dbPath);
  fileDb.exec(SCHEMA);
  const env = makeEnv(fileDb);

  await sendTelegramMessage(env, { chatId: 5101, userId: 5101, text: "Message before restart one" });
  await sendTelegramMessage(env, { chatId: 5101, userId: 5101, text: "Message before restart two" });

  const before = await fileDb.prepare(
    "SELECT COUNT(*) AS count FROM conversation_messages"
  ).first();
  check("four rows stored before restart", before.count === 4, String(before.count));
  mock.restore();

  // A fresh Node process = fresh worker module instance (simulated restart);
  // only the D1 state survives.
  const output = execFileSync(
    process.execPath,
    [...process.execArgv, join(HERE, "run-restart-check.mjs"), dbPath],
    { encoding: "utf8" }
  );
  check(
    "fresh worker process loads history from D1",
    output.includes("RESTART_OK"),
    output.trim()
  );
}

// ---------------------------------------------------------------------
// Scenario 4: Explicit memory creation
// ---------------------------------------------------------------------
async function scenario4() {
  section("Scenario 4: explicit memory creation");
  const mock = installFetchMock();
  const env = memoryEnv;
  const user = { chatId: 6001, userId: 6001 };

  const { body } = await sendTelegramMessage(env, {
    ...user, text: "/remember Project Aurora: launch planned for March"
  });

  const reply = mock.state.telegramCalls.at(-1).body.text;
  check("webhook ok", body.ok === true, JSON.stringify(body));
  check("memory saved confirmation", reply.startsWith("MEMORY SAVED"), reply.slice(0, 80));

  const mem = await env.DB.prepare("SELECT * FROM user_memory").first();
  check(
    "memory row created with parsed key and value",
    mem && mem.active === 1 &&
      mem.memory_key === "Project Aurora" &&
      mem.memory_value === "launch planned for March",
    JSON.stringify(mem)
  );
  check("category detected as project", mem.category === "project", mem.category);
  check(
    "source and confidence recorded",
    mem.source === "user_command" && mem.confidence === 1,
    `${mem.source} ${mem.confidence}`
  );

  const audit = await env.DB.prepare(
    "SELECT action, memory_key FROM memory_audit ORDER BY id"
  ).all();
  check(
    "audit trail records creation",
    audit.results.length === 1 &&
      audit.results[0].action === "create" &&
      audit.results[0].memory_key === "Project Aurora",
    JSON.stringify(audit.results)
  );

  const stored = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM conversation_messages"
  ).first();
  check("commands are not stored as conversation history", stored.count === 0, String(stored.count));
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 5: Memory retrieval in a later conversation
// ---------------------------------------------------------------------
async function scenario5() {
  section("Scenario 5: memory retrieval in a later conversation");
  const mock = installFetchMock();
  const env = memoryEnv;
  const user = { chatId: 6001, userId: 6001 };

  await sendTelegramMessage(env, {
    ...user, text: "What is the status of Project Aurora?"
  });

  const payload = mock.state.groqChatCalls.at(-1).body;
  check(
    "memory injected as context between system prompt and message",
    payload.messages.length === 3 &&
      payload.messages[1].role === "system" &&
      payload.messages[1].content.includes("Project Aurora") &&
      payload.messages[1].content.includes("launch planned for March"),
    JSON.stringify(payload.messages.map(m => m.role))
  );
  check(
    "current message still last",
    payload.messages.at(-1).content === "What is the status of Project Aurora?"
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 6: Memory update
// ---------------------------------------------------------------------
async function scenario6() {
  section("Scenario 6: memory update");
  const mock = installFetchMock();
  const env = memoryEnv;
  const user = { chatId: 6001, userId: 6001 };

  await sendTelegramMessage(env, {
    ...user, text: "/remember Project Aurora: launch moved to April"
  });

  const reply = mock.state.telegramCalls.at(-1).body.text;
  check("update confirmation", reply.startsWith("MEMORY UPDATED"), reply.slice(0, 80));

  const rows = await env.DB.prepare(
    "SELECT memory_value FROM user_memory WHERE active = 1"
  ).all();
  check(
    "existing memory updated, no duplicate row",
    rows.results.length === 1 && rows.results[0].memory_value === "launch moved to April",
    JSON.stringify(rows.results)
  );

  const audit = await env.DB.prepare(
    "SELECT action FROM memory_audit ORDER BY id"
  ).all();
  const actions = audit.results.map(r => r.action).join(",");
  check("audit trail records create then update", actions === "create,update", actions);
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 7: Memory deactivation
// ---------------------------------------------------------------------
async function scenario7() {
  section("Scenario 7: memory deactivation");
  const mock = installFetchMock();
  const env = memoryEnv;
  const user = { chatId: 6001, userId: 6001 };

  await sendTelegramMessage(env, { ...user, text: "/forget Aurora" });

  const reply = mock.state.telegramCalls.at(-1).body.text;
  check("removal confirmation", reply.startsWith("MEMORIES REMOVED"), reply.slice(0, 80));

  const mem = await env.DB.prepare(
    "SELECT active FROM user_memory WHERE memory_key = 'Project Aurora'"
  ).first();
  check("memory deactivated, row kept", mem && mem.active === 0, JSON.stringify(mem));

  const audit = await env.DB.prepare(
    "SELECT action FROM memory_audit ORDER BY id"
  ).all();
  const actions = audit.results.map(r => r.action).join(",");
  check("audit trail records deactivation", actions.includes("deactivate"), actions);

  await sendTelegramMessage(env, { ...user, text: "What were we discussing?" });

  const payload = mock.state.groqChatCalls.at(-1).body;
  check(
    "deactivated memory no longer sent to Groq",
    !payload.messages.some(m =>
      m.role === "system" && m.content.includes("Saved long-term information")
    )
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 8: Clear-memory confirmation flow
// ---------------------------------------------------------------------
async function scenario8() {
  section("Scenario 8: clear-memory confirmation");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());
  const user = { chatId: 6002, userId: 6002 };

  await sendTelegramMessage(env, { ...user, text: "/remember Timezone: Europe/Berlin" });
  await sendTelegramMessage(env, { ...user, text: "/remember Preferred style: concise answers" });

  await sendTelegramMessage(env, { ...user, text: "/clear_memory" });
  let reply = mock.state.telegramCalls.at(-1).body.text;
  check("asks for confirmation first", reply.startsWith("CONFIRM MEMORY CLEAR"), reply.slice(0, 80));

  let active = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM user_memory WHERE active = 1"
  ).first();
  check("memories untouched before confirmation", active.count === 2, String(active.count));

  await sendTelegramMessage(env, { ...user, text: "/clear_memory confirm" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("clear confirmation reply", reply.startsWith("ALL MEMORIES DEACTIVATED"), reply.slice(0, 80));

  active = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM user_memory WHERE active = 1"
  ).first();
  check("all memories deactivated", active.count === 0, String(active.count));

  const audit = await env.DB.prepare(
    "SELECT action FROM memory_audit WHERE action = 'clear'"
  ).all();
  check("audit trail records clear per memory", audit.results.length === 2);

  await sendTelegramMessage(env, { ...user, text: "/memory" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("memory list now empty", reply.startsWith("NO SAVED MEMORIES"), reply.slice(0, 80));

  await sendTelegramMessage(env, { ...user, text: "/clear_memory confirm" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("clearing with nothing active is safe", reply.includes("no active memories"), reply);
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 9: Isolation between users, chats and group members
// ---------------------------------------------------------------------
async function scenario9() {
  section("Scenario 9: user, chat and group isolation");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  const alice = { chatId: 7001, userId: 7001 };
  const bob = { chatId: 7002, userId: 7002 };

  await sendTelegramMessage(env, { ...alice, text: "/remember Project Aurora: launch in March" });
  await sendTelegramMessage(env, { ...bob, text: "/remember Database: PostgreSQL for analytics" });

  await sendTelegramMessage(env, { ...alice, text: "Give me a status update" });
  let payload = mock.state.groqChatCalls.at(-1).body;
  let aliceMemory = payload.messages.find(m => m.content.includes("Saved long-term information"));
  check(
    "Alice sees her own memory",
    aliceMemory && aliceMemory.content.includes("Project Aurora"),
    aliceMemory ? aliceMemory.content.slice(0, 120) : "no memory message"
  );
  check(
    "Alice never sees Bob's memory",
    !aliceMemory || !aliceMemory.content.includes("PostgreSQL")
  );

  await sendTelegramMessage(env, { ...bob, text: "Any advice for my setup?" });
  payload = mock.state.groqChatCalls.at(-1).body;
  const bobMemory = payload.messages.find(m => m.content.includes("Saved long-term information"));
  check(
    "Bob sees his own memory but not Alice's",
    bobMemory && bobMemory.content.includes("PostgreSQL") &&
      !bobMemory.content.includes("Project Aurora"),
    bobMemory ? bobMemory.content.slice(0, 120) : "no memory message"
  );

  await sendTelegramMessage(env, { ...bob, text: "/memory" });
  const listing = mock.state.telegramCalls.at(-1).body.text;
  check("memory listing isolated per user", listing.includes("PostgreSQL") && !listing.includes("Project Aurora"));

  // Same group chat: history stays per user even inside one chat.
  await sendTelegramMessage(env, { chatId: -7100, userId: 7001, text: "Team update please" });
  await sendTelegramMessage(env, { chatId: -7100, userId: 7002, text: "Noted" });
  await sendTelegramMessage(env, { chatId: -7100, userId: 7002, text: "Follow up on that" });

  payload = mock.state.groqChatCalls.at(-1).body;
  const historyContents = payload.messages.slice(1).map(m => m.content);
  check(
    "group history only contains Bob's own messages",
    historyContents.includes("Noted") &&
      !historyContents.includes("Team update please") &&
      payload.messages.at(-1).content === "Follow up on that",
    JSON.stringify(historyContents)
  );

  // Memories are user-level: they follow Alice into a brand-new chat,
  // while history stays per chat.
  await sendTelegramMessage(env, { chatId: 7003, userId: 7001, text: "Continue" });
  payload = mock.state.groqChatCalls.at(-1).body;
  const newChatMemory = payload.messages.find(m => m.content.includes("Saved long-term information"));
  const newChatHistory = payload.messages.filter(m => m.role !== "system");
  check(
    "memory follows the user into a new chat",
    newChatMemory && newChatMemory.content.includes("Project Aurora")
  );
  check(
    "history does not leak across chats",
    newChatHistory.length === 1 && newChatHistory[0].content === "Continue",
    JSON.stringify(newChatHistory.map(m => m.content))
  );

  await sendTelegramMessage(env, { ...alice, text: "/history" });
  const historyReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/history reports per-chat and per-user counts",
    historyReply.includes("Messages stored for this chat: 2") &&
      historyReply.includes("across all your chats: 6"),
    historyReply.replace(/\n/g, " | ")
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 10: Long conversations and rolling summarization
// ---------------------------------------------------------------------
async function scenario10() {
  section("Scenario 10: long conversations and summarization");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  const savedLimits = {
    SUMMARY_TRIGGER_UNSUMMARIZED: LIMITS.SUMMARY_TRIGGER_UNSUMMARIZED,
    SUMMARY_KEEP_RECENT: LIMITS.SUMMARY_KEEP_RECENT,
    SUMMARY_MIN_BATCH: LIMITS.SUMMARY_MIN_BATCH
  };
  Object.assign(LIMITS, {
    SUMMARY_TRIGGER_UNSUMMARIZED: 10,
    SUMMARY_KEEP_RECENT: 4,
    SUMMARY_MIN_BATCH: 3
  });

  try {
    // Control user: a short conversation must not be summarized.
    for (let i = 1; i <= 3; i++) {
      await sendTelegramMessage(env, { chatId: 8002, userId: 8002, text: `Control message ${i}` });
    }
    const controlSummaries = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM conversation_summaries WHERE platform_user_id = '8002'"
    ).first();
    check("short conversation is not summarized", controlSummaries.count === 0, String(controlSummaries.count));

    for (let i = 1; i <= 9; i++) {
      await sendTelegramMessage(env, { chatId: 8001, userId: 8001, text: `Test message number ${i}` });
    }

    const summaryRows = await env.DB.prepare(
      "SELECT summary, last_message_id FROM conversation_summaries WHERE platform_user_id = '8001'"
    ).all();
    check(
      "exactly one summary row (upserted, never duplicated)",
      summaryRows.results.length === 1,
      String(summaryRows.results.length)
    );
    // The control user occupies rowids 1-6, so user 8001's second
    // summarized batch (the six messages after the first six) ends at
    // the 18th inserted row. The boundary must be that row's text id.
    const boundary = await env.DB.prepare(
      "SELECT id FROM conversation_messages WHERE rowid = 18"
    ).first();
    check(
      "summary boundary is the exact text id of the 18th message",
      summaryRows.results[0].last_message_id === boundary?.id,
      `${summaryRows.results[0]?.last_message_id} vs ${boundary?.id}`
    );
    check(
      "summary content stored",
      summaryRows.results[0].summary === SUMMARY_REPLY,
      summaryRows.results[0]?.summary?.slice(0, 80)
    );
    check(
      "summarization ran exactly twice (no repeated summarization)",
      mock.state.groqSummaryCalls.length === 2,
      String(mock.state.groqSummaryCalls.length)
    );

    const payload = mock.state.groqChatCalls.at(-1).body;
    check(
      "summary is used as context for later responses",
      payload.messages.some(m =>
        m.role === "system" && m.content.includes("Summary of the earlier part")
      )
    );
    check(
      "recent raw messages are still available",
      payload.messages.some(m => m.content === "Test message number 8") &&
        payload.messages.some(m => m.content === "Test message number 9")
    );

    await sendTelegramMessage(env, { chatId: 8001, userId: 8001, text: "/history" });
    const historyReply = mock.state.telegramCalls.at(-1).body.text;
    check(
      "/history reports the summarized message count",
      historyReply.includes("Rolling summary: active (covers 12 older messages)"),
      historyReply.replace(/\n/g, " | ")
    );
  } finally {
    Object.assign(LIMITS, savedLimits);
  }
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 11: Groq API failures
// ---------------------------------------------------------------------
async function scenario11() {
  section("Scenario 11: Groq API failures");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  // 11a: permanent server error -> retries, then friendly failure.
  mock.setGroqHandler(() => jsonResponse({ error: "server error" }, { status: 500 }));
  let before = mock.state.groqChatCalls.length;
  await sendTelegramMessage(env, { chatId: 8101, userId: 8101, text: "Hello?" });
  let reply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "500s end in the existing unavailable message",
    reply === "My AI service is temporarily unavailable. Please try again shortly.",
    reply
  );
  check(
    "transient 500s retried twice then given up",
    mock.state.groqChatCalls.length - before === 3,
    String(mock.state.groqChatCalls.length - before)
  );
  const rows11a = await env.DB.prepare(
    "SELECT role FROM conversation_messages WHERE platform_user_id = '8101' ORDER BY id"
  ).all();
  check(
    "failed AI response does not corrupt history",
    rows11a.results.length === 1 && rows11a.results[0].role === "user",
    JSON.stringify(rows11a.results.map(r => r.role))
  );

  // 11b: one 429 then success.
  let attempts = 0;
  mock.setGroqHandler(() => {
    attempts += 1;
    if (attempts === 1) return jsonResponse({ error: "rate limited" }, { status: 429 });
    return jsonResponse({ choices: [{ message: { content: "Recovered answer" } }] });
  });
  before = mock.state.groqChatCalls.length;
  await sendTelegramMessage(env, { chatId: 8102, userId: 8102, text: "Hello again?" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("429 is retried and recovers", reply === "Recovered answer", reply);
  check("recovery needed exactly one retry", mock.state.groqChatCalls.length - before === 2);

  // 11c: request timeout (never-resolving fetch) -> abort + retry + fail.
  const savedTimeout = LIMITS.GROQ_TIMEOUT_MS;
  LIMITS.GROQ_TIMEOUT_MS = 120;
  mock.setGroqHandler(() => new Promise(() => {}));
  try {
    before = mock.state.groqChatCalls.length;
    await sendTelegramMessage(env, { chatId: 8103, userId: 8103, text: "Slow one?" });
    reply = mock.state.telegramCalls.at(-1).body.text;
    check("timeout ends in the unavailable message", reply === "My AI service is temporarily unavailable. Please try again shortly.", reply);
    check(
      "timed-out request retried then failed",
      mock.state.groqChatCalls.length - before === 3,
      String(mock.state.groqChatCalls.length - before)
    );
  } finally {
    LIMITS.GROQ_TIMEOUT_MS = savedTimeout;
    mock.setGroqHandler(null);
  }

  // 11d: empty completion -> existing empty-answer message.
  mock.setGroqHandler(() =>
    jsonResponse({ choices: [{ message: { content: "   " } }] })
  );
  await sendTelegramMessage(env, { chatId: 8104, userId: 8104, text: "Empty?" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "empty answer handled with existing message",
    reply === "I couldn't generate a response. Please try again.",
    reply
  );
  mock.setGroqHandler(null);
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 12: duplicate webhook deliveries and processing lease
// ---------------------------------------------------------------------
async function scenario12() {
  section("Scenario 12: duplicate webhook deliveries and lease");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  const first = await sendTelegramMessage(env, {
    chatId: 8201, userId: 8201, text: "Duplicate test message"
  });
  check("first delivery ok", first.body.ok === true, JSON.stringify(first.body));

  const claimRow = await env.DB.prepare(
    "SELECT state, lease_expires_at FROM processed_updates WHERE update_id = ?"
  ).bind(first.updateId).first();
  check(
    "update marked done only after the response succeeded",
    claimRow?.state === "done" && claimRow?.lease_expires_at === null,
    JSON.stringify(claimRow)
  );

  const groqBefore = mock.state.groqChatCalls.length;
  const telegramBefore = mock.state.telegramCalls.length;
  const rowsBefore = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM conversation_messages"
  ).first();

  const retry = await sendTelegramMessage(
    env,
    { chatId: 8201, userId: 8201, text: "Duplicate test message" },
    { forceUpdateId: first.updateId }
  );
  check(
    "retry of a completed update absorbed and flagged as duplicate",
    retry.body.ok === true && retry.body.duplicate === true,
    JSON.stringify(retry.body)
  );

  const rowsAfter = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM conversation_messages"
  ).first();
  check(
    "no duplicate message storage or double answer",
    rowsAfter.count === rowsBefore.count &&
      mock.state.groqChatCalls.length === groqBefore &&
      mock.state.telegramCalls.length === telegramBefore,
    `rows ${rowsBefore.count}->${rowsAfter.count}, groq ${groqBefore}->${mock.state.groqChatCalls.length}, tg ${telegramBefore}->${mock.state.telegramCalls.length}`
  );

  // A redelivery while the first delivery is still processing answers
  // 503 (Telegram retries later) instead of double-processing.
  const leaseUpdateId = first.updateId + 10000;
  await env.DB.prepare(
    `INSERT INTO processed_updates (update_id, chat_id, state, lease_expires_at, processed_at)
     VALUES (?, 8201, 'processing', ?, ?)`
  ).bind(leaseUpdateId, new Date(Date.now() + 60000).toISOString(), new Date().toISOString()).run();

  const busyBefore = mock.state.groqChatCalls.length;
  const busy = await sendTelegramMessage(
    env,
    { chatId: 8201, userId: 8201, text: "Should not run yet" },
    { forceUpdateId: leaseUpdateId }
  );
  check(
    "update with a live lease answers 503 and is not processed",
    busy.response.status === 503 &&
      busy.body.ok === false &&
      mock.state.groqChatCalls.length === busyBefore,
    `${busy.response.status} ${JSON.stringify(busy.body)} groqDelta=${mock.state.groqChatCalls.length - busyBefore}`
  );

  // An expired lease means the previous attempt died: the update is
  // reclaimed and processed normally.
  await env.DB.prepare(
    "UPDATE processed_updates SET lease_expires_at = ? WHERE update_id = ?"
  ).bind(new Date(Date.now() - 1000).toISOString(), leaseUpdateId).run();

  const reclaimed = await sendTelegramMessage(
    env,
    { chatId: 8201, userId: 8201, text: "Should run after reclaim" },
    { forceUpdateId: leaseUpdateId }
  );
  check("expired lease is reclaimed and processed", reclaimed.body.ok === true, JSON.stringify(reclaimed.body));

  const reclaimedRow = await env.DB.prepare(
    "SELECT state FROM processed_updates WHERE update_id = ?"
  ).bind(leaseUpdateId).first();
  check("reclaimed update completes as done", reclaimedRow?.state === "done", JSON.stringify(reclaimedRow));

  // A failed Telegram delivery must not lose the message: the update is
  // NOT marked done, and a later redelivery (after the lease expires)
  // delivers the answer.
  mock.setTelegramHandler(() => jsonResponse({ ok: false, error_code: 500 }, { status: 500 }));

  const failedUpdateId = leaseUpdateId + 1;
  const failed = await sendTelegramMessage(
    env,
    { chatId: 8202, userId: 8202, text: "Delivery will fail" },
    { forceUpdateId: failedUpdateId }
  );
  check("failed delivery returns 502 to Telegram", failed.response.status === 502, String(failed.response.status));

  let failedRow = await env.DB.prepare(
    "SELECT state FROM processed_updates WHERE update_id = ?"
  ).bind(failedUpdateId).first();
  check(
    "failed update is not marked done (lease kept for redelivery)",
    failedRow?.state === "processing",
    JSON.stringify(failedRow)
  );

  mock.setTelegramHandler(null);
  await env.DB.prepare(
    "UPDATE processed_updates SET lease_expires_at = ? WHERE update_id = ?"
  ).bind(new Date(Date.now() - 1000).toISOString(), failedUpdateId).run();

  const redelivered = await sendTelegramMessage(
    env,
    { chatId: 8202, userId: 8202, text: "Delivery will fail" },
    { forceUpdateId: failedUpdateId }
  );
  check("redelivered update succeeds", redelivered.body.ok === true, JSON.stringify(redelivered.body));
  check(
    "user receives the answer on redelivery (no silent loss)",
    mock.state.telegramCalls.at(-1).body.text.startsWith("Groq reply #"),
    mock.state.telegramCalls.at(-1).body.text
  );
  failedRow = await env.DB.prepare(
    "SELECT state FROM processed_updates WHERE update_id = ?"
  ).bind(failedUpdateId).first();
  check("redelivered update completes as done", failedRow?.state === "done", JSON.stringify(failedRow));

  // HTTP 200 with ok:false in the Telegram JSON body is a failure.
  mock.setTelegramHandler(() =>
    jsonResponse({ ok: false, error_code: 400, description: "Bad Request: chat not found" })
  );
  const rejected = await sendTelegramMessage(env, {
    chatId: 8203, userId: 8203, text: "Bot API rejects this"
  });
  check(
    "Telegram ok:false body treated as a delivery failure (502)",
    rejected.response.status === 502,
    String(rejected.response.status)
  );
  mock.setTelegramHandler(null);
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 13: Missing optional memory data
// ---------------------------------------------------------------------
async function scenario13() {
  section("Scenario 13: missing optional memory data");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  await sendTelegramMessage(env, { chatId: 8301, userId: 8301, text: "Fresh start message" });

  const payload = mock.state.groqChatCalls.at(-1).body;
  check(
    "no memory, no summary and no history -> system + current message only",
    payload.messages.length === 2 &&
      payload.messages[0].role === "system" &&
      payload.messages[1].content === "Fresh start message",
    JSON.stringify(payload.messages.map(m => m.role))
  );

  await sendTelegramMessage(env, { chatId: 8301, userId: 8301, text: "/memory" });
  const reply = mock.state.telegramCalls.at(-1).body.text;
  check("empty memory list handled", reply.startsWith("NO SAVED MEMORIES"), reply.slice(0, 80));

  await sendTelegramMessage(env, { chatId: 8301, userId: 8301, text: "/history" });
  const historyReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "history counts handled without summary",
    historyReply.includes("Messages stored for this chat: 2") &&
      historyReply.includes("Rolling summary: not active yet"),
    historyReply.replace(/\n/g, " | ")
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 14: D1 database errors
// ---------------------------------------------------------------------
async function scenario14() {
  section("Scenario 14: D1 database errors");
  const mock = installFetchMock();
  const env = makeEnv(new BrokenDb());

  await sendTelegramMessage(env, { chatId: 8401, userId: 8401, text: "Are you still working?" });
  const reply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "ordinary chat still answers when D1 is down",
    reply.startsWith("Groq reply #"),
    reply
  );

  await sendTelegramMessage(env, { chatId: 8401, userId: 8401, text: "/memory" });
  const memoryReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "memory commands degrade gracefully on DB errors",
    memoryReply === "I had trouble accessing the memory database. Please try again in a moment.",
    memoryReply
  );

  const healthResponse = await worker.fetch(
    new Request("https://worker.example/health"),
    env
  );
  const healthBody = await healthResponse.json();
  check(
    "health reports 503 when the database is unreachable",
    healthResponse.status === 503 && healthBody.ok === false &&
      healthBody.error === "Health check failed",
    JSON.stringify(healthBody)
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Scenario 15: /health endpoint
// ---------------------------------------------------------------------
async function scenario15() {
  section("Scenario 15: /health endpoint");

  const health = async env => {
    const response = await worker.fetch(new Request("https://worker.example/health"), env);
    return { status: response.status, body: await response.json() };
  };

  // 15a: everything configured.
  const good = await health(makeEnv(freshDb()));
  check("healthy: status 200", good.status === 200, String(good.status));
  check("healthy: ok true", good.body.ok === true, JSON.stringify(good.body));
  check(
    "healthy: all checks verified",
    good.body.checks.database === "connected" &&
      good.body.checks.databaseTables === "verified" &&
      good.body.checks.memoryTables === "verified" &&
      good.body.checks.webhookIdempotency === "verified" &&
      good.body.checks.queue === "configured" &&
      good.body.checks.secrets === "configured",
    JSON.stringify(good.body.checks)
  );

  // 15b: idempotency table missing.
  const dbNoDedupe = freshDb();
  dbNoDedupe.exec("DROP TABLE processed_updates");
  const noDedupe = await health(makeEnv(dbNoDedupe));
  check(
    "missing processed_updates reported",
    noDedupe.status === 503 &&
      noDedupe.body.checks.webhookIdempotency === "missing" &&
      JSON.stringify(noDedupe.body.missingIdempotencyTables) === '["processed_updates"]',
    JSON.stringify(noDedupe.body)
  );

  // 15c: memory table missing.
  const dbNoMemory = freshDb();
  dbNoMemory.exec("DROP TABLE conversation_messages");
  const noMemory = await health(makeEnv(dbNoMemory));
  check(
    "missing memory table reported",
    noMemory.status === 503 &&
      noMemory.body.checks.memoryTables === "missing" &&
      noMemory.body.missingMemoryTables.includes("conversation_messages"),
    JSON.stringify(noMemory.body)
  );

  // 15d: queue binding missing.
  const noQueue = await health(makeEnv(freshDb(), { JOB_QUEUE: undefined }));
  check(
    "missing queue reported",
    noQueue.status === 503 && noQueue.body.checks.queue === "missing",
    JSON.stringify(noQueue.body.checks)
  );

  // 15e: secret missing (names only, never values).
  const noSecret = await health(makeEnv(freshDb(), { GROQ_API_KEY: undefined }));
  check(
    "missing secret reported by name only",
    noSecret.status === 503 &&
      noSecret.body.missingSecrets.includes("GROQ_API_KEY") &&
      !JSON.stringify(noSecret.body).includes("test-groq-key"),
    JSON.stringify(noSecret.body)
  );

  // 15f: webhook auth still enforced.
  const unauthorized = await worker.fetch(
    new Request("https://worker.example/telegram", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong-secret" },
      body: "{}"
    }),
    makeEnv(freshDb())
  );
  check("wrong webhook secret rejected", unauthorized.status === 401, String(unauthorized.status));

  // 15g: invalid JSON rejected.
  const invalid = await worker.fetch(
    new Request("https://worker.example/telegram", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET },
      body: "not-json{"
    }),
    makeEnv(freshDb())
  );
  check("invalid JSON rejected", invalid.status === 400, String(invalid.status));

  // 15h: non-message updates ignored.
  const ignored = await sendTelegramMessage(makeEnv(freshDb()), {
    chatId: 0, userId: 0, text: ""
  });
  check(
    "empty/non-message update ignored",
    ignored.body.ok === true && ignored.body.ignored === true,
    JSON.stringify(ignored.body)
  );

  // 15i: routing preserved.
  const notFound = await worker.fetch(new Request("https://worker.example/nope"), makeEnv(freshDb()));
  check("unknown path 404", notFound.status === 404);
  const postHealth = await worker.fetch(
    new Request("https://worker.example/health", { method: "POST" }),
    makeEnv(freshDb())
  );
  check("POST /health still 404 (existing routing)", postHealth.status === 404);
}

// ---------------------------------------------------------------------
// Scenario 16: pre-existing rows with NULL ids (legacy deployment)
// ---------------------------------------------------------------------
async function scenario16() {
  section("Scenario 16: legacy rows with NULL ids");
  const mock = installFetchMock();
  const env = makeEnv(freshDb());

  // Rows written by the previous worker version: inserts without an
  // explicit id leave NULL in the TEXT primary key column.
  await env.DB.prepare(
    `INSERT INTO conversation_messages
       (platform, platform_user_id, chat_id, role, content, created_at)
     VALUES ('telegram', '9501', '9501', 'user', 'Legacy question', ?)`
  ).bind(new Date(Date.now() - 120000).toISOString()).run();
  await env.DB.prepare(
    `INSERT INTO conversation_messages
       (platform, platform_user_id, chat_id, role, content, created_at)
     VALUES ('telegram', '9501', '9501', 'assistant', 'Legacy answer', ?)`
  ).bind(new Date(Date.now() - 90000).toISOString()).run();

  const { body } = await sendTelegramMessage(env, {
    chatId: 9501, userId: 9501, text: "New question after upgrade"
  });
  check("webhook ok with legacy rows present", body.ok === true, JSON.stringify(body));

  const payload = mock.state.groqChatCalls.at(-1).body;
  const contents = payload.messages.map(m => m.content);
  check(
    "legacy rows treated as older history, current message last and exactly once",
    contents.indexOf("Legacy question") !== -1 &&
      contents.indexOf("Legacy question") < contents.indexOf("New question after upgrade") &&
      contents.indexOf("New question after upgrade") === contents.length - 1 &&
      contents.filter(c => c === "New question after upgrade").length === 1,
    JSON.stringify(contents)
  );

  await sendTelegramMessage(env, { chatId: 9501, userId: 9501, text: "/history" });
  const historyReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/history counts legacy and new rows without crashing",
    historyReply.includes("Messages stored for this chat: 4") &&
      historyReply.includes("across all your chats: 4"),
    historyReply.replace(/\n/g, " | ")
  );
  mock.restore();
}

// ---------------------------------------------------------------------
// Extra regression and safety tests
// ---------------------------------------------------------------------
async function extraTests() {
  section("Extras: privacy, limits, formatting and preserved behavior");

  // Secret refusal (privacy rules).
  const mock = installFetchMock();
  const env = makeEnv(freshDb());
  const user = { chatId: 8501, userId: 8501 };

  await sendTelegramMessage(env, { ...user, text: "/remember My API key is sk-abc123def456ghi789jkl" });
  let reply = mock.state.telegramCalls.at(-1).body.text;
  check("API key refused", reply.startsWith("MEMORY NOT SAVED"), reply.slice(0, 80));

  await sendTelegramMessage(env, { ...user, text: "/remember password: hunter2" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("password refused", reply.startsWith("MEMORY NOT SAVED"), reply.slice(0, 80));

  await sendTelegramMessage(env, { ...user, text: "/remember The automation uses a three-step API workflow" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("non-secret technical note accepted", reply.startsWith("MEMORY SAVED"), reply.slice(0, 80));
  const active = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM user_memory WHERE active = 1"
  ).first();
  check("only the safe memory was stored", active.count === 1, String(active.count));

  // Message length limit (preserved behavior).
  let groqBefore = mock.state.groqChatCalls.length;
  await sendTelegramMessage(env, { chatId: 8601, userId: 8601, text: "x".repeat(4001) });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "over-long message rejected with existing message",
    reply === "Your message is too long. Please send a shorter message." &&
      mock.state.groqChatCalls.length === groqBefore,
    reply
  );

  // Unknown slash commands still reach the AI (preserved behavior).
  await sendTelegramMessage(env, { chatId: 8701, userId: 8701, text: "/frobnicate please help" });
  const payload = mock.state.groqChatCalls.at(-1).body;
  check(
    "unknown command passed through to the AI",
    payload.messages.at(-1).role === "user" &&
      payload.messages.at(-1).content === "/frobnicate please help"
  );

  // Command usage messages.
  await sendTelegramMessage(env, { chatId: 9101, userId: 9101, text: "/remember" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("/remember without argument shows usage", reply.startsWith("REMEMBER"), reply.slice(0, 60));
  await sendTelegramMessage(env, { chatId: 9101, userId: 9101, text: "/forget" });
  reply = mock.state.telegramCalls.at(-1).body.text;
  check("/forget without argument shows usage", reply.startsWith("FORGET"), reply.slice(0, 60));

  // /start and /help explain the memory features.
  await sendTelegramMessage(env, { chatId: 8951, userId: 8951, text: "/start" });
  const startReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/start explains memory features",
    startReply.includes("/remember") && startReply.includes("/clear_memory") && startReply.includes("/history"),
    startReply.slice(0, 80)
  );
  await sendTelegramMessage(env, { chatId: 8951, userId: 8951, text: "/help" });
  const helpReply = mock.state.telegramCalls.at(-1).body.text;
  check(
    "/help lists all commands",
    ["/start", "/help", "/remember", "/memory", "/forget", "/clear_memory", "/history"]
      .every(command => helpReply.includes(command))
  );

  // Message chunking (preserved behavior).
  mock.setGroqHandler(() =>
    jsonResponse({ choices: [{ message: { content: "B".repeat(9000) } }] })
  );
  const telegramBefore = mock.state.telegramCalls.length;
  await sendTelegramMessage(env, { chatId: 8801, userId: 8801, text: "Give me a long answer." });
  mock.setGroqHandler(null);
  const chunkLengths = mock.state.telegramCalls
    .slice(telegramBefore)
    .map(call => call.body.text.length);
  check(
    "long answers still chunked safely",
    chunkLengths.length === 3 &&
      chunkLengths[0] === 4000 &&
      chunkLengths[1] === 4000 &&
      chunkLengths[2] === 1000,
    JSON.stringify(chunkLengths)
  );

  // Rate limiting.
  const savedRate = LIMITS.RATE_LIMIT_MAX_MESSAGES;
  LIMITS.RATE_LIMIT_MAX_MESSAGES = 3;
  try {
    for (let i = 1; i <= 4; i++) {
      await sendTelegramMessage(env, { chatId: 8901, userId: 8901, text: `Spam ${i}` });
    }
    reply = mock.state.telegramCalls.at(-1).body.text;
    check(
      "rate limit blocks after the configured message count",
      reply === "You are sending messages very quickly. Please wait a moment and try again.",
      reply
    );
  } finally {
    LIMITS.RATE_LIMIT_MAX_MESSAGES = savedRate;
  }

  // History window cap (12-20 recent messages requirement).
  const savedWindow = LIMITS.RECENT_HISTORY_MESSAGES;
  LIMITS.RECENT_HISTORY_MESSAGES = 5;
  try {
    for (let i = 1; i <= 10; i++) {
      await sendTelegramMessage(env, { chatId: 9001, userId: 9001, text: `Window message ${i}` });
    }
    const windowPayload = mock.state.groqChatCalls.at(-1).body;
    const historyRoles = windowPayload.messages.slice(1, -1).map(m => m.role);
    check(
      "history window capped and chronologically ordered",
      windowPayload.messages.length === 7 &&
        JSON.stringify(historyRoles) === '["assistant","user","assistant","user","assistant"]',
      JSON.stringify(windowPayload.messages.map(m => m.role))
    );
  } finally {
    LIMITS.RECENT_HISTORY_MESSAGES = savedWindow;
  }
  mock.restore();
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------
async function main() {
  realLog("Personal Automation Hub — persistent memory test suite\n");

  await scenario1();
  await scenario2();
  await scenario3();
  await scenario4();
  await scenario5();
  await scenario6();
  await scenario7();
  await scenario8();
  await scenario9();
  await scenario10();
  await scenario11();
  await scenario12();
  await scenario13();
  await scenario14();
  await scenario15();
  await scenario16();
  await extraTests();

  console.log = realLog;
  console.error = realError;

  realLog(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  realLog("ALL TESTS PASSED");
}

main().catch(error => {
  console.log = realLog;
  console.error = realError;
  realError("SUITE CRASHED:", error);
  process.exit(1);
});
