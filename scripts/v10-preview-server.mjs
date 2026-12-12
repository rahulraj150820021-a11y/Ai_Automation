#!/usr/bin/env node
/**
 * v10 mobile-layout preview server. Serves the real dashboard HTML with
 * canned (clearly-labeled) API data for every Control Center endpoint so
 * the rendered UI can be screenshot at phone/tablet/desktop widths.
 * Preview only — no real data, no auth.
 */
import { dashboardHtml } from "/home/z/my-project/download/personal-automation-hub/src/dashboard-html.js";
import { createServer } from "node:http";

const now = new Date().toISOString();

const DATA = {
  "overview": {
    activePlans: 4, pendingPlans: 1, activeSchedules: 3, succeededRuns: 128,
    failedRuns: 6, memories: 42, openTasks: 7, activeGoals: 3, knowledgeDocs: 19,
    nextRun: { title: "Evening review", at: "2026-12-12T18:30:00Z" }
  },
  "ai/overview": {
    providers: { total: 5, healthy: 4, quotaExhausted: 1, circuitOpen: 0 },
    keys: { total: 7, valid: 4, invalid: 1, disabled: 1, quarantined: 0, untested: 1, rateLimitedNow: 1 },
    models: { total: 23, freeKnown: 6, unknownCost: 17 },
    usage: {
      today: { requests: 64, promptTokens: 41200, completionTokens: 9800, failures: 3, avgLatencyMs: 812 },
      month: { requests: 1290, promptTokens: 811000, completionTokens: 190400, failures: 41 }
    },
    failoversToday: 2,
    routing: { strategy: "free-first", autoRotationEnabled: true, preferFree: true, freeOnlyStrict: true, legacySecretActive: true },
    estimatedCost: null
  },
  "ai/health": {
    providers: [
      { id: "groq", display_name: "Groq", base_url: "https://api.groq.com/openai/v1", status: "ok", free_tier: "unknown", quota_state: "ok", circuit_state: "closed", keyCount: 3, healthyKeys: 2, kind: "openai" },
      { id: "custom-x", display_name: "Provider X", base_url: "https://provider-x.example.com/v1", status: "ok", free_tier: "free", quota_state: "ok", circuit_state: "closed", keyCount: 2, healthyKeys: 2, kind: "openai" },
      { id: "gemini", display_name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta", status: "unknown", free_tier: "free", quota_state: "ok", circuit_state: null, keyCount: 1, healthyKeys: 1, kind: "gemini_native" },
      { id: "kilo", display_name: "Kilo Gateway", base_url: "https://api.kilo.ai/v1", status: "degraded", free_tier: "paid", quota_state: "exhausted", circuit_state: "open", keyCount: 1, healthyKeys: 0, kind: "openai", daily_request_limit: 200, daily_token_limit: 50000 }
    ],
    keys: [
      { id: "crd_1", providerId: "groq", name: "Groq primary", maskedHint: "gsk_••••••••7x2p", status: "valid", enabled: true, priority: 10, lastUsedAt: now, lastTestedAt: now, lastError: null, requestCount: 512, errorCount: 4, avgLatencyMs: 640, rateLimitedUntil: null },
      { id: "crd_2", providerId: "custom-x", name: "PX free key", maskedHint: "px_••••••••kilo", status: "valid", enabled: true, priority: 20, lastUsedAt: now, lastTestedAt: now, lastError: null, requestCount: 233, errorCount: 1, avgLatencyMs: 710, rateLimitedUntil: null },
      { id: "crd_3", providerId: "kilo", name: "Kilo key", maskedHint: "kil_••••••••9ab", status: "rate_limited", enabled: true, priority: 30, lastUsedAt: now, lastTestedAt: now, lastError: "rate_limited", requestCount: 87, errorCount: 22, avgLatencyMs: 1180, rateLimitedUntil: "2026-12-13T00:00:00Z" }
    ],
    metrics: { totalKeys: 7, enabledKeys: 6, healthyKeys: 4, invalidKeys: 1, quarantinedKeys: 0, untestedKeys: 1, requestsToday: 64, promptTokensToday: 41200, completionTokensToday: 9800, failuresToday: 3, avgLatencyMs: 812, failoversToday: 2 }
  },
  "ai/routing": {
    autoRotationEnabled: true, strategy: "free-first", preferFree: true,
    dailySoftTokenLimit: 200000, dailyHardTokenLimit: 400000,
    nextEligibleKey: { name: "PX free key", providerId: "custom-x", maskedHint: "px_••••••••kilo", priority: 20 },
    legacySecretActive: true, freeOnlyStrict: true
  },
  "ai/keys": [
    { id: "crd_1", providerId: "groq", name: "Groq primary", maskedHint: "gsk_••••••••7x2p", status: "valid", enabled: true, priority: 10, requestCount: 512, errorCount: 4, lastUsedAt: now, model: "llama-3.3-70b-versatile" },
    { id: "crd_2", providerId: "custom-x", name: "PX free key", maskedHint: "px_••••••••kilo", status: "valid", enabled: true, priority: 20, requestCount: 233, errorCount: 1, lastUsedAt: now, model: "px-model-a" }
  ],
  "ai/models": {
    catalog: {
      groq: [{ model: "llama-3.3-70b-versatile", seenAt: now }, { model: "openai/gpt-oss-120b", seenAt: now }],
      "custom-x": [{ model: "px-model-a", seenAt: now }, { model: "openrouter/mini:free", seenAt: now }],
      gemini: [{ model: "gemini-2.0-flash", seenAt: now }]
    }
  },
  "ai/favorites": { favorites: [{ providerId: "custom-x", model: "px-model-a" }] },
  "ai/task-profiles": {
    providers: [
      { id: "groq", displayName: "Groq", freeTier: "unknown" },
      { id: "custom-x", displayName: "Provider X", freeTier: "free" },
      { id: "gemini", displayName: "Google Gemini", freeTier: "free" }
    ],
    profiles: [
      { label: "Normal chat", task: "chat", providerId: "custom-x", model: "px-model-a", fallbackModels: [], freeOnly: true, maxTokens: 1024, temperature: 0.4, timeoutMs: null, updatedAt: now },
      { label: "Research", task: "research", providerId: null, model: null, fallbackModels: [], freeOnly: false, maxTokens: null, temperature: null, timeoutMs: null, updatedAt: null },
      { label: "Coding", task: "coding", providerId: null, model: null, fallbackModels: [], freeOnly: false, maxTokens: null, temperature: null, timeoutMs: null, updatedAt: null }
    ]
  },
  "ai/multi-model": { config: { enabled: true, maxModels: 2, maxRounds: 1, maxTokens: 12000, timeoutMs: 60000, updatedAt: now, defaults: false } },
  "ai/logs": {
    rows: [
      { id: "ue1", createdAt: now, purpose: "chat", providerId: "custom-x", model: "px-model-a", promptTokens: 210, completionTokens: 80, totalTokens: 290, latencyMs: 640, success: true, errorKind: null, credentialName: "PX free key", maskedHint: "px_••••kilo" },
      { id: "ue2", createdAt: now, purpose: "research", providerId: "groq", model: "llama-3.3-70b-versatile", promptTokens: 3200, completionTokens: 900, totalTokens: 4100, latencyMs: 2140, success: false, errorKind: "rate_limited", credentialName: "Groq primary", maskedHint: "gsk_•••7x2p" }
    ],
    total: 2, page: 1, pages: 1
  },
  "usage": { today: { requests: 64, promptTokens: 41200, completionTokens: 9800, failures: 3 }, month: { requests: 1290, promptTokens: 811000, completionTokens: 190400, failures: 41 } }
};

const PORT = 8917;
createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/dashboard/api/")) {
    const section = url.pathname.slice("/dashboard/api/".length);
    const data = DATA[section];
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: true, data: data ?? {}, error: null }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(dashboardHtml(true));
}).listen(PORT, () => console.log(`preview on http://localhost:${PORT}/dashboard`));
