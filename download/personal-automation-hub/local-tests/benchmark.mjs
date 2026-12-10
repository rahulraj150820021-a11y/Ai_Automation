#!/usr/bin/env node
/**
 * Local performance benchmark (Phase 18/31).
 *
 * Runs the real worker code against a real SQLite database (D1 adapter)
 * with mocked network APIs, so the numbers measure the Worker's own
 * logic: webhook dispatch, context building (D1 queries), memory
 * retrieval, dashboard overview and file extraction. Network latency is
 * excluded by design (mocked); production adds Telegram/Groq RTT on top.
 *
 * Usage: npm run benchmark   (or: node local-tests/benchmark.mjs)
 */
import { D1Database } from "./d1-adapter.mjs";
import { installFetchMock } from "./fetch-mock.mjs";
import worker from "../worker.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, "schema.sql"), "utf8");

const mock = installFetchMock();

const db = new D1Database(":memory:");
db.exec(SCHEMA);

const env = {
  DB: db,
  TELEGRAM_BOT_TOKEN: "test-bot-token",
  TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
  GROQ_API_KEY: "test-groq-key",
  DRIVE_ADAPTER_URL: "https://drive.example.com/adapter",
  DRIVE_SHARED_SECRET: "test-drive-secret",
  AI_CREDENTIAL_ENCRYPTION_KEY: "test-encryption-secret-0123456789",
  JOB_QUEUE: { send: async () => {} }
};

// Seed representative data so queries are not trivially empty.
const now = new Date().toISOString();
for (let i = 0; i < 60; i++) {
  db.prepare(
    `INSERT INTO user_memory (id, platform, platform_user_id, category, memory_key, memory_value, source, confidence, active, created_at, updated_at)
     VALUES (?, 'telegram', '9901', 'fact', ?, ?, 'user_command', 0.9, 1, ?, ?)`
  ).bind(`bench-mem-${i}`, `mem-key-${i}`, `memory value number ${i} about automation work`, now, now).run();
}
for (let i = 0; i < 40; i++) {
  db.prepare(
    `INSERT INTO conversation_messages (id, platform, platform_user_id, chat_id, role, content, created_at)
     VALUES (?, 'telegram', '9901', '9901', ?, ?, ?)`
  ).bind(`cm-${i}`, i % 2 ? "user" : "assistant", `message content ${i}`, now).run();
}

let updateId = 990000;
async function sendTextAs(userId, text) {
  updateId += 1;
  const response = await worker.fetch(new Request("https://worker.example/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": "test-webhook-secret"
    },
    body: JSON.stringify({
      update_id: updateId,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: "private" },
        from: { id: userId, is_bot: false, first_name: "Bench" },
        text
      }
    })
  }), env);
  await response.json().catch(() => ({}));
}

async function sendText(text) {
  return sendTextAs(9901, text);
}

async function bench(label, iterations, fn) {
  // Warmup (JIT + prepared statements).
  await fn();
  const started = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) {
    await fn();
  }
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  const perOp = elapsedMs / iterations;
  console.log(`${label.padEnd(52)} ${perOp.toFixed(2).padStart(8)} ms/op  (${iterations} runs)`);
  return perOp;
}

console.log("Personal Automation Hub — local benchmark (mocked network, real worker code)\n");

// Dashboard session: minted first, on a separate user id, so the
// benchmark loops below do not exhaust the per-user rate limit first.
await sendTextAs(9977, "/dashboard");
const dashboardReply = mock.state.telegramCalls
  .filter(call => typeof call.body?.text === "string" && call.body.text.includes("/dashboard?t="))
  .at(-1);
const token = dashboardReply.body.text.match(/t=([0-9a-f]{64})/)[1];

const messageMs = await bench("Telegram webhook → chat reply (full pipeline)", 30,
  () => sendText("hello there benchmark"));

const commandMs = await bench("Telegram command dispatch (/menu)", 20,
  () => sendText("/menu"));

const healthMs = await bench("/health check", 20,
  async () => {
    const response = await worker.fetch(new Request("https://worker.example/health"), env);
    await response.json();
  });

const dashboardMs = await bench("Dashboard overview API (all stats)", 20,
  async () => {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/overview?t=${token}`), env);
    await response.json();
  });

const filesMs = await bench("Dashboard files section", 20,
  async () => {
    const response = await worker.fetch(
      new Request(`https://worker.example/dashboard/api/files?t=${token}`), env);
    await response.json();
  });

// File extraction: the 300 KB incompressible DOCX fixture.
const stress = new Uint8Array(readFileSync(join(HERE, "fixtures", "stress.docx")));
const { TEST_EXPORTS } = await import("../worker.js");
const extractMs = await bench("DOCX extraction (300 KB, in-Worker DEFLATE)", 10,
  async () => {
    await TEST_EXPORTS.extractFileText(
      "stress.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      stress, stress.length);
  });

const crypto = { subtle: globalThis.crypto.subtle };
const encryptMs = await bench("AES-256-GCM credential encrypt+decrypt", 200,
  async () => {
    const envelope = await TEST_EXPORTS.encryptSecret(env, "gsk_benchmark_key_0123456789");
    await TEST_EXPORTS.decryptSecret(env, envelope);
  });

console.log("\nEnvironment: Node " + process.version +
  ", SQLite (node:sqlite via D1 adapter), all network APIs mocked.");
console.log("Production adds Telegram/Groq RTT on top of the pipeline numbers above.");
console.log("\nRESULT: benchmark complete");

mock.restore();
process.exit(0);
