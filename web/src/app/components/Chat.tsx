"use client";

import { useState } from "react";

type Source = { n: number; documentId: string; title: string; page: number; versionNumber: number; quote: string };
type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; kind: "answer"; sentences: { text: string; citations: number[] }[]; sources: Source[]; dropped: number }
  | { role: "assistant"; kind: "notfound"; message: string }
  | { role: "assistant"; kind: "error"; message: string };

type ChatResponse =
  | { found: true; sentences: { text: string; citations: number[] }[]; sources: Source[]; dropped: number }
  | { found: false; message: string };

/** Plain text of a message as sent back to the server as history. Errors are not part of the conversation. */
function historyText(m: Message): { role: "user" | "assistant"; content: string } | null {
  if (m.role === "user") return { role: "user", content: m.content };
  if (m.kind === "answer") return { role: "assistant", content: m.sentences.map((s) => s.text).join(" ") };
  if (m.kind === "notfound") return { role: "assistant", content: m.message };
  return null;
}

function Answer({ m }: { m: Extract<Message, { kind: "answer" }> }) {
  return (
    <div className="space-y-3">
      <p>
        {m.sentences.map((s, i) => (
          <span key={i}>
            {s.text}
            {s.citations.map((n) => ` [${n}]`).join("")}{" "}
          </span>
        ))}
      </p>
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Sources</h3>
        {m.sources.map((s) => (
          <div key={s.n} className="rounded border border-zinc-200 bg-white p-2 text-sm">
            <div className="text-zinc-600">
              [{s.n}] {s.title} · page {s.page} · v{s.versionNumber}
            </div>
            <blockquote className="my-1 border-l-2 border-zinc-300 pl-2 text-zinc-800">{s.quote}</blockquote>
            <a
              href={`/api/documents/${s.documentId}/file#page=${s.page}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-700 underline"
            >
              Open page
            </a>
          </div>
        ))}
      </div>
      {m.dropped > 0 && (
        <p className="text-xs text-zinc-400">
          {m.dropped} statement{m.dropped === 1 ? "" : "s"} removed because they couldn&apos;t be verified against your
          documents.
        </p>
      )}
    </div>
  );
}

export default function Chat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [waiting, setWaiting] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const question = input.trim();
    if (!question || waiting) return;
    const history = messages.map(historyText).filter((h) => h !== null).slice(-6);
    setMessages((prev) => [...prev, { role: "user", content: question }]);
    setInput("");
    setWaiting(true);
    const failed: Message = { role: "assistant", kind: "error", message: "Something went wrong, please try again" };
    let reply: Message = failed;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history }),
      });
      // Any non-200 (including the api's 502 when the model is down) is an error, never "not found".
      if (res.status === 200) {
        const data = (await res.json()) as ChatResponse;
        if (data.found === true && Array.isArray(data.sentences) && Array.isArray(data.sources)) {
          reply = { role: "assistant", kind: "answer", sentences: data.sentences, sources: data.sources, dropped: data.dropped ?? 0 };
        } else if (data.found === false && typeof data.message === "string") {
          reply = { role: "assistant", kind: "notfound", message: data.message };
        }
      }
    } catch {
      // network failure or unreadable body: fall through to the generic error message
    }
    setMessages((prev) => [...prev, reply]);
    setWaiting(false);
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">Chat</h2>
      <div className="flex flex-col gap-3">
        {messages.length === 0 && <p className="text-sm text-zinc-500">Ask a question about your documents.</p>}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="self-end rounded-lg bg-zinc-900 px-3 py-2 text-white">{m.content}</div>
          ) : m.kind === "answer" ? (
            <div key={i} className="rounded-lg bg-zinc-100 px-3 py-2"><Answer m={m} /></div>
          ) : m.kind === "notfound" ? (
            <div key={i} className="rounded-lg border border-dashed border-zinc-300 px-3 py-2 italic text-zinc-500">{m.message}</div>
          ) : (
            <div key={i} role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{m.message}</div>
          ),
        )}
        {waiting && <div className="text-sm text-zinc-500">Checking your documents…</div>}
      </div>
      <form onSubmit={send} className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={2000}
          placeholder="Ask about your documents"
          className="flex-1 rounded border border-zinc-300 px-3 py-2"
        />
        <button type="submit" disabled={waiting || !input.trim()} className="rounded bg-zinc-900 px-4 py-2 text-white disabled:opacity-50">
          Send
        </button>
      </form>
    </section>
  );
}
