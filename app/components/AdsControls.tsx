"use client";
import { useId, useState } from "react";

// The ad buttons of the Activity and Settings pages: POST /api/ads for the selected project
// (app/scripts/ads.mjs holds every money rule; these only ask). No router hook: the pages render on
// the server without an app router mounted (tests, checks), and a done action reloads the page.

const btn =
  "inline-flex min-h-[44px] cursor-pointer items-center rounded-full border border-border px-4 text-xs font-medium text-fg transition-colors duration-200 hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50";
const input =
  "w-full min-w-0 rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

async function send(body: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await fetch("/api/ads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, text: j.message || j.error || `HTTP ${r.status}` };
  } catch {
    return { ok: false, text: "the app did not answer" };
  }
}

/** One action button: Check, Sync, Start or Pause. Reloads the page when it worked (except Check, which shows its line). */
export function AdsButton({ action, post, label, busyLabel, reload = true }: { action: "check" | "sync" | "start" | "pause"; post?: string; label: string; busyLabel: string; reload?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const click = async () => {
    setBusy(true);
    setNote(null);
    const r = await send({ action, ...(post ? { post } : {}) });
    if (r.ok && reload) {
      window.location.reload();
      return;
    }
    setNote(r);
    setBusy(false);
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className={btn} disabled={busy} onClick={click}>
        {busy ? busyLabel : label}
      </button>
      {note && (
        <span role={note.ok ? "status" : "alert"} className={`text-xs ${note.ok ? "text-muted" : "text-red-500"}`}>
          {note.text}
        </span>
      )}
    </span>
  );
}

/**
 * Boost a published Facebook or Instagram post: daily budget, days, countries, age range. Shows the
 * most it can cost (daily x days) and what stays under the project's ceiling before anything is sent.
 * Disabled with no ceiling. The script checks it all again and creates everything PAUSED.
 */
export function BoostForm({
  postId,
  ceiling,
  spent,
  held = 0,
  minDaily,
}: {
  postId: string;
  ceiling?: { amount: number; currency: string };
  spent: number;
  held?: number;
  minDaily?: number;
}) {
  const fid = useId();
  const [f, setF] = useState({ daily: "", days: "3", countries: "", ageMin: "18", ageMax: "65" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!ceiling) {
    return (
      <button type="button" className={btn} disabled title="Set ads.ceiling for this project in brands.json first">
        Boost (no ceiling set)
      </button>
    );
  }
  const max = Math.round(Number(f.daily) * Number(f.days) * 100) / 100;
  const left = Math.round((ceiling.amount - spent - held - (Number.isFinite(max) ? max : 0)) * 100) / 100;
  const over = Number.isFinite(max) && left < 0;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const r = await send({ action: "boost", post: postId, daily: Number(f.daily), days: Number(f.days), countries: f.countries, ageMin: Number(f.ageMin), ageMax: Number(f.ageMax) });
    if (r.ok) {
      window.location.reload();
      return;
    }
    setError(r.text);
    setBusy(false);
  };
  return (
    <details className="text-xs text-muted">
      <summary className="inline-flex min-h-[44px] cursor-pointer select-none items-center text-accent transition-colors duration-200 hover:underline">Boost</summary>
      <form onSubmit={submit} className="mt-2 grid grid-cols-2 gap-2 sm:w-80">
        <label htmlFor={`${fid}-daily`} className="space-y-1">
          <span>Daily budget ({ceiling.currency}){minDaily ? `, Meta's minimum ${minDaily}` : ""}</span>
          <input id={`${fid}-daily`} className={input} type="number" min="0.01" step="0.01" value={f.daily} onChange={(e) => setF({ ...f, daily: e.target.value })} required />
        </label>
        <label htmlFor={`${fid}-days`} className="space-y-1">
          <span>Days</span>
          <input id={`${fid}-days`} className={input} type="number" min="1" max="90" step="1" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} required />
        </label>
        <label htmlFor={`${fid}-cc`} className="col-span-2 space-y-1">
          <span>Countries (two-letter codes, e.g. IL,FR)</span>
          <input id={`${fid}-cc`} className={`${input} uppercase`} value={f.countries} onChange={(e) => setF({ ...f, countries: e.target.value })} pattern="[A-Za-z]{2}(,\s*[A-Za-z]{2})*" required />
        </label>
        <label htmlFor={`${fid}-amin`} className="space-y-1">
          <span>Age from</span>
          <input id={`${fid}-amin`} className={input} type="number" min="18" max="65" value={f.ageMin} onChange={(e) => setF({ ...f, ageMin: e.target.value })} required />
        </label>
        <label htmlFor={`${fid}-amax`} className="space-y-1">
          <span>Age to</span>
          <input id={`${fid}-amax`} className={input} type="number" min="18" max="65" value={f.ageMax} onChange={(e) => setF({ ...f, ageMax: e.target.value })} required />
        </label>
        <p className="col-span-2 text-fg" aria-live="polite">
          At most <span className="font-mono">{Number.isFinite(max) ? max : 0} {ceiling.currency}</span>
          {" · "}
          <span className={over ? "text-red-500" : "text-muted"}>
            {over ? `over the ceiling by ${-left}` : `${left} ${ceiling.currency} stays under the ceiling of ${ceiling.amount}`}
          </span>
        </p>
        {error && (
          <p role="alert" className="col-span-2 text-red-500">
            {error}
          </p>
        )}
        <div className="col-span-2">
          <button type="submit" className={btn} disabled={busy || over}>
            {busy ? "Creating, paused..." : "Create the boost (paused)"}
          </button>
        </div>
      </form>
    </details>
  );
}
