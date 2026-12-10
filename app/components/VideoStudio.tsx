"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { imagePromptFor } from "@/lib/mediaPrompt";
import { VIDEO_KINDS, type VideoKind } from "@/lib/videoKinds";

type Msg = { role: "user" | "assistant"; text: string };
type Job = { state: "queued" | "running" | "waiting" | "done" | "failed"; phase?: string; error?: string; startedAt?: number; retryAt?: number };

// One-button video for the selected post, plus a planning chat with Claude (local, on the
// subscription) that knows the post and ends with a brief the render then follows.
// `ask` is a media change typed in the board's Edit box: taken once (`onAskTaken` clears it on the
// board), then handled like the About panel's regenerate.
export default function VideoStudio({ date, option, hasVideo, hasImage = false, onImage, topic = "", visual = "", ask = null, onAskTaken }: { date: string; option: number; hasVideo: boolean; hasImage?: boolean; onImage?: () => void; topic?: string; visual?: string; ask?: string | null; onAskTaken?: () => void }) {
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
  // What the auto-check is doing ("Checking the image…"), null when idle. The ref says whether the render
  // in flight gets checked: only a fresh "Generate image" click does, never a re-render or an About regenerate.
  const [status, setStatus] = useState<string | null>(null);
  const checkNext = useRef(false);
  // "About this media": why it fits the post, and a change request that regenerates it.
  const [about, setAbout] = useState<null | { kind?: "image" | "video" | null; why?: string; prompt?: string; loading?: boolean }>(null);
  const [change, setChange] = useState("");
  const onImageRef = useRef(onImage);
  onImageRef.current = onImage;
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
  // Braces on purpose: Chrome 158 returns a Promise from scrollIntoView, and an effect that returns
  // one is a React error ("useEffect must not return anything besides a function").
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [chat.length, open]);

  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/video", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft: date, option, ...body }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  const make = async (kind?: VideoKind) => {
    if (typeof kind !== "string") kind = undefined; // same guard: never an event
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
  const image = async (override?: string, check = false) => {
    setMenu(null);
    setErr(null);
    // Only a string counts: a click handler wired straight to this would pass its event (it did, 09-Dec).
    const prompt = typeof override === "string" && override ? override : imagePromptFor(topic, visual);
    try {
      const r = await fetch("/api/render", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, option, prompt }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.started === false) throw new Error(j.error || (j.running ? "Another image is rendering, try again shortly." : "Couldn't start the render."));
      checkNext.current = check;
      setImaging(true);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  useEffect(() => {
    if (!imaging) return;
    const t = setInterval(async () => {
      const s = await (await fetch("/api/render", { cache: "no-store" })).json().catch(() => null);
      if (!s || s.running) return;
      setImaging(false);
      setStatus(null); // "Improving the image" stays up through the extra render
      if (s.lastResult?.ok) {
        onImageRef.current?.();
        router.refresh();
        if (checkNext.current) verify();
      }
      else setErr(s.lastResult?.error || "Image render failed: see drafts/.comfy.log");
    }, 3000);
    return () => clearInterval(t);
  }, [imaging, router]);

  // One art-director check per click, at most one more render. Any failure leaves the first image, silently.
  const verify = async () => {
    checkNext.current = false;
    const ask = async (body: Record<string, unknown>) => {
      const r = await fetch("/api/media-about", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, option, ...body }) });
      return r.ok ? await r.json().catch(() => null) : null;
    };
    setStatus("Checking the image…");
    let rerender = false;
    try {
      const v = await ask({ action: "check" });
      const change = v?.ok === false && typeof v.change === "string" ? v.change.trim() : "";
      if (!change) return;
      setStatus(`Improving the image: ${change}`);
      const j = await ask({ instruction: change });
      if (j?.kind === "image" && typeof j.prompt === "string" && j.prompt) rerender = await image(j.prompt);
    } catch {
      // keep the first image
    } finally {
      if (!rerender) setStatus(null);
    }
  };

  const openAbout = async () => {
    if (about) return setAbout(null);
    setAbout({ loading: true });
    const r = await fetch(`/api/media-about?date=${encodeURIComponent(date)}&option=${option}`, { cache: "no-store" }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) {
      setAbout(null);
      setErr(j.error || "Couldn't explain this media.");
    } else setAbout(j);
  };
  const [suggesting, setSuggesting] = useState(false);
  const suggest = async () => {
    setSuggesting(true);
    setErr(null);
    try {
      const r = await fetch("/api/media-about", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, option, action: "suggest" }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setChange(j.suggestion);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSuggesting(false);
    }
  };
  // The author's words become the next render's input, then the render starts (image or video).
  const applyChange = async (instruction: string) => {
    const r = await fetch("/api/media-about", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, option, instruction }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j as { kind: "image" | "video"; prompt?: string; videoKind?: VideoKind };
  };
  const askRef = useRef({ applyChange, onAskTaken });
  askRef.current = { applyChange, onAskTaken };
  useEffect(() => {
    if (!ask) return;
    const { applyChange, onAskTaken } = askRef.current;
    onAskTaken?.(); // cleared on the board first, so a remount never runs it twice
    setErr(null);
    setStatus("Preparing your media change…");
    applyChange(ask)
      .then(async (j) => {
        setStatus(null);
        if (j.kind === "image") await image(j.prompt);
        else await make(j.videoKind);
      })
      .catch((e) => {
        setStatus(null);
        setErr((e as Error).message);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask]);
  const regenerate = async () => {
    if (!change.trim()) return;
    setAbout((a) => ({ ...a, loading: true }));
    setErr(null);
    try {
      const j = await applyChange(change);
      setAbout(null);
      setChange("");
      if (j.kind === "image") await image(j.prompt);
      else await make(j.videoKind);
    } catch (e) {
      setAbout((a) => ({ ...a, loading: false }));
      setErr((e as Error).message);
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
        <span className="text-xs font-semibold text-fg">Media</span>
        {hasVideo && !active && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">attached</span>}
        {brief && <span className="rounded-full bg-good/15 px-2 py-0.5 text-[10px] font-semibold text-good">brief ready</span>}
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={`${btn} border border-border text-muted hover:text-fg`}>
            {open ? "Hide chat" : "Plan it with AI"}
          </button>
          {(hasVideo || hasImage) && (
            <button type="button" onClick={openAbout} disabled={active || imaging || status !== null} aria-expanded={about !== null} className={`${btn} border border-border text-muted hover:text-fg`}>
              About this media
            </button>
          )}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenu((m) => (m ? null : "main"))}
              disabled={active || imaging || busy !== null || status !== null}
              aria-expanded={menu !== null}
              className={`${btn} bg-accent text-white hover:opacity-90`}
            >
              {job?.state === "queued" ? "Queued" : job?.state === "waiting" ? "Waiting" : running ? "Making…" : imaging ? "Rendering image…" : busy === "make" ? "Starting…" : "Generate media ▾"}
            </button>
            {menu && (
              <div role="menu" className="absolute right-0 z-20 mt-1 w-64 rounded-lg border border-border bg-surface p-1 shadow-glow">
                {menu === "main" ? (
                  <>
                    <MenuItem onClick={() => image(undefined, true)} title="🖼 Generate image" sub="Local ComfyUI, about 1 to 2 min" />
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

      {about && (
        <div className="mt-3 space-y-2 rounded-lg border border-border bg-surface p-3 text-xs">
          {about.loading && !about.why ? (
            <p className="text-muted">Looking at it… (about 20 s)</p>
          ) : (
            <>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">Why this {about.kind}</p>
              <p className="whitespace-pre-line text-fg">{about.why}</p>
              {about.prompt && <p className="text-muted">Prompt: {about.prompt}</p>}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  regenerate();
                }}
                className="flex gap-2 pt-1"
              >
                <textarea
                  value={change}
                  onChange={(e) => setChange(e.target.value)}
                  rows={2}
                  placeholder={about.kind === "video" ? "What to change in the video…" : "What to change: e.g. make the wallet obvious, photo not painting…"}
                  className="min-h-[2.5rem] flex-1 resize-y rounded-md border border-border bg-elevated px-2 py-1.5 text-xs text-fg placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <div className="flex flex-col gap-1.5 self-end">
                  <button type="button" onClick={suggest} disabled={suggesting || about.loading} className={`${btn} border border-accent text-accent hover:bg-accent/10`}>
                    {suggesting ? "Thinking… ~30 s" : "✨ AI suggest"}
                  </button>
                  <button type="submit" disabled={about.loading || suggesting || !change.trim()} className={`${btn} bg-accent text-white hover:opacity-90`}>
                    {about.loading ? "Working…" : `Regenerate ${about.kind}`}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      )}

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
      {status && <p className="mt-2 text-xs text-muted" role="status">{status}</p>}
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
