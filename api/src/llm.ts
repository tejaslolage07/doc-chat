import OpenAI from "openai";
import { env } from "./env.js";

// The only file that knows which LLM provider is used.
// maxRetries is 0 because retrying (with backoff) is done below.
const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 });

const EMBED_BATCH = 100;
const TRIES = 3;

function isRetryable(err: unknown): boolean {
  if (err instanceof OpenAI.APIConnectionError) return true;
  if (err instanceof OpenAI.APIError) {
    return err.status === 429 || (err.status !== undefined && err.status >= 500);
  }
  return false;
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= TRIES || !isRetryable(err)) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
  }
}

function normalize(v: number[]): Float32Array {
  const out = Float32Array.from(v);
  let sum = 0;
  for (const x of out) sum += x * x;
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/** Embeds texts in batches of 100; returns L2-normalized vectors in input order. */
export async function embed(texts: string[]): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    const res = await withRetry(() => client.embeddings.create({ model: env.EMBEDDING_MODEL, input: batch }));
    if (res.data.length !== batch.length) throw new Error("Embedding count mismatch");
    const sorted = [...res.data].sort((a, b) => a.index - b.index);
    for (const d of sorted) out.push(normalize(d.embedding));
  }
  return out;
}
