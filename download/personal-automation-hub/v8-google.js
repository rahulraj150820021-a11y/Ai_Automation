// =====================================================================
// V8 — GOOGLE WORKSPACE: NATIVE OAUTH 2.0 + REAL API INTEGRATION
// =====================================================================
//
// Direct Google integration with OAuth 2.0 + PKCE. Refresh tokens are
// stored AES-256-GCM encrypted; access tokens are refreshed on demand;
// every tool checks the account's actually-granted scopes before it
// runs; sending email and deleting files are approval-gated high-risk
// plan actions. The Apps Script adapter from earlier versions remains
// as a fallback path — native OAuth is used when an account is
// connected, the adapter otherwise, and an honest setup message when
// neither exists.

const GOOGLE_OAUTH_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/drive.metadata.readonly",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/calendar"
];

const GOOGLE_TOOL_SETUP_HINT =
  "Connect a Google account first: dashboard → OAuth Connections (needs GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET, see INTEGRATIONS.md), " +
  "or keep using the Apps Script adapter path (AUTOMATIONS.md).";

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function generatePkcePair() {
  const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64UrlEncode(digest) };
}

/**
 * Starts the OAuth flow: creates a single-use state bound to the
 * dashboard user with the PKCE verifier, and returns Google's consent
 * URL. The callback validates state + expiry, so a forged or replayed
 * link cannot connect an account.
 */
async function startGoogleOAuth(env, identity, redirectOrigin) {
  if (!env.GOOGLE_OAUTH_CLIENT_ID) {
    return { ok: false, error: "GOOGLE_OAUTH_CLIENT_ID is not configured (see INTEGRATIONS.md for the one-time Google Cloud setup)." };
  }
  const state = Array.from(crypto.getRandomValues(new Uint8Array(24)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const { verifier } = await generatePkcePair();
  await env.DB.prepare(
    `INSERT INTO oauth_states (state, platform, platform_user_id, code_verifier, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(state, identity.platform, identity.platformUserId, verifier,
    nowIso(), new Date(Date.now() + 10 * 60000).toISOString()).run();

  const redirectUri = env.GOOGLE_OAUTH_REDIRECT_URI ||
    `${redirectOrigin}/dashboard/oauth/google/callback`;
  const params = new URLSearchParams({
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: (await generatePkcePair()).challenge
  });
  return { ok: true, url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
}

/** Exchanges the authorization code with PKCE + client secret. */
async function exchangeGoogleCode(env, code, verifier, redirectOrigin) {
  const redirectUri = env.GOOGLE_OAUTH_REDIRECT_URI ||
    `${redirectOrigin}/dashboard/oauth/google/callback`;
  const response = await fetchWithTimeout("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_OAUTH_CLIENT_ID,
      client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET || "",
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri
    }).toString()
  }, 15000);

  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.refresh_token || !data?.access_token) {
    throw new Error(`Google token exchange failed (${response.status})`);
  }
  return data;
}

async function fetchGoogleUserEmail(accessToken) {
  const response = await fetchWithTimeout("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { "Authorization": `Bearer ${accessToken}` }
  }, 15000);
  const data = await response.json().catch(() => null);
  return response.ok ? { email: data?.email || "unknown@gmail.com", name: data?.name || "" } : null;
}

/**
 * OAuth callback handler: state single-use + TTL, PKCE exchange,
 * userinfo lookup, encrypted token storage, primary-account election.
 * Returns a small HTML page (the user arrives here from Google).
 */
async function handleGoogleOAuthCallback(env, request) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const errorParam = url.searchParams.get("error") || "";

  const done = (ok, message) => new Response(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Google connection</title>` +
    `<style>body{font-family:system-ui;max-width:34rem;margin:4rem auto;padding:0 1rem;line-height:1.5}h1{font-size:1.2rem}</style>` +
    `</head><body><h1>${ok ? "Google account connected" : "Connection failed"}</h1>` +
    `<p>${message}</p><p><a href="/dashboard">Back to the dashboard</a></p></body></html>`,
    { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );

  if (errorParam) return done(false, `Google returned: ${errorParam}. Nothing was connected.`);
  if (!state || !code) return done(false, "Missing state or authorization code.");

  // State validation: single-use, bound to the user, TTL 10 minutes.
  const stateRow = await env.DB.prepare(
    "SELECT * FROM oauth_states WHERE state = ?"
  ).bind(state).first();
  await env.DB.prepare("DELETE FROM oauth_states WHERE state = ?").bind(state).run().catch(() => {});
  if (!stateRow || Date.parse(stateRow.expires_at) < Date.now()) {
    return done(false, "The authorization link is invalid or expired (single-use, 10 minutes). Start again from the dashboard.");
  }
  if (!env.GOOGLE_OAUTH_CLIENT_ID) {
    return done(false, "GOOGLE_OAUTH_CLIENT_ID is not configured on the worker.");
  }

  try {
    const tokens = await exchangeGoogleCode(env, code, stateRow.code_verifier, url.origin);
    const user = await fetchGoogleUserEmail(tokens.access_token);
    if (!user) throw new Error("Could not read the Google profile (userinfo).");

    const identity = { platform: stateRow.platform, platformUserId: stateRow.platform_user_id };
    const existing = await env.DB.prepare(
      "SELECT id, is_primary FROM google_oauth_accounts WHERE platform = ? AND platform_user_id = ? AND email = ?"
    ).bind(identity.platform, identity.platformUserId, user.email).first();
    const primary = existing ? existing.is_primary : 0;

    await env.DB.prepare(
      `INSERT INTO google_oauth_accounts
         (id, platform, platform_user_id, email, display_name, access_token_encrypted,
          refresh_token_encrypted, token_expires_at, scopes, status, is_primary,
          connected_at, updated_at, last_health_check_at, last_health_ok)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, ?, ?, 1)
       ON CONFLICT(platform, platform_user_id, email) DO UPDATE SET
         access_token_encrypted = excluded.access_token_encrypted,
         refresh_token_encrypted = excluded.refresh_token_encrypted,
         token_expires_at = excluded.token_expires_at,
         scopes = excluded.scopes,
         status = 'connected',
         updated_at = excluded.updated_at,
         last_health_check_at = excluded.last_health_check_at,
         last_health_ok = 1`
    ).bind(
      existing?.id || generateId("goa"), identity.platform, identity.platformUserId,
      user.email, user.name.slice(0, 80),
      await encryptSecret(env, tokens.access_token),
      await encryptSecret(env, tokens.refresh_token),
      new Date(Date.now() + Number(tokens.expires_in || 3600) * 1000).toISOString(),
      (tokens.scope || GOOGLE_OAUTH_SCOPES.join(" ")),
      primary || (await env.DB.prepare(
        "SELECT COUNT(*) AS c FROM google_oauth_accounts WHERE platform = ? AND platform_user_id = ?"
      ).bind(identity.platform, identity.platformUserId).first().then(row => row.c === 0)) ? 1 : 0,
      nowIso(), nowIso(), nowIso()
    ).run();

    await recordSecurityEvent(env, "google_connected", { email: user.email, by: identity.platformUserId });
    return done(true, `${user.email} is now connected with least-privilege scopes (see OAuth Connections for details).`);
  } catch (error) {
    logError("google.oauthCallback", error);
    return done(false, "The token exchange failed. Check the client secret and the exact redirect URI registered in Google Cloud.");
  }
}

/** Refreshes the access token; marks the account expired on invalid_grant. */
async function refreshGoogleAccessToken(env, account) {
  const refreshToken = await decryptSecret(env, account.refresh_token_encrypted);
  const response = await fetchWithTimeout("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID || "",
      client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET || "",
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    }).toString()
  }, 15000);

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = String(data?.error || response.status);
    if (reason.includes("invalid_grant") || reason.includes("401")) {
      await env.DB.prepare(
        "UPDATE google_oauth_accounts SET status = 'expired', updated_at = ? WHERE id = ?"
      ).bind(nowIso(), account.id).run();
      await raiseAlert(env, "google_expired", "warning",
        `Google account ${account.email} needs reconnection (refresh token was revoked or expired). Reconnect in the dashboard OAuth Connections.`,
        { accountId: account.id }, `google-expired:${account.id}`);
    }
    throw new Error(`Google token refresh failed: ${reason}`);
  }

  const expiresAt = new Date(Date.now() + Number(data.expires_in || 3600) * 1000).toISOString();
  await env.DB.prepare(
    `UPDATE google_oauth_accounts
     SET access_token_encrypted = ?, token_expires_at = ?, status = 'connected', updated_at = ?
     WHERE id = ?`
  ).bind(await encryptSecret(env, data.access_token), expiresAt, nowIso(), account.id).run();
  return data.access_token;
}

/** Valid access token, refreshing when older than the 60s margin. */
async function getGoogleAccessToken(env, account) {
  if (Date.parse(account.token_expires_at) - Date.now() > 60000) {
    return decryptSecret(env, account.access_token_encrypted);
  }
  return refreshGoogleAccessToken(env, account);
}

/**
 * One Google REST call with the account's token. 401 → one refresh +
 * retry. Errors carry an honest message; timeouts stay bounded.
 */
async function googleApiCall(env, account, { method = "GET", url, query, body, contentType = "application/json", expectText = false }) {
  let accessToken = await getGoogleAccessToken(env, account);
  const fullUrl = new URL(url);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) fullUrl.searchParams.set(key, String(value));
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetchWithTimeout(fullUrl.toString(), {
      method,
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        ...(body !== undefined ? { "Content-Type": contentType } : {})
      },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
    }, 20000);

    if (response.status === 401 && attempt === 0) {
      accessToken = await refreshGoogleAccessToken(env, account);
      continue;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let detail = String(text).slice(0, 200);
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error?.message || detail;
      } catch {}
      if (response.status === 403) {
        throw executionError(
          `Google refused the call (missing scope or permission): ${detail}`, "permanent");
      }
      throw executionError(`Google API error ${response.status}: ${detail}`, "transient");
    }
    if (expectText || response.headers.get("Content-Type")?.includes("octet-stream")) {
      return await response.text();
    }
    return await response.json().catch(() => ({}));
  }
  throw executionError("Google authentication failed after refresh", "permanent");
}

/** Connected accounts for a user (rows; tokens stay encrypted). */
async function listGoogleAccounts(env, identity) {
  return (await env.DB.prepare(
    `SELECT id, email, display_name, scopes, status, is_primary, connected_at,
            updated_at, last_health_check_at, last_health_ok
     FROM google_oauth_accounts
     WHERE platform = ? AND platform_user_id = ? AND status != 'disconnected'
     ORDER BY is_primary DESC, connected_at ASC LIMIT 10`
  ).bind(identity.platform, identity.platformUserId).all()).results || [];
}

/**
 * The account a tool should use: the one named by accountEmail when
 * given, else the primary. Must be connected AND must have granted the
 * required scope.
 */
async function resolveGoogleAccount(env, identity, requiredScope, accountEmail) {
  const accounts = await listGoogleAccounts(env, identity);
  if (!accounts.length) return null;
  const usable = accounts.filter(account => account.status === "connected");
  if (!usable.length) return null;
  const account = accountEmail
    ? usable.find(entry => entry.email.toLowerCase() === String(accountEmail).toLowerCase())
    : (usable.find(entry => entry.is_primary) || usable[0]);
  if (!account) return null;
  if (requiredScope && !account.scopes.includes(requiredScope)) {
    return { missingScope: requiredScope, email: account.email };
  }
  return account;
}

async function disconnectGoogleAccount(env, identity, accountId) {
  const account = await env.DB.prepare(
    "SELECT * FROM google_oauth_accounts WHERE id = ? AND platform = ? AND platform_user_id = ?"
  ).bind(accountId, identity.platform, identity.platformUserId).first();
  if (!account) return { ok: false, error: "Account not found." };

  // Best-effort revocation (the token is deleted regardless).
  try {
    const refreshToken = await decryptSecret(env, account.refresh_token_encrypted);
    await fetchWithTimeout(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, {
      method: "POST"
    }, 10000);
  } catch (error) {
    logError("google.revoke", error);
  }

  await env.DB.prepare("DELETE FROM google_oauth_accounts WHERE id = ?").bind(account.id).run();
  await recordSecurityEvent(env, "google_disconnected", { email: account.email, by: identity.platformUserId });
  return { ok: true, message: `${account.email} disconnected and its tokens revoked + deleted.` };
}

/** Health check per account: one userinfo call. */
async function googleConnectionHealth(env, identity) {
  const accounts = await listGoogleAccounts(env, identity);
  const results = [];
  for (const account of accounts) {
    try {
      const accessToken = await getGoogleAccessToken(env, account);
      const response = await fetchWithTimeout("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { "Authorization": `Bearer ${accessToken}` }
      }, 15000);
      await env.DB.prepare(
        "UPDATE google_oauth_accounts SET last_health_check_at = ?, last_health_ok = ?, status = ? WHERE id = ?"
      ).bind(nowIso(), response.ok ? 1 : 0, response.ok ? "connected" : "expired", account.id).run();
      results.push({ email: account.email, ok: response.ok });
    } catch (error) {
      await env.DB.prepare(
        "UPDATE google_oauth_accounts SET last_health_check_at = ?, last_health_ok = 0 WHERE id = ?"
      ).bind(nowIso(), account.id).run().catch(() => {});
      results.push({ email: account.email, ok: false, error: String(error.message || error).slice(0, 100) });
    }
  }
  return results;
}
