"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Documents from "./components/Documents";

type Me = { id: string; email: string };

export default function Home() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me").then(async (res) => {
      if (cancelled) return;
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      if (res.ok) setMe((await res.json()) as Me);
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (!me) return <main className="flex flex-1 items-center justify-center text-zinc-500">Loading…</main>;

  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-zinc-200 px-6 py-3">
        <span className="font-semibold">DocChat</span>
        <div className="flex items-center gap-3 text-sm">
          <span>{me.email}</span>
          <button onClick={logout} className="rounded border border-zinc-300 px-3 py-1">
            Log out
          </button>
        </div>
      </header>
      <main className="grid flex-1 grid-cols-1 gap-6 p-6 md:grid-cols-2">
        <Documents />
        <section>
          <h2 className="text-lg font-semibold">Chat</h2>
          <p className="mt-2 text-sm text-zinc-500">Chat arrives in the next step.</p>
        </section>
      </main>
    </div>
  );
}
