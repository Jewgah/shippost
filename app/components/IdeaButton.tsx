"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

interface Idea {
  topic: string;
  post: string;
  why: string;
  visual: string;
}

/** "Viral next post idea": a note + pasted screenshots in, three posts in the viral recipe out. */
export default function IdeaButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<{ file: File; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [added, setAdded] = useState<Record<number, string>>({});
  const [copied, setCopied] = useState<number | null>(null);
  const [mounted, setMounted] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy]);

  const take = (list: FileList | File[]) => {
    const imgs = [...list].filter((f) => f.type.startsWith("image/"));
    if (imgs.length) setFiles((cur) => [...cur, ...imgs.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, 6));
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (imgs.length) {
      e.preventDefault();
      take(imgs);
    }
  };

  const generate = async () => {
    setBusy(true);
    setErr(null);
    setIdeas([]);
    setAdded({});
    try {
      const fd = new FormData();
      fd.set("note", note);
      files.forEach(({ file }, i) => fd.append("images", file, file.name || `pasted-${i}.png`));
      const r = await fetch("/api/idea", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setIdeas(j.ideas ?? []);
      if (!j.ideas?.length) setErr("No idea came back. Try a longer note.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const add = async (i: number) => {
    setErr(null);
    try {
      const r = await fetch("/api/idea", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", idea: ideas[i] }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setAdded((a) => ({ ...a, [i]: "Added to Viral ideas on the board" }));
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const copy = async (i: number) => {
    await navigator.clipboard.writeText(ideas[i].post);
    setCopied(i);
    setTimeout(() => setCopied(null), 1500);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-semibold text-fg transition hover:border-accent hover:text-accent"
      >
        <span aria-hidden>💡</span> Viral next post idea
      </button>
      {open &&
        mounted &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-16" onMouseDown={(e) => e.target === e.currentTarget && !busy && setOpen(false)}>
            <div role="dialog" aria-modal="true" aria-label="Viral next post idea" className="w-full max-w-2xl rounded-2xl border border-border bg-surface p-5 shadow-xl">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-fg">Viral next post idea</h2>
                  <p className="mt-0.5 text-sm text-muted">What did you see or build? Paste screenshots straight into the box (⌘V), or drop them.</p>
                </div>
                <button type="button" onClick={() => !busy && setOpen(false)} aria-label="Close" className="text-muted hover:text-fg">
                  ✕
                </button>
              </div>
              <textarea
                autoFocus
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onPaste={onPaste}
                onDrop={(e) => {
                  e.preventDefault();
                  take(e.dataTransfer.files);
                }}
                onDragOver={(e) => e.preventDefault()}
                rows={4}
                placeholder="e.g. this Reddit thread about AI writing all the code hit me, and I built a tool that walks me through every commit with a voice"
                className="mt-4 w-full rounded-xl border border-border bg-bg p-3 text-sm text-fg outline-none focus:border-accent"
              />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {files.map((f, i) => (
                  <div key={i} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={f.url} alt={`screenshot ${i + 1}`} className="h-16 w-16 rounded-lg border border-border object-cover" />
                    <button type="button" aria-label="Remove screenshot" onClick={() => setFiles((cur) => cur.filter((x, j) => (j === i ? (URL.revokeObjectURL(x.url), false) : true)))} className="absolute -right-1.5 -top-1.5 rounded-full bg-bg px-1 text-xs text-muted hover:text-red-500">
                      ✕
                    </button>
                  </div>
                ))}
                <button type="button" onClick={() => fileInput.current?.click()} className="h-16 rounded-lg border border-dashed border-border px-3 text-xs text-muted hover:border-accent hover:text-accent">
                  + screenshot
                </button>
                <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => e.target.files && take(e.target.files)} />
                <button
                  type="button"
                  onClick={generate}
                  disabled={busy || (!note.trim() && !files.length)}
                  className="ml-auto rounded-xl px-4 py-2 text-sm font-semibold text-[#06210f] disabled:opacity-50"
                  style={{ background: "var(--good)" }}
                >
                  {busy ? "Thinking… (about a minute)" : ideas.length ? "Try again" : "Give me 3 ideas"}
                </button>
              </div>
              {err && <p className="mt-3 text-sm text-red-500">{err}</p>}
              <div className="mt-4 space-y-3">
                {ideas.map((idea, i) => (
                  <div key={i} className="rounded-xl border border-border p-4">
                    <div className="text-xs font-semibold uppercase tracking-wide text-accent">{idea.topic}</div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-fg">{idea.post}</p>
                    <p className="mt-2 text-xs text-muted">Why: {idea.why}</p>
                    <p className="text-xs text-muted">Visual: {idea.visual}</p>
                    <div className="mt-3 flex gap-2">
                      <button type="button" onClick={() => copy(i)} className="rounded-lg border border-border px-3 py-1 text-xs text-fg hover:border-accent hover:text-accent">
                        {copied === i ? "Copied" : "Copy"}
                      </button>
                      <button type="button" onClick={() => add(i)} disabled={Boolean(added[i])} className="rounded-lg border border-border px-3 py-1 text-xs text-fg hover:border-accent hover:text-accent disabled:opacity-60">
                        {added[i] ?? "Add to board"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
