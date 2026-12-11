#!/usr/bin/env node
/**
 * Scenario 3 helper: simulates a Worker restart. Run as a fresh Node
 * process by worker-tests.mjs — the fresh process means a fresh module
 * instance (no in-memory state), so only the D1 database persists.
 *
 * Usage: node run-restart-check.mjs <path-to-sqlite-db>
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";

const dbPath = process.argv[2];
if (!dbPath) {
  console.error("RESTART_FAILED: missing database path argument");
  process.exit(1);
}

const db = new D1Database(dbPath);
const mock = installFetchMock();

const env = {
  DB: db,
  TELEGRAM_BOT_TOKEN: "test-bot-token",
  TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
  GROQ_API_KEY: "test-groq-key",
  DRIVE_ADAPTER_URL: "https://drive.example.com",
  DRIVE_SHARED_SECRET: "test-drive-secret",
  JOB_QUEUE: { send: async () => {} }
};

const request = new Request("https://worker.example/telegram", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret"
  },
  body: JSON.stringify({
    update_id: 999001,
    message: {
      message_id: 999001,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 5101, type: "private" },
      from: { id: 5101, is_bot: false, first_name: "Tester" },
      text: "Do you remember what I asked about before?"
    }
  })
});

const response = await worker.fetch(request, env);
const body = await response.json();

// v9: the smart-router decision fires first; the answer call — the one
// whose context must contain the persisted history — is the last one.
const answerIndex = mock.state.groqChatCalls.findIndex(
  call => call.body.messages.some(message => message.content === "Message before restart one")
);
const payload = mock.state.groqChatCalls[answerIndex]?.body ?? mock.state.groqChatCalls.at(-1)?.body;
const history = payload?.messages?.slice(1) ?? [];

const ok =
  body.ok === true &&
  history.some(m => m.content === "Message before restart one") &&
  history.some(m => m.content === "Message before restart two") &&
  payload.messages.at(-1).content === "Do you remember what I asked about before?";

if (ok) {
  console.log("RESTART_OK: history persisted into a fresh worker process");
  process.exit(0);
}

console.log(
  "RESTART_FAILED",
  JSON.stringify(payload?.messages?.map(m => `${m.role}: ${m.content}`))
);
process.exit(1);
