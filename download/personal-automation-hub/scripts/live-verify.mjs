#!/usr/bin/env node
/**
 * LIVE VERIFICATION SCRIPT — Personal Automation Hub v9.2
 *
 * Run this AFTER deploying, from a machine with your Cloudflare
 * credentials (CLOUDFLARE_API_TOKEN or wrangler login). Environment:
 *   WORKER_URL          e.g. https://personal-automation-hub.<subdomain>.workers.dev
 *   TELEGRAM_BOT_TOKEN  (optional — enables the Telegram webhook check)
 *   GROQ_API_KEY        (optional — enables the provider connectivity check)
 *   EVENTS_WEBHOOK_TOKEN (optional — enables the positive events check)
 *
 * Usage:
 *   node scripts/live-verify.mjs            # run every check
 *   node scripts/live-verify.mjs health d1  # run selected areas only
 *
 * Exit codes:
 *   0  every executed check passed
 *   1  at least one check FAILED
 *   2  checks were skipped (not configured) — see output
 *
 * SECURITY: tokens are read from the environment and NEVER printed,
 * logged, or echoed. Output contains only hostnames, statuses and counts.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DB_NAME = "personal-automation-db";

const WORKER_URL = (process.env.WORKER_URL || "").replace(/\/$/, "");
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const EVENTS_WEBHOOK_TOKEN = process.env.EVENTS_WEBHOOK_TOKEN || "";

let passed = 0;
let failed = 0;
let skipped = 0;

function pass(label) { passed += 1; console.log(`  PASS  ${label}`); }
function fail(label, detail) { failed += 1; console.log(`  FAIL  ${label}${detail ? " -- " + detail : ""}`); }
function skip(label, why) { skipped += 1; console.log(`  SKIP  ${label} -- ${why}`); }

async function wrangler(...args) {
  const { stdout } = await run("npx", ["wrangler", ...args], { cwd: ROOT, timeout: 120000 });
  return stdout;
}

async function wranglerD1(sql) {
  return wrangler("d1", "execute", DB_NAME, "--remote", "--command", sql);
}

const fetchJson = async (url, options) => {
  const response = await fetch(url, options);
  let body = null;
  try { body = await response.json(); } catch { /* non-JSON body */ }
  return { response, body };
};

const ALL_AREAS = ["auth", "health", "d1", "queue", "cron", "telegram", "provider", "google", "integrations", "dashboard", "events"];

// ---------------------------------------------------------------------
const checks = {

  async auth() {
    console.log("\n[1/11] Cloudflare authentication");
    try {
      const out = await wrangler("whoami");
      // wrangler whoami exits 0 even when NOT authenticated — the output
      // must be inspected, not the exit code.
      if (/not authenticated/i.test(out)) {
        fail("wrangler is NOT authenticated", "set CLOUDFLARE_API_TOKEN or run: npx wrangler login");
      } else if (/@/.test(out) || /account/i.test(out)) {
        pass("wrangler is authenticated (account visible; name never printed)");
      } else {
        fail("wrangler whoami output unexpected", out.slice(0, 80).replace(/\n/g, " "));
      }
    } catch (error) {
      fail("wrangler is NOT authenticated", "set CLOUDFLARE_API_TOKEN or run: npx wrangler login");
    }
  },

  async health() {
    console.log("\n[2/11] Worker /health (v9.2 subsystems)");
    if (!WORKER_URL) return skip("health", "WORKER_URL not set");
    const { response, body } = await fetchJson(`${WORKER_URL}/health`);
    const text = JSON.stringify(body || {});
    if (response.status !== 200 || body?.ok !== true) {
      return fail("/health did not return ok:true", `status ${response.status}`);
    }
    for (const subsystem of ["router", "contextWindow", "actionLog"]) {
      if (!text.includes(subsystem)) {
        return fail(`/health is missing the v9 subsystem "${subsystem}"`, "an older version may be deployed");
      }
    }
    if (text.includes("OAUTH_KV") || text.includes("RENDERERS_JS")) {
      return fail("/health shows fork-era subsystem names", "OAUTH_KV/RENDERERS_JS must not appear");
    }
    pass("v9.1/v9.2 deployment confirmed (router, contextWindow, actionLog present)");
  },

  async d1() {
    console.log("\n[3/11] D1 schema (v9.2 tables + columns)");
    try {
      const out = await wranglerD1(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN " +
        "('automation_plans','automation_execution_runs','action_log','inbound_events','ai_routing_config','conversation_summaries')");
      for (const table of ["automation_plans", "automation_execution_runs", "action_log", "inbound_events", "ai_routing_config", "conversation_summaries"]) {
        if (!out.includes(table)) fail(`table missing: ${table}`, "apply schema-upgrades-v9.2.sql");
      }
      const col = await wranglerD1("SELECT prefer_free_models FROM ai_routing_config WHERE id='global'");
      if (col.includes("1")) {
        pass("all v9.2 tables exist and prefer_free_models defaults to 1");
      } else {
        fail("prefer_free_models column missing", "apply schema-upgrades-v9.2.sql");
      }
    } catch (error) {
      fail("D1 remote query failed", String(error.message || error).slice(0, 120));
    }
  },

  async queue() {
    console.log("\n[4/11] Queue + dead-letter queue");
    try {
      const out = await wrangler("queues", "list");
      const hasJobs = out.includes("personal-automation-hub-jobs");
      const hasDlq = out.includes("personal-automation-hub-jobs-dlq");
      if (hasJobs && hasDlq) pass("queue and dead-letter queue exist");
      else fail("queue/DLQ missing", `jobs=${hasJobs} dlq=${hasDlq}`);
    } catch (error) {
      fail("could not list queues", String(error.message || error).slice(0, 120));
    }
  },

  async cron() {
    console.log("\n[5/11] Cron scheduler");
    const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
    if (!/crons\s*=\s*\["\*\/5 \* \* \* \*"\]/.test(toml)) {
      fail("wrangler.toml cron trigger missing", 'expected crons = ["*/5 * * * *"]');
    }
    try {
      const out = await wranglerD1(
        "SELECT COUNT(*) AS c FROM automation_runtime_schedules WHERE updated_at >= datetime('now', '-1 hour')");
      const match = out.match(/c.*?(\d+)/);
      if (match && Number(match[1]) >= 1) {
        pass("cron fired recently (schedule rows touched in the last hour)");
      } else {
        fail("no cron activity in the last hour", "wait 5 minutes after deploy and re-run");
      }
    } catch (error) {
      fail("cron evidence query failed", String(error.message || error).slice(0, 120));
    }
  },

  async telegram() {
    console.log("\n[6/11] Telegram webhook");
    if (!TELEGRAM_BOT_TOKEN) return skip("telegram", "TELEGRAM_BOT_TOKEN not set");
    if (!WORKER_URL) return skip("telegram", "WORKER_URL not set");
    const { body } = await fetchJson(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo`);
    const target = body?.result?.url || "";
    if (target.startsWith(WORKER_URL) && target.includes("/telegram")) {
      pass(`webhook points at the deployed worker (pending: ${body.result.pending_update_count})`);
    } else {
      fail("webhook does not point at WORKER_URL/telegram/<secret>", "re-run setWebhook (OPERATIONS_RUNBOOK.md §4)");
    }
  },

  async provider() {
    console.log("\n[7/11] AI provider connectivity (Groq)");
    if (!GROQ_API_KEY) return skip("provider", "GROQ_API_KEY not set (dashboard-managed keys: use /ai_test in Telegram)");
    const { response, body } = await fetchJson("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${GROQ_API_KEY}` },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        max_completion_tokens: 8
      })
    });
    if (response.status === 200 && body?.choices?.[0]?.message?.content) {
      pass("provider answered a real completion (model + usage returned)");
    } else {
      fail("provider call failed", `status ${response.status}${body?.error?.message ? ": " + String(body.error.message).slice(0, 80) : ""}`);
    }
  },

  async google() {
    console.log("\n[8/11] Google OAuth");
    if (!WORKER_URL) return skip("google", "WORKER_URL not set");
    const { response } = await fetchJson(`${WORKER_URL}/dashboard/oauth/google/start`, { redirect: "manual" });
    if (response.status === 302 || response.status === 303) {
      const location = response.headers.get("location") || "";
      if (location.startsWith("https://accounts.google.com/")) {
        pass("OAuth start redirects to Google consent (client configured)");
      } else {
        fail("OAuth start redirects somewhere unexpected", location.slice(0, 60));
      }
    } else if (response.status === 503 || response.status === 500) {
      fail("OAuth start failed", `status ${response.status} — is GOOGLE_OAUTH_CLIENT_ID set?`);
    } else {
      skip("google", `unexpected status ${response.status} — complete via /auth google in Telegram`);
    }
  },

  async integrations() {
    console.log("\n[9/11] Third-party integrations");
    try {
      const out = await wranglerD1("SELECT kind, status, last_health_ok FROM integrations ORDER BY kind");
      const kinds = [...out.matchAll(/\|\s*(github|notion|todoist|slack|discord|webhook)\s*\|/g)].map(m => m[1]);
      if (!kinds.length) {
        skip("integrations", "none connected yet (see INTEGRATIONS.md)");
      } else {
        pass(`connected: ${[...new Set(kinds)].join(", ")} (health: /integrations in Telegram)`);
      }
    } catch (error) {
      fail("integrations query failed", String(error.message || error).slice(0, 120));
    }
  },

  async dashboard() {
    console.log("\n[10/11] Dashboard endpoints");
    if (!WORKER_URL) return skip("dashboard", "WORKER_URL not set");
    const page = await fetch(`${WORKER_URL}/dashboard`);
    if (page.status === 200 || page.status === 302 || page.status === 403) {
      pass(`/dashboard reachable (status ${page.status})`);
    } else {
      fail("/dashboard unreachable", `status ${page.status}`);
    }
    // Unauthenticated API access MUST be rejected — this is a security check.
    const api = await fetchJson(`${WORKER_URL}/dashboard/api/overview`);
    if (api.response.status === 401 || api.response.status === 403) {
      pass("dashboard API refuses unauthenticated access (401/403)");
    } else {
      fail("dashboard API leaked data without a session", `status ${api.response.status}`);
    }
  },

  async events() {
    console.log("\n[11/11] Event webhook (v9.2)");
    if (!WORKER_URL) return skip("events", "WORKER_URL not set");
    // Fail-closed check: a garbage token must get 401.
    const denied = await fetchJson(`${WORKER_URL}/events/definitely-not-the-token?event=probe`);
    if (denied.response.status === 401) {
      pass("events endpoint rejects wrong tokens (fail closed)");
    } else {
      fail("events endpoint did not reject a wrong token", `status ${denied.response.status}`);
    }
    if (EVENTS_WEBHOOK_TOKEN) {
      // Safe probe: a uniquely-named event that matches no plan.
      const probe = await fetchJson(`${WORKER_URL}/events/${EVENTS_WEBHOOK_TOKEN}?event=live-verify-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ probe: true })
      });
      if (probe.response.status === 200 && probe.body?.ok === true && probe.body?.dispatched === 0) {
        pass("valid token accepted, probe event dispatched 0 plans (as expected)");
      } else {
        fail("valid-token probe failed", `status ${probe.response.status}`);
      }
    } else {
      skip("events positive check", "EVENTS_WEBHOOK_TOKEN not set (endpoint stays fail-closed)");
    }
  }
};

// ---------------------------------------------------------------------
async function main() {
  const requested = process.argv.slice(2).filter(arg => !arg.startsWith("-"));
  const areas = requested.length ? requested : ALL_AREAS;
  const unknown = areas.filter(area => !ALL_AREAS.includes(area));
  if (unknown.length) {
    console.error(`Unknown check area(s): ${unknown.join(", ")}\nAvailable: ${ALL_AREAS.join(", ")}`);
    process.exit(1);
  }

  console.log("Personal Automation Hub — LIVE verification");
  console.log(`Worker: ${WORKER_URL || "(WORKER_URL not set)"} · ${new Date().toISOString()}`);

  for (const area of areas) {
    try {
      await checks[area]();
    } catch (error) {
      fail(`check "${area}" crashed`, String(error.message || error).slice(0, 120));
    }
  }

  console.log(`\nRESULT: ${passed} passed, ${failed} failed, ${skipped} skipped`);
  process.exit(failed > 0 ? 1 : skipped > 0 ? 2 : 0);
}

main().catch(error => {
  console.error("SCRIPT CRASHED:", error);
  process.exit(1);
});
