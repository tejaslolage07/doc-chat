import { readFile } from "node:fs/promises";
import { extractText, getDocumentProxy } from "unpdf";

export type Page = { page: number; text: string };

// NUL bytes can appear in PDF text layers and are useless in search.
const clean = (s: string) => s.replace(/\u0000/g, "");

export async function parseFile(path: string, mime: string): Promise<Page[]> {
  const buf = await readFile(path);
  if (mime === "application/pdf") {
    // Copy into a plain Uint8Array: pdf.js rejects Node Buffers.
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: false });
    return text.map((t, i) => ({ page: i + 1, text: clean(t) }));
  }
  return [{ page: 1, text: clean(buf.toString("utf8").replace(/^﻿/, "")) }];
}
