import type { NextFunction, Request, RequestHandler, Response } from "express";
import { Router } from "express";
import multer from "multer";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { open, readFile, unlink } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "./db.js";
import { env } from "./env.js";
import { processVersion } from "./ingest/pipeline.js";

const storageDir = fileURLToPath(new URL("../storage", import.meta.url));
mkdirSync(storageDir, { recursive: true });

const maxBytes = env.MAX_UPLOAD_MB * 1024 * 1024;
const upload = multer({
  storage: multer.diskStorage({
    destination: storageDir,
    filename: (_req, _file, cb) => cb(null, randomUUID()),
  }),
  limits: { fileSize: maxBytes, files: 1 },
  defParamCharset: "utf8",
});

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

const removeFile = (path: string) => unlink(path).catch(() => {});

/** Runs multer and turns its errors into clear JSON responses. */
const receiveFile: RequestHandler = (req, res, next) => {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: `File is too large. The limit is ${env.MAX_UPLOAD_MB} MB.` });
      } else {
        res.status(400).json({ error: "Invalid upload. Send one file in the field named 'file'." });
      }
      return;
    }
    if (err) {
      next(err);
      return;
    }
    next();
  });
};

/** Checks type and content of an uploaded temp file. Returns the mime to store, or an error message. */
async function validateUpload(file: Express.Multer.File): Promise<{ mime: string } | { error: string }> {
  const ext = extname(file.originalname).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) return { error: "Only .pdf, .txt and .md files are supported." };
  if (ext === ".pdf") {
    const fh = await open(file.path, "r");
    try {
      const head = Buffer.alloc(5);
      await fh.read(head, 0, 5, 0);
      if (head.toString("latin1") !== "%PDF-") return { error: "This file is not a valid PDF." };
    } finally {
      await fh.close();
    }
  } else {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file.path));
      if (text.includes("\u0000")) return { error: "This file is not a text file." };
    } catch {
      return { error: "This file is not valid UTF-8 text." };
    }
  }
  return { mime };
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

// ---- views -------------------------------------------------------------------------------

type DocRow = {
  id: string;
  title: string;
  current_version_id: string | null;
  summary: string | null;
  suggested_questions: string | null;
};
type VersionRow = {
  id: string;
  document_id: string;
  version_number: number;
  status: "processing" | "ready" | "failed";
  progress: string | null;
  error: string | null;
  page_count: number | null;
  created_at: number;
};

const listDocs = db.prepare(
  `SELECT id, title, current_version_id, summary, suggested_questions
     FROM documents WHERE user_id = ? AND (? IS NULL OR id = ?) ORDER BY created_at DESC, id`,
);
const listVersions = db.prepare(
  `SELECT id, document_id, version_number, status, progress, error, page_count, created_at
     FROM versions WHERE user_id = ? ORDER BY version_number`,
);

function parseQuestions(json: string | null): string[] | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((q): q is string => typeof q === "string") : null;
  } catch {
    return null;
  }
}

function documentViews(userId: string, onlyId: string | null = null) {
  const docs = listDocs.all(userId, onlyId, onlyId) as DocRow[];
  const versions = listVersions.all(userId) as VersionRow[];
  return docs.map((d) => {
    const mine = versions.filter((v) => v.document_id === d.id); // ordered by version_number
    const current = mine.find((v) => v.id === d.current_version_id);
    const latest = mine[mine.length - 1];
    return {
      id: d.id,
      title: d.title,
      current_version: current
        ? { number: current.version_number, page_count: current.page_count, created_at: current.created_at }
        : null,
      latest_version: latest
        ? { number: latest.version_number, status: latest.status, progress: latest.progress, error: latest.error }
        : null,
      summary: d.summary,
      suggested_questions: parseQuestions(d.suggested_questions),
    };
  });
}

// ---- statements --------------------------------------------------------------------------

const findDoc = db.prepare("SELECT id, title FROM documents WHERE id = ? AND user_id = ?");
const hasProcessing = db.prepare(
  "SELECT 1 FROM versions WHERE document_id = ? AND user_id = ? AND status = 'processing'",
);
const nextVersionNumber = db.prepare(
  "SELECT COALESCE(MAX(version_number), 0) + 1 AS n FROM versions WHERE document_id = ? AND user_id = ?",
);
const insertDoc = db.prepare(
  "INSERT INTO documents (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
);
const insertVersion = db.prepare(
  `INSERT INTO versions (id, document_id, user_id, version_number, filename, mime, size_bytes, sha256,
                         file_path, status, progress, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', 'Queued', ?)`,
);
const currentFile = db.prepare(
  `SELECT v.file_path, v.mime FROM documents d JOIN versions v ON v.id = d.current_version_id
    WHERE d.id = ? AND d.user_id = ? AND v.user_id = ?`,
);
const docFiles = db.prepare("SELECT file_path FROM versions WHERE document_id = ? AND user_id = ?");
const delFts = db.prepare(
  "DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE document_id = ? AND user_id = ?)",
);
const delChunks = db.prepare("DELETE FROM chunks WHERE document_id = ? AND user_id = ?");
const delVersions = db.prepare("DELETE FROM versions WHERE document_id = ? AND user_id = ?");
const delDoc = db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?");

// ---- routes ------------------------------------------------------------------------------

export const documentsRouter = Router();

/** 404 unless the document in :id belongs to the signed-in user. Runs before the upload is read. */
function ownedDocument(req: Request, res: Response, next: NextFunction) {
  if (!findDoc.get(req.params.id, req.userId)) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  next();
}

type Created = { documentId: string; versionId: string } | { status: number; error: string };

async function saveUpload(req: Request, res: Response, existingDocId: string | null) {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "No file uploaded. Send it in the field named 'file'." });
    return;
  }
  const userId = req.userId;
  const checked = await validateUpload(file);
  if ("error" in checked) {
    await removeFile(file.path);
    res.status(400).json({ error: checked.error });
    return;
  }
  const hash = await sha256(file.path);

  // No awaits from here to the end of the transaction, so the "already processing" check
  // and the insert can't interleave with another request.
  const create = db.transaction((): Created => {
    const now = Date.now();
    const versionId = randomUUID();
    let documentId = existingDocId;
    let number = 1;
    if (documentId) {
      if (!findDoc.get(documentId, userId)) return { status: 404, error: "Document not found" };
      if (hasProcessing.get(documentId, userId)) {
        return { status: 409, error: "This document is still being processed. Try again when it is ready." };
      }
      number = (nextVersionNumber.get(documentId, userId) as { n: number }).n;
    } else {
      documentId = randomUUID();
      const title = basename(file.originalname, extname(file.originalname)).trim().slice(0, 200) || "Untitled";
      insertDoc.run(documentId, userId, title, now, now);
    }
    insertVersion.run(
      versionId, documentId, userId, number, file.originalname.slice(0, 255), checked.mime,
      file.size, hash, file.path, now,
    );
    return { documentId, versionId };
  });

  const result = create();
  if ("error" in result) {
    await removeFile(file.path);
    res.status(result.status).json({ error: result.error });
    return;
  }
  const [view] = documentViews(userId, result.documentId);
  res.status(202).json(view);
  processVersion(result.versionId, userId).catch((err: unknown) => {
    console.error("ingest crashed", { versionId: result.versionId, type: err instanceof Error ? err.name : typeof err });
  });
}

documentsRouter.post("/", receiveFile, (req, res) => saveUpload(req, res, null));

documentsRouter.post("/:id/versions", ownedDocument, receiveFile, (req, res) =>
  saveUpload(req, res, req.params.id as string),
);

documentsRouter.get("/", (req, res) => {
  res.json(documentViews(req.userId));
});

documentsRouter.get("/:id/file", (req, res) => {
  const row = currentFile.get(req.params.id, req.userId, req.userId) as { file_path: string; mime: string } | undefined;
  if (!row) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  res.setHeader("Content-Type", row.mime.startsWith("text/") ? `${row.mime}; charset=utf-8` : row.mime);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Serve relative to the storage root so a dot-directory elsewhere in the path can't block it.
  res.sendFile(basename(row.file_path), { root: storageDir }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: "File not found" });
  });
});

documentsRouter.delete("/:id", ownedDocument, async (req, res) => {
  const userId = req.userId;
  const id = req.params.id as string;
  const paths = (docFiles.all(id, userId) as { file_path: string }[]).map((r) => r.file_path);
  db.transaction(() => {
    delFts.run(id, userId);
    delChunks.run(id, userId);
    delVersions.run(id, userId);
    delDoc.run(id, userId);
  })();
  await Promise.all(paths.map(removeFile));
  res.status(204).end();
});
