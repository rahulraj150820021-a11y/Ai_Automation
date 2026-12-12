#!/usr/bin/env python3
"""Stage B: gateway hardening — free-only unknown-cost exclusion (3 paths),
SSRF validation for provider base URLs (add + runtime), provider pricing
classification, credential re-encryption tool."""

BASE = "/home/z/my-project/download/personal-automation-hub/"

def patch(path, pairs):
    p = BASE + path
    s = open(p).read()
    for old, new, what in pairs:
        assert old in s, f"MISSING in {path}: {what}"
        assert s.count(old) == 1, f"NON-UNIQUE in {path}: {what}"
        s = s.replace(old, new)
        print(f"  ok {path}: {what}")
    open(p, "w").write(s)

# ---------------------------------------------------------------- gateway.js
patch("src/gateway.js", [
    # 1. Task-profile free-only: unknown-cost must be excluded too
    (
        """    // Task-scoped free-only: a profile may refuse paid providers for
    // its task even when the global strict policy is off. Paid-class
    // providers are skipped; nothing is retried against them.
    if (profile?.freeOnly) {
      const provider = await getProviderById(env, credential.provider_id).catch(() => null);
      if (provider && provider.free_tier === "paid") {
        excludeIds.push(credential.id);
        continue;
      }
    }""",
        """    // Task-scoped free-only: a profile may refuse paid providers for
    // its task even when the global strict policy is off. Both paid AND
    // unknown-cost providers are skipped — unknown pricing is never
    // treated as free (v16).
    if (profile?.freeOnly) {
      const provider = await getProviderById(env, credential.provider_id).catch(() => null);
      if (provider && provider.free_tier !== "free") {
        excludeIds.push(credential.id);
        continue;
      }
    }""",
        "profile free-only excludes unknown",
    ),
    # 2. Global strict free-only: claim query
    (
        """  const strictFreeOnly = isFreeOnlyStrict(env);
  const freeOnlyClause = strictFreeOnly ? "AND (p.free_tier IS NULL OR p.free_tier != 'paid')" : "";""",
        """  const strictFreeOnly = isFreeOnlyStrict(env);
  // v16: strict free-only serves ONLY verified-free providers. Paid AND
  // unknown-cost rows are excluded — an unclassified provider is never
  // silently treated as free.
  const freeOnlyClause = strictFreeOnly ? "AND p.free_tier = 'free'" : "";""",
        "strict free-only claim clause",
    ),
    # 3. Global strict free-only: preview query
    (
        """    const freeOnlyClause = isFreeOnlyStrict(env)
      ? "AND (p.free_tier IS NULL OR p.free_tier != 'paid')" : "";""",
        """    const freeOnlyClause = isFreeOnlyStrict(env)
      ? "AND p.free_tier = 'free'" : "";""",
        "strict free-only preview clause",
    ),
    # 4. SSRF guard at request time (defense in depth: covers DB tampering)
    (
        """  const model = options.model ||
    credential.default_model ||
    (credential.provider_id === "groq" ? resolveGroqModel(env) : null);
  if (!model) {
    throw Object.assign(new Error("no model configured for this key"), { kind: "model_unavailable" });
  }

  const startedAt = Date.now();""",
        """  const model = options.model ||
    credential.default_model ||
    (credential.provider_id === "groq" ? resolveGroqModel(env) : null);
  if (!model) {
    throw Object.assign(new Error("no model configured for this key"), { kind: "model_unavailable" });
  }

  // v16 SSRF guard: the stored base URL must be https AND pass the
  // same validation as at registration (no IP literals, no private
  // hosts, no odd ports, no embedded credentials) — even if the row was
  // modified directly in D1.
  if (!/^https:\\/\\//.test(String(provider.base_url || "")) ||
      !isSafeProviderBaseUrl(provider.base_url)) {
    throw Object.assign(
      new Error("provider base URL rejected (SSRF protection)"),
      { kind: "provider_error" }
    );
  }

  const startedAt = Date.now();""",
        "runtime SSRF guard",
    ),
    # 5. import the guard from hardening.js
    (
        'import { emergencyStopMessage, enforceProviderQuota, getEmergencyStop } from "./hardening.js";',
        'import { emergencyStopMessage, enforceProviderQuota, getEmergencyStop, assertSafeExternalUrl } from "./hardening.js";',
        "hardening import",
    ),
    # 6. provider-kind-aware safe-URL helper (public wrapper, reused by the dashboard)
    (
        """/** One chat-completions call through a claimed credential. */""",
        """/** v16: a provider base URL must be https and pass the external-URL
 *  SSRF rules (no IP literals, private hosts, odd ports, embedded
 *  credentials). Shared by the dashboard registration and the request
 *  path so both always agree. */
export function isSafeProviderBaseUrl(rawUrl) {
  try {
    const url = assertSafeExternalUrl(rawUrl);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

/** One chat-completions call through a claimed credential. */""",
        "isSafeProviderBaseUrl helper",
    ),
])

# -------------------------------------------------------------- dashboard.js
patch("src/dashboard.js", [
    # 1. provider add: SSRF validation before insert
    (
        """      if (!/^[\\w -]{2,40}$/.test(name) || !/^https:\\/\\/[^\\s]+$/i.test(baseUrl) || baseUrl.length > 300) {
        return { status: 400, body: { ok: false, error: "A name (2-40 chars) and an https base URL are required." } };
      }""",
        """      if (!/^[\\w -]{2,40}$/.test(name) || !/^https:\\/\\/[^\\s]+$/i.test(baseUrl) || baseUrl.length > 300) {
        return { status: 400, body: { ok: false, error: "A name (2-40 chars) and an https base URL are required." } };
      }
      if (!isSafeProviderBaseUrl(baseUrl)) {
        return { status: 400, body: { ok: false, error: "Provider base URL rejected: https, no IP literals, no private hosts, no non-standard ports (SSRF protection)." } };
      }""",
        "provider add SSRF check",
    ),
    # 2. import isSafeProviderBaseUrl (gateway is already imported — extend one import)
    (
        'askGroq, clearTaskAssignment, getConversationModelPref, listConversationModelPrefs,',
        'askGroq, clearTaskAssignment, getConversationModelPref, isSafeProviderBaseUrl, listConversationModelPrefs,',
        "gateway import of isSafeProviderBaseUrl",
    ),
    # 3. operator-only: provider pricing classification
    (
        """    case "ai/providers": {
      const denied = requireOperator();
      if (denied) return denied;""",
        """    case "ai/providers/classify": {
      // v16: operator-declared pricing classification. Only values with
      // verified pricing evidence belong here; 'unknown' is honest and
      // excluded from free-only mode.
      const denied = requireOperator();
      if (denied) return denied;
      const providerId = String(body.providerId || "");
      const freeTier = String(body.freeTier || "");
      if (!/^[a-z0-9_-]{1,40}$/.test(providerId) ||
          !["free", "paid", "unknown"].includes(freeTier)) {
        return { status: 400, body: { ok: false, error: "providerId and freeTier (free|paid|unknown) are required." } };
      }
      const existing = await env.DB.prepare(
        "SELECT id, display_name FROM ai_providers WHERE id = ?"
      ).bind(providerId).first();
      if (!existing) {
        return { status: 404, body: { ok: false, error: "Provider not found." } };
      }
      await env.DB.prepare(
        "UPDATE ai_providers SET free_tier = ? WHERE id = ?"
      ).bind(freeTier, providerId).run();
      envCacheDelete(env, "ai:providers");
      await credentialAudit(env, "dashboard", "provider_classified", null, providerId,
        { freeTier, note: "operator-declared pricing classification" });
      return { status: 200, body: { ok: true, providerId, freeTier } };
    }
    case "ai/providers": {
      const denied = requireOperator();
      if (denied) return denied;""",
        "provider classify endpoint",
    ),
    # 4. operator-only: re-encrypt every credential with the current key
    (
        """    case "ai/providers/classify": {""",
        """    case "ai/credentials/reencrypt": {
      // v16: after rotating AI_CREDENTIAL_ENCRYPTION_KEY (with the old
      // key kept in AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS), re-encrypts
      // every stored credential with the CURRENT key so the previous
      // secret can be retired. Never returns key material.
      const denied = requireOperator();
      if (denied) return denied;
      if (!isEncryptionConfigured(env)) {
        return { status: 400, body: { ok: false, error: "AI_CREDENTIAL_ENCRYPTION_KEY is not configured." } };
      }
      const rows = (await env.DB.prepare(
        "SELECT id, encrypted_key FROM ai_api_credentials"
      ).all()).results || [];
      let reencrypted = 0;
      const failures = [];
      for (const row of rows) {
        try {
          const plaintext = await decryptSecret(env, row.encrypted_key);
          await env.DB.prepare(
            "UPDATE ai_api_credentials SET encrypted_key = ?, updated_at = ? WHERE id = ?"
          ).bind(await encryptSecret(env, plaintext), nowIso(), row.id).run();
          reencrypted += 1;
        } catch (error) {
          // Credential id only — no key material, no plaintext, ever.
          failures.push(row.id);
        }
      }
      await credentialAudit(env, "dashboard", "credentials_reencrypted", null, null,
        { reencrypted, failed: failures.length });
      return { status: 200, body: {
        ok: true, reencrypted,
        failed: failures.length,
        failedIds: failures,
        note: failures.length
          ? "Some credentials could not be decrypted with the current or previous key — replace them (they may be from an older lost secret)."
          : "All credentials now use the current key; AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS can be retired."
      } };
    }
    case "ai/providers/classify": {""",
        "re-encryption endpoint",
    ),
    # 5. imports for reencrypt (decryptSecret/encryptSecret/isEncryptionConfigured)
    (
        'askGroq, clearTaskAssignment, getConversationModelPref, isSafeProviderBaseUrl, listConversationModelPrefs,',
        'askGroq, clearTaskAssignment, decryptSecret, encryptSecret, getConversationModelPref, isEncryptionConfigured, isSafeProviderBaseUrl, listConversationModelPrefs,',
        "reencrypt imports",
    ),
])

print("STAGE B BACKEND COMPLETE")
