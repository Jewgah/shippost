"use client";
import { useId, useState } from "react";

// The Projects dashboard's small campaign form: PATCH /api/brands {id, campaign}. The same name
// updates that campaign in place; picking an existing one fills the form with it, so a status flip
// is one change. Until SP-ADS reads campaigns from Meta, this is how they get in. It holds no
// secret: a name, a status, a budget, an end date and an optional link.
// No router hook: the page renders on the server without an app router mounted (tests, checks),
// and a saved campaign reloads the page, which re-reads the registry.

const STATUSES = ["draft", "paused", "running", "ended"] as const;
const input =
  "w-full min-w-0 rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

export interface FormCampaign {
  name: string;
  status: string;
  budget: number;
  currency: string;
  endsOn?: string;
  url?: string;
}

export default function CampaignForm({ projectId, currency, campaigns = [] }: { projectId: string; currency: string; campaigns?: FormCampaign[] }) {
  const fid = useId();
  const empty = { name: "", status: "draft", budget: "", currency, endsOn: "", url: "" };
  const [f, setF] = useState(empty);
  const [pick, setPick] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const choose = (name: string) => {
    setPick(name);
    const c = campaigns.find((o) => o.name === name);
    setF(c ? { name: c.name, status: c.status, budget: String(c.budget), currency: c.currency, endsOn: c.endsOn ?? "", url: c.url ?? "" } : empty);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const r = await fetch("/api/brands", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: projectId,
          campaign: { name: f.name, status: f.status, budget: Number(f.budget), currency: f.currency, endsOn: f.endsOn, url: f.url },
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        window.location.reload();
        return;
      }
      setError(j.error || `HTTP ${r.status}`);
    } catch {
      setError("the app did not answer");
    }
    setSaving(false);
  };

  return (
    <details className="mt-2 text-xs text-muted">
      <summary className="cursor-pointer select-none py-1 transition-colors duration-200 hover:text-fg">Add or update a campaign</summary>
      <form onSubmit={submit} className="mt-2 grid grid-cols-2 gap-2">
        {campaigns.length > 0 && (
          <label htmlFor={`${fid}-pick`} className="col-span-2 space-y-1">
            <span>Campaign</span>
            <select id={`${fid}-pick`} className={`${input} cursor-pointer`} value={pick} onChange={(e) => choose(e.target.value)}>
              <option value="">A new campaign</option>
              {campaigns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label htmlFor={`${fid}-name`} className="col-span-2 space-y-1">
          <span>Name (the same name updates it)</span>
          <input id={`${fid}-name`} className={input} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} required />
        </label>
        <label htmlFor={`${fid}-status`} className="space-y-1">
          <span>Status</span>
          <select id={`${fid}-status`} className={`${input} cursor-pointer`} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={`${fid}-ends`} className="space-y-1">
          <span>Ends on</span>
          <input id={`${fid}-ends`} className={input} type="date" value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} />
        </label>
        <label htmlFor={`${fid}-budget`} className="space-y-1">
          <span>Total budget</span>
          <input
            id={`${fid}-budget`}
            className={input}
            type="number"
            min="0.01"
            step="0.01"
            value={f.budget}
            onChange={(e) => setF({ ...f, budget: e.target.value })}
            required
          />
        </label>
        <label htmlFor={`${fid}-cur`} className="space-y-1">
          <span>Currency</span>
          <input id={`${fid}-cur`} className={`${input} uppercase`} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} maxLength={8} required />
        </label>
        <label htmlFor={`${fid}-url`} className="col-span-2 space-y-1">
          <span>Link to the campaign (optional)</span>
          <input id={`${fid}-url`} className={input} type="url" placeholder="https://" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} maxLength={200} />
        </label>
        {error && (
          <p role="alert" className="col-span-2 text-red-500">
            {error}
          </p>
        )}
        <div className="col-span-2">
          <button
            type="submit"
            disabled={saving}
            className="min-h-[36px] cursor-pointer rounded-full border border-border px-4 py-1 text-xs font-medium text-fg transition-colors duration-200 hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save campaign"}
          </button>
        </div>
      </form>
    </details>
  );
}
