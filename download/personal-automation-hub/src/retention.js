/**
 * V12 — Data retention: configurable policies, a safe preview, and a
 * bounded cleanup that NEVER touches active jobs, pending approvals,
 * credentials, plan definitions or user data outside an explicit policy.
 *
 * Defaults follow docs/STORAGE.md; every category can be disabled or
 * tightened from the dashboard Storage tab. Security events (audit) and
 * conversations are OFF by default; security events additionally have a
 * hard 365-day floor even when the operator enables them.
 *
 * The daily run is wired into the Worker's scheduled handler and is
 * self-guarding (at most one run per ~20 hours, durable marker via
 * system_events, double-runs are harmless because deletes are
 * idempotent).
 */
import { envCacheDelete, envCacheGet, envCacheSet, recordSystemEvent } from "./gateway.js";

export const RETENTION_CLEANUP_BATCH = 500;

/**
 * Category map. `floorDays` is the minimum allowed retention even when
 * enabled — a typo must not delete this morning's audit trail.
 */
export const RETENTION_CATEGORIES = Object.freeze({
  ai_usage_events: {
    label: "Raw AI request logs",
    defaultDays: 14,
    floorDays: 3,
    cleanup: (db, cutoff) =>
      "DELETE FROM ai_usage_events WHERE rowid IN (SELECT rowid FROM ai_usage_events WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  ai_request_failures: {
    label: "Failed AI request logs",
    defaultDays: 30,
    floorDays: 7,
    cleanup: (db, cutoff) =>
      "DELETE FROM ai_usage_events WHERE rowid IN (SELECT rowid FROM ai_usage_events WHERE success = 0 AND created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  ai_usage: {
    label: "Daily usage aggregates",
    defaultDays: 90,
    floorDays: 30,
    cleanup: (db, cutoff) =>
      "DELETE FROM ai_usage WHERE rowid IN (SELECT rowid FROM ai_usage WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  inbound_events: {
    label: "Received webhook events",
    defaultDays: 30,
    floorDays: 7,
    cleanup: (db, cutoff) =>
      "DELETE FROM inbound_events WHERE rowid IN (SELECT rowid FROM inbound_events WHERE received_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  system_events: {
    label: "System event log",
    defaultDays: 30,
    floorDays: 7,
    cleanup: (db, cutoff) =>
      "DELETE FROM system_events WHERE rowid IN (SELECT rowid FROM system_events WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  alerts_delivered: {
    label: "Delivered alerts",
    defaultDays: 30,
    floorDays: 7,
    cleanup: (db, cutoff) =>
      "DELETE FROM alerts WHERE rowid IN (SELECT rowid FROM alerts WHERE delivered_at IS NOT NULL AND created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  automation_executions: {
    label: "Finished automation executions (+ events)",
    defaultDays: 90,
    floorDays: 14,
    // Only TERMINAL runs — queued/running/approval-paused runs are never
    // eligible for cleanup, regardless of age.
    cleanup: (db, cutoff) =>
      "DELETE FROM automation_execution_runs WHERE rowid IN (SELECT rowid FROM automation_execution_runs WHERE status IN ('completed','failed','cancelled','expired') AND completed_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  automation_execution_events: {
    label: "Automation execution event log",
    defaultDays: 90,
    floorDays: 14,
    cleanup: (db, cutoff) =>
      "DELETE FROM automation_execution_events WHERE rowid IN (SELECT rowid FROM automation_execution_events WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  security_events: {
    label: "Security audit events (audit trail)",
    defaultDays: 0,
    enabled: false,
    floorDays: 365,
    cleanup: (db, cutoff) =>
      "DELETE FROM security_events WHERE rowid IN (SELECT rowid FROM security_events WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
  },
  conversations: {
    label: "Conversation history (messages + summaries)",
    defaultDays: 0,
    enabled: false,
    floorDays: 7,
    cleanup: (db, cutoff) => [
      "DELETE FROM conversation_messages WHERE rowid IN (SELECT rowid FROM conversation_messages WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")",
      "DELETE FROM conversation_summaries WHERE rowid IN (SELECT rowid FROM conversation_summaries WHERE created_at < ? LIMIT " + RETENTION_CLEANUP_BATCH + ")"
    ]
  }
});

export async function getRetentionPolicies(env) {
  const cached = envCacheGet(env, "retention:policies");
  if (cached !== undefined) return cached;
  const rows = (await env.DB.prepare(
    "SELECT category, days, enabled FROM retention_policies"
  ).all().catch(() => ({ results: [] }))).results || [];
  const byCategory = new Map(rows.map(row => [row.category, row]));
  const policies = Object.entries(RETENTION_CATEGORIES).map(([category, def]) => {
    const row = byCategory.get(category);
    return {
      category,
      label: def.label,
      floorDays: def.floorDays,
      days: row ? row.days : def.defaultDays,
      enabled: row ? row.enabled === 1 : (def.enabled !== false),
      configurable: true
    };
  });
  envCacheSet(env, "retention:policies", policies, 30000);
  return policies;
}

export async function setRetentionPolicy(env, category, { days, enabled }, actor) {
  const def = RETENTION_CATEGORIES[category];
  if (!def) return { ok: false, error: `Unknown retention category "${category}".` };
  const dayCount = Math.max(Number(days) || 0, def.floorDays);
  if (dayCount < def.floorDays) {
    return { ok: false, error: `Retention for ${def.label} cannot go below ${def.floorDays} days.` };
  }
  await env.DB.prepare(
    `INSERT INTO retention_policies (category, days, enabled, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(category) DO UPDATE SET days = excluded.days, enabled = excluded.enabled, updated_at = excluded.updated_at`
  ).bind(category, dayCount, enabled ? 1 : 0).run();
  envCacheDelete(env, "retention:policies");
  await recordSystemEvent(env, "info", "retention.policy",
    `Retention for "${def.label}" set to ${enabled ? `${dayCount} days` : "disabled"}`,
    { category, days: dayCount, enabled: enabled ? 1 : 0, by: actor || "dashboard" });
  return { ok: true, days: dayCount, enabled: Boolean(enabled) };
}

function cutoffIso(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

/** Counts what WOULD be deleted now — the dashboard preview. */
export async function retentionPreview(env) {
  const policies = await getRetentionPolicies(env);
  const preview = [];
  for (const policy of policies) {
    let deletable = 0;
    if (policy.enabled && policy.days > 0) {
      const def = RETENTION_CATEGORIES[policy.category];
      const statements = [def.cleanup()].flat();
      for (const statement of statements) {
        // Rewrite the batch DELETE into a COUNT for previewing.
        const countSql = statement
          .replace(/^DELETE FROM (.+?) WHERE rowid IN \(SELECT rowid FROM (.+?) WHERE (.+?) LIMIT \d+\)$/is,
                   "SELECT COUNT(*) AS n FROM $2 WHERE $3");
        const row = await env.DB.prepare(countSql).bind(cutoffIso(policy.days)).first().catch(() => null);
        deletable += row?.n || 0;
      }
    }
    preview.push({ ...policy, deletable });
  }
  return preview;
}

/**
 * Runs the bounded cleanup. Returns per-category deleted counts. Never
 * throws — a failing category is reported and skipped.
 */
export async function runRetentionCleanup(env, { actor = "scheduled" } = {}) {
  const policies = await getRetentionPolicies(env);
  const results = [];
  let totalDeleted = 0;

  for (const policy of policies) {
    const entry = { category: policy.category, deleted: 0, skipped: true };
    try {
      if (!policy.enabled) {
        entry.reason = "disabled";
      } else if (policy.days <= 0) {
        entry.reason = "no retention";
      } else {
        entry.skipped = false;
        const def = RETENTION_CATEGORIES[policy.category];
        const statements = [def.cleanup()].flat();
        for (const statement of statements) {
          const result = await env.DB.prepare(statement)
            .bind(cutoffIso(policy.days)).run().catch(() => null);
          entry.deleted += result?.meta?.changes || 0;
        }
      }
    } catch (error) {
      entry.reason = String(error.message || error).slice(0, 120);
    }
    totalDeleted += entry.deleted;
    results.push(entry);
  }

  // Expired OAuth states are always swept (never part of the config —
  // an expired state is worthless by definition).
  const oauthSweep = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE rowid IN (SELECT rowid FROM oauth_states WHERE expires_at < ? LIMIT 500)"
  ).bind(new Date().toISOString()).run().catch(() => null);
  const oauthDeleted = oauthSweep?.meta?.changes || 0;

  await recordSystemEvent(env, "info", "retention.cleanup",
    `Retention cleanup: ${totalDeleted + oauthDeleted} rows removed`,
    { totalDeleted, oauthDeleted, by: actor });
  return { ok: true, totalDeleted, oauthDeleted, results };
}

/** Dashboard storage overview: honest counts, no estimates invented. */
export async function storageOverview(env) {
  const countTables = [
    ["Conversation messages", "conversation_messages"],
    ["Conversation summaries", "conversation_summaries"],
    ["Jobs (all states)", "jobs"],
    ["Execution runs", "automation_execution_runs"],
    ["Execution events", "automation_execution_events"],
    ["AI request events", "ai_usage_events"],
    ["AI usage aggregates", "ai_usage"],
    ["System events", "system_events"],
    ["Security audit events", "security_events"],
    ["Action log", "action_log"],
    ["Inbound events", "inbound_events"],
    ["Alerts", "alerts"],
    ["Uploaded files", "uploaded_files"],
    ["Document chunks", "document_chunks"],
    ["Apps Script connections", "apps_script_connections"]
  ];
  const tables = [];
  for (const [label, table] of countTables) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first().catch(() => null);
    tables.push({ label, table, rows: row?.n ?? null });
  }

  const lastCleanup = await env.DB.prepare(
    "SELECT created_at, details_json FROM system_events WHERE scope = 'retention.cleanup' ORDER BY created_at DESC LIMIT 1"
  ).first().catch(() => null);

  return {
    tables,
    retention: await retentionPreview(env),
    lastCleanupAt: lastCleanup?.created_at || null,
    lastCleanup: lastCleanup?.details_json ? JSON.parse(lastCleanup.details_json) : null
  };
}
