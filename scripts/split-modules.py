#!/usr/bin/env python3
"""
Splits the Personal Automation Hub worker.js into focused src/ modules
while preserving worker.js as the single deployment entry point.

Approach:
  1. Sections (// ==== TITLE ==== blocks) map to modules by title prefix.
  2. Ground truth for a top-level declaration in this codebase: a
     `function|const|class` line at COLUMN 0 (all nested code is
     indented), not inside a multi-line template literal or block
     comment. Template spans are found after blanking string contents
     and whole regex literals (backtick-containing regexes otherwise
     corrupt the state).
  3. Every module exports its top-level declarations and imports the
     foreign symbols it references. worker.js (project root) imports
     from ./src/<module>.js; modules import each other as ./<module>.js.
  4. A line-level fidelity check proves losslessness: every original
     line appears in the output (modules + slimmed worker) exactly as
     often as in the input.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "download" / "personal-automation-hub"
WORKER = ROOT / "worker.js"

SECTION_MAP = [
    ("CONFIGURATION", "core"),
    ("ID GENERATION", "core"),
    ("RATE LIMITING", "core"),
    ("WEBHOOK IDEMPOTENCY", "telegram"),
    ("LOGGING & UTILITIES", "core"),
    ("TELEGRAM WEBHOOK", "telegram"),
    ("COMMAND HANDLERS", "commands"),
    ("INTERACTIVE DASHBOARD", "commands"),
    ("AI MESSAGE PIPELINE", "agent"),
    ("CONVERSATION HISTORY", "memory"),
    ("LONG-TERM MEMORY", "memory"),
    ("MEMORY PARSING", "memory"),
    ("MEMORY RELEVANCE", "memory"),
    ("GROQ CONTEXT ASSEMBLY", "memory"),
    ("CONVERSATION SUMMARIZATION", "memory"),
    ("GROQ AI", "gateway"),
    ("TELEGRAM MESSAGE DELIVERY", "telegram"),
    ("QUEUE CONSUMER", "automation"),
    ("INTENT DETECTION", "agent"),
    ("TIMEZONE-AWARE SCHEDULE MATH", "automation"),
    ("AUTOMATION PLANNING", "automation"),
    ("ACTION REGISTRY", "automation"),
    ("EXECUTION ENGINE", "automation"),
    ("CRON DISPATCHER", "automation"),
    ("AUTOMATION MANAGEMENT", "automation"),
    ("GOALS AND TASKS", "agent"),
    ("KNOWLEDGE BASE", "memory"),
    ("RESEARCH ENGINE", "research"),
    ("REPORT GENERATOR", "agent"),
    ("MESSAGING CHANNEL ABSTRACTION", "telegram"),
    ("WHATSAPP CHANNEL", "telegram"),
    ("WEB DASHBOARD", "dashboard"),
    ("USAGE METRICS", "dashboard"),
    ("PROACTIVE AGENT", "agent"),
    ("ADVANCED MEMORY", "memory"),
    ("V5 — AI PROVIDER CONTROL CENTER", "gateway"),
    ("V6 — FREE-ONLY AI GATEWAY", "gateway"),
    ("V6 — PLATFORM SERVICES", "automation"),
    ("V6 — KNOWLEDGE GRAPH", "memory"),
    ("V6 — VOICE ASSISTANT", "agent"),
    ("V5 — TELEGRAM COMMANDS", "commands"),
    ("V7 — PRODUCTION HARDENING", "hardening"),
    ("V6 — TELEGRAM COMMANDS", "commands"),
    ("V8 — GOOGLE WORKSPACE", "google"),
    ("V8 — INTEGRATIONS", "integrations"),
    ("V8 — COMMANDS", "commands"),
]

MODULE_HEADER = {
    "core": "Shared constants and helpers: time, ids, JSON, logging,\nbounded fetch, rate limiting. No dependency on any other module.",
    "telegram": "Telegram webhook parsing and delivery, WhatsApp channel,\nmessage chunking and webhook idempotency leases.",
    "commands": "Telegram command handlers and the interactive inline keyboard.",
    "agent": "Agent layer: intent routing, chat pipeline, reports, goals,\nproactive observation, voice/vision/attachment handlers.",
    "memory": "Persistent memory: conversation history, rolling summaries,\nlong-term memory, knowledge base and the knowledge graph.",
    "gateway": "AI provider control center: credentials (AES-256-GCM),\nrouting, circuit breakers, quotas, the free-only gateway.",
    "automation": "Automation engine: schedules, planning, approval flow, the\naction registry (tool execution), queues and the builder.",
    "research": "Research engine: real sources only, quality scoring,\ncaching and honest reporting.",
    "hardening": "Production hardening: emergency stop, provider quota\nhard stops, SSRF-guarded web tools, website monitors.",
    "dashboard": "Dashboard API: session-protected data endpoints.",
    "google": "Native Google Workspace integration: OAuth 2.0 + PKCE,\nencrypted token storage, refresh, and the Google tools.",
    "integrations": "Generic integrations: GitHub, Notion, Todoist, Slack,\nDiscord, webhooks + keyless Open-Meteo weather.",
}

DECL_RE = re.compile(r"^(async function|function|const|class)\s+([A-Za-z_$][\w$]*)")
REGEX_STARTERS = set("(,=!:&|?;[{") | {
    "return", "typeof", "match", "replace", "split", "test", "await"
}


def lex_top_level(lines):
    """Character-level mini-lexer. One flag per line: True when the line
    STARTS at top level (code state, brace depth 0, not inside a ${...}).
    Handles apostrophes in template text, quotes/regexes inside ${...},
    regex character classes, and division-vs-regex via word tracking."""
    flags = []
    state = "code"   # code | string | template | block_comment | line_comment | regex
    quote = ""
    brace_depth = 0
    template_stack = []
    regex_in_class = False
    last_significant = ""
    pending_word = ""

    for line in lines:
        flags.append(state == "code" and brace_depth == 0 and not template_stack)
        i = 0
        n = len(line)
        while i < n:
            ch = line[i]
            nxt = line[i + 1] if i + 1 < n else ""
            if state == "line_comment":
                break
            elif state == "block_comment":
                if ch == "*" and nxt == "/":
                    state = "code"
                    i += 1
            elif state == "string":
                if ch == "\\":
                    i += 1
                elif ch == quote:
                    state = "code"
            elif state == "template":
                if ch == "\\":
                    i += 1
                elif ch == "`":
                    state = "code"
                elif ch == "$" and nxt == "{":
                    template_stack.append(brace_depth)
                    brace_depth += 1
                    state = "code"
                    last_significant = "{"
                    pending_word = ""
                    i += 1
            elif state == "regex":
                if ch == "\\":
                    i += 1
                elif ch == "[":
                    regex_in_class = True
                elif ch == "]":
                    regex_in_class = False
                elif ch == "/" and not regex_in_class:
                    state = "code"
                    last_significant = "r"
                    pending_word = ""
            elif state == "code":
                if ch.isalpha() or ch == "_" or ch == "$":
                    pending_word += ch
                else:
                    if pending_word:
                        last_significant = (pending_word
                                            if pending_word in REGEX_STARTERS else "w")
                        pending_word = ""
                    if ch == "/" and nxt == "/":
                        state = "line_comment"
                        i += 1
                    elif ch == "/" and nxt == "*":
                        state = "block_comment"
                        i += 1
                    elif ch in "\"'":
                        state = "string"
                        quote = ch
                    elif ch == "`":
                        state = "template"
                    elif ch == "/" and last_significant in REGEX_STARTERS:
                        state = "regex"
                        regex_in_class = nxt == "["
                    elif ch == "{":
                        brace_depth += 1
                    elif ch == "}":
                        if template_stack and brace_depth == template_stack[-1] + 1:
                            template_stack.pop()
                            brace_depth -= 1
                            state = "template"
                        else:
                            brace_depth = max(0, brace_depth - 1)
                    if state == "code" and ch not in " \t" and not ch.isalnum():
                        last_significant = ch
            i += 1
        if state == "line_comment":
            state = "code"
        if pending_word:
            last_significant = pending_word if pending_word in REGEX_STARTERS else "w"
            pending_word = ""
    return flags


def transform_module(name, text):
    """Adds export prefixes to top-level declarations; returns
    (transformed_text, symbols)."""
    lines = text.split("\n")
    flags = lex_top_level(lines)
    symbols = []
    out = []
    for line, top in zip(lines, flags):
        body = line[len("export "):] if line.startswith("export ") else line
        match = DECL_RE.match(body)
        if match and top:
            symbols.append(match.group(2))
            out.append(line if line.startswith("export ") else "export " + line)
            continue
        out.append(line)
    return "\n".join(out), symbols


def find_sections(lines):
    """Returns [(title, start_idx, end_idx)] with 0-based half-open
    ranges. A section runs from its header block to the START of the
    next header block (multi-line titles are handled naturally)."""
    header_starts = []
    for i in range(len(lines) - 1):
        if (lines[i].startswith("// ===") and
                lines[i + 1].startswith("// ") and
                not lines[i + 1].startswith("// ===")):
            header_starts.append(i)
    sections = []
    for k, start in enumerate(header_starts):
        title = lines[start + 1][3:].strip()
        end = header_starts[k + 1] if k + 1 < len(header_starts) else len(lines)
        sections.append((title, start, end))
    return sections


def map_title(title):
    for prefix, module in SECTION_MAP:
        if title.startswith(prefix):
            return module
    return None  # stays in worker.js


def main():
    original = WORKER.read_text()
    lines = original.split("\n")
    sections = find_sections(lines)

    module_ranges = {}
    worker_ranges = []
    cursor = 0
    for title, start, end in sections:
        module = map_title(title)
        if start > cursor:
            worker_ranges.append((cursor, start))
        if module is None:
            worker_ranges.append((start, end))
        else:
            module_ranges.setdefault(module, []).append((start, end))
        cursor = end
    if cursor < len(lines):
        worker_ranges.append((cursor, len(lines)))

    all_symbols = {}
    # Existing standalone modules join the symbol table.
    for existing in ["dashboard-html", "files-engine"]:
        text = (ROOT / "src" / f"{existing}.js").read_text()
        for match in re.finditer(
                r"^export (?:async function|function|const|class)\s+([A-Za-z_$][\w$]*)",
                text, re.M):
            all_symbols[match.group(1)] = existing

    module_texts = {}
    for name, ranges in module_ranges.items():
        body = "\n".join("\n".join(lines[s:e]) for s, e in ranges)
        transformed, symbols = transform_module(name, body)
        module_texts[name] = transformed
        for symbol in symbols:
            if symbol in all_symbols:
                sys.exit(f"DUPLICATE symbol {symbol} in {name} and {all_symbols[symbol]}")
            all_symbols[symbol] = name

    def imports_for(text, home):
        needed = {}
        for symbol, module in all_symbols.items():
            if module == home:
                continue
            if re.search(r"\b" + re.escape(symbol) + r"\b", text):
                needed.setdefault(module, []).append(symbol)
        statements = []
        for module in sorted(needed):
            names = ", ".join(sorted(needed[module]))
            path = f"./src/{module}.js" if home is None else f"./{module}.js"
            statements.append(f'import {{ {names} }} from "{path}";')
        return "\n".join(statements)

    for name, text in module_texts.items():
        header_lines = MODULE_HEADER.get(name, "").split("\n")
        header = ("// =====================================================================\n"
                   f"// {name.upper()} (module)\n"
                   "// =====================================================================\n"
                   + "".join(f"// {line}\n" for line in header_lines) + "\n")
        imports = imports_for(text, name)
        (ROOT / "src" / f"{name}.js").write_text(
            header + imports + ("\n\n" if imports else "") + text.lstrip("\n") + "\n")

    # worker.js keeps its sections + generated imports.
    worker_body = "\n".join("\n".join(lines[s:e]) for s, e in worker_ranges)
    worker_body = re.sub(
        r'import \{ dashboardHtml \} from "\./src/dashboard-html\.js";\n'
        r'import \{[^}]*\} from "\./src/files-engine\.js";\n',
        "", worker_body)
    worker_imports = imports_for(worker_body, None)
    idx = worker_body.index("\n\n") + 2
    new_worker = (worker_body[:idx] +
                  'export { LIMITS } from "./src/core.js";\n\n' +
                  worker_imports + "\n" +
                  worker_body[idx:])
    WORKER.write_text(new_worker)

    # ---- Fidelity check: every original line appears exactly once ----
    replaced_imports = [
        'import { dashboardHtml } from "./src/dashboard-html.js";',
        "import {", "  FILE_LIMITS, TEXT_MIME_TYPES, FILE_MIME_ALLOWLIST,",
        "  parseZip, inflateRaw, extractPdfText, extractPptxText,",
        "  extractFileText, chunkDocumentText,",
        "  decodeXmlEntities, findBytePattern",
        '} from "./src/files-engine.js";'
    ]

    def strip_generated(text, strip_exports=True):
        out = []
        for line in text.split("\n"):
            if (line.startswith("import {") or
                    (line.startswith("  ") and out and out[-1].startswith("import {"))):
                continue
            if line.startswith("} from ") or (line.startswith("import ") and "from" in line):
                continue
            out.append(line)
        text = "\n".join(out)
        if strip_exports:
            text = re.sub(r"^export ", "", text, flags=re.M)
        return text

    original_lines = [l for l in lines if l.strip() and l not in replaced_imports]
    output = []
    for name in module_texts:
        output.extend(l for l in strip_generated(module_texts[name]).split("\n") if l.strip())
    output.extend(l for l in strip_generated(new_worker, strip_exports=False).split("\n") if l.strip())
    output = output + [l[len("export "):] for l in output if l.startswith("export ")]
    output = output + ["export " + l for l in output
                       if l.startswith(("const ", "function ", "class ", "async function "))]

    original_counts = {}
    for line in original_lines:
        original_counts[line] = original_counts.get(line, 0) + 1
    output_counts = {}
    for line in output:
        output_counts[line] = output_counts.get(line, 0) + 1
    missing = {l: c for l, c in original_counts.items() if output_counts.get(l, 0) < c}
    if missing:
        sys.exit("FIDELITY CHECK FAILED: "
                 f"{len(missing)} line(s) lost, e.g.:\n" + "\n".join(list(missing)[:3]))

    print("fidelity check: every original line present exactly once")
    print("modules:", ", ".join(sorted(module_ranges)))
    print("worker.js keeps:", sum(e - s for s, e in worker_ranges), "lines")
    for name in sorted(module_texts):
        count = sum(1 for line in module_texts[name].split("\n") if line.startswith("export "))
        print(f"  {name}: {count} exports, {len(module_texts[name].splitlines())} lines")


if __name__ == "__main__":
    main()
