import type { Page } from "./parse.js";

export type Chunk = { page: number; chunkIndex: number; text: string };

const MAX = 2000;

type Block = { kind: "table" | "prose"; text: string };

/** Blocks are separated by blank lines; consecutive lines starting with "|" form one table block. */
function toBlocks(pageText: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  let kind: Block["kind"] | null = null;
  const flush = () => {
    const text = lines.join("\n").trim();
    if (kind && text) blocks.push({ kind, text });
    lines = [];
    kind = null;
  };
  for (const line of pageText.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.trim() === "") {
      flush();
      continue;
    }
    const k: Block["kind"] = line.trimStart().startsWith("|") ? "table" : "prose";
    if (kind && k !== kind) flush();
    kind = k;
    lines.push(line);
  }
  flush();
  return blocks;
}

/** Last resort for text with no sentence or row boundary: cut at whitespace near the limit. */
function hardSplit(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts.filter(Boolean);
}

function splitProse(text: string): string[] {
  const pieces: string[] = [];
  let cur = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    for (const s of sentence.length > MAX ? hardSplit(sentence, MAX) : [sentence]) {
      if (cur && cur.length + 1 + s.length > MAX) {
        pieces.push(cur);
        cur = s;
      } else {
        cur = cur ? `${cur} ${s}` : s;
      }
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

/** Splits by rows, repeating the header and separator rows in every piece. */
function splitTable(text: string): string[] {
  const lines = text.split("\n");
  const isSeparator = lines.length > 1 && /^\s*\|[\s:|-]*-[\s:|-]*$/.test(lines[1]);
  let header = isSeparator ? `${lines[0]}\n${lines[1]}` : "";
  let rows = isSeparator ? lines.slice(2) : lines;
  if (header.length > MAX / 2) {
    // Header too big to repeat: treat every line as a plain row.
    header = "";
    rows = lines;
  }
  const withHeader = (body: string) => (header ? `${header}\n${body}` : body);

  const pieces: string[] = [];
  let cur = "";
  for (const row of rows) {
    const parts = withHeader(row).length > MAX ? hardSplit(row, MAX - header.length - 1) : [row];
    for (const part of parts) {
      const candidate = cur ? `${cur}\n${part}` : withHeader(part);
      if (cur && candidate.length > MAX) {
        pieces.push(cur);
        cur = withHeader(part);
      } else {
        cur = candidate;
      }
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

/** Packs blocks into chunks of at most 2000 chars; a chunk never crosses a page. */
export function chunkPages(pages: Page[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const { page, text } of pages) {
    const pieces = toBlocks(text).flatMap((b) =>
      b.text.length <= MAX ? [b.text] : b.kind === "table" ? splitTable(b.text) : splitProse(b.text),
    );
    let cur = "";
    const flush = () => {
      if (cur.trim()) chunks.push({ page, chunkIndex: chunks.length, text: cur });
      cur = "";
    };
    for (const piece of pieces) {
      if (cur && cur.length + 2 + piece.length > MAX) flush();
      cur = cur ? `${cur}\n\n${piece}` : piece;
    }
    flush();
  }
  return chunks;
}
