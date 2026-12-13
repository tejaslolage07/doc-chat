"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Doc = {
  id: string;
  title: string;
  current_version: { number: number; page_count: number | null; created_at: number } | null;
  latest_version: {
    number: number;
    status: "processing" | "ready" | "failed";
    progress: string | null;
    error: string | null;
  } | null;
  summary: string | null;
  suggested_questions: string[] | null;
};

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `Request failed (${res.status})`;
}

function Badge({ doc }: { doc: Doc }) {
  const v = doc.latest_version;
  if (!v) return null;
  if (v.status === "processing") {
    return <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">Processing{v.progress ? ` · ${v.progress}` : ""}</span>;
  }
  if (v.status === "failed") {
    return <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-800">Failed{v.error ? ` · ${v.error}` : ""}</span>;
  }
  return <span className="rounded bg-green-100 px-2 py-0.5 text-xs text-green-800">Ready</span>;
}

export default function Documents() {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async (): Promise<Doc[] | null> => {
    const res = await fetch("/api/documents");
    return res.ok ? ((await res.json()) as Doc[]) : null;
  }, []);

  const refresh = useCallback(async () => {
    const list = await load();
    if (list) setDocs(list);
  }, [load]);

  useEffect(() => {
    void load().then((list) => {
      if (list) setDocs(list);
    });
  }, [load]);

  const anyProcessing = docs?.some((d) => d.latest_version?.status === "processing") ?? false;
  useEffect(() => {
    if (!anyProcessing) return;
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [anyProcessing, refresh]);

  async function send(url: string, file: File) {
    setError("");
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(url, { method: "POST", body: form });
      if (!res.ok) setError(await errorMessage(res));
      await refresh();
    } catch {
      setError("Could not reach the server");
    } finally {
      setBusy(false);
    }
  }

  async function remove(doc: Doc) {
    if (!confirm(`Delete "${doc.title}" and all its versions? This cannot be undone.`)) return;
    setError("");
    const res = await fetch(`/api/documents/${doc.id}`, { method: "DELETE" });
    if (!res.ok) setError(await errorMessage(res));
    await refresh();
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Documents</h2>
        <button
          onClick={() => uploadInput.current?.click()}
          disabled={busy}
          className="rounded bg-zinc-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
        >
          Upload
        </button>
        <input
          ref={uploadInput}
          type="file"
          accept=".pdf,.txt,.md"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void send("/api/documents", f);
          }}
        />
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {docs?.length === 0 && <p className="text-sm text-zinc-500">No documents yet. Upload a PDF, .txt or .md file.</p>}
      <ul className="flex flex-col gap-3">
        {docs?.map((doc) => {
          const shown = doc.current_version?.number ?? doc.latest_version?.number;
          return (
            <li key={doc.id} className="rounded border border-zinc-200 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{doc.title}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-600">
                    {shown !== undefined && <span>v{shown}</span>}
                    <Badge doc={doc} />
                    {doc.current_version?.page_count != null && (
                      <span>
                        {doc.current_version.page_count} page{doc.current_version.page_count === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2 text-sm">
                  <label className="cursor-pointer rounded border border-zinc-300 px-2 py-1">
                    New version
                    <input
                      type="file"
                      accept=".pdf,.txt,.md"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void send(`/api/documents/${doc.id}/versions`, f);
                      }}
                    />
                  </label>
                  <button onClick={() => void remove(doc)} className="rounded border border-red-300 px-2 py-1 text-red-700">
                    Delete
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
