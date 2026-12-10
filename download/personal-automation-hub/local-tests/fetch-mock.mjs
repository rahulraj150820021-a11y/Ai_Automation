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
 * Installs a mock global fetch that intercepts Groq and Telegram API
 * calls and records every request. Handlers can be swapped per test to
 * simulate failures, rate limits and timeouts. The mock honors
 * AbortController signals so timeout logic can be exercised.
 */
export function installFetchMock() {
  const state = {
    groqChatCalls: [],
    groqSummaryCalls: [],
    telegramCalls: []
  };

  let groqHandler = null;
  let telegramHandler = null;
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
          const body = JSON.parse(options.body);
          const isSummary = Boolean(body.messages?.[0]?.content?.includes(SUMMARY_MARKER));
          const record = { url: href, body, isSummary };
          if (isSummary) state.groqSummaryCalls.push(record);
          else state.groqChatCalls.push(record);

          if (groqHandler) return resolve(await groqHandler(record, options));
          if (isSummary) {
            return resolve(jsonResponse({
              choices: [{ message: { content: SUMMARY_REPLY } }]
            }));
          }
          return resolve(jsonResponse({
            choices: [{ message: { content: `Groq reply #${state.groqChatCalls.length}` } }]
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
    restore() {
      globalThis.fetch = realFetch;
    }
  };
}
