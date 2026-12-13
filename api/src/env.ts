import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Load api/.env regardless of the directory the process was started from.
config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

// Empty values (as in .env.example) count as "not set".
const blankToUndefined = (v: unknown) => (v === "" ? undefined : v);

const schema = z.object({
  OPENAI_API_KEY: z.string().min(1),
  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),
  CHAT_MODEL: z.string().min(1),
  // Not used until table-aware PDF parsing (Step 5a), so it may be empty.
  PARSE_MODEL: z.preprocess(blankToUndefined, z.string().optional()),
  EMBEDDING_MODEL: z.preprocess(blankToUndefined, z.string().default("text-embedding-3-small")),
  PORT: z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(4000)),
  MAX_UPLOAD_MB: z.preprocess(blankToUndefined, z.coerce.number().positive().default(50)),
  NODE_ENV: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment in api/.env:");
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  console.error("Copy api/.env.example to api/.env and fill in every key.");
  process.exit(1);
}

export const env = parsed.data;
