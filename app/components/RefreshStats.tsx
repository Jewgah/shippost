"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

/** Re-read the stats from LinkedIn, then reload the page's data. */
export default function RefreshStats({ fetchedAt }: { fetchedAt: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const refresh = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/stats", { method: "POST" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      for (let i = 0; i < 60; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const j = await (await fetch("/api/stats")).json();
        if (j.error) throw new Error(j.error);
        if (j.stats && j.stats.fetchedAt !== fetchedAt) return router.refresh();
      }
      throw new Error("no answer from LinkedIn after 2 minutes");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={refresh}
        disabled={busy}
        className="rounded-lg border border-border px-3 py-1.5 text-sm text-fg transition hover:border-accent hover:text-accent disabled:opacity-50"
      >
        {busy ? "Reading LinkedIn…" : "Refresh stats"}
      </button>
      {err && <span className="text-sm text-red-500">{err}</span>}
    </div>
  );
}
