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
export function installFetchMock() {
  const state = {
    groqChatCalls: [],
    groqModelsCalls: [],
    groqSummaryCalls: [],
    telegramCalls: [],
    tavilyCalls: [],
    whatsappCalls: [],
    adapterCalls: [],
    providerCalls: []
  };

  let groqHandler = null;
  let telegramHandler = null;
  let tavilyHandler = null;
  let providerHandler = null;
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

        if (href.startsWith("https://api.groq.com/")) {
          const body = options.body ? JSON.parse(options.body) : null;
          const isModelsRequest = options.method === "GET" || href.endsWith("/models");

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

        if (href.startsWith("https://api.telegram.org/")) {
          state.telegramCalls.push({
            url: href,
            body: options.body ? JSON.parse(options.body) : null
          });
          if (telegramHandler) {
            return resolve(await telegramHandler(state.telegramCalls.at(-1), options));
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
          return resolve(jsonResponse({ ok: true, fileId: "drive-file-1" }));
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
    restore() {
      globalThis.fetch = realFetch;
    }
  };
}
