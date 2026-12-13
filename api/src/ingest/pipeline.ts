import { unlink } from "node:fs/promises";
import { db } from "../db.js";
import { embed } from "../llm.js";
import { chunkPages } from "./chunk.js";
import { parseFile } from "./parse.js";

class UserError extends Error {}

type VersionRow = { id: string; document_id: string; file_path: string; mime: string; title: string };

const loadVersion = db.prepare(
  `SELECT v.id, v.document_id, v.file_path, v.mime, d.title
     FROM versions v JOIN documents d ON d.id = v.document_id
    WHERE v.id = ? AND v.user_id = ? AND d.user_id = ?`,
);
const setProgress = db.prepare("UPDATE versions SET progress = ? WHERE id = ? AND user_id = ?");
const markFailed = db.prepare(
  "UPDATE versions SET status = 'failed', error = ?, progress = NULL WHERE id = ? AND user_id = ?",
);
const insertChunk = db.prepare(
  `INSERT INTO chunks (version_id, document_id, user_id, page, chunk_index, text, embedding)
   VALUES (?, ?, ?, ?, ?, ?, ?)`,
);
const insertFts = db.prepare("INSERT INTO chunks_fts (rowid, text) VALUES (?, ?)");
const markReady = db.prepare(
  "UPDATE versions SET status = 'ready', page_count = ?, progress = NULL WHERE id = ? AND user_id = ?",
);
const currentVersionOf = db.prepare("SELECT current_version_id FROM documents WHERE id = ? AND user_id = ?");
const setCurrent = db.prepare(
  "UPDATE documents SET current_version_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
);
const oldFilePath = db.prepare("SELECT file_path FROM versions WHERE id = ? AND user_id = ?");
const deleteVersionFts = db.prepare(
  "DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE version_id = ? AND user_id = ?)",
);
const deleteVersionChunks = db.prepare("DELETE FROM chunks WHERE version_id = ? AND user_id = ?");
const deleteVersion = db.prepare("DELETE FROM versions WHERE id = ? AND user_id = ?");

async function removeFile(path: string) {
  await unlink(path).catch(() => {});
}

/** Parse, chunk and embed a version, then make it the document's current version. Never throws. */
export async function processVersion(versionId: string, userId: string): Promise<void> {
  const row = loadVersion.get(versionId, userId, userId) as VersionRow | undefined;
  if (!row) return;
  const exists = () => loadVersion.get(versionId, userId, userId) !== undefined;

  try {
    setProgress.run("Parsing", versionId, userId);
    let pages;
    try {
      pages = await parseFile(row.file_path, row.mime);
    } catch {
      throw new UserError("Could not read this file. It may be corrupted or password-protected.");
    }
    const chunks = chunkPages(pages);
    if (chunks.length === 0) throw new UserError("No readable text found in this file.");

    const texts = chunks.map((c) => `${row.title} — page ${c.page}\n\n${c.text}`);
    const embeddings: Float32Array[] = [];
    const BATCH = 100;
    const batches = Math.ceil(texts.length / BATCH);
    for (let b = 0; b < batches; b++) {
      setProgress.run(`Embedding ${b + 1}/${batches}`, versionId, userId);
      embeddings.push(...(await embed(texts.slice(b * BATCH, (b + 1) * BATCH))));
    }

    // The document (or this version) may have been deleted while we were working.
    if (!exists()) {
      await removeFile(row.file_path);
      return;
    }

    const commit = db.transaction((): string | null => {
      chunks.forEach((c, i) => {
        const e = embeddings[i];
        const buf = Buffer.from(e.buffer, e.byteOffset, e.byteLength);
        const { lastInsertRowid } = insertChunk.run(versionId, row.document_id, userId, c.page, c.chunkIndex, c.text, buf);
        insertFts.run(lastInsertRowid, c.text);
      });
      markReady.run(pages.length, versionId, userId);
      const prev = currentVersionOf.get(row.document_id, userId) as { current_version_id: string | null } | undefined;
      setCurrent.run(versionId, Date.now(), row.document_id, userId);
      const oldId = prev?.current_version_id;
      if (!oldId || oldId === versionId) return null;
      const old = oldFilePath.get(oldId, userId) as { file_path: string } | undefined;
      deleteVersionFts.run(oldId, userId);
      deleteVersionChunks.run(oldId, userId);
      deleteVersion.run(oldId, userId);
      return old?.file_path ?? null;
    });
    const oldPath = commit();
    if (oldPath) await removeFile(oldPath);
  } catch (err) {
    // Log only ids and the error type, never any text from the document.
    console.error("ingest failed", { versionId, type: err instanceof Error ? err.name : typeof err });
    if (!exists()) {
      await removeFile(row.file_path);
      return;
    }
    const message = err instanceof UserError ? err.message : "Processing failed. Please try again.";
    markFailed.run(message, versionId, userId);
  }
}

/**
 * Runs once at startup, before any request. Deliberately not scoped to a user: it is a
 * system-wide recovery that reads no user data and returns nothing to anyone.
 */
export function failInterruptedVersions(): number {
  const { changes } = db
    .prepare(
      `UPDATE versions SET status = 'failed', progress = NULL,
              error = 'Processing was interrupted, please upload again'
        WHERE status = 'processing'`,
    )
    .run();
  return changes;
}
