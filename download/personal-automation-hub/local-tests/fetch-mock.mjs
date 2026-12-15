export function jsonResponse(data, init = {}) {
  return new Response(JSON.stringify(data), {
    status: init.status || 200,
    headers: { "Content-Type": "application/json" }
  });
}

export const SUMMARY_REPLY =
  "Rolling summary: the user discussed automation topics, open tasks and preferences.";

const SUMMARY_MARKER = "rolling summary";

/**
 * Installs a mock global fetch that intercepts Groq, Telegram, Tavily,
 * WhatsApp Graph API and Drive-adapter calls and records every
 * request. Handlers can be swapped per test to simulate failures, rate
 * limits and timeouts. The mock honors AbortController signals so
 * timeout logic can be exercised.
 */
const APPS_SCRIPT_WINDOW_MS = 5 * 60 * 1000;

const APPS_SCRIPT_ACTIONS = {
  health: { description: "Connectivity and version check", risk: "low", data: () => ({ ok: true, version: "1.0.0-mock" }) },
  list_functions: {
    description: "List the functions this deployment offers", risk: "low",
    data: () => Object.entries(APPS_SCRIPT_ACTIONS)
      .filter(([name]) => name !== "list_functions" && name !== "health")
      .map(([action, def]) => ({ action, description: def.description, risk: def.risk }))
  },
  gmail_search: {
    description: "Search Gmail messages (read-only)", risk: "low",
    data: (args) => ({ results: [{ threadId: "t1", subject: "Mock " + String(args?.query || "").slice(0, 30), from: "a@b.c", date: "2026-12-12T00:00:00.000Z", snippet: "mock body" }] })
  },
  calendar_events: {
    description: "List calendar events", risk: "low",
    data: () => ({ events: [{ title: "Mock meeting", start: "2026-12-12T10:00:00.000Z", end: "2026-12-12T11:00:00.000Z" }] })
  },
  drive_search: { description: "Search Drive", risk: "low", data: () => ({ files: [{ name: "Mock doc", url: "https://example.com" }] }) },
  sheets_read: { description: "Read a sheet range", risk: "low", data: (args) => ({ values: [[String(args?.range || "A1"), "mock"]] }) },
  sheets_write: { description: "Append rows", risk: "medium", data: (args) => ({ appended: Array.isArray(args?.rows) ? args.rows.length : 0 }) },
  dangerous_delete: { description: "High-risk example", risk: "high", data: () => ({ deleted: true }) }
};

async function appsScriptHmacHex(secret, message) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Faithful default responder: verifies exactly like the .gs template. */
async function appsScriptRespond(deployment, options) {
  const envelope = (ok, payload) => jsonResponse(
    ok ? { ok: true, version: "1.0.0-mock", data: payload }
       : { ok: false, version: "1.0.0-mock", error: payload });
  let body;
  try {
    body = JSON.parse(String(options.body || "{}"));
  } catch {
    return envelope(false, { code: "bad_json", message: "payload is not JSON" });
  }
  if (String(options.body || "").length > 65536) {
    return envelope(false, { code: "payload_too_large", message: "payload too large" });
  }
  const ts = Number(body.ts) || 0;
  const windowMs = deployment.failMode === "staleWindow" ? -1 : APPS_SCRIPT_WINDOW_MS;
  if (Math.abs(Date.now() - ts) > windowMs) {
    return envelope(false, { code: "stale_timestamp", message: "timestamp outside the ±5 min window" });
  }
  if (deployment.failMode === "rejectReplay" && ts <= (deployment.lastSeenTs || 0)) {
    return envelope(false, { code: "replayed_request", message: "replayed request" });
  }
  deployment.lastSeenTs = Math.max(deployment.lastSeenTs || 0, ts);
  const args = (body.args && typeof body.args === "object") ? body.args : {};
  const expected = await appsScriptHmacHex(deployment.secret, `${body.ts}|${body.action}|${JSON.stringify(args)}`);
  if (expected !== String(body.sig || "")) {
    return jsonResponse({ ok: false, version: "1.0.0-mock", error: { code: "bad_signature", message: "signature mismatch" } }, { status: 200 });
  }
  if (!APPS_SCRIPT_ACTIONS[body.action] && !deployment.actions?.[body.action]) {
    return envelope(false, { code: "unknown_action", message: `action "${body.action}" is not registered` });
  }
  if (deployment.failMode === "timeout") {
    return new Promise(() => {}); // never resolves — the caller's timeout fires
  }
  if (deployment.failMode === "malformed") {
    return new Response("<html>not json</html>", { status: 200, headers: { "Content-Type": "text/html" } });
  }
  const action = APPS_SCRIPT_ACTIONS[body.action] || deployment.actions[body.action];
  return envelope(true, action.data(args));
}

export function installFetchMock() {
  const state = {
    groqChatCalls: [],
    groqModelsCalls: [],
    groqAudioCalls: [],
    groqSummaryCalls: [],
    telegramCalls: [],
    fileDownloads: [],
    ttsCalls: [],
    tavilyCalls: [],
    whatsappCalls: [],
    adapterCalls: [],
    providerCalls: [],
    googleCalls: [],
    integrationCalls: [],
    weatherCalls: [],
    searxngCalls: [],
    rendererCalls: [],
    nativeProviderCalls: [],
    appsScriptCalls: []
  };

  // Apps Script deployments: url -> { secret, actions, lastSeenTs, failMode }.
  // The default responder is an INDEPENDENT reimplementation of the
  // starter template's verifier (v12 protocol: HMAC over ts|action|args,
  // ±5 min window, monotonic replay guard, action allowlist).
  const appsScriptDeployments = new Map();

  let groqHandler = null;
  let telegramHandler = null;
  let tavilyHandler = null;
  let providerHandler = null;
  let fileHandler = null;
  let ttsHandler = null;
  let googleHandler = null;
  let integrationHandler = null;
  let searxngHandler = null;
  let rendererHandler = null;
  let nativeProviderHandler = null;
  let adapterHandler = null;
  let appsScriptHandler = null;
  let keylessSearchHandler = null;
  let catchAllHandler = null;
  const realFetch = globalThis.fetch;

  globalThis.fetch = (url, options = {}) => {
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
      if (options.signal) {
        if (options.signal.aborted) return onAbort();
        options.signal.addEventListener("abort", onAbort, { once: true });
      }

      (async () => {
        const href = String(url);

        // v20 generic catch-all handler: when a test sets it, it sees EVERY
        // request before the normal routes; returning a Response wins,
        // returning undefined falls through to the normal routes below.
        if (catchAllHandler) {
          const handled = await catchAllHandler(href, options);
          if (handled) return resolve(handled);
        }

        if (href.startsWith("https://api.groq.com/")) {
          // Multipart bodies (audio transcription) cannot be JSON.parsed.
          const isMultipart = typeof FormData !== "undefined" && options.body instanceof FormData;
          const body = isMultipart
            ? null
            : (options.body ? JSON.parse(options.body) : null);
          const isModelsRequest = options.method === "GET" || href.endsWith("/models");

          if (href.includes("/audio/transcriptions")) {
            state.groqAudioCalls.push({
              url: href,
              headers: options.headers || {},
              multipart: isMultipart
            });
            if (groqHandler) {
              const handled = await groqHandler(
                { url: href, isAudio: true, multipart: isMultipart, headers: options.headers || {} }, options
              );
              if (handled) return resolve(handled);
            }
            return resolve(jsonResponse({ text: "This is the transcribed text." }));
          }

          if (isModelsRequest) {
            state.groqModelsCalls.push({ url: href, headers: options.headers || {} });
            if (groqHandler) {
              const handled = await groqHandler(
                { url: href, body: null, isModels: true, headers: options.headers || {} }, options
              );
              if (handled) return resolve(handled);
            }
            return resolve(jsonResponse({
              data: [
                { id: "openai/gpt-oss-120b" },
                { id: "llama-3.3-70b-versatile" }
              ]
            }));
          }

          const isSummary = Boolean(body.messages?.[0]?.content?.includes(SUMMARY_MARKER));
          const record = { url: href, body, isSummary, headers: options.headers || {} };
          if (isSummary) state.groqSummaryCalls.push(record);
          else state.groqChatCalls.push(record);

          if (groqHandler) return resolve(await groqHandler(record, options));
          if (isSummary) {
            return resolve(jsonResponse({
              choices: [{ message: { content: SUMMARY_REPLY } }],
              usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 }
            }));
          }
          return resolve(jsonResponse({
            choices: [{ message: { content: `Groq reply #${state.groqChatCalls.length}` } }],
            usage: { prompt_tokens: 120, completion_tokens: 60, total_tokens: 180 }
          }));
        }

        if (href.startsWith("https://api.telegram.org/file/bot")) {
          state.fileDownloads.push({ url: href });
          if (fileHandler) {
            const handled = await fileHandler(href, options);
            if (handled) return resolve(handled);
          }
          return resolve(new Response(
            new Uint8Array([0x4f, 0x47, 0x47, 0x2c, 0x66, 0x61, 0x6b, 0x65, 0x61, 0x75, 0x64, 0x69, 0x6f]),
            { status: 200, headers: { "Content-Type": "audio/ogg" } }
          ));
        }

        if (href.startsWith("https://api.telegram.org/")) {
          const body = typeof options.body === "string"
            ? JSON.parse(options.body)
            : (options.body ? { multipart: true } : null);
          state.telegramCalls.push({ url: href, body });
          if (telegramHandler) {
            return resolve(await telegramHandler(state.telegramCalls.at(-1), options));
          }
          if (href.endsWith("/getFile")) {
            return resolve(jsonResponse({
              ok: true,
              result: { file_id: body.file_id, file_path: "voice/file-1.ogg", file_size: 1234 }
            }));
          }
          return resolve(jsonResponse({ ok: true }));
        }

        if (href.startsWith("https://api.tavily.com/")) {
          state.tavilyCalls.push({
            url: href,
            body: options.body ? JSON.parse(options.body) : null
          });
          if (tavilyHandler) {
            return resolve(await tavilyHandler(state.tavilyCalls.at(-1), options));
          }
          return resolve(jsonResponse({
            results: [
              {
                title: "Tavily result one",
                url: "https://example.com/one",
                content: "First result content about the topic.",
                published_date: "2026-12-01"
              },
              {
                title: "Tavily result two",
                url: "https://example.com/two",
                content: "Second result content.",
                published_date: "2026-12-05"
              }
            ]
          }));
        }

        if (href.startsWith("https://graph.facebook.com/")) {
          state.whatsappCalls.push({
            url: href,
            body: options.body ? JSON.parse(options.body) : null
          });
          return resolve(jsonResponse({ messages: [{ id: "wamid.out.1" }] }));
        }

        // Google OAuth + Google API surface (v8).
        if (href.startsWith("https://script.google.com/")) {
          state.appsScriptCalls.push({ url: href, method: options.method || "POST", options });
          const deployment = appsScriptDeployments.get(href);
          if (!deployment) {
            return resolve(jsonResponse({ ok: false, error: { code: "deployment_not_found", message: "no mock deployment at this URL" } }, { status: 404 }));
          }
          if (appsScriptHandler) {
            const handled = appsScriptHandler(href, options, deployment);
            if (handled) return resolve(handled);
          }
          return resolve(appsScriptRespond(deployment, options));
        }

        if (href.startsWith("https://tasks.googleapis.com/") ||
            href.startsWith("https://oauth2.googleapis.com/") ||
            href.startsWith("https://www.googleapis.com/oauth2/v3/userinfo") ||
            href.startsWith("https://gmail.googleapis.com/") ||
            href.startsWith("https://www.googleapis.com/drive/") ||
            href.startsWith("https://www.googleapis.com/calendar/") ||
            href.startsWith("https://www.googleapis.com/upload/drive/") ||
            href.startsWith("https://sheets.googleapis.com/") ||
            href.startsWith("https://docs.googleapis.com/") ||
            href.startsWith("https://accounts.google.com/")) {
          state.googleCalls.push({ url: href, method: options.method || "GET", options });
          if (googleHandler) {
            const handled = googleHandler(href, options);
            if (handled) return resolve(handled);
          }
          if (href.includes("/token")) return resolve(jsonResponse({
            access_token: "ga-new-access", refresh_token: "ga-refresh",
            expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive.metadata.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/calendar"
          }));
          if (href.includes("userinfo")) return resolve(jsonResponse({
            email: "me@gmail.com", name: "Test User"
          }));
          return resolve(jsonResponse({}));
        }

        // Generic integrations: GitHub, Notion, Todoist, Slack (v8).
        if (href.startsWith("https://api.github.com/") ||
            href.startsWith("https://api.notion.com/") ||
            href.startsWith("https://api.todoist.com/") ||
            href.startsWith("https://slack.com/")) {
          state.integrationCalls.push({ url: href, method: options.method || "GET", options });
          if (integrationHandler) {
            const handled = integrationHandler(href, options);
            if (handled) return resolve(handled);
          }
          return resolve(jsonResponse({}));
        }

        // SearXNG (self-hosted search, v9).
        if (href.startsWith("https://searxng.example.com/")) {
          state.searxngCalls.push({ url: href });
          if (searxngHandler) {
            const handled = searxngHandler(href, options);
            if (handled) return resolve(handled);
          }
          return resolve(jsonResponse({
            results: [
              { title: "SearXNG result one", url: "https://example.com/one", content: "First snippet about the query.", engine: "google", score: 1 },
              { title: "SearXNG result two", url: "https://example.com/two", content: "Second snippet.", engine: "bing", score: 2 }
            ]
          }));
        }

        // Self-hosted screenshot renderer (v9).
        if (href.startsWith("https://renderer.example.com/")) {
          state.rendererCalls.push({ url: href, options });
          if (rendererHandler) {
            const handled = rendererHandler(href, options);
            if (handled) return resolve(handled);
          }
          // Default: a real 1x1 PNG payload.
          const png = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);
          return resolve(new Response(png, {
            status: 200,
            headers: { "Content-Type": "image/png", "Content-Length": String(png.length) }
          }));
        }

        // Open-Meteo (keyless weather, v8) — always succeeds.
        if (href.startsWith("https://geocoding-api.open-meteo.com/") ||
            href.startsWith("https://api.open-meteo.com/")) {
          state.weatherCalls.push({ url: href });
          if (href.includes("/search")) {
            return resolve(jsonResponse({
              results: [{ name: "Mumbai", latitude: 19.07, longitude: 72.87,
                admin1: "Maharashtra", country: "India" }]
            }));
          }
          return resolve(jsonResponse({
            current_weather: { temperature: 31.2, windspeed: 12 },
            daily: { temperature_2m_max: [33], temperature_2m_min: [26], precipitation_sum: [0] }
          }));
        }

        // Web pages for the extract/monitor tests.
        if (href.startsWith("https://web.example.com/")) {
          state.webCalls = state.webCalls || [];
          state.webCalls.push({ url: href, headers: options.headers || {} });
          if (href.includes("/redirect-ok")) {
            return resolve(new Response(null, {
              status: 302, headers: { Location: "https://web.example.com/page" }
            }));
          }
          if (href.includes("/redirect-evil")) {
            return resolve(new Response(null, {
              status: 302, headers: { Location: "http://127.0.0.1/admin" }
            }));
          }
          return resolve(new Response(
            "<html><body><h1>Example page</h1><p>Automation hub release notes: version seven shipped today.</p></body></html>",
            { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
          ));
        }

        // Self-hosted TTS endpoint used by the voice tests.
        if (href.startsWith("https://tts.example.com/")) {
          state.ttsCalls.push({
            url: href,
            body: options.body ? JSON.parse(options.body) : null
          });
          if (ttsHandler) {
            const handled = await ttsHandler(state.ttsCalls.at(-1), options);
            if (handled) return resolve(handled);
          }
          return resolve(new Response(
            new Uint8Array([0x4f, 0x47, 0x47, 0x53, 0x2d, 0x74, 0x74, 0x73]),
            { status: 200, headers: { "Content-Type": "audio/ogg" } }
          ));
        }

        // v9.2 native provider protocols: Gemini generateContent and
        // Cloudflare Workers AI run (default JSON reply shaped like Gemini).
        if (href.startsWith("https://generativelanguage.googleapis.com/") ||
            href.startsWith("https://api.cloudflare.com/")) {
          const record = {
            url: href,
            method: options.method || "POST",
            body: options.body ? JSON.parse(options.body) : null,
            headers: options.headers || {}
          };
          state.nativeProviderCalls.push(record);
          if (nativeProviderHandler) {
            const handled = await nativeProviderHandler(record, options);
            if (handled) return resolve(handled);
          }
          return resolve(jsonResponse({
            candidates: [{ content: { parts: [{ text: "native provider reply" }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
          }));
        }

        // Custom OpenAI-compatible providers used by the v5 tests.
        if (href.startsWith("https://api.openai.com/") ||
            href.startsWith("https://provider-x.example.com/")) {
          const isModelsRequest = options.method === "GET" || href.endsWith("/models");
          const record = {
            url: href,
            method: options.method || "GET",
            body: options.body ? JSON.parse(options.body) : null,
            headers: options.headers || {}
          };
          state.providerCalls.push(record);
          if (providerHandler) {
            const handled = await providerHandler(record, options);
            if (handled) return resolve(handled);
          }
          if (isModelsRequest) {
            return resolve(jsonResponse({ data: [{ id: "gpt-4o-mini" }] }));
          }
          return resolve(jsonResponse({
            choices: [{ message: { content: "Custom provider reply" } }],
            usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 }
          }));
        }

        // Drive adapter: any other https URL configured as
        // DRIVE_ADAPTER_URL in tests.
        if (href.startsWith("https://drive.example.com/")) {
          state.adapterCalls.push({
            url: href,
            headers: options.headers || {},
            body: options.body ? JSON.parse(options.body) : null
          });
          if (adapterHandler) {
            const handled = await adapterHandler(state.adapterCalls.at(-1), options);
            if (handled) return resolve(handled);
          }
          return resolve(jsonResponse({ ok: true, fileId: "drive-file-1" }));
        }

        // v20 keyless research endpoints (no auth, polite GETs).
        if (href.startsWith("https://en.wikipedia.org/") ||
            href.startsWith("https://api.openalex.org/") ||
            href.startsWith("https://api.crossref.org/") ||
            href.startsWith("https://www.ebi.ac.uk/") ||
            href.startsWith("http://export.arxiv.org/")) {
          state.keylessSearchCalls = state.keylessSearchCalls || [];
          state.keylessSearchCalls.push({ url: href });
          if (keylessSearchHandler) {
            const handled = await keylessSearchHandler(String(href), options);
            if (handled) return resolve(handled);
          }
          return resolve(jsonResponse({}));
        }

        return resolve(await realFetch(url, options));
      })().catch(reject);
    });
  };

  return {
    state,
    setGroqHandler(fn) {
      groqHandler = fn;
    },
    setTelegramHandler(fn) {
      telegramHandler = fn;
    },
    setTavilyHandler(fn) {
      tavilyHandler = fn;
    },
    setProviderHandler(fn) {
      providerHandler = fn;
    },
    setFileHandler(fn) {
      fileHandler = fn;
    },
    setTtsHandler(fn) {
      ttsHandler = fn;
    },
    setAdapterHandler(fn) {
      adapterHandler = fn;
    },
    setGoogleHandler(fn) {
      googleHandler = fn;
    },
    setIntegrationHandler(fn) {
      integrationHandler = fn;
    },
    setSearxngHandler(fn) {
      searxngHandler = fn;
    },
    setRendererHandler(fn) {
      rendererHandler = fn;
    },
    setNativeProviderHandler(fn) {
      nativeProviderHandler = fn;
    },
    setAppsScriptHandler(fn) {
      appsScriptHandler = fn;
    },
    setKeylessSearchHandler(fn) {
      keylessSearchHandler = fn;
    },
    setCatchAllHandler(fn) {
      catchAllHandler = fn;
    },
    registerAppsScriptDeployment(url, secret, overrides = {}) {
      appsScriptDeployments.set(url, { secret, lastSeenTs: 0, failMode: null, actions: {}, ...overrides });
      return appsScriptDeployments.get(url);
    },
    appsScriptDeploymentsSeen() {
      return appsScriptDeployments.size;
    },
    restore() {
      globalThis.fetch = realFetch;
    }
  };
}
