import express from "express";
import { env } from "./env.js";

const app = express();

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.listen(env.PORT, () => {
  console.log(`api listening on :${env.PORT}`);
});
