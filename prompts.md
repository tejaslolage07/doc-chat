
# Prompts used while building

## How I used AI

1. **Planning (Claude, chat).** I gave it the brief and asked it to explain the problem and plan the build. The result was two files, written to be the AI's instructions for the rest of the build:
   - [`CLAUDE.md`](../CLAUDE.md): the invariants the code must never break
   - [`PLAN.md`](../PLAN.md): the spec, split into steps, each with a Check and a commit message
2. **Building (Claude Code in VS Code).** One prompt per step. Claude Code ran that step's Check and committed, and I reviewed the report and diffs before starting the next step.
3. **Catching mistakes.** Every time the AI was wrong, I logged it in [`NOTES.md`](../NOTES.md).

## Planning prompts (Claude chat)

- "Read this thoroughly. Explain the problem and tell me how we should do this. Also outline what the company expects from this assignment."
- "I'm starting over in VS Code. Can you guide me on what I should build within 2–3 hours?"
- "Share a prompt or steps to run in Claude Code to set it up exactly as you have planned."

## Build prompts (Claude Code), in order

### Step 1: Scaffold

```
Read CLAUDE.md and PLAN.md fully. Then implement Step 1 only. Run its Check, tell me exactly what you verified, and commit with the message from the plan. Don't start Step 2.
```

### Step 2: Auth

```
Implement Step 2 of PLAN.md. Same rules: run its Check, report what you verified, commit, stop.
```

### Step 3: Upload, versions, delete (plus a fix from reviewing Step 2)

```
Two quick things first:
1. Cap passwords at 72 bytes, not 72 characters (Buffer.byteLength(password, 'utf8') <= 72), since multi-byte passwords would still be silently truncated. Commit separately: "fix: cap password length in bytes for bcrypt".
2. From now on, verify only the step's Check plus typecheck, and keep reports to about 10 lines. We're short on time. Make sure no dev servers are left running when you finish.
 
Then implement Step 3 of PLAN.md. Before writing code, list every SQL statement you plan to write and confirm each one filters by user_id. Run the Check, report, commit, stop.
```

### Step 4: Chat with verified citations

```
Implement Step 4 of PLAN.md. When done, show me the quote-verification function and walk through one quote that passes and one that fails. Run the Check, report, commit, stop.
```

### README draft

```
Draft README.md per Step 6 of PLAN.md, describing the code as it actually is. Never claim something the code doesn't do. Paste the latest `npm run check` output into a "Check results" section. Leave [TODO] markers in "decisions", "what I didn't build" and "risks" where my own judgment should go.
```

### Check script and pre-ship fixes

```
Before shipping:
1. Implement Step 5b of PLAN.md exactly as specified. Run `npm run check` against a fresh dev server and fix any FAIL in the app code, never by weakening the check.
2. Make PARSE_MODEL optional in env.ts, since nothing uses it yet. Update .env.example and the README line about it.
3. Keep the 502 when the model call fails. An outage must never be reported as "not in your documents". Make sure the chat UI shows "Something went wrong, please try again" for any non-200 response instead of breaking.
4. Replace the "Check results" section in README.md with the real `npm run check` output.
Commit the check script first ("test: end-to-end checks for isolation, versioning, deletion, injection"), then the rest ("docs: README draft with check results"). Report in about 10 lines.
```

### README reasoning

The decisions, cuts and risks came out of the planning chat. I had Claude Code merge them into the README against the actual code, and flag anything that didn't match.

<details>
<summary>Full prompt</summary>

```
Fill the [TODO]s in README.md's "Decisions and trade-offs", "What I didn't build and why" and "Biggest risks" sections using the notes below. Keep your code-grounded facts and merge these into the existing items. If any statement below doesn't match the code, don't write it. Tell me instead. Keep it concise and in first person.
 
DECISIONS
- Verified quotes or no answer: every answer sentence must cite a quote that the server checks word for word against the cited chunk. Sentences that fail are dropped, and if nothing survives, the user sees "I couldn't find that in your documents." Cost: some answerable questions get refused, and answers can't stream. Chosen because users said a wrong answer is worse than no answer.
- Privacy is enforced in every query: userId comes only from the session, every SQL statement filters by user_id, and another user's resources return 404 (not 403), so even their existence isn't revealed.
- The current-version rule lives in the retrieval SQL itself, so old chunks can't be retrieved even if cleanup fails. A new version goes live only after it finishes indexing, and the old version is purged in the same transaction.
- Deletion is hard, and chats are never stored on the server, so deleting a document leaves no quoted fragments anywhere on the server. Cost: chat history is lost on refresh.
- Hybrid search (FTS5 keywords + embeddings, merged with reciprocal rank fusion), because numbers, IDs and clause references match poorly on embeddings alone.
- Documents are untrusted input: sources are labelled as data in the prompt, the model has no tools, and output is rendered as plain text with no links or images, which limits what an injected instruction can do.
- Chunks never cross page boundaries, so every citation points to an exact page.
- SQLite with exact (brute-force) vector search in JS: one user's documents are small enough for this to be fast, and it needs zero infrastructure (`npm run dev` runs everything). Cost: single node only; Postgres + pgvector + row-level security is the scale step.
- Errors are reported as errors: a model failure returns an error, never "not found", because that would be a false statement about the user's documents.
 
NOT BUILT
- Table-aware PDF parsing (planned: per-page transcription with a vision model and a text-layer fallback). Cut for time; tables come through as the PDF's text layer, which can scramble columns.
- OCR for scanned PDFs, which aren't searchable today.
- Document summaries and suggested questions, which would help with "I don't always know what's in them".
- DOCX/XLSX/PPTX: v1 supports PDF, TXT and MD only.
- Sharing and teams: these would complicate the privacy model; v1 is single-owner.
- Saved chat history: deliberate, see decisions.
- Rate limiting, email verification and password reset: minimal auth for a v1; production would use a managed provider.
- A job queue, Postgres and deployment: processing runs in-process, and interrupted jobs are marked failed on restart.
- Streaming answers: incompatible with verifying the answer before showing it.
 
RISKS (in this order)
1. Silently wrong numbers from tables. Verification proves a quote exists in the document, not that the model read the right row or column. Text-layer extraction of tables makes this more likely.
2. Incomplete answers that look complete. Retrieval takes the top 8 chunks, so questions spanning many pages or the whole collection ("list every clause about X") can get a verified but partial answer.
3. Third-party data exposure. Document text goes to the LLM provider for embeddings and answers; deleting removes data from this system, not from the provider. Sensitive users need a zero-retention agreement or self-hosted models.
4. Prompt injection beyond what's tested. The mitigations reduce it but don't eliminate it; a malicious document can still skew answers within that user's own documents (retrieval is per user, so it can't reach other users).
5. Operational fragility: single-node SQLite, local file storage with no backups, in-process jobs, no rate limiting on login.
```

</details>
