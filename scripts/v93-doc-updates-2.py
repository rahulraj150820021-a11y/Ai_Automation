#!/usr/bin/env python3
"""v9.3 doc updates, part 2: new sections + suite row + header."""
BASE = "/home/z/my-project/download/personal-automation-hub/"

def patch(path, pairs):
    p = BASE + path
    s = open(p).read()
    for old, new in pairs:
        assert old in s, f"MISSING in {path}: {old[:70]!r}"
        s = s.replace(old, new)
    open(p, "w").write(s)
    print(f"patched {path}")

# ---- SECURITY_AUDIT.md: v9.3 section after the v9.2 section's last bullet ----
patch("docs/SECURITY_AUDIT.md", [
    ("""- **Cost-aware routing** is operator-scoped (dashboard-only, audit-logged via""",
     """- **Cost-aware routing** is operator-scoped (dashboard-only, audit-logged via"""),
])
s = open(BASE + "docs/SECURITY_AUDIT.md").read()
if "## v9.3 additions" not in s:
    s = s.rstrip("\n") + """

## v9.3 additions (encryption-key rotation, completed)

- **Fixed (HIGH, latent):** `decryptSecretWithKey` ignored its `encryptionKey`
  argument and always derived the AES key from `AI_CREDENTIAL_ENCRYPTION_KEY`,
  so the documented previous-key fallback was dead code — following the
  SECURITY.md rotation procedure would have made every stored API key
  unreadable after the deploy. The function now derives the key from the
  secret it is given (cached per secret). Regression test reproduces the
  exact defect (v9.3-tests, "decryptSecretWithKey honors its explicit key
  argument").
- **Re-encryption migration** (`reencryptAllCredentials`): completes a
  rotation by rewriting every stored key with the current key. Operator-only
  (dashboard `ai/keys/reencrypt` with operator + CSRF + confirm, or the
  `/rotate_keys confirm` Telegram command); audited via
  `ai_provider_audit` (`credentials_reencrypted` with total/migrated/
  unchanged/failed counts); idempotent; rows neither key can decrypt are
  reported with their id/name/reason and left untouched — never deleted,
  and no plaintext ever leaves the encryption boundary (results report
  counts only). 25 checks in `v9.3-tests.mjs`.
"""
    open(BASE + "docs/SECURITY_AUDIT.md", "w").write(s)
    print("appended v9.3 section to SECURITY_AUDIT.md")

# ---- TESTING_REPORT.md: v9.3 suite row after the v9.2 row ----
patch("docs/TESTING_REPORT.md", [
    ("""browser actions (step validation, SSRF blocks, service client, registry tool, honest-off) |""",
     """browser actions (step validation, SSRF blocks, service client, registry tool, honest-off) |
| `v9.3-tests.mjs` | 25 | Encryption-key rotation: previous-key fallback (the fixed v9.2 defect regression), re-encryption migration (counts, plaintext preservation, audit row), idempotency, corrupt-envelope failure isolation (reported, never deleted), dashboard endpoint auth (operator 403, CSRF, confirm), `/rotate_keys` command (operator gate, usage vs confirm, honest failure listing, corrupt row untouched) |"""),
])

# ---- IMPLEMENTATION_STATUS.md: header + v9.3 note ----
patch("docs/IMPLEMENTATION_STATUS.md", [
    ("""# Implementation Status — v9.2

**Branch:** `feature/v9.2-partials` (from `main` @ `3563cec`)""",
     """# Implementation Status — v9.3

**Branch:** `feature/v9.3-key-rotation` (from `main` @ `6db215f`)"""),
    ("""All 25 master-prompt phases are implemented and locally verified. v9.2 closes the six
formerly-PARTIAL implementation requirements; what remains blocked is live deployment
verification only (Cloudflare credentials).""",
     """All 25 master-prompt phases are implemented and locally verified. v9.2 closes the six
formerly-PARTIAL implementation requirements; v9.3 completes encryption-key rotation
(fixes the dead previous-key fallback found in the v9.2 audit review and adds the
re-encryption migration, `/rotate_keys` command and dashboard endpoint). What remains
blocked is live deployment verification only (Cloudflare credentials).

**v9.3 changes (this session, all with dedicated tests):**

| Feature | Implementation | Tests |
|---|---|---|
| Encryption-key rotation fix + migration | `decryptSecretWithKey` now honors its key argument; `reencryptAllCredentials` in `src/gateway.js`; `/rotate_keys confirm` command (`src/commands.js`); `ai/keys/reencrypt` dashboard endpoint (operator + CSRF + confirm) | v9.3-tests (25 checks) |"""),
])

# ---- OPERATIONS_RUNBOOK.md: rotation procedure after 4c, before section 5 ----
patch("docs/OPERATIONS_RUNBOOK.md", [
    ("""## 5. Cron & queue verification""",
     """## 4d. Rotate the encryption key (v9.3, operator procedure)

When you need to change `AI_CREDENTIAL_ENCRYPTION_KEY`:

1. `npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS` — the OLD secret.
2. `npx wrangler secret put AI_CREDENTIAL_ENCRYPTION_KEY` — the NEW secret.
3. `npx wrangler deploy`.
4. Complete the rotation — re-encrypt every stored key with the new secret:
   `/rotate_keys confirm` in Telegram, or
   `POST /dashboard/api/ai/keys/reencrypt {"confirm": true}`.
   The reply reports total / re-encrypted / already-current / failed. A row
   neither key can decrypt is reported by name and left in place — re-enter
   that one key in the dashboard, it is not deleted.
5. Verify with `/ai_test`, then `npx wrangler secret delete
   AI_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS`.

Until step 4, keys decrypt via the previous-key fallback; after step 4 the
PREVIOUS secret is no longer needed. The migration is idempotent and audited
(`credentials_reencrypted` in the provider audit log).

## 5. Cron & queue verification"""),
])

print("ALL PART-2 DOCS PATCHED")
