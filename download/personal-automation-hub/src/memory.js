// =====================================================================
// MEMORY (module)
// =====================================================================
// Persistent memory: conversation history, rolling summaries,
// long-term memory, knowledge base and the knowledge graph.

import { handleAiMessage, loadOwnedRow } from "./agent.js";
import { callDriveAdapter, extractJsonObject, isAdapterEnabled, isValidTimezone } from "./automation.js";
import { LIMITS, MEMORY_SECRET_REFUSED_MESSAGE, SYSTEM_PROMPT, generateId, logError, logInfo, nextSortableId, nowIso } from "./core.js";
import { groqChat, recordSystemEvent } from "./gateway.js";
import { GOOGLE_TOOL_DEFS, gmailSearchNative, resolveGoogleAccount } from "./google.js";
import { sendChannelMessage } from "./telegram.js";

// =====================================================================
// CONVERSATION HISTORY
// =====================================================================

/**
 * Inserts a conversation message with an explicit, sortable id and
 * returns exactly that id, so callers can exclude the current message
 * from the history they build and summaries can reference the boundary.
 */
export async function saveConversationMessage(env, identity, chatKey, role, content) {
  const id = nextSortableId();

  await env.DB.prepare(
    `INSERT INTO conversation_messages
       (id, platform, platform_user_id, chat_id, role, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, identity.platform, identity.platformUserId, chatKey, role, content, nowIso()).run();

  return id;
}

/**
 * Loads the most recent messages of one conversation in chronological
 * order. Conversations are isolated by platform, user and chat. The
 * current message is excluded so it is never sent to Groq twice.
 */
export async function getRecentConversationHistory(env, identity, chatKey, options = {}) {
  const {
    excludeMessageId = null,
    limit = LIMITS.RECENT_HISTORY_MESSAGES,
    maxTotalChars = LIMITS.HISTORY_MAX_TOTAL_CHARS
  } = options;

  // Fetch one extra row so excluding the current message keeps the
  // history window full.
  const rows = await env.DB.prepare(
    `SELECT id, role, content FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
     ORDER BY id DESC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, chatKey, limit + 1).all();

  const newestFirst = (rows.results || [])
    .filter(row => row.id !== excludeMessageId)
    .slice(0, limit)
    .map(row => ({
      id: row.id,
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content || "")
    }));

  // Keep the newest messages within the total character budget.
  const selected = [];
  let totalChars = 0;
  for (const message of newestFirst) {
    if (selected.length > 0 && totalChars + message.content.length > maxTotalChars) break;
    selected.push(message);
    totalChars += message.content.length;
  }

  // Chronological order: oldest first.
  selected.reverse();
  return selected;
}

// =====================================================================
// LONG-TERM MEMORY (D1 ACCESS)
// =====================================================================

export async function findActiveMemoryByKey(env, identity, memoryKey) {
  return env.DB.prepare(
    `SELECT id, memory_value FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND memory_key = ? COLLATE NOCASE AND active = 1
     ORDER BY id DESC
     LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, memoryKey).first();
}

export async function countActiveMemories(env, identity) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1`
  ).bind(identity.platform, identity.platformUserId).first();
  return row?.count ?? 0;
}

export async function getActiveMemories(env, identity) {
  const rows = await env.DB.prepare(
    `SELECT id, category, memory_key, memory_value, updated_at
     FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY updated_at DESC, id DESC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, LIMITS.MEMORY_SCAN_LIMIT).all();
  return rows.results || [];
}

export function auditStatement(env, identity, memoryKey, action) {
  return env.DB.prepare(
    `INSERT INTO memory_audit (id, platform, platform_user_id, memory_key, action, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(generateId("aud"), identity.platform, identity.platformUserId, memoryKey, action, nowIso());
}

// =====================================================================
// MEMORY PARSING AND PRIVACY
// =====================================================================

/**
 * Parses free-form /remember input into a key, a value and a category.
 * Supported shapes: "key: value", "key = value", "key is value", and any
 * other text (stored as a note with a derived label).
 */
export function parseMemoryInput(text) {
  const cleaned = text.trim();

  let key = null;
  let value = null;

  // "key: value" or "key = value" (but not bare URLs like https://...).
  const delimiterMatch = cleaned.match(/^([^:=]{1,80}?)\s*[:=]\s*(.+)$/s);
  if (delimiterMatch && !/^https?$/i.test(delimiterMatch[1].trim())) {
    key = delimiterMatch[1].trim();
    value = delimiterMatch[2].trim();
  }

  // "key is value".
  if (!key) {
    const isMatch = cleaned.match(/^(.{1,60}?)\s+is\s+(.+)$/is);
    if (isMatch) {
      key = isMatch[1].trim();
      value = isMatch[2].trim();
    }
  }

  // Free-form note: store the whole text as the value.
  if (!key) {
    value = cleaned;
    key = cleaned.split(/\s+/).slice(0, 8).join(" ");
  }

  key = key.replace(/\s+/g, " ").trim().slice(0, 100);
  value = value.replace(/\s+/g, " ").trim().slice(0, LIMITS.MEMORY_VALUE_MAX_CHARS);

  return { key, value, category: classifyMemory(`${key} ${value}`) };
}

export const MEMORY_CATEGORY_RULES = [
  ["preference", /\b(prefer|prefers|preferred|like|likes|favorite|favourite|style|tone|concise|brief|verbose|always|never|respond|answers?)\b/i],
  ["project", /\b(project|milestone|deadline|launch|building|developing|working on|startup|client|app|website)\b/i],
  ["workflow", /\b(automation|workflow|routine|schedule|pipeline|briefing|cron|trigger)\b/i],
  ["configuration", /\b(config|configuration|settings?|setup|format|template|timezone|stack|language|framework)\b/i],
  ["personal", /\b(my name|call me|i am|i'm|birthday|live in)\b/i]
];

export function classifyMemory(text) {
  for (const [category, pattern] of MEMORY_CATEGORY_RULES) {
    if (pattern.test(text)) return category;
  }
  return "note";
}

/**
 * Privacy filter: secrets and payment data are never stored, even when a
 * user explicitly asks for it. False positives are acceptable here — the
 * safe direction is refusing to save.
 */
export const SENSITIVE_DATA_PATTERNS = [
  /\b(passwords?|passphrases?|api[_ -]?keys?|secrets?|tokens?|bearers?|credentials?|private keys?)\b/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  // Payment-card-like digit sequences (13-19 digits, optional separators).
  /\b(?:\d[ -]?){12,18}\d\b/,
  // Long opaque high-entropy strings (typical API keys).
  /\b[A-Za-z0-9+\/_-]{40,}\b/
];

export function containsSensitiveData(text) {
  return SENSITIVE_DATA_PATTERNS.some(pattern => pattern.test(text));
}

export function escapeLikePattern(text) {
  return String(text).replace(/[\\%_]/g, character => "\\" + character);
}

export function describeMemory(key, value) {
  return String(value).toLowerCase().startsWith(String(key).toLowerCase())
    ? value
    : `${key}: ${value}`;
}

// =====================================================================
// MEMORY RELEVANCE SELECTION
// =====================================================================

export const STOPWORDS = new Set([
  "the","a","an","and","or","but","if","then","else","for","to","of","in","on","at","by",
  "with","from","about","into","over","after","before","is","are","was","were","be","been",
  "being","am","do","does","did","doing","have","has","had","having","i","me","my","mine",
  "you","your","yours","we","our","he","she","it","its","they","them","their","this","that",
  "these","those","what","which","who","whom","when","where","why","how","all","any","both",
  "each","few","more","most","other","some","such","no","nor","not","only","own","same","so",
  "than","too","very","can","will","just","should","now","also","please","would","could",
  "may","might","must","shall","want","need","know","let","get","got","make","made","use",
  "using","like"
]);

export function tokenizeQuery(text) {
  const tokens = String(text || "").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  return new Set(tokens.filter(token => !STOPWORDS.has(token)));
}

/**
 * Picks the memories most relevant to the current message. Standing
 * preferences are always included; everything else needs keyword overlap
 * with the message. Falls back to a few recent memories when nothing
 * matches.
 */
export function selectRelevantMemories(memories, queryText) {
  const queryTokens = tokenizeQuery(queryText);

  const scored = memories.map(memory => {
    const memoryTokens = tokenizeQuery(`${memory.memory_key} ${memory.memory_value}`);
    let score = 0;
    for (const token of queryTokens) {
      if (memoryTokens.has(token)) score++;
    }
    return { memory, score };
  });

  // Highest score first, most recent as tie-breaker.
  scored.sort((a, b) =>
    b.score - a.score ||
    Date.parse(b.memory.updated_at || 0) - Date.parse(a.memory.updated_at || 0)
  );

  const selected = [];
  const seen = new Set();
  const add = memory => {
    if (!seen.has(memory.id) && selected.length < LIMITS.MEMORY_CONTEXT_LIMIT) {
      seen.add(memory.id);
      selected.push(memory);
    }
  };

  // Standing preferences stay relevant even without keyword overlap.
  for (const { memory } of scored) {
    if (memory.category === "preference") add(memory);
  }

  // Memories that actually overlap with the current message.
  for (const { memory, score } of scored) {
    if (score > 0) add(memory);
  }

  // If nothing matched at all, fall back to a few recent memories so
  // the feature still works for note-type memories.
  if (!selected.length) {
    for (const { memory } of scored) add(memory);
  }

  return selected.slice(0, LIMITS.MEMORY_CONTEXT_LIMIT);
}

export function buildMemoryContextMessage(memories) {
  const lines = [];
  let totalChars = 0;

  for (const memory of memories) {
    let entry = `${memory.memory_key}: ${memory.memory_value}`;
    if (entry.length > LIMITS.MEMORY_CONTEXT_ITEM_MAX_CHARS) {
      entry = entry.slice(0, LIMITS.MEMORY_CONTEXT_ITEM_MAX_CHARS - 3) + "...";
    }
    if (totalChars + entry.length > LIMITS.MEMORY_CONTEXT_TOTAL_CHARS) break;
    lines.push(entry);
    totalChars += entry.length;
  }

  if (!lines.length) return null;

  return (
    "Saved long-term information about this user (explicitly provided by them):\n\n" +
    lines.map((line, index) => `${index + 1}. ${line}`).join("\n") +
    "\n\nUse this information naturally when it is relevant. Do not mention " +
    "that you have memory unless the user asks about it."
  );
}

// =====================================================================
// GROQ CONTEXT ASSEMBLY
// =====================================================================

/**
 * Builds the Groq message list in the required order:
 *   1. Main system instructions.
 *   2. Relevant persistent user memories.
 *   3. Conversation summary.
 *   4. Recent conversation history.
 *   5. Current user message (exactly once).
 *
 * Every optional block degrades gracefully: a failed memory, summary or
 * history read never breaks the chatbot response.
 */
export async function buildConversationContext(env, identity, chatKey, currentMessageId, userText, { skipHistory = false } = {}) {
  const messages = [{ role: "system", content: SYSTEM_PROMPT }];

  // 2. Relevant persistent user memories.
  let memoryCount = 0;
  try {
    const memories = await getActiveMemories(env, identity);
    const relevant = selectRelevantMemories(memories, userText);
    const memoryMessage = buildMemoryContextMessage(relevant);
    if (memoryMessage) {
      messages.push({ role: "system", content: memoryMessage });
      memoryCount = relevant.length;
      // Best-effort last-used tracking (optional column; see DATABASE.md).
      touchMemoriesUsed(env, relevant.map(memory => memory.id));
    }
  } catch (error) {
    logError("memory.context", error, { chatId: chatKey });
  }

  // 3. Conversation summary — skipped when the router decided the
  //     question stands alone (v9 context rules).
  let hasSummary = false;
  if (!skipHistory) try {
    const summaryRow = await env.DB.prepare(
      `SELECT summary FROM conversation_summaries
       WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
       ORDER BY id DESC LIMIT 1`
    ).bind(identity.platform, identity.platformUserId, chatKey).first();

    if (summaryRow?.summary) {
      hasSummary = true;
      messages.push({
        role: "system",
        content:
          "Summary of the earlier part of this conversation:\n\n" +
          String(summaryRow.summary).slice(0, LIMITS.SUMMARY_MAX_CHARS)
      });
    }
  } catch (error) {
    logError("summary.context", error, { chatId: chatKey });
  }

  // 4. Recent conversation history (current message excluded; skipped
  //     for standalone questions — v9 context rules).
  let historyCount = 0;
  if (!skipHistory) try {
    const history = await getRecentConversationHistory(env, identity, chatKey, {
      excludeMessageId: currentMessageId
    });

    for (const entry of history) {
      messages.push({ role: entry.role, content: entry.content });
    }
    historyCount = history.length;
  } catch (error) {
    logError("history.context", error, { chatId: chatKey });
  }

  // 5. Current user message, exactly once and always last.
  messages.push({ role: "user", content: userText });

  logInfo("context", {
    chatId: chatKey,
    userId: identity.platformUserId,
    memoryCount,
    hasSummary,
    historyCount,
    contextMessages: messages.length
  });

  return messages;
}

// =====================================================================
// CONVERSATION SUMMARIZATION
// =====================================================================

// Guards against concurrent summarization of the same conversation.
export const summarizationInFlight = new Set();

export async function maybeSummarizeConversation(env, identity, chatKey) {
  const key = `${identity.platform}:${identity.platformUserId}:${chatKey}`;
  if (summarizationInFlight.has(key)) return;

  summarizationInFlight.add(key);
  try {
    await summarizeConversation(env, identity, chatKey);
  } finally {
    summarizationInFlight.delete(key);
  }
}

export async function summarizeConversation(env, identity, chatKey) {
  const summaryRow = await env.DB.prepare(
    `SELECT id, summary, last_message_id FROM conversation_summaries
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ?
     ORDER BY id DESC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, chatKey).first();

  const lastSummarizedId = summaryRow?.last_message_id ?? 0;

  // Count messages not yet covered by the summary. Summarization only
  // runs above a threshold, so it is never triggered by every message.
  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ? AND id > ?`
  ).bind(identity.platform, identity.platformUserId, chatKey, lastSummarizedId).first();

  const unsummarized = countRow?.count ?? 0;
  if (unsummarized < LIMITS.SUMMARY_TRIGGER_UNSUMMARIZED) return;

  // Summarize everything except the newest raw messages.
  const batchCount = unsummarized - LIMITS.SUMMARY_KEEP_RECENT;
  if (batchCount < LIMITS.SUMMARY_MIN_BATCH) return;

  const rows = await env.DB.prepare(
    `SELECT id, role, content FROM conversation_messages
     WHERE platform = ? AND platform_user_id = ? AND chat_id = ? AND id > ?
     ORDER BY id ASC
     LIMIT ?`
  ).bind(identity.platform, identity.platformUserId, chatKey, lastSummarizedId, batchCount).all();

  const batch = rows.results || [];
  if (!batch.length) return;

  const transcript = formatTranscript(batch);
  const summary = await generateConversationSummary(env, summaryRow?.summary || "", transcript);
  if (!summary) return;

  const trimmed = summary.slice(0, LIMITS.SUMMARY_MAX_CHARS).trim();
  const lastMessageId = batch[batch.length - 1].id;
  const timestamp = nowIso();

  // Upsert the single summary row for this conversation. The unique
  // index on (platform, platform_user_id, chat_id) from
  // schema-upgrades.sql makes this atomic: an existing summary row is
  // updated in place and no duplicate summary rows can be created, even
  // if two isolates summarize the same conversation concurrently.
  await env.DB.prepare(
    `INSERT INTO conversation_summaries
       (id, platform, platform_user_id, chat_id, summary, last_message_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (platform, platform_user_id, chat_id) DO UPDATE SET
       summary = excluded.summary,
       last_message_id = excluded.last_message_id,
       updated_at = excluded.updated_at`
  ).bind(
    generateId("sum"),
    identity.platform,
    identity.platformUserId,
    chatKey,
    trimmed,
    lastMessageId,
    timestamp
  ).run();

  logInfo("summary.updated", {
    chatId: chatKey,
    userId: identity.platformUserId,
    summarizedMessages: batch.length,
    lastMessageId
  });
}

export function formatTranscript(messages) {
  const lines = [];
  let totalChars = 0;

  for (const message of messages) {
    let content = String(message.content || "").replace(/\s+/g, " ").trim();
    if (content.length > LIMITS.SUMMARY_TRANSCRIPT_MESSAGE_CHARS) {
      content = content.slice(0, LIMITS.SUMMARY_TRANSCRIPT_MESSAGE_CHARS) + " ...";
    }
    const line = `${message.role === "assistant" ? "Assistant" : "User"}: ${content}`;
    lines.push(line);
    totalChars += line.length;
  }

  // If the transcript is too large, drop the oldest lines first.
  let start = 0;
  while (totalChars > LIMITS.SUMMARY_TRANSCRIPT_TOTAL_CHARS && start < lines.length - 1) {
    totalChars -= lines[start].length;
    start++;
  }

  const body = lines.slice(start).join("\n");
  return (start > 0 ? "(older messages omitted)\n\n" : "") + body;
}

export async function generateConversationSummary(env, existingSummary, transcript) {
  const messages = [
    {
      role: "system",
      content:
        "You maintain a rolling summary of a conversation between a user and their personal automation assistant.\n\n" +
        "Merge the existing summary with the new excerpt into one updated summary.\n\n" +
        "Rules:\n" +
        "1. Preserve ongoing projects, decisions, preferences, open tasks and unresolved questions.\n" +
        "2. Drop greetings, small talk and resolved details.\n" +
        "3. Keep it under 250 words in plain text.\n" +
        "4. Never include passwords, keys, tokens or other secrets.\n" +
        "5. Output only the summary text."
    },
    {
      role: "user",
      content:
        `EXISTING SUMMARY:\n${existingSummary || "(none)"}\n\nNEW CONVERSATION EXCERPT:\n${transcript}`
    }
  ];

  try {
    return await groqChat(env, messages, {
      temperature: 0.2,
      maxCompletionTokens: 600,
      purpose: "summary"
    });
  } catch (error) {
    // Summarization is a background optimization; failures are logged
    // and skipped until the next trigger.
    logError("summary.groq", error);
    return null;
  }
}

// =====================================================================
// KNOWLEDGE BASE (Phase 7)
// =====================================================================

export async function saveKnowledgeDocument(env, identity, title, content, sourceType, sourceRef) {
  const existing = await env.DB.prepare(
    `SELECT id FROM knowledge_documents
     WHERE platform = ? AND platform_user_id = ? AND title = ? AND active = 1
     ORDER BY updated_at DESC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId, title).first();

  const now = nowIso();
  if (existing) {
    await env.DB.prepare(
      `UPDATE knowledge_documents
       SET content = ?, source_type = ?, source_ref = ?, updated_at = ?
       WHERE id = ?`
    ).bind(content.slice(0, LIMITS.KB_CONTENT_MAX_CHARS), sourceType, sourceRef, now, existing.id).run();
    return existing.id;
  }

  const docId = generateId("kno");
  await env.DB.prepare(
    `INSERT INTO knowledge_documents
       (id, platform, platform_user_id, title, content, source_type, source_ref,
        tags_json, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 1, ?, ?)`
  ).bind(
    docId, identity.platform, identity.platformUserId, title,
    content.slice(0, LIMITS.KB_CONTENT_MAX_CHARS), sourceType, sourceRef, now, now
  ).run();
  return docId;
}

export async function handleKbCommand(env, chatId, arg, identity) {
  const [sub, ...rest] = arg.trim().split(/\s+/);
  const text = rest.join(" ").trim();

  switch ((sub || "").toLowerCase()) {
    case "save": {
      const [title, ...contentParts] = text.split(/\s*[:|]\s*/);
      const content = contentParts.join(": ").trim();
      if (!title || !content) {
        return sendChannelMessage(env, identity, chatId,
          "Usage: /kb save <title>: <content>\n\nExample: /kb save Server access: use the VPN profile named work.");
      }
      if (containsSensitiveData(content)) {
        return sendChannelMessage(env, identity, chatId, MEMORY_SECRET_REFUSED_MESSAGE);
      }
      const docId = await saveKnowledgeDocument(
        env, identity, title.slice(0, 150), content, "note", null
      );
      // Knowledge-graph extraction (Phase 34): every entity and
      // relationship extracted here is traceable to this document.
      const graph = await extractKnowledgeGraph(env, identity, content, {
        sourceType: "kb_document",
        sourceId: docId
      }).catch(() => ({ entities: 0, relationships: 0 }));
      return sendChannelMessage(
        env, identity, chatId,
        `SAVED TO KNOWLEDGE BASE\n\n"${title.slice(0, 150)}"\n\nDocument id: ${docId}` +
        (graph.entities
          ? `\n\nKnowledge graph: ${graph.entities} entities, ${graph.relationships} relationships linked to this document.`
          : "")
      );
    }
    case "del":
    case "delete": {
      const doc = await loadOwnedRow(env, "knowledge_documents", text, identity);
      if (!doc) return sendChannelMessage(env, identity, chatId, "Document not found or not yours. Type /kb list.");
      await env.DB.prepare(
        "UPDATE knowledge_documents SET active = 0, updated_at = ? WHERE id = ?"
      ).bind(nowIso(), doc.id).run();
      return sendChannelMessage(env, identity, chatId, `Document "${doc.title}" removed from the knowledge base.`);
    }
    case "list": {
      const rows = await env.DB.prepare(
        `SELECT id, title, source_type, updated_at FROM knowledge_documents
         WHERE platform = ? AND platform_user_id = ? AND active = 1
         ORDER BY updated_at DESC LIMIT ?`
      ).bind(identity.platform, identity.platformUserId, LIMITS.KB_LIST_LIMIT).all();

      const docs = rows.results || [];
      if (!docs.length) {
        return sendChannelMessage(env, identity, chatId,
          "KNOWLEDGE BASE\n\nEmpty so far.\n\nSave: /kb save <title>: <content>\nSearch: /kb search <words>");
      }
      return sendChannelMessage(
        env, identity, chatId,
        `KNOWLEDGE BASE (${docs.length} most recent)\n\n` +
        docs.map((doc, index) =>
          `${index + 1}. ${doc.title} (${doc.source_type}) — ${doc.id}`).join("\n") +
        "\n\nSearch: /kb search <words> — Delete: /kb del <id>"
      );
    }
    case "search":
    default: {
      if (!text) {
        return sendChannelMessage(env, identity, chatId, "Usage: /kb search <words> — or /kb save | /kb list | /kb del <id>");
      }
      const results = await searchKnowledge(env, identity, text, 5);
      if (!results.length) {
        return sendChannelMessage(env, identity, chatId, `No knowledge documents match "${text.slice(0, 100)}".`);
      }
      const lines = results.map((doc, index) => {
        const excerpt = String(doc.content).replace(/\s+/g, " ").slice(0, 140);
        return `${index + 1}. ${doc.title}\n   ${excerpt}...\n   id: ${doc.id}`;
      });
      return sendChannelMessage(env, identity, chatId, `KNOWLEDGE SEARCH (${results.length} matches)\n\n` + lines.join("\n"));
    }
  }
}

/**
 * Natural-language knowledge saves: "save this <content> to my
 * knowledge base". Saves with a derived title; asks for the explicit
 * /kb format when no content can be identified.
 */
export async function handleKnowledgeNl(env, chatId, userText, identity) {
  const content = userText
    .replace(/^(?:save|note|store)\s+(?:this|that|note|it)\s*/i, "")
    .replace(/\b(?:to|in)\s+(?:my|the)?\s*knowledge\s*base\b\.?\s*$/i, "")
    .trim();

  if (!content || content.length < 3) {
    return sendChannelMessage(
      env, identity, chatId,
      "KNOWLEDGE BASE\n\nI could not tell what to save.\n\nUse the explicit format:\n\n/kb save <title>: <content>"
    );
  }

  if (containsSensitiveData(content)) {
    return sendChannelMessage(env, identity, chatId, MEMORY_SECRET_REFUSED_MESSAGE);
  }

  const title = content.split(/\s+/).slice(0, 8).join(" ").slice(0, 60);
  const docId = await saveKnowledgeDocument(env, identity, title, content, "note", null);

  return sendChannelMessage(
    env, identity, chatId,
    `SAVED TO KNOWLEDGE BASE\n\n"${title}"\n\nDocument id: ${docId}`
  );
}

/** Token-overlap search over the owner's knowledge documents. */
export async function searchKnowledge(env, identity, query, limit) {
  const tokens = [...tokenizeQuery(query)].slice(0, 6);
  if (!tokens.length) return [];

  const rows = await env.DB.prepare(
    `SELECT id, title, content FROM knowledge_documents
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY updated_at DESC LIMIT 200`
  ).bind(identity.platform, identity.platformUserId).all();

  const docs = rows.results || [];
  const scored = [];
  for (const doc of docs) {
    const haystack = `${doc.title} ${doc.content}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) score++;
    }
    if (score > 0) scored.push({ doc, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(entry => entry.doc);
}

// =====================================================================
// ADVANCED MEMORY (Phase 1) — profile, feedback, last-used tracking
// =====================================================================

export async function getUserTimezone(env, identity) {
  const rows = await env.DB.prepare(
    `SELECT memory_value FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
       AND (LOWER(memory_key) LIKE '%timezone%' OR LOWER(memory_key) LIKE '%time zone%')
     ORDER BY updated_at DESC LIMIT 1`
  ).bind(identity.platform, identity.platformUserId).all();

  for (const row of rows.results || []) {
    const value = String(row.memory_value || "").trim();
    if (isValidTimezone(value)) return value;
  }
  return null;
}

/**
 * Renders the user's profile: communication preferences, personal
 * facts, configuration and the current proactive-agent setting, all
 * sourced from their actual saved memories.
 */
export async function handleProfileCommand(env, chatId, identity) {
  const rows = await env.DB.prepare(
    `SELECT category, memory_key, memory_value, updated_at FROM user_memory
     WHERE platform = ? AND platform_user_id = ? AND active = 1
     ORDER BY updated_at DESC LIMIT 50`
  ).bind(identity.platform, identity.platformUserId).all();

  const memories = rows.results || [];
  const timezone = await getUserTimezone(env, identity);

  const grouped = {};
  for (const memory of memories) {
    if (!grouped[memory.category]) grouped[memory.category] = [];
    grouped[memory.category].push(memory);
  }

  const lines = [];
  for (const category of ["preference", "personal", "configuration", "project", "workflow", "note"]) {
    if (!grouped[category]?.length) continue;
    lines.push(`${category.toUpperCase()}`);
    for (const memory of grouped[category].slice(0, 5)) {
      lines.push(`- ${describeMemory(memory.memory_key, memory.memory_value)}`);
    }
    lines.push("");
  }

  const taskCount = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM tasks
     WHERE platform = ? AND platform_user_id = ? AND status = 'open'`
  ).bind(identity.platform, identity.platformUserId).first();

  return sendChannelMessage(
    env, identity, chatId,
    "YOUR PROFILE\n\n" +
    (timezone ? `Timezone: ${timezone}\n\n` : "") +
    (lines.length ? lines.join("\n") : "No profile memories saved yet.\n\n") +
    `Open tasks: ${taskCount?.count ?? 0}\n\n` +
    "Everything here is what you explicitly saved.\n\n" +
    "Change it with /remember, remove with /forget — for example:\n" +
    "1. /remember Timezone: Asia/Kolkata\n" +
    "2. /remember I prefer detailed research reports\n" +
    "3. /remember proactive agent: off"
  );
}

/**
 * Best-effort last-used tracking for retrieved memories. The optional
 * user_memory.last_used_at column is applied with the guarded procedure
 * in DATABASE.md; when it is absent the update is skipped silently.
 */
export async function touchMemoriesUsed(env, memoryIds) {
  if (!memoryIds.length) return;
  try {
    await env.DB.prepare(
      `UPDATE user_memory SET last_used_at = ? WHERE id IN (${memoryIds.map(() => "?").join(",")})`
    ).bind(nowIso(), ...memoryIds).run();
  } catch {
    // Column not present yet — harmless, documented in DATABASE.md.
  }
}

/** Natural-language feedback handling for personalization. */
export async function handleMemoryFeedback(env, chatId, chatKey, userText, identity) {
  const trimmed = userText.trim();

  // "stop suggesting X" / "this is no longer relevant"
  const stopMatch = trimmed.match(/^stop (?:suggesting|recommending)\s+(.+)$/i);
  if (stopMatch) {
    const keyword = stopMatch[1].replace(/\b(automations?|ideas?|this|that|please)\b/gi, " ")
      .replace(/\s+/g, " ").trim().slice(0, 60);
    if (!keyword) {
      return sendChannelMessage(env, identity, chatId, "Stop suggesting what? Please name the topic.");
    }

    const pattern = `%${escapeLikePattern(keyword)}%`;
    const rows = await env.DB.prepare(
      `SELECT id, memory_key FROM user_memory
       WHERE platform = ? AND platform_user_id = ? AND active = 1
         AND (memory_key LIKE ? ESCAPE '\\' OR memory_value LIKE ? ESCAPE '\\')`
    ).bind(identity.platform, identity.platformUserId, pattern, pattern).all();

    const matches = rows.results || [];
    if (!matches.length) {
      return sendChannelMessage(
        env, identity, chatId,
        `I have no saved memory about "${keyword}", so there is nothing to stop suggesting.\n\nType /memory to see everything I remember.`
      );
    }

    await env.DB.batch([
      ...matches.map(memory =>
        env.DB.prepare("UPDATE user_memory SET active = 0, updated_at = ? WHERE id = ?")
          .bind(nowIso(), memory.id)
      ),
      ...matches.map(memory =>
        auditStatement(env, identity, memory.memory_key, "deactivate")
      )
    ]);

    return sendChannelMessage(
      env, identity, chatId,
      `STOPPED\n\nI removed ${matches.length} matching memor${matches.length === 1 ? "y" : "ies"} and will not base suggestions on them anymore.`
    );
  }

  return handleAiMessage(env, null, chatId, chatKey, trimmed, identity);
}

// =====================================================================
// V6 — KNOWLEDGE GRAPH, ANALYTICS, RESEARCH SCORING, ADAPTER INTEGRATIONS
// =====================================================================

// ---------------------------------------------------------------------
// Personal knowledge graph (Phase 34): D1 tables + indexed
// relationships, every row traceable to its source. No external graph
// database — this stays inside the existing free D1.
// ---------------------------------------------------------------------

export const GRAPH_ENTITY_KINDS = ["person", "project", "topic", "decision", "event"];

/**
 * LLM-assisted entity/relationship extraction over a text (bounded
 * input, one model call, strict JSON contract). Every extracted row
 * carries source_type + source_id, so the graph is always traceable.
 */
export async function extractKnowledgeGraph(env, identity, text, { sourceType, sourceId }) {
  const input = String(text || "").slice(0, 6000);
  if (input.length < 30) return { entities: 0, relationships: 0 };

  let extraction = null;
  try {
    const output = await groqChat(env, [
      {
        role: "system",
        content:
          "You extract a personal knowledge graph from text. Respond with ONE JSON object only: " +
          '{"entities":[{"kind":"person|project|topic|decision|event","name":"..."}],' +
          '"relationships":[{"from":"name","relation":"works on|relates to|decided|...","to":"name"}]}. ' +
          "Extract at most 6 entities and 6 relationships. Only include what the text explicitly states — never invent entities."
      },
      { role: "user", content: input }
    ], { temperature: 0, maxCompletionTokens: 500, purpose: "graph_extraction" });

    extraction = extractJsonObject(output);
  } catch (error) {
    logError("graph.extract", error, { sourceType });
    return { entities: 0, relationships: 0 };
  }

  if (!extraction) return { entities: 0, relationships: 0 };

  const entityIds = new Map();
  let entityCount = 0;

  for (const entity of (extraction.entities || []).slice(0, 6)) {
    const kind = GRAPH_ENTITY_KINDS.includes(entity.kind) ? entity.kind : "topic";
    const name = String(entity.name || "").trim().slice(0, 120);
    if (!name) continue;

    try {
      await env.DB.prepare(
        `INSERT INTO knowledge_entities (id, platform, platform_user_id, kind, name, source_type, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(platform, platform_user_id, kind, name) DO NOTHING`
      ).bind(
        generateId("kent"), identity.platform, identity.platformUserId,
        kind, name, sourceType, sourceId, nowIso()
      ).run();

      const row = await env.DB.prepare(
        "SELECT id FROM knowledge_entities WHERE platform = ? AND platform_user_id = ? AND kind = ? AND name = ?"
      ).bind(identity.platform, identity.platformUserId, kind, name).first();
      if (row) {
        entityIds.set(name.toLowerCase(), row.id);
        entityCount += 1;
      }
    } catch (error) {
      logError("graph.entity", error, { name });
    }
  }

  let relationshipCount = 0;
  for (const relationship of (extraction.relationships || []).slice(0, 6)) {
    const fromId = entityIds.get(String(relationship.from || "").toLowerCase());
    const toId = entityIds.get(String(relationship.to || "").toLowerCase());
    const relation = String(relationship.relation || "").trim().slice(0, 60);
    if (!fromId || !toId || !relation || fromId === toId) continue;

    try {
      await env.DB.prepare(
        `INSERT INTO knowledge_relationships
           (id, platform, platform_user_id, from_entity_id, to_entity_id, relation, source_type, source_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        generateId("krel"), identity.platform, identity.platformUserId,
        fromId, toId, relation, sourceType, sourceId, nowIso()
      ).run();
      relationshipCount += 1;
    } catch (error) {
      logError("graph.relationship", error);
    }
  }

  return { entities: entityCount, relationships: relationshipCount };
}

/** Graph search: matching entities + their relationships + sources. */
export async function searchKnowledgeGraph(env, identity, query) {
  const term = String(query || "").trim().slice(0, 80);
  if (!term) return { ok: true, results: [] };

  const entities = (await env.DB.prepare(
    `SELECT id, kind, name, source_type, source_id FROM knowledge_entities
     WHERE platform = ? AND platform_user_id = ? AND name LIKE ?
     ORDER BY created_at DESC LIMIT 10`
  ).bind(identity.platform, identity.platformUserId, `%${term}%`).all()).results || [];

  const results = [];
  for (const entity of entities) {
    const relationships = (await env.DB.prepare(
      `SELECT r.relation,
              CASE WHEN r.from_entity_id = ? THEN 'to' ELSE 'from' END AS direction,
              e.kind AS other_kind, e.name AS other_name
       FROM knowledge_relationships r
       JOIN knowledge_entities e
         ON e.id = CASE WHEN r.from_entity_id = ? THEN r.to_entity_id ELSE r.from_entity_id END
       WHERE (r.from_entity_id = ? OR r.to_entity_id = ?) LIMIT 10`
    ).bind(entity.id, entity.id, entity.id, entity.id).all()).results || [];

    results.push({
      kind: entity.kind,
      name: entity.name,
      source: `${entity.source_type}:${entity.source_id || "?"}`,
      related: relationships.map(rel =>
        `${rel.direction === "to" ? "→" : "←"} ${rel.relation} ${rel.other_name} (${rel.other_kind})`
      )
    });
  }
  return { ok: true, results };
}

// ---------------------------------------------------------------------
// Analytics (Phase 35) — computed from recorded data only
// ---------------------------------------------------------------------

export async function analyticsSummary(env, identity) {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const dayAgo = new Date(Date.now() - 86400000).toISOString();

  const [runs, tokens, latency, research, tasksCompleted, memoryGrowth, queueTimes] =
    await Promise.all([
      env.DB.prepare(
        `SELECT
           SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM automation_execution_runs WHERE created_at >= ? AND platform = ? AND platform_user_id = ?`
      ).bind(weekAgo, identity.platform, identity.platformUserId).first().catch(() => ({})),
      env.DB.prepare(
        `SELECT purpose, SUM(total_tokens) AS tokens, COUNT(*) AS calls
         FROM ai_usage_events WHERE created_at >= ?
         GROUP BY purpose ORDER BY tokens DESC LIMIT 10`
      ).bind(weekAgo).all().catch(() => ({ results: [] })),
      env.DB.prepare(
        `SELECT provider_id, AVG(latency_ms) AS latency FROM ai_usage_events
         WHERE created_at >= ? AND provider_id IS NOT NULL GROUP BY provider_id`
      ).bind(weekAgo).all().catch(() => ({ results: [] })),
      env.DB.prepare(
        "SELECT COUNT(*) AS c FROM research_reports WHERE created_at >= ? AND platform = ? AND platform_user_id = ?"
      ).bind(weekAgo, identity.platform, identity.platformUserId).first().catch(() => ({ c: 0 })),
      env.DB.prepare(
        "SELECT COUNT(*) AS c FROM tasks WHERE status = 'done' AND updated_at >= ? AND platform = ? AND platform_user_id = ?"
      ).bind(weekAgo, identity.platform, identity.platformUserId).first().catch(() => ({ c: 0 })),
      env.DB.prepare(
        "SELECT COUNT(*) AS c FROM user_memory WHERE created_at >= ? AND platform = ? AND platform_user_id = ?"
      ).bind(weekAgo, identity.platform, identity.platformUserId).first().catch(() => ({ c: 0 })),
      env.DB.prepare(
        `SELECT AVG((julianday(completed_at) - julianday(created_at)) * 86400000) AS avg_ms
         FROM automation_execution_runs
         WHERE completed_at IS NOT NULL AND created_at >= ? AND status = 'succeeded'`
      ).bind(weekAgo).first().catch(() => ({}))
    ]);

  const succeeded = runs?.succeeded ?? 0;
  const failed = runs?.failed ?? 0;
  const total = succeeded + failed;
  const totalTokens = (tokens.results || []).reduce(
    (sum, row) => sum + (Number(row.tokens) || 0), 0
  );

  return {
    automationRuns7d: { succeeded, failed, total, successRate: total ? Math.round(succeeded / total * 100) : null },
    tokensByPurpose: tokens.results || [],
    tokens7d: totalTokens,
    tokenForecast7d: Math.round(totalTokens), // linear estimate: last 7 days ≈ next 7 days
    forecastNote: "Token forecast is a linear estimate from the last 7 days of provider-reported usage — not a quota guarantee.",
    providerLatency: (latency.results || []).map(row => ({
      providerId: row.provider_id,
      avgLatencyMs: Math.round(Number(row.latency) || 0)
    })),
    queueAvgMs: Math.round(Number(queueTimes?.avg_ms) || 0),
    researchReports7d: research?.c ?? 0,
    tasksCompleted7d: tasksCompleted?.c ?? 0,
    memoriesAdded7d: memoryGrowth?.c ?? 0,
    recordedFrom: dayAgo
  };
}

// ---------------------------------------------------------------------
// Research source quality scoring (Phase 28)
//
// Structural heuristics only — https, recency, substance. No invented
// "authority" rankings; scores are visible and explainable.
// ---------------------------------------------------------------------

export function scoreResearchSource(source, now = Date.now()) {
  let score = 0;
  const notes = [];

  if (String(source.url || "").startsWith("https://")) {
    score += 1;
    notes.push("https");
  }

  if (source.published_date || source.publishedDate) {
    const published = Date.parse(source.published_date || source.publishedDate);
    if (Number.isFinite(published)) {
      const ageDays = (now - published) / 86400000;
      if (ageDays <= 7) {
        score += 2;
        notes.push("fresh (<7d)");
      } else if (ageDays <= 30) {
        score += 1;
        notes.push("recent (<30d)");
      } else {
        notes.push("older");
      }
    }
  }

  const content = String(source.content || source.summary || "");
  if (content.length > 800) {
    score += 2;
    notes.push("substantial");
  } else if (content.length > 200) {
    score += 1;
    notes.push("moderate");
  } else {
    notes.push("thin");
  }

  return { score, maxScore: 5, notes: notes.join(", ") };
}

// ---------------------------------------------------------------------
// Email and calendar (Phases 30/31) — through the user's own Google
// Apps Script adapter, exactly like the Drive integration: OAuth
// happens on the user's own Google account, the Worker never sees
// credentials, and every function is allowlisted.
//
// Blocked without configuration — the commands explain precisely what
// to configure instead of failing silently.
// ---------------------------------------------------------------------

export const ADAPTER_EMAIL_FUNCTIONS = ["gmailSearch", "gmailRead"];
export const ADAPTER_CALENDAR_FUNCTIONS = ["calendarList", "calendarCreate"];

export function adapterFunctionsConfigured(env, required) {
  const configured = String(env.GOOGLE_SCRIPT_FUNCTIONS || "")
    .split(",")
    .map(name => name.trim())
    .filter(Boolean);
  return required.filter(name => !configured.includes(name));
}

export async function isEmailConfigured(env) {
  return isAdapterEnabled(env) &&
    adapterFunctionsConfigured(env, ["gmailSearch"]).length === 0;
}

export async function isCalendarConfigured(env) {
  return isAdapterEnabled(env) &&
    adapterFunctionsConfigured(env, ["calendarList"]).length === 0;
}

/** /email [query] — searches the user's Gmail through the adapter. */
export async function handleEmailCommand(env, chatId, identity, arg) {
  // v8: native OAuth first — the adapter remains as fallback.
  const nativeAccount = await resolveGoogleAccount(env, identity, "auth/gmail.readonly").catch(() => null);
  if (nativeAccount && !nativeAccount.missingScope) {
    const query = arg.trim().slice(0, 200) || "is:unread";
    try {
      const { messages } = await gmailSearchNative(env, nativeAccount, query, 5);
      await recordSystemEvent(env, "info", "email.nativeSearch",
        "Gmail searched via native OAuth", { query });
      return sendChannelMessage(env, identity, chatId,
        !messages.length
          ? `EMAIL — ${query}\n\nNo messages matched.`
          : `EMAIL — ${query}\n\n` +
            messages.map(message =>
              `From: ${String(message.from).replace(/</g, "(").replace(/>/g, ")")}\nSubject: ${message.subject}\n${message.snippet}`
            ).join("\n\n") +
            "\n\n(via your connected Google account — /draft prepares replies, sending stays approval-gated)");
    } catch (error) {
      logError("email.native", error);
      return sendChannelMessage(env, identity, chatId,
        `EMAIL\n\nThe Gmail lookup failed: ${String(error.message || error).slice(0, 140)}`);
    }
  }
  if (!(await isEmailConfigured(env))) {
    return sendChannelMessage(
      env, identity, chatId,
      "EMAIL\n\nNot configured. This integration runs entirely through your own Google Apps Script adapter (your OAuth, your account — nothing is stored by the hub):\n\n" +
      "1. Your adapter must implement gmailSearch(query, maxResults) returning { ok: true, messages: [{ id, from, subject, date, snippet }] }.\n" +
      "2. Add gmailSearch to the GOOGLE_SCRIPT_FUNCTIONS allowlist.\n" +
      "3. Enable adapter actions (see AUTOMATIONS.md).\n\n" +
      "No email credentials are ever stored or sent through Telegram."
    );
  }

  const query = arg.trim().slice(0, 200) || "is:unread";
  let data;
  try {
    data = await callDriveAdapter(env, "gmailSearch", { query, maxResults: 5 });
  } catch (error) {
    logError("email.search", error, { query });
    return sendChannelMessage(env, identity, chatId, `EMAIL\n\nThe adapter request failed: ${String(error.message || error).slice(0, 160)}`);
  }

  const messages = Array.isArray(data?.messages) ? data.messages : [];
  if (!messages.length) {
    return sendChannelMessage(env, identity, chatId, `EMAIL\n\nNo messages matched "${query}".`);
  }

  const lines = messages.slice(0, 5).map((message, index) =>
    `${index + 1}. ${String(message.subject || "(no subject)").slice(0, 90)}\n   from ${String(message.from || "?").slice(0, 60)} — ${String(message.snippet || "").slice(0, 100)}`
  );
  return sendChannelMessage(
    env, identity, chatId,
    `EMAIL SEARCH — "${query}"\n\n${lines.join("\n\n")}\n\nSearched through your own adapter; nothing was stored.`
  );
}

/** /calendar [today|week] — lists events through the adapter. */
export async function handleCalendarCommand(env, chatId, identity, arg) {
  // v8: native OAuth first — the adapter remains as fallback.
  const nativeAccount = await resolveGoogleAccount(env, identity, "auth/calendar").catch(() => null);
  if (nativeAccount && !nativeAccount.missingScope) {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const agenda = await GOOGLE_TOOL_DEFS.calendar_daily_agenda.runNative(env, nativeAccount, { date: today });
      await recordSystemEvent(env, "info", "calendar.nativeAgenda",
        "Calendar read via native OAuth", { date: today });
      return sendChannelMessage(env, identity, chatId,
        !agenda.events.length
          ? `CALENDAR — ${today}\n\nNothing scheduled today.`
          : `CALENDAR — ${today}\n\n` +
            agenda.events.map(event =>
              `${String(event.start).slice(11, 16)} ${event.title}${event.location ? ` (${event.location})` : ""}`
            ).join("\n"));
    } catch (error) {
      logError("calendar.native", error);
      return sendChannelMessage(env, identity, chatId,
        `CALENDAR\n\nThe calendar lookup failed: ${String(error.message || error).slice(0, 140)}`);
    }
  }
  if (!(await isCalendarConfigured(env))) {
    return sendChannelMessage(
      env, identity, chatId,
      "CALENDAR\n\nNot configured. This integration runs through your own Google Apps Script adapter:\n\n" +
      "1. Your adapter must implement calendarList(fromIso, toIso) returning { ok: true, events: [{ title, startIso, endIso }] }.\n" +
      "2. Add calendarList (and calendarCreate for automations) to GOOGLE_SCRIPT_FUNCTIONS.\n" +
      "3. Enable adapter actions (AUTOMATIONS.md).\n\n" +
      "Event-creating automations always require plan approval — no event is ever created silently, and I never invent times."
    );
  }

  const days = arg.trim().toLowerCase() === "week" ? 7 : 1;
  const from = new Date();
  const to = new Date(Date.now() + days * 86400000);

  let data;
  try {
    data = await callDriveAdapter(env, "calendarList", {
      fromIso: from.toISOString(),
      toIso: to.toISOString()
    });
  } catch (error) {
    logError("calendar.list", error);
    return sendChannelMessage(env, identity, chatId, `CALENDAR\n\nThe adapter request failed: ${String(error.message || error).slice(0, 160)}`);
  }

  const events = Array.isArray(data?.events) ? data.events : [];
  if (!events.length) {
    return sendChannelMessage(env, identity, chatId, `CALENDAR\n\nNo events in the next ${days === 1 ? "day" : "7 days"}.`);
  }

  return sendChannelMessage(
    env, identity, chatId,
    `CALENDAR — next ${days === 1 ? "day" : "7 days"}\n\n` +
    events.slice(0, 10).map(event =>
      `${String(event.startIso || "?").replace("T", " ").slice(0, 16)} UTC — ${String(event.title || "(untitled)").slice(0, 80)}`
    ).join("\n")
  );
}

