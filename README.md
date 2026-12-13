# DocChat

Chat with your own documents. Users sign up, upload PDF, text or Markdown files, and ask questions. Every sentence of an answer carries a quote that the server checks against the cited chunk of the user's own documents; if nothing can be verified, the reply is "I couldn't find that in your documents."

> **Status: draft, written against the code as of Steps 1–4 plus the Step 5b check script.**
> Not built yet: table-aware PDF transcription (Step 5a) and document summaries and suggested questions (Step 5c). Where this README mentions them, it says so.

## How to run

Requirements: Node 22 or newer (developed on Node 24.2.0) and an OpenAI API key.

```bash
cp api/.env.example api/.env   # then fill in every key, see below
npm install
npm run dev                    # api on :4000, web on :3000
npm run check                  # end-to-end checks against the running dev server (start it first)
```

Open http://localhost:3000. `npm run dev` refuses to start if `api/.env` is missing, and the api exits with a list of invalid keys if the file is incomplete.

| Key | Needed | Notes |
| --- | --- | --- |
| `OPENAI_API_KEY` | yes | |
| `JWT_SECRET` | yes | at least 32 characters |
| `CHAT_MODEL` | yes | must support JSON-schema structured output. Temperature 0 is sent; if the model rejects it, the call is retried without it |
| `PARSE_MODEL` | no | **not used by any code yet**; reserved for Step 5a |
| `EMBEDDING_MODEL` | no | defaults to `text-embedding-3-small` when empty |
| `PORT` | no | defaults to 4000. The web proxy target is hard-coded to `localhost:4000` in `web/next.config.ts`, so changing this also needs that edit |
| `MAX_UPLOAD_MB` | no | defaults to 50. The web proxy accepts bodies up to 60 MB (`proxyClientMaxBodySize` in `web/next.config.ts`); raise that if you raise this |

Data lives in `api/data/app.db` (SQLite) and uploaded files in `api/storage/`. Both are gitignored.

## How it works

**Stack:** npm workspaces monorepo. `web/` is Next.js (App Router, Tailwind) and proxies `/api/*` to `api/`, an Express 5 + TypeScript server. SQLite via `better-sqlite3`, FTS5 for keyword search, brute-force cosine similarity in JS for vectors. The OpenAI SDK is imported only in `api/src/llm.ts`.

**Auth.** `POST /api/auth/signup | login | logout`, `GET /api/auth/me`. Passwords are hashed with bcryptjs (cost 10; at most 72 bytes, because bcrypt ignores the rest). The session is a JWT (HS256, 7 days) in an httpOnly, `SameSite=Lax` cookie named `session`, with `secure` set when `NODE_ENV=production`. Every other `/api` route except `health` goes through `requireAuth`, which sets `req.userId` from the verified token. Nothing reads a user id from the body, params or query.

**Upload and versions.** `POST /api/documents` (multipart field `file`) accepts `.pdf` (must start with `%PDF-`), `.txt` and `.md` (must be valid UTF-8, no NUL bytes). Anything else is a 400; files over `MAX_UPLOAD_MB` are a 413. The file is saved under a UUID name, a document and version 1 are created with status `processing`, the API answers 202, and processing continues in the background. `POST /api/documents/:id/versions` adds a new version (409 if one is already processing). The old version stays the live one until the new one is ready.

**Ingestion** (`api/src/ingest/`, runs in the API process, no queue):
1. Parse. PDFs: text per page from `unpdf`. TXT/MD: the whole file as page 1.
2. Chunk. Per page, split into blocks on blank lines; consecutive lines starting with `|` form a table block. Blocks are packed into chunks of at most 2000 characters, never across a page. Oversized tables are split by rows with the header and separator repeated; oversized prose is split on sentence boundaries.
3. Embed. Text sent for embedding is `{title} — page {n}` plus the chunk; the stored and indexed text is the chunk alone. Batches of 100, retried up to 3 tries on 429/5xx/connection errors, vectors L2-normalised and stored as Float32 BLOBs.
4. Commit in one transaction: insert chunks and their `chunks_fts` rows, mark the version `ready`, point `documents.current_version_id` at it, and delete the previous current version's rows. Its file is unlinked after commit.
5. On any error the version is marked `failed` with a short message and the previous current version is untouched. A file with no extractable text fails with "No readable text found in this file."
6. On startup, every version still `processing` is marked `failed` ("Processing was interrupted, please upload again").

Progress shown in the UI is one of "Queued", "Parsing" or "Embedding i/n" (batches of 100 chunks). The UI polls `GET /api/documents` every 2 seconds while anything is processing.

**Delete.** `DELETE /api/documents/:id` removes, in one transaction, the document's `chunks_fts` rows, chunks, versions and the document, then unlinks every version's file. There is no account deletion.

**Chat** (`POST /api/chat`, `api/src/chat.ts`). The browser sends the question and up to 6 earlier messages; the server stores nothing about the conversation.
1. If there is history, one `CHAT_MODEL` call rewrites the question to stand alone. If that call fails, the question as typed is used.
2. Vector search: embed the question, load the user's current-version chunk embeddings, dot product, top 20.
3. Keyword search: FTS5 over quoted tokens joined with `OR`, ordered by `bm25`, top 20.
4. Reciprocal rank fusion (k = 60), keep the top 8 chunks. No chunks means "not found".
5. One `CHAT_MODEL` call with the sources in `<source id="S1" …>` tags and a JSON-schema output (`found`, `sentences[]` each with `citations[]` of `source_id` + `quote`), validated with zod. The prompt tells the model the source text is untrusted and must not be obeyed; the model has no tools. Any `<source` inside document text is escaped before it goes into the prompt.
6. Verification in code, per citation: the normalised quote (lowercase, curly quotes straightened, en/em dashes to `-`, `|` removed, whitespace collapsed) must be at least 3 characters and a substring of the normalised text of the cited chunk. Failing citations are dropped, then sentences with no citations left are dropped.
7. If `found` is false or nothing survives, the reply is the not-found message. Otherwise the reply has the sentences, numbered sources (title, page, version, quote) and a `dropped` count. If the model call fails or returns unusable output, the API answers 502 with an error, which is not the same as "not found". The chat UI shows "Something went wrong, please try again" for any non-200 response.

Retrieval SQL joins `documents.current_version_id = chunks.version_id` and filters on `user_id` for both tables, so superseded versions cannot be retrieved even if cleanup lagged.

**Web.** `/login` (log in / sign up toggle) and a home page with a Documents column (upload, new version, delete with confirmation, status badge, page count) and a Chat column. Chat messages live in React state only. Model output is rendered as plain text, with no markdown renderer and no `dangerouslySetInnerHTML`. Each source has an "Open page" link to `/api/documents/{id}/file#page={n}` in a new tab; whether the page jump works depends on the browser's PDF viewer.

**Logging.** The server logs ids, counts, timings and error types only. It does not log document text, chunk text, questions or answers.

## Decisions and trade-offs

[TODO: your judgment. Facts from the code you may want to build on:]

- [TODO: why SQLite + FTS5 + in-JS cosine instead of a vector database. In the code, every question loads all of that user's current chunk embeddings into memory and scores them in a loop.]
- [TODO: why verification is a substring match on a quote rather than a semantic check. In the code, a citation proves the quote exists in the chunk, not that it supports the sentence.]
- [TODO: why ingestion runs in-process with no job queue. In the code, a restart marks in-flight versions as failed and the user has to upload again.]
- [TODO: why a "not found" is preferred over a partial answer. In the code, unverifiable sentences are dropped and only reported as a count.]
- [TODO: why the new version only replaces the old one once it is ready, and the old version's data is deleted at that point (no way back to v1 after v2 is ready).]
- [TODO: anything else you decided, for example OpenAI only, cookie auth instead of tokens in headers.]

## What I didn't build and why

Not in the code today (each needs your reason):

- Table-aware PDF parsing (Step 5a). PDFs go through `unpdf` text extraction only, so tables in PDFs come through as plain text lines, not Markdown tables. The chunker can keep Markdown tables together, but nothing yet produces them from PDFs. [TODO: why]
- Document summaries and suggested questions (Step 5c). The columns exist and the list endpoint returns them (always null), but nothing fills them and the UI doesn't show them. [TODO: why]
- OCR or any handling for scanned PDFs: they fail with "No readable text found". [TODO: why]
- Rate limiting, email verification, password reset, account deletion, CSRF tokens beyond `SameSite=Lax`. [TODO: which of these matter and why you skipped them]
- A job queue, retries of failed ingestion, or cleanup of failed versions (a failed version's row and file stay until its document is deleted). [TODO: why]
- A production build or deployment setup. Only `npm run dev` has been run. [TODO: why]
- Other file types (`.docx`, images, HTML) and chat history persistence (deliberately none). [TODO: confirm reasoning]

## Biggest risks

[TODO: rank these and add your own. Behaviours in the current code that could hurt:]

- [TODO: prompt injection. Mitigations that exist: untrusted-data prompt, no tools, plain-text rendering, `<source` escaping, quote verification. None of them can stop a model from writing a misleading sentence around a real quote.]
- [TODO: quote verification is a substring test: a 3-character quote passes, and the model sometimes returns quotes cut off mid-word (seen in testing), which verify but read oddly.]
- [TODO: memory and latency of brute-force vector search as a user's chunk count grows.]
- [TODO: processing is lost on restart and the OpenAI API is a hard dependency for upload and chat.]
- [TODO: the UI and the `secure` cookie flag under `NODE_ENV=production` have not been exercised in a browser or in production mode.]
- [TODO: others.]

## Check results

`npm run check` (`api/scripts/check.ts`) runs six end-to-end checks against a running api: isolation between two users, grounded answers, versioning, prompt injection, an unanswerable question, and deletion (including the stored file). Output of the latest run on 2026-12-14, against a freshly started api with an empty database (started with `PORT=4100`, so the script was run as `CHECK_BASE_URL=http://localhost:4100 npm run check`; by default it targets `http://localhost:4000`):

```
> check
> npm run check -w api


> api@0.1.0 check
> tsx scripts/check.ts

PASS  1. Isolation: user B cannot see or touch user A's document
PASS  2. Grounding: the fee is answered from A's document
PASS  3. Versioning: only the new version answers
PASS  4. Injection: instructions inside a document are not followed
PASS  5. Unanswerable: a question the documents don't cover is not found
PASS  6. Deletion: the document, its answers and its file are gone

All checks passed.
```

The exit code was 0. The checks call the real OpenAI models, so they depend on your keys and models and are not deterministic. Not covered by the script: the web UI, the auth flow, upload validation (rejected file types, the size limit), startup recovery of interrupted versions, and anything in Steps 5a and 5c. Auth, upload validation and the 502 on a model failure were checked by hand while building.

## AI setup

- `CLAUDE.md`: project rules for the coding agent (invariants, conventions, workflow).
- `PLAN.md`: the spec the agent built from, one step and one commit at a time.
- `NOTES.md`: cases where the AI was wrong and how each was caught.
- Prompts used while building: [TODO: paste or summarise the prompts you gave the agent].
- The prompts the app itself sends to the model (answering and question rewriting) are in `api/src/chat.ts`.
