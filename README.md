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

- **Verified quotes or no answer.** Every sentence of an answer must cite a quote, and the server checks each quote against the cited chunk (a substring match after normalising case, whitespace, curly quotes, dashes and table pipes). Sentences that fail are dropped; if nothing survives, the user sees "I couldn't find that in your documents." I chose this because users said a wrong answer is worse than no answer. The cost is that some answerable questions get refused, and answers can't be streamed, because they are only shown after verification. The check proves a quote exists in the chunk, not that it supports the sentence.
- **Privacy in every query.** `userId` comes only from the verified session. Every query on user data filters by `user_id`, and another user's document returns 404, not 403, so its existence isn't revealed. The one statement without a `user_id` filter is the startup recovery that marks interrupted versions as failed; it reads no user data and returns nothing to anyone.
- **The current-version rule is in the retrieval SQL.** Retrieval joins `documents.current_version_id = chunks.version_id`, so superseded chunks can't be retrieved even if cleanup fails. A new version goes live only after it has finished indexing, and in that same transaction the old version's chunks, index rows and version row are deleted. Its file is unlinked right after the commit.
- **Hard delete, and no stored chats.** Deleting a document removes its chunks, index rows, versions and files, and the server never stores chat messages or logs document text, questions or answers. The cost is that chat history is lost on refresh.
- **Hybrid search.** FTS5 keywords plus embeddings, merged with reciprocal rank fusion, because numbers, IDs and clause references match poorly on embeddings alone.
- **Documents are untrusted input.** The prompt labels source text as data, the model has no tools, and the UI renders model output as plain text, so any URL in it is not a clickable link and nothing is loaded as an image. The prompt also tells the model not to output URLs, but the code does not enforce that.
- **Chunks never cross a page.** For PDFs, every citation points to an exact page. TXT and MD files are a single page.
- **SQLite with brute-force vector search in JS.** Each question loads all of that user's current chunk embeddings and scores them in a loop. I'm assuming one user's documents are small enough for this to be fast (I haven't benchmarked it), and it needs no infrastructure beyond the OpenAI key. The cost is single node only; Postgres with pgvector and row-level security is the scale step.
- **Errors are errors.** If a model call fails or returns unusable output, `/api/chat` answers 502 and the UI shows an error. It is never reported as "not found", because that would be a false statement about the user's documents.

## What I didn't build and why

- **Table-aware PDF parsing.** I planned per-page transcription with a vision model and a text-layer fallback, and cut it for time. Tables come through as the PDF's text layer, which can scramble columns. The chunker can keep Markdown tables together, but nothing produces them from PDFs yet.
- **OCR for scanned PDFs.** A PDF with no extractable text fails with "No readable text found in this file." A PDF where only some pages are scanned is accepted, and those pages silently contribute nothing.
- **Document summaries and suggested questions**, which would help with "I don't always know what's in them". The columns exist and the list endpoint returns them (always null), but nothing fills them and the UI doesn't show them.
- **DOCX, XLSX and PPTX.** v1 supports PDF, TXT and MD only.
- **Sharing and teams.** They would complicate the privacy model; v1 is single-owner.
- **Saved chat history.** Deliberate, see above.
- **Rate limiting, email verification and password reset.** I kept auth minimal for v1; production would use a managed provider. Nothing in the api is rate limited, not login, upload or chat. There is also no account deletion.
- **A job queue, Postgres and deployment.** Processing runs in-process, and versions interrupted by a restart are marked failed and must be uploaded again. A failed version's row and file stay until its document is deleted. Only `npm run dev` has been run; there is no production build or deployment setup.
- **Streaming answers.** Incompatible with verifying the answer before showing it.

## Biggest risks

In order:

1. **Silently wrong numbers from tables.** Verification proves a quote exists in the document, not that the model read the right row or column. Text-layer extraction of tables makes a wrong read more likely.
2. **Incomplete answers that look complete.** Retrieval keeps the top 8 chunks (each up to 2000 characters), so a question that spans many pages or the whole collection ("list every clause about X") can get a verified but partial answer. The UI doesn't flag this.
3. **Third-party data exposure.** Document text, questions and, for follow-ups, recent chat history are sent to the LLM provider for embeddings and answers. Deleting a document removes it from this system, not from the provider. Sensitive users need a zero-retention agreement or self-hosted models. Also, deleting here removes rows and files, but SQLite's `secure_delete` is off and nothing vacuums the database, so deleted text can stay in freed pages of `api/data/app.db` and its write-ahead log until they are reused.
4. **Prompt injection beyond what's tested.** The only test is one injected instruction in a plain-text file (check 4). The mitigations reduce the risk but don't eliminate it: a malicious document can still skew answers within that user's own documents. Retrieval is per user, so it can't reach other users.
5. **Operational fragility.** Single-node SQLite, local file storage with no backups, in-process jobs, and no rate limiting on login or anything else.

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
