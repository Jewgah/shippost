"use client";
import { useState } from "react";

// "Do it with Claude" on a Projects card (components/ProjectsDashboard.tsx): POST /api/assist, which
// opens ONE interactive Claude session in a new terminal window on this computer. Never rendered on
// a card someone else runs, nor on a not-planned line. Nothing happens until the author clicks.

type State = { kind: "idle" } | { kind: "busy" } | { kind: "done" } | { kind: "error"; text: string };

export default function AssistButton({ projectId, job, channel, ariaLabel }: { projectId: string; job: "create-account" | "connect-keys" | "campaign"; channel?: string; ariaLabel: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  const start = async () => {
    setState({ kind: "busy" });
    try {
      const r = await fetch("/api/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: projectId, job, ...(channel ? { channel } : {}) }),
      });
      const j = await r.json().catch(() => ({}));
      setState(r.ok ? { kind: "done" } : { kind: "error", text: j.error || `HTTP ${r.status}` });
    } catch {
      setState({ kind: "error", text: "the app did not answer" });
    }
  };

  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <button
        type="button"
        onClick={start}
        disabled={state.kind === "busy"}
        aria-label={ariaLabel}
        title="Opens a terminal window on this computer with a Claude session for this job"
        className="cursor-pointer rounded-md border border-accent px-2 py-0.5 text-xs text-accent transition-colors duration-200 hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
      >
        {state.kind === "busy" ? "opening" : "Do it with Claude"}
      </button>
      {state.kind === "done" && (
        <span role="status" className="text-xs text-green-600 dark:text-green-400">
          a terminal window should open

        </span>
      )}
      {state.kind === "error" && (
        <span role="alert" className="text-xs text-red-600 dark:text-red-400">
          {state.text}
        </span>
      )}
    </span>
  );
}
