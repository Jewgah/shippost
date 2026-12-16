"use client";
import { useState } from "react";
import type { CommentItem, Person, Status } from "@/lib/network";

type Data = { people: Person[]; comments: CommentItem[] };

const api = async (body: Record<string, unknown>): Promise<Data> => {
  const r = await fetch("/api/network", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j as Data;
};

const btn = "rounded-lg border border-border px-3 py-1.5 text-xs text-fg hover:border-accent hover:text-accent disabled:opacity-50";
const go = "rounded-lg px-3 py-1.5 text-xs font-semibold text-[#06210f] disabled:opacity-50";

/** Copy the text, then open LinkedIn in the author's own browser: the click on LinkedIn stays theirs. */
async function copyAndOpen(text: string, url: string) {
  // The copy starts while this page still has focus (a browser refuses it after), and the tab opens
  // in the same click (a popup blocker only allows window.open straight from the click).
  const copied = text ? navigator.clipboard.writeText(text).catch(() => {}) : Promise.resolve();
  window.open(url, "_blank", "noopener,noreferrer");
  await copied;
}

export default function NetworkBoard({ initial }: { initial: Data }) {
  const [data, setData] = useState<Data>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [url, setUrl] = useState("");
  const [post, setPost] = useState("");

  // key null = a quiet save (on blur): it must not disable the button being clicked, or the click is lost.
  const act = async (key: string | null, body: Record<string, unknown>) => {
    if (key) setBusy(key);
    setErr(null);
    try {
      setData(await api(body));
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      if (key) setBusy(null);
    }
  };
  const flash = (m: string) => {
    setToast(m);
    setTimeout(() => setToast((t) => (t === m ? null : t)), 3000);
  };

  const people = data.people.filter((p) => showDone || p.status === "todo");
  const todoPeople = data.people.filter((p) => p.status === "todo").length;
  const needNotes = data.people.some((p) => p.status === "todo" && !p.note);
  const comments = data.comments.filter((c) => showDone || c.status === "todo");

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {err && <p className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-400 lg:col-span-2">{err}</p>}
      {toast && <p className="fixed bottom-6 right-6 z-50 rounded-xl border border-border bg-surface px-4 py-2 text-sm text-fg shadow-xl">{toast}</p>}
      <label className="flex items-center gap-2 text-xs text-muted lg:col-span-2">
        <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done and skipped
      </label>

      <section>
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold text-fg">People to connect with ({todoPeople})</h2>
          {needNotes && (
            <button type="button" className={btn} disabled={busy !== null} onClick={async () => (await act("notes", { action: "draftNotes" })) && setNotes((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v)))}>
              {busy === "notes" ? "Drafting…" : "Draft invite notes"}
            </button>
          )}
        </div>
        <p className="mb-3 text-xs text-muted">Everyone who commented on your posts, most comments first. The list grows each time you load a post on the Answer comments page.</p>
        {people.length === 0 && <p className="text-sm text-muted">Nobody yet. Open Answer comments and load a post that has comments.</p>}
        <ul className="space-y-3">
          {people.map((p) => {
            const note = notes[p.profile] ?? p.note;
            const profileUrl = `https://www.linkedin.com/in/${p.profile}/`;
            const mark = (status: Status) => act(p.profile, { action: "person", profile: p.profile, status });
            return (
              <li key={p.profile} className={`rounded-2xl border p-4 ${p.status === "todo" ? "border-border" : "border-border/60 opacity-60"}`}>
                <div className="flex items-baseline justify-between gap-3">
                  <a href={profileUrl} target="_blank" rel="noreferrer" className="text-sm font-semibold text-fg hover:text-accent">
                    {p.author}
                  </a>
                  <span className="shrink-0 text-xs text-muted">
                    {p.comments} comment{p.comments === 1 ? "" : "s"}
                    {p.status !== "todo" && ` · ${p.status}`}
                  </span>
                </div>
                <div className="line-clamp-1 text-xs text-muted">{p.headline}</div>
                <p className="mt-2 line-clamp-3 text-sm text-fg">“{p.lastComment}”</p>
                {p.posts[0] && <p className="mt-1 line-clamp-1 text-xs text-muted">on: {p.posts[0]}</p>}
                {p.status === "todo" && (
                  <div className="mt-3 rounded-xl border border-border bg-bg p-3">
                    <div className="mb-1 text-xs text-muted">Invite note (optional)</div>
                    <textarea
                      value={note}
                      onChange={(e) => setNotes((m) => ({ ...m, [p.profile]: e.target.value }))}
                      onBlur={() => notes[p.profile] !== undefined && notes[p.profile] !== p.note && act(null, { action: "person", profile: p.profile, note: notes[p.profile] })}
                      rows={2}
                      placeholder="No note yet: Draft invite notes, or write one"
                      className="w-full resize-y bg-transparent text-sm text-fg outline-none"
                    />
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted">{note.length} chars</span>
                      <button type="button" className={btn} disabled={busy === p.profile} onClick={() => mark("skipped")}>
                        Skip
                      </button>
                      <button type="button" className={btn} disabled={busy === p.profile} onClick={() => mark("done")}>
                        Done
                      </button>
                      <button
                        type="button"
                        className={`ml-auto ${go}`}
                        style={{ background: "var(--good)" }}
                        onClick={() => {
                          void copyAndOpen(note, profileUrl);
                          flash(note ? "Note copied. On LinkedIn: Connect, Add a note, paste. Then mark Done here." : "On LinkedIn: press Connect. Then mark Done here.");
                        }}
                      >
                        {note ? "Copy note + open profile" : "Open profile"}
                      </button>
                    </div>
                  </div>
                )}
                {p.status !== "todo" && (
                  <button type="button" className={`mt-2 ${btn}`} disabled={busy === p.profile} onClick={() => mark("todo")}>
                    Back to the list
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold text-fg">Comments on bigger posts</h2>
        <div className="rounded-2xl border border-border p-4">
          <p className="mb-2 text-xs text-muted">Saw a dev or AI post with lots of comments? Paste its link and its text. The app drafts a comment in your voice, you edit it and post it yourself. Best done right before you post your own.</p>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.linkedin.com/feed/update/urn:li:activity:..." className="mb-2 w-full rounded-xl border border-border bg-bg p-2 text-sm text-fg outline-none focus:border-accent" />
          <textarea value={post} onChange={(e) => setPost(e.target.value)} rows={4} placeholder="Paste the post's text" className="w-full rounded-xl border border-border bg-bg p-2 text-sm text-fg outline-none focus:border-accent" />
          <button
            type="button"
            className={`mt-2 ${go}`}
            style={{ background: "var(--good)" }}
            disabled={busy !== null || !url.trim() || !post.trim()}
            onClick={async () => (await act("add", { action: "addComment", url: url.trim(), post })) && (setUrl(""), setPost(""))}
          >
            {busy === "add" ? "Drafting…" : "Draft a comment"}
          </button>
        </div>
        <ul className="mt-3 space-y-3">
          {comments.map((c) => {
            const draft = drafts[c.id] ?? c.draft;
            const redo = (instruction: string) => act(c.id, { action: "comment", id: c.id, instruction }).then((ok) => ok && setDrafts((m) => { const n = { ...m }; delete n[c.id]; return n; }));
            return (
              <li key={c.id} className={`rounded-2xl border p-4 ${c.status === "todo" ? "border-border" : "border-border/60 opacity-60"}`}>
                <p className="line-clamp-2 text-xs text-muted">{c.post}</p>
                <textarea
                  value={draft}
                  onChange={(e) => setDrafts((m) => ({ ...m, [c.id]: e.target.value }))}
                  onBlur={() => drafts[c.id] !== undefined && drafts[c.id] !== c.draft && act(null, { action: "comment", id: c.id, draft: drafts[c.id] })}
                  rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 70)))}
                  className="mt-2 w-full resize-y rounded-xl border border-border bg-bg p-3 text-sm text-fg outline-none focus:border-accent"
                />
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {["Shorter", "Funnier", "Ask a real question", "Different angle"].map((q) => (
                    <button key={q} type="button" className="rounded-full border border-border px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-accent disabled:opacity-50" disabled={busy === c.id} onClick={() => redo(q)}>
                      {busy === c.id ? "…" : q}
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {c.status === "todo" ? (
                    <>
                      <button type="button" className={btn} disabled={busy === c.id} onClick={() => act(c.id, { action: "comment", id: c.id, status: "skipped" })}>
                        Skip
                      </button>
                      <button type="button" className={btn} disabled={busy === c.id} onClick={() => act(c.id, { action: "comment", id: c.id, status: "done" })}>
                        Done
                      </button>
                      <button
                        type="button"
                        className={`ml-auto ${go}`}
                        style={{ background: "var(--good)" }}
                        disabled={!draft.trim()}
                        onClick={() => {
                          void copyAndOpen(draft, c.url);
                          flash("Comment copied. Paste it under the post on LinkedIn, then mark Done here.");
                        }}
                      >
                        Copy comment + open post
                      </button>
                    </>
                  ) : (
                    <button type="button" className={btn} disabled={busy === c.id} onClick={() => act(c.id, { action: "comment", id: c.id, status: "todo" })}>
                      Back to the list
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
