import cookieParser from "cookie-parser";
import type { NextFunction, Request, Response } from "express";
import express from "express";
import { authRouter, requireAuth } from "./auth.js";
import { chatRouter } from "./chat.js";
import "./db.js";
import { documentsRouter } from "./documents.js";
import { env } from "./env.js";
import { failInterruptedVersions } from "./ingest/pipeline.js";

const app = express();

app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api/auth", authRouter);

// Every /api route registered below this line requires a signed-in user.
app.use("/api", requireAuth);

app.use("/api/documents", documentsRouter);
app.use("/api/chat", chatRouter);

// Keep this error handler registered last, after every route.
// Log only the error type, never the message (it could contain user text).
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError) {
    res.status(400).json({ error: "Invalid JSON body" });
    return;
  }
  console.error("unhandled error:", err instanceof Error ? err.name : typeof err);
  res.status(500).json({ error: "Something went wrong" });
});

const interrupted = failInterruptedVersions();
if (interrupted > 0) console.log(`marked ${interrupted} interrupted version(s) as failed`);

app.listen(env.PORT, () => {
  console.log(`api listening on :${env.PORT}`);
});
