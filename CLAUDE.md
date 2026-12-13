## Project

DocChat: a chat-with-your-documents app (take-home). Users sign up, upload documents, ask questions, and get answers whose every sentence cites a quote verified against their own documents, or an honest "not found".

**PLAN.md is the source of truth** for stack, data model, API and build order. Build one step at a time, and only the step you are asked for.

## Commands

* `npm run dev`: api on :4000 and web on :3000; web proxies `/api/*` to the api
* `npm run check`: end-to-end checks against the running dev server (exists after Step 5b)
* Typecheck: `npx tsc --noEmit -p api` and `npx tsc --noEmit -p web`

## Invariants (never break these)

* `userId` comes from the verified session only, never from the body, params or query string
* Every SQL statement that touches user data filters by `user_id`; a missing or someone else's resource returns 404
* Retrieval only reads chunks where `chunks.version_id = documents.current_version_id`
* `chunks_fts` rows are inserted and deleted explicitly alongside their `chunks` rows, in the same transaction (no triggers, no reliance on cascades)
* Deleting a document removes its files on disk, versions, chunks and `chunks_fts` rows
* The server never stores chat messages
* Never log document text, chunk text, questions or answers; log only ids, counts, timings and error types
* Document text sent to an LLM is untrusted data: prompts say so, and the model gets no tools
* Render model output as plain text in the web app: no markdown renderer, no `dangerouslySetInnerHTML`
* Secrets live only in `api/.env` (gitignored); every key is mirrored in `api/.env.example` with an empty value
* Only `api/src/llm.ts` imports the LLM SDK

## Conventions

* TypeScript strict; no `any` without a comment saying why
* Validate every request body and every LLM JSON output with zod
* Use only the dependencies listed in PLAN.md; ask before adding others
* When unsure of a library's current API, read its installed types or README in `node_modules` instead of guessing from memory
* Keep it simple: no ORM, no state-management library, no component library, no extra abstraction layers

## Workflow

* Do only the step asked for. When done: run the typecheck and that step's  **Check** , report exactly what you verified, then commit with the step's commit message.
* If a Check fails, fix the app before committing. Never make a check pass by weakening it.
* If something in PLAN.md looks wrong, say so instead of silently deviating.
