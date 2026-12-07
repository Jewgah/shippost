"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Msg = { role: "user" | "assistant"; text: string };
type Job = { state: "queued" | "running" | "waiting" | "done" | "failed"; phase?: string; error?: string; startedAt?: number; retryAt?: number };

// One-button video for the selected post, plus a planning chat with Claude (local, on the
// subscription) that knows the post and ends with a brief the render then follows.
export default function VideoStudio({ date, option, hasVideo }: { date: string; option: number; hasVideo: boolean }) {
  const router = useRouter();
  const [job, setJob] = useState<Job | null>(null);
  const [chat, setChat] = useState<Msg[]>([]);
  const [brief, setBrief] = useState<Record<string, unknown> | null>(null);
  const [open, setOpen] = useState(false);
  const [draftMsg, setDraftMsg] = useState("");
  const [busy, setBusy] = useState<"make" | "chat" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const wasRunning = useRef(false);
  // Queued behind another video, or paused until the subscription's usage limit resets: still polled.
  const active = job?.state === "running" || job?.state === "queued" || job?.state === "waiting";

  const load = useCallback(async () => {
    const r = await fetch(`/api/video?draft=${encodeURIComponent(date)}&option=${option}`);
    if (!r.ok) return;
    const j = await r.json();
    setJob(j.job);
    setChat(j.chat ?? []);
    setBrief(j.brief);
    // The draft got its `_Video:_` line: refresh so the preview plays it.
    if (wasRunning.current && j.job?.state === "done") router.refresh();
    wasRunning.current = ["queued", "running", "waiting"].includes(j.job?.state);
  }, [date, option, router]);

  useEffect(() => {
    setErr(null);
    load();
  }, [load]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [active, load]);
  useEffect(() => endRef.current?.scrollIntoView({ block: "nearest" }), [chat.length, open]);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/video", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft: date, option, ...body }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  const make = async () => {
    setBusy("make");
    setErr(null);
    try {
      await post({ action: "make" });
      wasRunning.current = true;
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const send = async (text: string) => {
    if (!text.trim()) return;
    setBusy("chat");
    setErr(null);
    setChat((c) => [...c, { role: "user", text }]);
    setDraftMsg("");
    try {
      const j = await post({ action: "chat", message: text });
      setChat(j.messages);
      setBrief(j.brief);
    } catch (e) {
      setErr((e as Error).message);
      setChat((c) => c.slice(0, -1));
      setDraftMsg(text);
    } finally {
      setBusy(null);
    }
  };

  const running = job?.state === "running";
  const retryAt = job?.state === "waiting" && job.retryAt ? new Date(job.retryAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  const mins = running && job?.startedAt ? Math.max(0, Math.round((Date.now() - job.startedAt) / 60000)) : 0;
  const btn = "cursor-pointer rounded-md px-3 py-1.5 text-xs font-semibold transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="rounded-xl border border-border bg-elevated/60 p-3" aria-label="Video for this post">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-fg">Video</span>
        {hasVideo && !active && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">attached</span>}
        {brief && <span className="rounded-full bg-good/15 px-2 py-0.5 text-[10px] font-semibold text-good">brief ready</span>}
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={`${btn} border border-border text-muted hover:text-fg`}>
            {open ? "Hide chat" : "Plan it with AI"}
          </button>
          <button type="button" onClick={make} disabled={active || busy !== null} className={`${btn} bg-accent text-white hover:opacity-90`}>
            {job?.state === "queued" ? "Queued" : job?.state === "waiting" ? "Waiting" : running ? "Making…" : busy === "make" ? "Starting…" : hasVideo ? "Remake video" : "Make video"}
          </button>
        </div>
      </div>

      {running && (
        <p className="mt-2 text-xs text-muted" aria-live="polite">
          Rendering in the background, no window ({mins} min, up to 40). You'll get a notification. <span className="text-fg">{job?.phase}</span>
        </p>
      )}
      {job?.state === "queued" && (
        <p className="mt-2 text-xs text-muted" aria-live="polite">
          Queued: it starts by itself when the video being made now is done.
        </p>
      )}
      {job?.state === "waiting" && (
        <p className="mt-2 text-xs text-muted" aria-live="polite">
          Waiting for the Claude usage limit to reset, it retries by itself{retryAt ? ` at ${retryAt}` : ""}. <span className="text-fg">{job.error}</span>
        </p>
      )}
      {job?.state === "failed" && <p className="mt-2 text-xs text-red-400">Last video failed: {job.error}</p>}
      {err && <p className="mt-2 text-xs text-red-400" role="alert">{err}</p>}

      {open && (
        <div className="mt-3 space-y-2">
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {chat.length === 0 && (
              <p className="text-xs text-muted">
                Claude knows this post and the marketing studio. Ask for concepts, or say what you want; it proposes, recommends, and writes the brief the render follows.
              </p>
            )}
            {chat.map((m, i) => (
              <div key={i} className={`whitespace-pre-wrap rounded-lg px-3 py-2 text-xs ${m.role === "user" ? "ml-8 bg-accent/10 text-fg" : "mr-8 border border-border bg-surface text-fg"}`}>
                {m.text}
              </div>
            ))}
            {busy === "chat" && <p className="text-xs text-muted">Claude is thinking…</p>}
            <div ref={endRef} />
          </div>
          {chat.length === 0 && (
            <div className="flex flex-wrap gap-2">
              {["Suggest 3 video concepts and pick one", "Make it punchy, 25 s, product screens first"].map((s) => (
                <button key={s} type="button" disabled={busy !== null} onClick={() => send(s)} className={`${btn} border border-border font-normal text-muted hover:text-fg`}>
                  {s}
                </button>
              ))}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(draftMsg);
            }}
            className="flex gap-2"
          >
            <label htmlFor={`vchat-${option}`} className="sr-only">
              Message the video director
            </label>
            <input
              id={`vchat-${option}`}
              value={draftMsg}
              onChange={(e) => setDraftMsg(e.target.value)}
              placeholder="What kind of video?"
              className="min-h-[36px] flex-1 rounded-md border border-border bg-surface px-3 text-xs text-fg placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
            <button type="submit" disabled={busy !== null || !draftMsg.trim()} className={`${btn} border border-accent text-accent hover:bg-accent/10`}>
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
