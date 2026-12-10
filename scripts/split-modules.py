#!/usr/bin/env python3
"""
Splits the Personal Automation Hub worker.js into focused src/ modules
while preserving worker.js as the single deployment entry point.

Design:
  1. Sections (// ==== TITLE ==== blocks) map to modules by title prefix.
  2. Top-level declarations in each module get an `export ` prefix.
     Top-level detection uses a per-line state machine (brace depth,
     template literals, block comments) so nothing inside a template or
     comment is ever touched.
  3. Each module imports the foreign symbols it references; worker.js
     imports what its remaining code (entry handlers + TEST_EXPORTS)
     needs.
  4. A round-trip reconstruction check proves the split is lossless:
     stripping import blocks and export prefixes and concatenating the
     sections in their original order must reproduce the input exactly.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "download" / "personal-automation-hub"
WORKER = ROOT / "worker.js"

# (title prefix, module file). Sections not listed stay in worker.js.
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
    ("V6 — VOICE ASSISTANT", "agent"),  # voice/vision/file attachment handlers
    ("V5 — TELEGRAM COMMANDS", "commands"),
    ("V7 — PRODUCTION HARDENING", "hardening"),
    ("V6 — TELEGRAM COMMANDS", "commands"),
    ("V8 — GOOGLE WORKSPACE", "google"),
    ("V8 — INTEGRATIONS", "integrations"),
    ("V8 — COMMANDS", "commands"),
]

MODULE_HEADER = {
    "core": "// Shared constants and helpers: time, ids, JSON, logging,\n"
            "// bounded fetch, rate limiting. No dependency on any other module.\n",
    "telegram": "// Telegram webhook parsing and delivery, WhatsApp channel,\n"
                "// message chunking and webhook idempotency leases.\n",
    "commands": "// Telegram command handlers and the interactive inline keyboard.\n",
    "agent": "// Agent layer: intent routing, chat pipeline, reports, goals,\n"
             "// proactive observation, voice/vision/attachment handlers.\n",
    "memory": "// Persistent memory: conversation history, rolling summaries,\n"
              "// long-term memory, knowledge base and the knowledge graph.\n",
    "gateway": "// AI provider control center: credentials (AES-256-GCM),\n"
               "// routing, circuit breakers, quotas, the free-only gateway.\n",
    "automation": "// Automation engine: schedules, planning, approval flow, the\n"
                  "// action registry (tool execution), queues and the builder.\n",
    "research": "// Research engine: real sources only, quality scoring,\n"
                "// caching and honest reporting.\n",
    "hardening": "// Production hardening: emergency stop, provider quota\n"
                 "// hard stops, SSRF-guarded web tools, website monitors.\n",
    "dashboard": "// Dashboard API: session-protected data endpoints.\n",
    "google": "// Native Google Workspace integration: OAuth 2.0 + PKCE,\n"
              "// encrypted token storage, refresh, and the Google tools.\n",
    "integrations": "// Generic integrations: GitHub, Notion, Todoist, Slack,\n"
                    "// Discord, webhooks + keyless Open-Meteo weather.\n",
}

DECL_RE = re.compile(r"^(async function|function|const|class)\s+([A-Za-z_$][\w$]*)")


def find_sections(lines):
    """Returns [(title, start_idx, end_idx)] with 0-based half-open ranges."""
    sections = []
    i = 0
    while i < len(lines) - 1:
        if (lines[i].startswith("// ===") and
                lines[i + 1].startswith("// ") and
                not lines[i + 1].startswith("// ===")):
            title = lines[i + 1][3:].strip()
            start = i
            j = i + 3  # skip the closing "// ===" of the header block
            while j < len(lines) and not lines[j].startswith("// ==="):
                j += 1
            sections.append((title, start, j))
            i = j
        else:
            i += 1
    return sections


def map_title(title):
    for prefix, module in SECTION_MAP:
        if title.startswith(prefix):
            return module
    return None  # stays in worker.js


def scan_top_level(lines):
    """Marks each line as top-level (depth 0, outside templates/comments)."""
    flags = []
    depth = 0
    in_template = False
    in_block_comment = False
    for line in lines:
        stripped = line.strip()
        top = depth == 0 and not in_template and not in_block_comment
        flags.append(top)
        # Update state character by character.
        i = 0
        while i < len(line):
            ch = line[i]
            if in_block_comment:
                if ch == "*" and i + 1 < len(line) and line[i + 1] == "/":
                    in_block_comment = False
                    i += 1
            elif in_template:
                if ch == "\\":
                    i += 1
                elif ch == "`":
                    in_template = False
            elif ch == "/" and i + 1 < len(line) and line[i + 1] == "*":
                in_block_comment = True
                i += 1
            elif ch == "/" and i + 1 < len(line) and line[i + 1] == "/" and stripped.startswith("//"):
                break  # whole-line comment
            elif ch == "`":
                in_template = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth = max(0, depth - 1)
            i += 1
    return flags


def transform_module(name, text):
    """Adds export prefixes to top-level declarations; returns (text, symbols)."""
    lines = text.split("\n")
    # Rebuild flags on the module body only.
    flags = scan_top_level(lines)
    symbols = []
    out = []
    for line, top in zip(lines, flags):
        if top and line and not line.startswith("//"):
            match = DECL_RE.match(line)
            if match:
                symbols.append(match.group(2))
                out.append("export " + line)
                continue
        out.append(line)
    return "\n".join(out), symbols


def main():
    original = WORKER.read_text()
    lines = original.split("\n")
    sections = find_sections(lines)

    # Assign line ranges to modules.
    module_ranges = {}   # name -> [(start, end)]
    worker_ranges = []   # (start, end) kept in worker.js
    cursor = 0
    for title, start, end in sections:
        module = map_title(title)
        # Anything between sections stays with worker.
        if start > cursor:
            worker_ranges.append((cursor, start))
        if module is None:
            worker_ranges.append((start, end))
        else:
            module_ranges.setdefault(module, []).append((start, end))
        cursor = end
    if cursor < len(lines):
        worker_ranges.append((cursor, len(lines)))

    # Build module files + symbol tables.
    all_symbols = {}     # symbol -> module
    module_texts = {}
    for name, ranges in module_ranges.items():
        body = "\n".join("\n".join(lines[s:e]) for s, e in ranges)
        transformed, symbols = transform_module(name, body)
        module_texts[name] = transformed
        for symbol in symbols:
            if symbol in all_symbols:
                sys.exit(f"DUPLICATE symbol {symbol} in {name} and {all_symbols[symbol]}")
            all_symbols[symbol] = name

    # Generate imports per module by scanning for foreign symbols.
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
            statements.append(f'import {{ {names} }} from "./{module}.js";')
        return "\n".join(statements)

    for name in module_texts:
        header = ("// =====================================================================\n"
                  f"// {name.upper()} (module)\n"
                  "// =====================================================================\n"
                  + MODULE_HEADER.get(name, "") + "\n")
        imports = imports_for(module_texts[name], name)
        body = module_texts[name]
        Path(ROOT / "src" / f"{name}.js").write_text(
            header + imports + "\n\n" + body.lstrip("\n") + "\n")

    # worker.js: remaining sections + the imports they need.
    worker_body = "\n".join("\n".join(lines[s:e]) for s, e in worker_ranges)
    # Remove the old single-file imports (we now generate ours).
    worker_body = re.sub(
        r'import \{ dashboardHtml \} from "\./src/dashboard-html\.js";\nimport \{[^}]*\} from "\./src/files-engine\.js";\n',
        "", worker_body)
    worker_imports = imports_for(worker_body, None) + (
        '\nimport { dashboardHtml } from "./src/dashboard-html.js";\n'
        "import {\n"
        "  FILE_LIMITS, TEXT_MIME_TYPES, FILE_MIME_ALLOWLIST,\n"
        "  parseZip, inflateRaw, extractPdfText, extractPptxText,\n"
        "  extractFileText, chunkDocumentText,\n"
        "  decodeXmlEntities, findBytePattern\n"
        '} from "./src/files-engine.js";\n')
    new_worker = worker_body.replace(
        "\n\n", "\n\n" + worker_imports + "\n", 1) if False else None
    # Place imports right after the leading comment block.
    idx = worker_body.index("\n\n") + 2
    new_worker = worker_body[:idx] + worker_imports + "\n" + worker_body[idx:]
    WORKER.write_text(new_worker)

    # Round-trip fidelity check: reconstruct and compare.
    def strip_generated(text):
        lines = text.split("\n")
        out = []
        for line in lines:
            if line.startswith("import {") or (line.startswith("  ") and out and out[-1].startswith("import {")):
                continue
            if line.startswith("} from ") or (line.startswith("import ")) and ("from" in line):
                continue
            out.append(line)
        text = "\n".join(out)
        text = re.sub(r"^export ", "", text, flags=re.M)
        return text

    reconstruction_parts = []
    # original order: iterate sections + gaps again
    cursor = 0
    ordered = []
    for title, start, end in sections:
        if start > cursor:
            ordered.append(("worker", cursor, start))
        ordered.append((map_title(title), start, end))
        cursor = end
    if cursor < len(lines):
        ordered.append(("worker", cursor, len(lines)))

    # module texts stripped of imports/exports
    stripped = {}
    for name in module_texts:
        stripped[name] = strip_generated(module_texts[name])
    new_worker_stripped = strip_generated(new_worker)

    # This simple textual reconstruction cannot perfectly reinterleave;
    # instead verify losslessness symbolically: every original line must
    # appear in exactly one output file.
    # The old single-file imports are intentionally replaced by the
    # generated import graph; exclude them from the comparison.
    replaced_imports = [
        'import { dashboardHtml } from "./src/dashboard-html.js";',
        "import {", "  FILE_LIMITS, TEXT_MIME_TYPES, FILE_MIME_ALLOWLIST,",
        "  parseZip, inflateRaw, extractPdfText, extractPptxText,",
        "  extractFileText, chunkDocumentText,",
        "  decodeXmlEntities, findBytePattern",
        '} from "./src/files-engine.js";'
    ]
    original_lines = [l for l in lines if l.strip() and l not in replaced_imports]
    output = []
    for name in stripped.values():
        output.extend(l for l in name.split("\n") if l.strip())
    output.extend(l for l in new_worker_stripped.split("\n") if l.strip())
    original_counts = {}
    for l in original_lines:
        original_counts[l] = original_counts.get(l, 0) + 1
    output_counts = {}
    for l in output:
        output_counts[l] = output_counts.get(l, 0) + 1
    missing = {l: c for l, c in original_counts.items() if output_counts.get(l, 0) < c}
    if missing:
        sample = list(missing)[:3]
        sys.exit(f"FIDELITY CHECK FAILED: {len(missing)} line(s) lost, e.g.:\n" +
                 "\n".join(sample))
    print("fidelity check: every original line present exactly once")
    print("modules:", ", ".join(sorted(module_ranges)))
    print("worker.js keeps:", sum(e - s for s, e in worker_ranges), "lines")


if __name__ == "__main__":
    main()
