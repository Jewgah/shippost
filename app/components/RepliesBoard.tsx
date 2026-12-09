"use client";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface Comment {
  key: string;
  profile: string;
  author: string;
  headline: string;
  text: string;
  mine: boolean;
  answered: boolean;
  draft?: string;
  postedReply?: string;
  postedAt?: string;
}
interface Thread {
  urn: string;
  post: string;
  readAt: string;
  comments: Comment[];
}
export interface PostRef {
  urn: string;
  date: string;
  text: string;
  impressions: number;
  comments: number;
}

const api = async (body: Record<string, unknown>): Promise<Thread> => {
  const r = await fetch("/api/replies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j.thread;
};

export default function RepliesBoard({ posts, initial }: { posts: PostRef[]; initial: string | null }) {
  const [urn, setUrn] = useState<string | null>(initial ?? posts.find((p) => p.comments > 0)?.urn ?? posts[0]?.urn ?? null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // Posting runs a hidden browser for about a minute: say so, then confirm with a toast.
  const [postingKey, setPostingKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [regen, setRegen] = useState<Comment | null>(null);
  const [showAnswered, setShowAnswered] = useState(false);

  const load = useCallback(async (u: string, fresh: boolean) => {
    setErr(null);
    setEdits({});
    if (!fresh) {
      const j = await (await fetch(`/api/replies?urn=${encodeURIComponent(u)}`)).json().catch(() => ({}));
      setThread(j.thread ?? null);
      if (j.thread) return;
    }
    setLoading(true);
    try {
      setThread(await api({ action: "load", urn: u }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (urn) void load(urn, false);
  }, [urn, load]);

  const act = async (c: Comment, body: Record<string, unknown>) => {
    setBusyKey(c.key);
    setErr(null);
    try {
      setThread(await api({ urn, key: c.key, ...body }));
      return true;
    } catch (e) {
      setErr(`${c.author}: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const post = async (c: Comment) => {
    if (armed !== c.key) {
      setArmed(c.key);
      setTimeout(() => setArmed((a) => (a === c.key ? null : a)), 4000);
      return;
    }
    setArmed(null);
    setPostingKey(c.key);
    const ok = await act(c, { action: "post", text: edits[c.key] ?? c.draft ?? "" });
    setPostingKey(null);
    if (ok) {
      setToast(`Posted under ${c.author}'s comment ✓ (it moved to "Show answered")`);
      setTimeout(() => setToast(null), 8000);
    }
  };

  const current = posts.find((p) => p.urn === urn);
  const others = thread?.comments.filter((c) => !c.mine) ?? [];
  const open = others.filter((c) => !c.answered);
  const done = others.filter((c) => c.answered);

  return (
    <div className="grid gap-6 md:grid-cols-[260px_1fr]">
      {toast && (
        <div role="status" className="fixed bottom-6 right-6 z-50 flex items-center gap-3 rounded-xl border border-good/40 bg-surface px-4 py-3 text-sm text-fg shadow-glow">
          <span>{toast}</span>
          {urn && (
            <a href={`https://www.linkedin.com/feed/update/${urn}/`} target="_blank" rel="noreferrer" className="font-semibold text-accent hover:underline">
              See it
            </a>
          )}
          <button type="button" onClick={() => setToast(null)} aria-label="Close" className="text-muted hover:text-fg">
            ×
          </button>
        </div>
      )}
      <aside className="space-y-1">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Your posts</div>
        {posts.map((p) => (
          <button
            key={p.urn}
            type="button"
            onClick={() => setUrn(p.urn)}
            className={`block w-full rounded-lg border px-3 py-2 text-left text-sm transition ${p.urn === urn ? "border-accent bg-accent/10 text-fg" : "border-transparent text-muted hover:border-border hover:text-fg"}`}
          >
            <span className="line-clamp-2">{p.text.split("\n")[0] || "(no text)"}</span>
            <span className="mt-1 block text-xs text-muted">
              {p.date.slice(0, 10)} · {p.impressions.toLocaleString("en-US")} views · {p.comments} comments
            </span>
          </button>
        ))}
        {!posts.length && <p className="text-sm text-muted">No posts yet: refresh the stats page first.</p>}
      </aside>

      <section className="min-w-0">
        {current && (
          <div className="rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted">
                Your post · {current.date.slice(0, 10)}
                {thread && ` · comments read ${new Date(thread.readAt).toLocaleTimeString()}`}
              </span>
              <div className="flex gap-3 text-xs">
                <a href={`https://www.linkedin.com/feed/update/${current.urn}/`} target="_blank" rel="noreferrer" className="text-muted hover:text-accent">
                  Open on LinkedIn
                </a>
                <button type="button" onClick={() => urn && load(urn, true)} disabled={loading} className="text-accent disabled:opacity-50">
                  {loading ? "Reading comments and drafting…" : "Reload comments"}
                </button>
              </div>
            </div>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-fg">{thread?.post || current.text}</p>
          </div>
        )}
        {err && <p className="mt-4 rounded-lg border border-red-500/40 p-3 text-sm text-red-500">{err}</p>}
        {loading && !thread && <p className="mt-6 text-sm text-muted">Reading the comments on LinkedIn, then drafting a reply for each (about a minute)…</p>}
        {thread && (
          <>
            <div className="mt-6 mb-3 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">To answer ({open.length})</h2>
              {done.length > 0 && (
                <button type="button" onClick={() => setShowAnswered((v) => !v)} className="text-xs text-muted hover:text-accent">
                  {showAnswered ? "Hide" : "Show"} answered ({done.length})
                </button>
              )}
            </div>
            {!open.length && <p className="text-sm text-muted">Every comment has an answer.</p>}
            <ul className="space-y-4">
              {/* Answered first: appended at the end they landed below the fold and the toggle looked dead. */}
              {[...(showAnswered ? done : []), ...open].map((c) => {
                const value = edits[c.key] ?? c.draft ?? "";
                const busy = busyKey === c.key;
                return (
                  <li key={c.key} className={`rounded-2xl border p-4 ${c.answered ? "border-border/60 opacity-70" : "border-border"}`}>
                    <div className="flex items-baseline justify-between gap-3">
                      <a href={`https://www.linkedin.com/in/${c.profile}/`} target="_blank" rel="noreferrer" className="text-sm font-semibold text-fg hover:text-accent">
                        {c.author}
                      </a>
                      {c.postedAt && <span className="text-xs text-accent">Answered {new Date(c.postedAt).toLocaleString()}</span>}
                    </div>
                    <div className="line-clamp-1 text-xs text-muted">{c.headline}</div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-fg">{c.text}</p>
                    {c.postedReply || c.answered ? (
                      <p className="mt-3 rounded-xl bg-accent/10 p-3 text-sm text-fg">
                        ↳{" "}
                        {c.postedReply ??
                          // Answered on LinkedIn directly: your comment that opens with their name.
                          (thread.comments.find((m) => m.mine && c.author && m.text.startsWith(c.author))?.text.slice(c.author.length).trim() || "answered on LinkedIn")}
                      </p>
                    ) : (
                      !c.answered && (
                        <div className="mt-3 rounded-xl border border-border bg-bg p-3">
                          <div className="mb-1 text-xs text-muted">Your reply</div>
                          <textarea
                            value={value}
                            onChange={(e) => setEdits((m) => ({ ...m, [c.key]: e.target.value }))}
                            onBlur={() => edits[c.key] !== undefined && edits[c.key] !== c.draft && act(c, { action: "save", draft: edits[c.key] })}
                            rows={Math.min(6, Math.max(2, Math.ceil(value.length / 70)))}
                            placeholder={busy ? "Drafting…" : "No draft yet: Regenerate"}
                            className="w-full resize-y bg-transparent text-sm text-fg outline-none"
                          />
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button type="button" onClick={() => setRegen(c)} disabled={busy} className="rounded-lg border border-border px-3 py-1.5 text-xs text-fg hover:border-accent hover:text-accent disabled:opacity-50">
                              ↻ Regenerate
                            </button>
                            <span className="text-xs text-muted">{value.length}/1250</span>
                            <button
                              type="button"
                              onClick={() => post(c)}
                              disabled={busy || !value.trim()}
                              className={`ml-auto rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${armed === c.key ? "bg-red-500 text-white" : "text-[#06210f]"}`}
                              style={armed === c.key ? undefined : { background: "var(--good)" }}
                            >
                              {postingKey === c.key ? "Posting on LinkedIn… ~1 min" : busy ? "Working…" : armed === c.key ? "Click again to post on LinkedIn" : "Post this answer"}
                            </button>
                          </div>
                        </div>
                      )
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
      {regen && <RegenModal comment={regen} onClose={() => setRegen(null)} onSubmit={async (instruction) => (await act(regen, { action: "regenerate", instruction })) && (setEdits((m) => { const n = { ...m }; delete n[regen.key]; return n; }), setRegen(null))} />}
    </div>
  );
}

function RegenModal({ comment, onClose, onSubmit }: { comment: Comment; onClose: () => void; onSubmit: (instruction: string) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const QUICK = ["Funnier", "Smarter, add one concrete point", "Shorter", "Ask them a question back", "Less salesy, more human"];
  const submit = async (t: string) => {
    setBusy(true);
    await onSubmit(t);
    setBusy(false);
  };
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-24" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Regenerate the reply" className="w-full max-w-lg rounded-2xl border border-border bg-surface p-5 shadow-xl">
        <h2 className="text-base font-semibold text-fg">What should change?</h2>
        <p className="mt-1 line-clamp-2 text-xs text-muted">
          Reply to {comment.author}: “{comment.text}”
        </p>
        {comment.draft && <p className="mt-3 rounded-lg bg-bg p-2 text-sm text-muted">Now: {comment.draft}</p>}
        <textarea
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim() && submit(text)}
          rows={3}
          placeholder="e.g. make it a joke about meat popsicles, then one real point"
          className="mt-3 w-full rounded-xl border border-border bg-bg p-3 text-sm text-fg outline-none focus:border-accent"
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {QUICK.map((q) => (
            <button key={q} type="button" disabled={busy} onClick={() => submit(q)} className="rounded-full border border-border px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-accent disabled:opacity-50">
              {q}
            </button>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg px-3 py-1.5 text-sm text-muted hover:text-fg">
            Cancel
          </button>
          <button type="button" onClick={() => submit(text)} disabled={busy || !text.trim()} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-[#06210f] disabled:opacity-50" style={{ background: "var(--good)" }}>
            {busy ? "Rewriting…" : "Regenerate"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
