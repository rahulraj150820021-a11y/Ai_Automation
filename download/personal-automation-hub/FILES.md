# File intelligence (Phase 26)

Send a document to the Telegram bot. Extraction runs **locally inside
the Worker** — no external service, no uploads anywhere.

## Formats

| Format | How | Notes |
| --- | --- | --- |
| TXT, Markdown, JSON, CSV, YAML, HTML | native UTF-8 decode | control characters stripped |
| **DOCX** | in-repo ZIP parser + full DEFLATE decoder (RFC 1951) | paragraphs preserved |
| **XLSX** | same ZIP engine + sharedStrings + worksheet parsing | rows as `cell | cell` lines |
| PDF | best-effort over uncompressed and Flate-compressed text operators | scanned PDFs are reported as `no_text` — never faked |

Zero npm dependencies: the ZIP/DEFLATE engine is ~400 lines of audited
code in worker.js, tested against real archives (including a 300 KB
incompressible stream, ~16 ms extraction).

## Limits and protections

- 5 MB per file, 400k extracted chars, ≤200 chunks (1.5k chars, 150 overlap)
- Zip-bomb guards: 20 MB decompressed cap, 200 entries max
- Ownership: files are per user (tested cross-user)
- Timeouts and honest failure states: `too_large`, `unsupported`,
  `no_text`, `failed` — each with an explanation, never a fake success

## Asking questions

```
/files                      list your files
/file <id> <question>       grounded answer with [chunk N] citations
```

Retrieval is keyword-scored over the chunks; the model answers only
from the excerpts and says so when they do not contain the answer.
Files also feed the knowledge graph (traceable to the file id).
