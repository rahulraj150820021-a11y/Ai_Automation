#!/usr/bin/env python3
"""Stage E: chat UI — safe markdown rendering, code-block copy, rename,
stop generation, regenerate, conversation titles. Plus the command palette."""

BASE = "/home/z/my-project/download/personal-automation-hub/"
p = BASE + "src/dashboard-html.js"
s = open(p).read()

def rep(old, new, what="unnamed"):
    global s
    assert old in s and s.count(old) == 1, f"BAD ANCHOR: {what}"
    s = s.replace(old, new)
    print(f"  ok: {what}")

# ---------------------------------------------------------------- 1. safe markdown
rep('''function chatBubble(message, index){
  const mine = message.role === "user";
  return '<div class="bubble-row ' + (mine ? "mine" : "") + '">' +
    '<div class="bubble">' + esc(message.content) + "</div>" +
    (mine ? "" :
      '<button class="bubble-btn" data-act="chat-copy" data-id="' + index + '" aria-label="Copy reply">⧉</button>') +
  "</div>";
}''',
'''function chatBubble(message, index, isLast){
  const mine = message.role === "user";
  const body = mine || message.failed
    ? esc(message.content)
    : mdToHtml(message.content);
  const actions = mine ? "" :
    '<button class="bubble-btn" data-act="chat-copy" data-id="' + index + '" aria-label="Copy reply">⧉</button>' +
    (isLast && !chatState.sending
      ? '<button class="bubble-btn" data-act="chat-regenerate" aria-label="Regenerate reply">↻</button>'
      : "");
  return '<div class="bubble-row ' + (mine ? "mine" : "") + '">' +
    '<div class="bubble">' + body + "</div>" +
    '<span class="bubble-btns">' + actions + "</span>" +
  "</div>";
}

/** Safe minimal markdown for assistant replies: HTML-escaped FIRST, then
 *  only our own tags are introduced. Fenced code blocks with a copy
 *  button, inline code, bold, italic, links (https only), simple
 *  headings and list markers. Never trusts model output as HTML. */
function mdToHtml(text){
  const src = String(text || "");
  const blocks = [];
  // Pull fenced code blocks out before any other transform.
  let work = src.replace(/```([a-zA-Z0-9+#-]*)\\n([\\s\\S]*?)```/g, (m0, lang, code) => {
    blocks.push({ lang, code });
    return "\\u0000BLOCK" + (blocks.length - 1) + "\\u0000";
  });
  work = esc(work);
  // Fenced blocks return as pre+code with a copy button.
  work = work.replace(/\\u0000BLOCK(\\d+)\\u0000/g, (m0, i2) => {
    const block = blocks[Number(i2)];
    return '<pre class="md-code"><button class="bubble-btn md-copy" data-act="code-copy" type="button">⧉ copy</button>' +
      '<code>' + esc(block.code.replace(/\\n$/, "")) + "</code></pre>";
  });
  const lines = work.split("\\n");
  const out = [];
  let inList = false;
  for (const line of lines) {
    const listMatch = line.match(/^\\s*[-•]\\s+(.*)$/);
    if (listMatch) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push("<li>" + inlineMd(listMatch[1]) + "</li>");
      continue;
    }
    if (inList) { out.push("</ul>"); inList = false; }
    const heading = line.match(/^(#{1,4})\\s+(.*)$/);
    if (heading) {
      out.push("<b>" + inlineMd(heading[2]) + "</b>");
      continue;
    }
    out.push(inlineMd(line));
  }
  if (inList) out.push("</ul>");
  return out.filter(part => part !== "").join("<br>").replace(/<br><ul>/g, "<ul>").replace(/<\\/ul><br>/g, "</ul>");
}
function inlineMd(escaped){
  return String(escaped)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\\*\\*([^*]+)\\*\\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\\*([^*]+)\\*/g, "$1<i>$2</i>")
    .replace(/\\[([^\\]]+)\\]\\((https:\\/\\/[^\\s)]+)\\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}''', "chatBubble + safe markdown renderer")

# ---------------------------------------------------------------- 2. thread render: titles + isLast
rep('''function renderChatThread(){
  const thread = document.getElementById("chatThread");
  if (!thread) return;
  thread.innerHTML = chatState.log.length
    ? chatState.log.map(chatBubble).join("") +
      (chatState.sending ? '<div class="bubble-row"><div class="bubble bubble-thinking"><span class="dotpulse"></span> thinking…</div></div>' : "")
    : emptyNote("No messages in this conversation yet.");''',
'''function renderChatThread(){
  const thread = document.getElementById("chatThread");
  if (!thread) return;
  thread.innerHTML = chatState.log.length
    ? chatState.log.map((m, i) => chatBubble(m, i, i === chatState.log.length - 1)).join("") +
      (chatState.sending ? '<div class="bubble-row"><div class="bubble bubble-thinking"><span class="dotpulse"></span> thinking…</div></div>' : "")
    : emptyNote("No messages in this conversation yet.");
  const titleEl = document.getElementById("chatTitleText");
  if (titleEl) titleEl.textContent = chatState.title || chatState.current || "Chat";''')

# ---------------------------------------------------------------- 3. header: title + rename + stop button
rep('''      '<div class="chathead">' +
        '<div><b>Chat</b> <span class="note" id="chatModelNote">' +''',
'''      '<div class="chathead">' +
        '<div><b id="chatTitleText">' + esc(chatState.title || chatState.current || "Chat") + '</b>' +
        (chatState.current ? ' <button class="bubble-btn" data-act="chat-rename" aria-label="Rename conversation">✎</button>' : "") +
        ' <span class="note" id="chatModelNote">' +''')

rep('''        '<button class="submit" type="submit" id="chatSend" ' + (chatState.current ? "" : "disabled") + ">Send</button>" +''',
'''        '<button class="submit" type="submit" id="chatSend" ' + (chatState.current ? "" : "disabled") + ">Send</button>" +
        '<button class="hbtn" type="button" id="chatStop" style="display:none">■ Stop</button>' +''')

# ---------------------------------------------------------------- 4. list + select show titles
rep('''  const list = conversations.map(c =>
    '<button class="chat-item' + (c.chatId === chatState.current ? " on" : "") + '" data-act="chat-open" data-id="' + esc(c.chatId) + '">' +
      '<span class="chat-item-source">' + (c.source === "dashboard" ? "✎" : "✉") + "</span>" +
      '<span class="chat-item-title">' + esc(String(c.chatId).slice(0, 22)) + "</span>" +''',
'''  const list = conversations.map(c =>
    '<button class="chat-item' + (c.chatId === chatState.current ? " on" : "") + '" data-act="chat-open" data-id="' + esc(c.chatId) + '">' +
      '<span class="chat-item-source">' + (c.source === "dashboard" ? "✎" : "✉") + "</span>" +
      '<span class="chat-item-title">' + esc(c.title || String(c.chatId).slice(0, 22)) + "</span>" +''')

rep('''          ? conversations.map(c => '<option value="' + esc(c.chatId) + '"' + (c.chatId === chatState.current ? " selected" : "") + ">" +
              esc((c.source === "dashboard" ? "✎ " : "✉ ") + String(c.chatId).slice(0, 26) + (c.model ? " — " + c.model : "")) + "</option>").join("")''',
'''            ? conversations.map(c => '<option value="' + esc(c.chatId) + '"' + (c.chatId === chatState.current ? " selected" : "") + ">" +
              esc((c.source === "dashboard" ? "✎ " : "✉ ") + (c.title || String(c.chatId).slice(0, 26)) + (c.model ? " — " + c.model : "")) + "</option>").join("")''')

# carry the title through open/refresh
rep('''    const active = conversations.find(c => c.chatId === chatState.selected) || conversations[0];
    chatState.current = active ? active.chatId : null;
    chatState.key = active ? active.key : null;
    chatState.model = active ? active.model : null;
    chatState.pinned = active ? active.pinned : false;''',
'''    const active = conversations.find(c => c.chatId === chatState.selected) || conversations[0];
    chatState.current = active ? active.chatId : null;
    chatState.key = active ? active.key : null;
    chatState.model = active ? active.model : null;
    chatState.pinned = active ? active.pinned : false;
    chatState.title = active ? active.title : null;''')

rep('''  if (chatState.current) {
    const active = conversations.find(c => c.chatId === chatState.current);
    chatState.model = active ? active.model : chatState.model;
    chatState.pinned = active ? active.pinned : chatState.pinned;
  }''',
'''  if (chatState.current) {
    const active = conversations.find(c => c.chatId === chatState.current);
    chatState.model = active ? active.model : chatState.model;
    chatState.pinned = active ? active.pinned : chatState.pinned;
    chatState.title = active ? (active.title || chatState.title) : chatState.title;
  }''')

# ---------------------------------------------------------------- 5. send with abort + stop button
rep('''  const headers = { "X-Hub-CSRF": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (inflight) inflight.abort();
  inflight = new AbortController();
  const response = await fetch("/dashboard/api/" + path, {
    ...options, headers, credentials: "same-origin",
    signal: inflight.signal,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  inflight = null;''',
'''  const headers = { "X-Hub-CSRF": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // options.signal wins: the chat Stop button aborts its own turn while
  // section switches still cancel the previous section request.
  if (inflight && !options.signal) inflight.abort();
  const own = options.signal ? null : new AbortController();
  if (own) inflight = own;
  const response = await fetch("/dashboard/api/" + path, {
    ...options, headers, credentials: "same-origin",
    signal: options.signal || (own ? own.signal : undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (own) inflight = null;''')

rep('''async function sendChatMessage(){
  const input = document.getElementById("chatInput");
  const form = document.getElementById("chatForm");
  if (!input || !form || chatState.sending || !chatState.current) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  chatState.sending = true;
  chatState.log.push({ role: "user", content: text });
  renderChatThread();
  const result = await post("chat/send", { chat: chatState.current, message: text });
  chatState.sending = false;
  if (result && result.ok) {
    chatState.log.push({ role: "assistant", content: result.reply });
    chatState.model = result.model || chatState.model;
    chatState.lastUsage = result.usage || null;
  } else {
    // Honest failure with a retry affordance (never a fake reply).
    chatState.log.push({ role: "assistant", content: "⚠ " + ((result && result.error) || "The request failed.") + "\\\\n\\\\n(Tap ↻ to retry.)", failed: true });
  }
  renderChatThread();
  if (result && result.ok) loadChatConversations();
}''',
'''async function sendChatMessage(){
  const input = document.getElementById("chatInput");
  const form = document.getElementById("chatForm");
  if (!input || !form || chatState.sending || !chatState.current) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  chatState.sending = true;
  chatState.log.push({ role: "user", content: text });
  renderChatThread();
  updateChatSendButtons(true);

  // v16: this turn's request owns its abort controller — Stop cancels
  // the browser's wait; the server may still finish (the reply then
  // appears on the next refresh, never silently dropped).
  chatState.abort = new AbortController();
  let result = null;
  try {
    result = await api("chat/send", { method: "POST", signal: chatState.abort.signal },
      { chat: chatState.current, message: text });
  } catch (error) {
    if (chatState.abort.signal.aborted) {
      chatState.log.push({ role: "assistant", failed: true,
        content: "⚠ Stopped. The server may still complete this turn — refresh to see it if it finished." });
    } else {
      chatState.log.push({ role: "assistant", failed: true,
        content: "⚠ " + (error.message || "The request failed.") });
    }
  }
  chatState.sending = false;
  chatState.abort = null;
  if (result && result.ok) {
    chatState.log.push({ role: "assistant", content: result.reply });
    chatState.model = result.model || chatState.model;
    chatState.lastUsage = result.usage || null;
  } else if (result && !result.ok) {
    chatState.log.push({ role: "assistant", failed: true,
      content: "⚠ " + ((result.error && result.error.message) || result.error || "The request failed.") + "  (Tap ↻ to retry.)" });
  }
  updateChatSendButtons(false);
  renderChatThread();
  if (result && result.ok) loadChatConversations();
}
function updateChatSendButtons(sending){
  const send = document.getElementById("chatSend");
  const stop = document.getElementById("chatStop");
  if (send) send.style.display = sending ? "none" : "";
  if (stop) stop.style.display = sending ? "" : "none";
}

/** Regenerate: drop the last assistant reply in the view and re-send
 *  the last user message through the same pipeline. Both attempts stay
 *  in the stored history — refresh shows everything. */
async function regenerateChatReply(){
  if (chatState.sending || !chatState.current) return;
  let lastUser = null;
  while (chatState.log.length) {
    const last = chatState.log[chatState.log.length - 1];
    chatState.log.pop();
    if (last.role === "user") { lastUser = last.content; break; }
  }
  if (!lastUser) { renderChatThread(); return; }
  const input = document.getElementById("chatInput");
  if (input) { input.value = lastUser; }
  await sendChatMessage();
}''')

# ---------------------------------------------------------------- 6. bindChat: stop + rename
rep('''async function loadChatThread(){
  if (!chatState.current) { chatState.log = []; renderChatThread(); return; }
  const result = await api("chat/messages?chat=" + encodeURIComponent(chatState.current));
  const data = result.data || {};
  chatState.log = data.messages || [];''',
'''async function loadChatThread(){
  if (!chatState.current) { chatState.log = []; renderChatThread(); return; }
  const result = await api("chat/messages?chat=" + encodeURIComponent(chatState.current));
  const data = result.data || {};
  chatState.log = data.messages || [];
  if (chatState.list) {
    const active = chatState.list.find(c => c.chatId === chatState.current);
    chatState.title = active ? active.title : chatState.title;
  }''')

rep('''  if (form) form.addEventListener("submit", event => {
    event.preventDefault();
    sendChatMessage();
  });''',
'''  if (form) form.addEventListener("submit", event => {
    event.preventDefault();
    sendChatMessage();
  });
  const stop = document.getElementById("chatStop");
  if (stop) stop.addEventListener("click", () => {
    if (chatState.abort) chatState.abort.abort();
  });''')

# ---------------------------------------------------------------- 7. click actions: rename, regenerate, code-copy
rep('''    case "chat-copy": {''',
'''    case "chat-rename": {
      const head = document.querySelector(".chathead > div");
      if (!head) break;
      const current = chatState.title || "";
      head.innerHTML = '<b>Chat</b> ' +
        '<input id="chatRenameInput" maxlength="120" aria-label="Conversation title" value="' + esc(current) + '"> ' +
        '<button class="hbtn" data-act="chat-rename-save">Save</button> ' +
        '<button class="hbtn" data-act="chat-rename-cancel">Cancel</button>';
      const renameInput = document.getElementById("chatRenameInput");
      if (renameInput) { renameInput.focus(); renameInput.select(); }
      break;
    }
    case "chat-rename-save": {
      const input = document.getElementById("chatRenameInput");
      const title = input ? input.value.trim() : "";
      if (!title || !chatState.current) break;
      const result = await post("chat/rename", { chat: chatState.current, title });
      if (result && result.ok) {
        chatState.title = title;
        toast("Conversation renamed.");
        load();
      } else {
        toast((result && result.error) || "Rename failed.", true);
      }
      break;
    }
    case "chat-rename-cancel": {
      load();
      break;
    }
    case "chat-regenerate": {
      await regenerateChatReply();
      break;
    }
    case "code-copy": {
      const code = button.closest("pre")?.querySelector("code");
      if (!code) break;
      try {
        await navigator.clipboard.writeText(code.textContent);
        toast("Code copied.");
      } catch {
        toast("Copying was blocked by the browser.", true);
      }
      break;
    }
    case "chat-copy": {''')

# ---------------------------------------------------------------- 8. CSS: md-code + bubble buttons
rep('''/* --- Apps Script runner (v13) --- */''',
'''/* --- Chat markdown (v16) --- */
.bubble-btns{display:flex;flex-direction:column;gap:.1rem}
.md-code{position:relative;background:var(--bg);border:1px solid var(--line);
  border-radius:var(--radius);padding:.6rem;margin:.4rem 0;overflow-x:auto;max-width:100%}
.md-code code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.78rem;
  white-space:pre-wrap;word-break:break-word}
.md-copy{position:absolute;top:.25rem;right:.25rem;font-size:.68rem}
.bubble code{background:var(--card2);border-radius:.3rem;padding:.05rem .3rem;font-size:.85em}
.bubble a{color:var(--accent)}
.bubble ul{margin:.3rem 0 .3rem 1.1rem}
#chatRenameInput{padding:.35rem .5rem;border-radius:var(--radius);border:1px solid var(--line);
  background:var(--bg);color:inherit;font-size:.85rem;max-width:11rem}
/* --- Command palette (v16) --- */
#cmdk{position:fixed;inset:0;z-index:60;display:none;background:rgba(0,0,0,.45);
  align-items:flex-start;justify-content:center;padding-top:12vh}
#cmdk.open{display:flex}
#cmdk-box{width:min(92vw,30rem);background:var(--card);border:1px solid var(--line);
  border-radius:var(--radius);box-shadow:0 .5rem 2rem var(--shadow);overflow:hidden}
#cmdk-box input{width:100%;padding:.8rem 1rem;border:0;background:transparent;color:inherit;
  font-size:1rem;outline:none;border-bottom:1px solid var(--line)}
#cmdk-list{max-height:50vh;overflow-y:auto}
#cmdk-list button{display:flex;width:100%;justify-content:space-between;gap:.6rem;
  padding:.55rem .9rem;background:none;border:0;color:var(--text);font-size:.88rem;cursor:pointer;text-align:left}
#cmdk-list button:hover,#cmdk-list button.sel{background:var(--card2)}
/* --- Apps Script runner (v13) --- */''')

open(p, "w").write(s)
print("CHAT UI PATCH COMPLETE")
