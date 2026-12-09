"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { firstRenderablePrompt } from "@/lib/draftParser";
import { VIDEO_KINDS, type VideoKind } from "@/lib/videoKinds";

type Msg = { role: "user" | "assistant"; text: string };
type Job = { state: "queued" | "running" | "waiting" | "done" | "failed"; phase?: string; error?: string; startedAt?: number; retryAt?: number };

// One-button video for the selected post, plus a planning chat with Claude (local, on the
// subscription) that knows the post and ends with a brief the render then follows.
export default function VideoStudio({ date, option, hasVideo, topic = "", visual = "" }: { date: string; option: number; hasVideo: boolean; topic?: string; visual?: string }) {
  const router = useRouter();
  const [job, setJob] = useState<Job | null>(null);
  const [chat, setChat] = useState<Msg[]>([]);
  const [brief, setBrief] = useState<Record<string, unknown> | null>(null);
  const [open, setOpen] = useState(false);
  const [draftMsg, setDraftMsg] = useState("");
  const [busy, setBusy] = useState<"make" | "chat" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  // "Generate media" menu: closed, the 3 choices, or the marketing-studio video types.
  const [menu, setMenu] = useState<null | "main" | "kinds">(null);
  const [imaging, setImaging] = useState(false);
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
  const make = async (kind?: VideoKind) => {
    setMenu(null);
    setBusy("make");
    setErr(null);
    try {
      await post({ action: "make", ...(kind ? { kind } : {}) });
      wasRunning.current = true;
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // The local ComfyUI render (same route as the card's "Render image"): the post's own AI prompt,
  // or a plain photo prompt from the topic when its visual is a screenshot.
  const image = async () => {
    setMenu(null);
    setErr(null);
    const prompt =
      firstRenderablePrompt(visual) ?? `candid editorial photo about "${topic}", a developer's desk, available light only, shot on 35mm, subtle grain`;
    try {
      const r = await fetch("/api/render", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, option, prompt }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.started === false) throw new Error(j.error || (j.running ? "Another image is rendering, try again shortly." : "Couldn't start the render."));
      setImaging(true);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    if (!imaging) return;
    const t = setInterval(async () => {
      const s = await (await fetch("/api/render", { cache: "no-store" })).json().catch(() => null);
      if (!s || s.running) return;
      setImaging(false);
      if (s.lastResult?.ok) router.refresh();
      else setErr(s.lastResult?.error || "Image render failed: see drafts/.comfy.log");
    }, 3000);
    return () => clearInterval(t);
  }, [imaging, router]);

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
        <span className="text-xs font-semibold text-fg">Media</span>
        {hasVideo && !active && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">attached</span>}
        {brief && <span className="rounded-full bg-good/15 px-2 py-0.5 text-[10px] font-semibold text-good">brief ready</span>}
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={`${btn} border border-border text-muted hover:text-fg`}>
            {open ? "Hide chat" : "Plan it with AI"}
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu((m) => (m ? null : "main"))}
              disabled={active || imaging || busy !== null}
              aria-expanded={menu !== null}
              className={`${btn} bg-accent text-white hover:opacity-90`}
            >
              {job?.state === "queued" ? "Queued" : job?.state === "waiting" ? "Waiting" : running ? "Making…" : imaging ? "Rendering image…" : busy === "make" ? "Starting…" : "Generate media ▾"}
            </button>
            {menu && (
              <div role="menu" className="absolute right-0 z-20 mt-1 w-64 rounded-lg border border-border bg-surface p-1 shadow-glow">
                {menu === "main" ? (
                  <>
                    <MenuItem onClick={image} title="🖼 Generate image" sub="Local ComfyUI, about 1 to 2 min" />
                    <MenuItem onClick={() => make()} title={`🎬 ${hasVideo ? "Remake" : "Generate"} motion design video`} sub="Claude picks the concept, 5 to 40 min" />
                    <MenuItem onClick={() => setMenu("kinds")} title="🎞 Marketing-studio video ▸" sub="Pick the type: ad, demo, clip…" />
                  </>
                ) : (
                  <>
                    <MenuItem onClick={() => setMenu("main")} title="◂ Back" />
                    {(Object.keys(VIDEO_KINDS) as VideoKind[]).map((k) => (
                      <MenuItem key={k} onClick={() => make(k)} title={VIDEO_KINDS[k]} sub={`/${k}`} />
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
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

function MenuItem({ onClick, title, sub }: { onClick: () => void; title: string; sub?: string }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className="block w-full cursor-pointer rounded-md px-3 py-2 text-left hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none">
      <span className="block text-xs font-semibold text-fg">{title}</span>
      {sub && <span className="block text-[11px] text-muted">{sub}</span>}
    </button>
  );
}
