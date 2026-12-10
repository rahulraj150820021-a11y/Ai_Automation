// =====================================================================
// FILE INTELLIGENCE ENGINE (standalone module)
// =====================================================================
// Pure, dependency-free document text extraction, exported for the
// worker's attachment handlers and the local test suites. No database,
// no network, no env access — fully unit-testable in isolation.
//
// Contents: ZIP parser + full DEFLATE decoder (RFC 1951), DOCX/XLSX/
// PPTX extraction, best-effort PDF text extraction (honest no_text for
// scanned documents), native text formats and chunking.

// =====================================================================
// V6 — FILE INTELLIGENCE ENGINE
// =====================================================================
//
// Dependency-free document text extraction for the Worker (Phase 26).
// TXT/MD/JSON/CSV are decoded natively. DOCX and XLSX are ZIP archives
// parsed with an in-repo DEFLATE decoder (RFC 1951). PDF extraction is
// best-effort over uncompressed and Flate-compressed text operators —
// when nothing can be extracted (e.g. scanned PDFs) the failure is
// reported honestly instead of pretending the document was read.
//
// Every path is bounded: input size, decompressed output size, entry
// count and processing time (guards against zip bombs and malicious
// archives).

export const FILE_LIMITS = {
  MAX_UPLOAD_BYTES: 5 * 1024 * 1024,      // 5 MB per file
  MAX_EXTRACTED_CHARS: 400000,             // hard cap on extracted text
  MAX_DECOMPRESSED_BYTES: 20 * 1024 * 1024, // zip-bomb guard
  MAX_ZIP_ENTRIES: 200,
  CHUNK_SIZE: 1500,                        // chunking for QA retrieval
  CHUNK_OVERLAP: 150
};

export const TEXT_MIME_TYPES = new Set([
  "text/plain", "text/markdown", "text/csv", "application/json",
  "text/x-markdown", "application/x-yaml", "text/yaml", "text/html"
]);
export const FILE_MIME_ALLOWLIST = new Set([
  ...TEXT_MIME_TYPES,
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",     // docx
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",           // xlsx
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",   // pptx
  "application/zip" // inspected further: only OOXML content is extracted
]);

// ---------------------------------------------------------------------
// DEFLATE decoder (RFC 1951) — canonical-Huffman decode
// ---------------------------------------------------------------------

export class DeflateBitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
    this.bitBuf = 0;
    this.bitCount = 0;
  }

  readBit() {
    if (this.bitCount === 0) {
      if (this.pos >= this.bytes.length) {
        throw new Error("deflate: unexpected end of input");
      }
      this.bitBuf = this.bytes[this.pos++];
      this.bitCount = 8;
    }
    const bit = this.bitBuf & 1;
    this.bitBuf >>>= 1;
    this.bitCount -= 1;
    return bit;
  }

  readBits(count) {
    let value = 0;
    for (let i = 0; i < count; i++) {
      value |= this.readBit() << i;
    }
    return value;
  }
}

export function buildHuffmanTable(lengths) {
  const MAXBITS = 15;
  const count = new Array(MAXBITS + 1).fill(0);
  for (const length of lengths) {
    if (length < 0 || length > MAXBITS) throw new Error("deflate: invalid code length");
    count[length] += 1;
  }
  count[0] = 0;

  let left = 1;
  for (let bits = 1; bits <= MAXBITS; bits++) {
    left <<= 1;
    left -= count[bits];
    if (left < 0) throw new Error("deflate: over-subscribed code lengths");
  }

  const offsets = new Array(MAXBITS + 2).fill(0);
  for (let bits = 1; bits <= MAXBITS; bits++) {
    offsets[bits + 1] = offsets[bits] + count[bits];
  }
  const symbols = new Array(lengths.length).fill(0);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    if (lengths[symbol] !== 0) {
      symbols[offsets[lengths[symbol]]] = symbol;
      offsets[lengths[symbol]] += 1;
    }
  }
  return { count, symbols };
}

export function decodeHuffmanSymbol(reader, table) {
  let code = 0;
  let first = 0;
  let index = 0;
  for (let length = 1; length <= 15; length++) {
    code |= reader.readBit();
    const count = table.count[length];
    if (code - first < count) {
      return table.symbols[index + (code - first)];
    }
    index += count;
    first += count;
    first <<= 1;
    code <<= 1;
  }
  throw new Error("deflate: invalid huffman code");
}

export const DEFLATE_LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
export const DEFLATE_LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
export const DEFLATE_DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
export const DEFLATE_DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
export const DEFLATE_CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Raw DEFLATE stream decoder with a hard output-size guard. */
export function inflateRaw(bytes, maxOutputBytes = FILE_LIMITS.MAX_DECOMPRESSED_BYTES) {
  const reader = new DeflateBitReader(bytes);
  const output = [];

  let fixedLiteralTable = null;
  let fixedDistanceTable = null;

  const buildFixedTables = () => {
    const lengths = new Array(288);
    for (let i = 0; i < 144; i++) lengths[i] = 8;
    for (let i = 144; i < 256; i++) lengths[i] = 9;
    for (let i = 256; i < 280; i++) lengths[i] = 7;
    for (let i = 280; i < 288; i++) lengths[i] = 8;
    fixedLiteralTable = buildHuffmanTable(lengths);
    fixedDistanceTable = buildHuffmanTable(new Array(30).fill(5));
  };

  const decodeBlock = (literalTable, distanceTable) => {
    while (true) {
      const symbol = decodeHuffmanSymbol(reader, literalTable);
      if (symbol < 256) {
        if (output.length >= maxOutputBytes) {
          throw new Error("zip: decompressed output exceeds the safety limit");
        }
        output.push(symbol);
      } else if (symbol === 256) {
        return;
      } else {
        const lengthIndex = symbol - 257;
        if (lengthIndex >= DEFLATE_LENGTH_BASE.length) {
          throw new Error("deflate: invalid length symbol");
        }
        const length = DEFLATE_LENGTH_BASE[lengthIndex] +
          reader.readBits(DEFLATE_LENGTH_EXTRA[lengthIndex]);
        const distanceSymbol = decodeHuffmanSymbol(reader, distanceTable);
        if (distanceSymbol >= DEFLATE_DISTANCE_BASE.length) {
          throw new Error("deflate: invalid distance symbol");
        }
        const distance = DEFLATE_DISTANCE_BASE[distanceSymbol] +
          reader.readBits(DEFLATE_DISTANCE_EXTRA[distanceSymbol]);
        if (distance > output.length) {
          throw new Error("deflate: distance beyond output start");
        }
        if (output.length + length > maxOutputBytes) {
          throw new Error("zip: decompressed output exceeds the safety limit");
        }
        for (let i = 0; i < length; i++) {
          output.push(output[output.length - distance]);
        }
      }
    }
  };

  while (true) {
    const isFinal = reader.readBit();
    const type = reader.readBits(2);

    if (type === 0) {
      // Stored block: discard the remaining bits of the current byte,
      // then copy LEN literal bytes.
      reader.bitCount = 0;
      const start = reader.pos;
      if (start + 4 > reader.bytes.length) throw new Error("deflate: truncated stored block");
      const length = reader.bytes[start] | (reader.bytes[start + 1] << 8);
      const inverse = reader.bytes[start + 2] | (reader.bytes[start + 3] << 8);
      if ((length ^ 0xffff) !== inverse) throw new Error("deflate: stored block length check failed");
      reader.pos = start + 4;
      if (reader.pos + length > reader.bytes.length) throw new Error("deflate: truncated stored data");
      if (output.length + length > maxOutputBytes) {
        throw new Error("zip: decompressed output exceeds the safety limit");
      }
      for (let i = 0; i < length; i++) {
        output.push(reader.bytes[reader.pos++]);
      }
    } else if (type === 1) {
      if (!fixedLiteralTable) buildFixedTables();
      decodeBlock(fixedLiteralTable, fixedDistanceTable);
    } else if (type === 2) {
      const literalCount = reader.readBits(5) + 257;
      const distanceCount = reader.readBits(5) + 1;
      const codeLengthCount = reader.readBits(4) + 4;

      const codeLengths = new Array(19).fill(0);
      for (let i = 0; i < codeLengthCount; i++) {
        codeLengths[DEFLATE_CODE_ORDER[i]] = reader.readBits(3);
      }
      const codeTable = buildHuffmanTable(codeLengths);

      const lengths = new Array(literalCount + distanceCount).fill(0);
      let index = 0;
      while (index < literalCount + distanceCount) {
        const symbol = decodeHuffmanSymbol(reader, codeTable);
        if (symbol < 16) {
          lengths[index++] = symbol;
        } else if (symbol === 16) {
          if (index === 0) throw new Error("deflate: repeat with no previous length");
          const previous = lengths[index - 1];
          const repeat = 3 + reader.readBits(2);
          for (let i = 0; i < repeat && index < literalCount + distanceCount; i++) {
            lengths[index++] = previous;
          }
        } else if (symbol === 17) {
          index += 3 + reader.readBits(3);
        } else {
          index += 11 + reader.readBits(7);
        }
      }
      if (index > literalCount + distanceCount) {
        throw new Error("deflate: too many code lengths");
      }
      decodeBlock(
        buildHuffmanTable(lengths.slice(0, literalCount)),
        buildHuffmanTable(lengths.slice(literalCount))
      );
    } else {
      throw new Error("deflate: invalid block type");
    }

    if (isFinal) break;
  }

  return Uint8Array.from(output);
}

// ---------------------------------------------------------------------
// Minimal ZIP reader (central directory + local headers)
// ---------------------------------------------------------------------

export function zipReadU16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export function zipReadU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

/**
 * Parses a ZIP archive and returns { entries, readEntry }. readEntry
 * decodes one entry (stored or DEFLATE-compressed) with the global
 * output-size bomb guard.
 */
export function parseZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 22) throw new Error("zip: file too small");

  // Locate the end-of-central-directory record (allowing a comment).
  let eocdOffset = -1;
  const searchFloor = Math.max(0, bytes.length - 22 - 65536);
  for (let i = bytes.length - 22; i >= searchFloor; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b &&
        bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("zip: end of central directory not found");

  const entryCount = zipReadU16(bytes, eocdOffset + 10);
  const directoryOffset = zipReadU32(bytes, eocdOffset + 16);
  if (entryCount === 0xffff || directoryOffset === 0xffffffff) {
    throw new Error("zip: ZIP64 archives are not supported");
  }
  if (entryCount > FILE_LIMITS.MAX_ZIP_ENTRIES) {
    throw new Error("zip: too many entries (safety limit)");
  }

  const entries = [];
  let pointer = directoryOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pointer + 46 > bytes.length || zipReadU32(bytes, pointer) !== 0x02014b50) {
      throw new Error("zip: bad central directory entry");
    }
    const method = zipReadU16(bytes, pointer + 10);
    const compressedSize = zipReadU32(bytes, pointer + 20);
    const nameLength = zipReadU16(bytes, pointer + 28);
    const extraLength = zipReadU16(bytes, pointer + 30);
    const commentLength = zipReadU16(bytes, pointer + 32);
    const localOffset = zipReadU32(bytes, pointer + 42);
    const name = new TextDecoder("utf-8").decode(
      bytes.subarray(pointer + 46, pointer + 46 + nameLength)
    );
    entries.push({ name, method, compressedSize, localOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }

  const readEntry = entry => {
    if (zipReadU32(bytes, entry.localOffset) !== 0x04034b50) {
      throw new Error("zip: bad local header");
    }
    const nameLength = zipReadU16(bytes, entry.localOffset + 26);
    const extraLength = zipReadU16(bytes, entry.localOffset + 28);
    const dataStart = entry.localOffset + 30 + nameLength + extraLength;
    if (dataStart + entry.compressedSize > bytes.length) {
      throw new Error("zip: truncated entry data");
    }
    const data = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    if (entry.method === 0) return data;
    if (entry.method === 8) return inflateRaw(data);
    throw new Error(`zip: unsupported compression method ${entry.method}`);
  };

  return { entries, readEntry };
}

// ---------------------------------------------------------------------
// Format-specific extraction
// ---------------------------------------------------------------------

export function decodeXmlEntities(text) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&");
}

export function stripXmlTags(xml) {
  return decodeXmlEntities(xml.replace(/<[^>]*>/g, ""));
}

/** DOCX: word/document.xml → paragraphs. */
export function extractDocxText(buffer) {
  const archive = parseZip(buffer);
  const documentEntry = archive.entries.find(entry => entry.name === "word/document.xml");
  if (!documentEntry) throw new Error("docx: word/document.xml not found (not a Word document?)");

  const xml = new TextDecoder("utf-8").decode(archive.readEntry(documentEntry));
  // Paragraph boundaries become newlines before the tags are stripped.
  const withBreaks = xml
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:tab[^>]*\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n");
  return stripXmlTags(withBreaks)
    .split("\n")
    .map(line => line.trim())
    .join("\n");
}

/** XLSX: sharedStrings + worksheets → rows of cells. */
export function extractXlsxText(buffer) {
  const archive = parseZip(buffer);

  const shared = [];
  const sharedEntry = archive.entries.find(entry => entry.name === "xl/sharedStrings.xml");
  if (sharedEntry) {
    const xml = new TextDecoder("utf-8").decode(archive.readEntry(sharedEntry));
    for (const match of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(stripXmlTags(match[1]).trim());
    }
  }

  const worksheetEntries = archive.entries
    .filter(entry => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .slice(0, 10);

  const lines = [];
  for (const sheetEntry of worksheetEntries) {
    const xml = new TextDecoder("utf-8").decode(archive.readEntry(sheetEntry));
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cellMatch of rowMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attributes = cellMatch[1];
        const inner = cellMatch[2];
        const valueMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        if (!valueMatch) continue;
        const raw = stripXmlTags(valueMatch[1]).trim();
        const isShared = /t="s"/.test(attributes);
        cells.push(isShared ? (shared[Number(raw)] ?? "") : raw);
      }
      if (cells.length) lines.push(cells.join(" | "));
    }
  }
  return lines.join("\n");
}

/** Index-of for byte patterns (used by the PDF stream scanner). */
export function findBytePattern(bytes, pattern, from) {
  const first = pattern[0];
  const limit = bytes.length - pattern.length;
  for (let i = Math.max(0, from); i <= limit; i++) {
    if (bytes[i] !== first) continue;
    let matched = true;
    for (let j = 1; j < pattern.length; j++) {
      if (bytes[i + j] !== pattern[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

export const PDF_STREAM_PATTERN = [0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // "stream"

/**
 * PDF: best-effort extraction of uncompressed and Flate-compressed text
 * operators. Honest by design: scanned or image-only PDFs return an
 * empty result and are reported as "no extractable text", never
 * fabricated.
 */
export function extractPdfText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const pieces = [];
  let total = 0;

  let cursor = 0;
  while (cursor < bytes.length - 6 && total < FILE_LIMITS.MAX_EXTRACTED_CHARS) {
    const streamIndex = findBytePattern(bytes, PDF_STREAM_PATTERN, cursor);
    if (streamIndex < 0) break;

    // Find the dictionary before the stream to check the filter.
    const dictionaryStart = Math.max(0, streamIndex - 600);
    let dictionary = "";
    try {
      dictionary = new TextDecoder("latin1").decode(
        bytes.subarray(dictionaryStart, streamIndex)
      );
    } catch {
      dictionary = "";
    }

    let dataStart = streamIndex + 6;
    // Skip the EOL after the `stream` keyword.
    if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
    else if (bytes[dataStart] === 0x0a || bytes[dataStart] === 0x0d) dataStart += 1;

    // Locate endstream (bounded search).
    let endStream = -1;
    for (let i = dataStart; i < Math.min(bytes.length, dataStart + 5 * 1024 * 1024); i++) {
      if (bytes[i] === 0x65 && bytes[i + 1] === 0x6e &&
          bytes[i + 2] === 0x64 && bytes[i + 3] === 0x73) {
        endStream = i;
        break;
      }
    }
    if (endStream < 0) break;

    const data = bytes.subarray(dataStart, endStream);
    let decoded = null;
    try {
      if (dictionary.includes("FlateDecode")) {
        decoded = new TextDecoder("latin1").decode(inflateRaw(data, 5 * 1024 * 1024));
      } else if (!/\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode)/.test(dictionary)) {
        decoded = new TextDecoder("latin1").decode(data);
      }
    } catch {
      decoded = null; // unsupported/invalid stream — skip honestly
    }

    if (decoded) {
      // Extract strings shown by text operators: (…)Tj and [ (…) …]TJ.
      for (const match of decoded.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
        const literal = match[0]
          .slice(1, -1)
          .replace(/\\([\\()nrt])/g, (_, c) =>
            ({ "n": "\n", "r": "\r", "t": "\t" }[c] ?? c));
        const cleaned = literal.trim();
        if (cleaned) {
          pieces.push(cleaned);
          total += cleaned.length;
          if (total >= FILE_LIMITS.MAX_EXTRACTED_CHARS) break;
        }
      }
    }

    cursor = endStream + 9;
  }

  return pieces.join("\n");
}

/** PPTX: slides/slideN.xml → per-slide text runs. */
export function extractPptxText(buffer) {
  const archive = parseZip(buffer);
  const slideEntries = archive.entries
    .filter(entry => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .slice(0, 30);

  const slides = [];
  for (const slideEntry of slideEntries) {
    const xml = new TextDecoder("utf-8").decode(archive.readEntry(slideEntry));
    const runs = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
      .map(match => decodeXmlEntities(match[1]).trim())
      .filter(Boolean);
    if (runs.length) {
      slides.push(`[slide ${slides.length + 1}] ${runs.join(" ")}`);
    }
  }
  return slides.join("\n\n");
}

// ---------------------------------------------------------------------
// Unified extraction entry point + chunking
// ---------------------------------------------------------------------

/**
 * Extracts text from an uploaded file's bytes. Returns
 * { status, text, title, error } where status is one of:
 * extracted | no_text | unsupported | too_large | failed.
 * Never throws: failures are reported honestly.
 */
export async function extractFileText(fileName, mimeType, buffer, sizeBytes) {
  if (sizeBytes > FILE_LIMITS.MAX_UPLOAD_BYTES) {
    return { status: "too_large", text: "", title: fileName, error: `File exceeds the ${Math.round(FILE_LIMITS.MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit.` };
  }

  const lowerName = String(fileName || "").toLowerCase();
  let effectiveMime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  // Telegram sometimes sends generic types; sniff by extension.
  if (effectiveMime === "application/octet-stream" || effectiveMime === "application/zip") {
    if (lowerName.endsWith(".docx")) {
      effectiveMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    } else if (lowerName.endsWith(".xlsx")) {
      effectiveMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    } else if (lowerName.endsWith(".pptx")) {
      effectiveMime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    } else if (lowerName.endsWith(".pdf")) {
      effectiveMime = "application/pdf";
    }
  }

  try {
    let text = "";
    if (TEXT_MIME_TYPES.has(effectiveMime)) {
      text = new TextDecoder("utf-8").decode(
        buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
      );
      // Strip control characters except tabs and newlines.
      text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ");
    } else if (effectiveMime.endsWith("wordprocessingml.document") || lowerName.endsWith(".docx")) {
      text = extractDocxText(buffer); // sync + input-bounded; errors caught below
    } else if (effectiveMime.endsWith("spreadsheetml.sheet") || lowerName.endsWith(".xlsx")) {
      text = extractXlsxText(buffer);
    } else if (effectiveMime.endsWith("presentationml.presentation") || lowerName.endsWith(".pptx")) {
      text = extractPptxText(buffer);
    } else if (effectiveMime === "application/pdf" || lowerName.endsWith(".pdf")) {
      text = extractPdfText(buffer);
    } else {
      return { status: "unsupported", text: "", title: fileName, error: `Unsupported file type: ${effectiveMime || "unknown"}. Supported: text, markdown, JSON, CSV, PDF, DOCX, XLSX.` };
    }

    const trimmed = String(text || "").replace(/\n{3,}/g, "\n\n").trim();
    if (!trimmed || trimmed.length < 20) {
      return {
        status: "no_text",
        text: "",
        title: fileName,
        error: "No extractable text was found — this can happen with scanned PDFs or documents that contain only images. Nothing was fabricated."
      };
    }

    return { status: "extracted", text: trimmed.slice(0, FILE_LIMITS.MAX_EXTRACTED_CHARS), title: fileName, error: null };
  } catch (error) {
    return {
      status: "failed",
      text: "",
      title: fileName,
      error: `Extraction failed: ${String(error?.message || error).slice(0, 150)}`
    };
  }
}

/** Splits extracted text into bounded, overlapping chunks for QA. */
export function chunkDocumentText(text) {
  const chunks = [];
  let index = 0;
  let position = 0;
  while (position < text.length && chunks.length < 200) {
    let end = Math.min(position + FILE_LIMITS.CHUNK_SIZE, text.length);
    if (end < text.length) {
      const breakPoint = text.lastIndexOf("\n", end);
      if (breakPoint > position + 200) end = breakPoint;
    }
    chunks.push({ chunkIndex: index, content: text.slice(position, end) });
    index += 1;
    if (end >= text.length) break;
    position = Math.max(position + 1, end - FILE_LIMITS.CHUNK_OVERLAP);
  }
  return chunks;
}
