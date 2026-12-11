"use client";
import { useState } from "react";

// One small button on a Projects card line: PATCH /api/brands {id, channel, planned}. `planned: true`
// is "plan it" on a not-planned line; `planned: false` is "not needed" on a line with no account yet.
// Never rendered on a card someone else runs. Like CampaignForm, no router hook: a saved change
// reloads the page, which re-reads the registry.

export default function PlanToggle({ projectId, channel, planned, label, ariaLabel }: { projectId: string; channel: string; planned: boolean; label: string; ariaLabel: string }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const r = await fetch("/api/brands", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: projectId, channel, planned }),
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
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <button
        type="button"
        onClick={save}
        disabled={saving}
        aria-label={ariaLabel}
        className="-my-1 cursor-pointer rounded-md border border-border px-2 py-0.5 text-xs text-muted transition-colors duration-200 hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
      >
        {saving ? "saving" : label}
      </button>
      {error && (
        <span role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </span>
      )}
    </span>
  );
}
