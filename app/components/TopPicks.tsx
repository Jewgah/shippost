"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { humanizeText, type DraftOption } from "@/lib/draftParser";
import { TEXT_RULES } from "@/lib/channelRules";
import { PillarTag, ScoreBadge } from "./badges";
import LinkedInPreview from "./LinkedInPreview";
import VideoStudio from "./VideoStudio";
import CommentCards, { type CardTile } from "./CommentCards";

// ponytail: the "top list" is one curated draft (its options in rank order); the board shows its
// first `limit` options not posted yet, so a published post drops off and the bench slides in.
export default function TopPicks({
  date,
  options,
  posted,
  removed = [],
  queue,
  rendered,
  brandName,
  hasLogo,
  authorName = "",
  hasAvatar = false,
  cards = [],
  defaults = {},
  pick,
  limit = 10,
}: {
  date: string;
  options: DraftOption[];
  posted: number[];
  /** Options Jordan removed as irrelevant (the reject log): off the board, the bench slides in. */
  removed?: number[];
  /** This list's queue items (queued, posting or failed), one per option at most. */
  queue: { id: string; option: number; status: string; approved: boolean; mode?: string; authorCard?: string | null }[];
  rendered: number[];
  brandName: string;
  hasLogo: boolean;
  authorName?: string;
  hasAvatar?: boolean;
  /** The comment cards with a GIF (lib/commentCards.ts listCards). */
  cards?: CardTile[];
  /** Per option: the card its comment starts with (defaultCards(...).author). */
  defaults?: Record<number, string>;
  /** Option to open on (a notification links to /?pick=N). */
  pick?: number;
  limit?: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // Bumped when an image is re-rendered: same URL, so the <img> needs a new src to reload.
  const [mediaNonce, setMediaNonce] = useState(0);
  const reduce = useReducedMotion();
  // Two lists from one file: posts from the 💡 button ("Viral ideas") and the generated ones ("Top 10").
  const isIdea = (o: DraftOption) => o.raw.includes("_Source:_ viral idea button");
  const open = options.filter((o) => !posted.includes(o.n) && !removed.includes(o.n));
  const ideaCount = open.filter(isIdea).length;
  const [list, setList] = useState<"top" | "ideas">(() =>
    open.some((o) => o.n === pick && isIdea(o)) || (open.length && ideaCount === open.length) ? "ideas" : "top",
  );
  const live = open.filter((o) => isIdea(o) === (list === "ideas"));
  const shown = live.slice(0, limit);
  // The list just emptied (its last post went out) while the other still has posts: switch to it.
  useEffect(() => {
    if (!live.length && open.length) setList((l) => (l === "top" ? "ideas" : "top"));
  }, [live.length, open.length]);
  const bench = live.slice(limit);
  const [sel, setSel] = useState(() => Math.max(0, shown.findIndex((o) => o.n === pick)));
  const active = shown[Math.min(sel, shown.length - 1)];
  const listRef = useRef<HTMLUListElement>(null);
  // "Edit": the instruction box under the buttons, the option being rewritten, and a media change
  // on its way to that option's Media box.
  const [mediaAsk, setMediaAsk] = useState<{ n: number; text: string } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState<number | null>(null);
  // Cards picked on this page, per option, until the item exists to hold them.
  const [picks, setPicks] = useState<Record<number, string>>({});
  // The pencil: the post typed by hand in place of its preview. Held with its option number, so
  // hovering the list can change the post shown, never the one being saved.
  const [hand, setHand] = useState<{ n: number; text: string } | null>(null);
  const [handBusy, setHandBusy] = useState(false);

  // Video job state per option (queued, running, waiting, done, failed), for the media badges.
  const [jobs, setJobs] = useState<Record<number, string>>({});
  const loadJobs = useCallback(async () => {
    const r = await fetch(`/api/video?draft=${encodeURIComponent(date)}`).catch(() => null);
    if (r?.ok) setJobs(((await r.json()) as { jobs?: Record<number, string> }).jobs ?? {});
  }, [date]);
  const makingVideo = (n: number) => ["queued", "running", "waiting"].includes(jobs[n] ?? "");
  const anyMaking = Object.values(jobs).some((st) => ["queued", "running", "waiting"].includes(st));
  useEffect(() => {
    loadJobs();
  }, [loadJobs]);
  const wasMaking = useRef(false);
  useEffect(() => {
    // A video just ended: re-read the drafts so a new `_Video:_` line shows as the video badge.
    if (wasMaking.current && !anyMaking) router.refresh();
    wasMaking.current = anyMaking;
    if (!anyMaking) return;
    const t = setInterval(loadJobs, 5000);
    return () => clearInterval(t);
  }, [anyMaking, loadJobs, router]);

  const move = useCallback((d: number) => setSel((s) => Math.max(0, Math.min(shown.length - 1, s + d))), [shown.length]);

  // Arrow keys / j k walk the list, Enter opens the full draft. Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      // Enter on a focused button or link is that control's own click, never "open the draft".
      if (e.key === "Enter" && t.closest("button, a")) return;
      if (e.key === "ArrowDown" || e.key === "j") (e.preventDefault(), move(1));
      else if (e.key === "ArrowUp" || e.key === "k") (e.preventDefault(), move(-1));
      else if (e.key === "Enter" && active) window.location.href = `/draft/${date}?option=${active.n}`;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, active, date]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [sel, reduce]);

  if (!active) {
    return (
      <p className="mb-8 rounded-2xl border border-border bg-surface p-6 text-sm text-muted">
        Every pick is posted. Refill the list with /shippost.
      </p>
    );
  }

  const item = queue.find((q) => q.option === active.n);
  const editing = hand?.n === active.n;
  // A post with a link (section C) always gets a card. One without goes out with no first comment,
  // like the viral post, unless the author picks a card here ("" = none).
  const chosen = picks[active.n] ?? item?.authorCard ?? (active.firstComment ? defaults[active.n] ?? "hakolkal" : "");
  const known = (id: string) => cards.some((c) => c.id === id);
  // Only ids the board offers are sent: the API refuses anything outside the catalog.
  const cardBody = () => (known(chosen) ? { author: chosen } : {});
  const api = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/linkedin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  // A native post on your profile, the same fields the auto-poster uses. `autoVideo` (Approve only,
  // never Post now) makes the post's video when it has none; the answer says if one started.
  const ensureItem = async (autoVideo: boolean): Promise<{ id: string; video: string | null }> => {
    const flag = autoVideo ? { autoVideo: true } : {};
    if (item) {
      // An item queued before the cards existed gets the ones shown here, never silently the clip's.
      if (known(chosen) && !item.authorCard) await api({ action: "cards", id: item.id, ...cardBody() });
      // Queued before 2026-12-09 as page post + repost: move it to the profile before it can go out.
      if (item.mode !== "personal" && item.status === "queued") await api({ action: "mode", id: item.id, mode: "personal" });
      // The queue keeps the text an item was created with: take the draft's current one, edited or not.
      // A failed one too: approved again, the scheduler requeues it with the text it holds.
      if (item.status === "queued" || (item.status === "failed" && item.mode === "personal")) await api({ action: "text", id: item.id });
      const j = item.approved ? null : await api({ action: "approve", id: item.id, ...flag });
      return { id: item.id, video: j?.video ?? null };
    }
    // Native on the author's profile (2026-12-09 audit: the page had 14 followers; native posts reached 10 to 70x more).
    const j = await api({ date, option: active.n, mode: "personal", text: active.companyPost, comment: active.firstComment, approved: true, ...flag, ...cardBody() });
    return { id: j.item.id, video: j.video ?? null };
  };
  const act = async (kind: "approve" | "unapprove" | "post") => {
    // Approving mid-rewrite would queue the wording that is about to be replaced.
    if (aiBusy !== null && kind !== "unapprove") return setMsg("A rewrite is running: wait for it to finish, then read the post.");
    if (editing && kind !== "unapprove") return setMsg("Save or cancel the text you are editing first.");
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "unapprove" && item) await api({ action: "approve", id: item.id, approved: false });
      else {
        const { id, video } = await ensureItem(kind === "approve");
        if (kind === "post") {
          await api({ action: "trigger", id, image: "auto" });
          setMsg("Posting in the background, no window (about 7 min with a video). You'll get a notification.");
        } else {
          const made =
            video === "started" ? " Its video is being made now (about 20 min)." : video === "queued" ? " Its video is queued behind the one being made." : "";
          setMsg(`Approved: it goes out ${nextSlot()}.${made}`);
          if (video) loadJobs();
        }
      }
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // Jordan, 2026-12-07: "some posts are irrelevant, i need a way to cancel them". Logged as a reject
  // (it also teaches the generator to avoid the angle); the page reloads and the bench slides in.
  // An approved item is un-approved first, so the scheduler can never post it.
  const remove = async () => {
    setBusy("remove");
    setMsg(null);
    try {
      if (item?.approved) await api({ action: "approve", id: item.id, approved: false });
      const r = await fetch("/api/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, option: active.n, pillar: active.pillar, topic: active.topic }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      setSel((s) => Math.max(0, Math.min(s, shown.length - 2)));
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // Rewrite this post with the author's instruction (the same engine as the draft page's AI edit).
  // A post already in the queue then takes the new text, and loses its approval until it is read.
  const aiEdit = async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || aiBusy !== null) return;
    const n = active.n;
    // A failed item too: approved, the scheduler would requeue it with the old text.
    const pending = item?.status === "queued" || item?.status === "failed" ? item : null;
    setAiBusy(n);
    setMsg(null);
    try {
      const r = await fetch("/api/edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, option: n, prompt }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.started === false) throw new Error(j.error || (j.running ? "Another generation is running: try again in a minute." : "Couldn't start the edit."));
      // ponytail: poll the shared run state, same as the draft page's button
      for (;;) {
        await new Promise((res) => setTimeout(res, 3000));
        const s = await (await fetch("/api/generate", { cache: "no-store" })).json().catch(() => ({ running: true }));
        if (s.running) continue;
        if (!s.lastResult?.ok) throw new Error(s.lastResult?.error || "The edit failed: see drafts/.run.log");
        break;
      }
      // Approved with the old wording: the approval comes off first, so the scheduler can never post
      // a rewrite the author has not read.
      // Sent whatever the board last knew: the approval may have been given while the rewrite ran.
      if (pending) await api({ action: "approve", id: pending.id, approved: false });
      if (pending && (pending.status === "queued" || pending.mode === "personal")) await api({ action: "text", id: pending.id });
      setAiPrompt("");
      setAiOpen(false);
      setMsg(pending?.approved ? "Post rewritten. It was approved with the old text, so the approval is off: read it, then approve it again." : "Post rewritten.");
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setAiBusy(null);
    }
  };

  // The pencil's Save: the typed text becomes the option's post in the draft (PATCH /api/drafts).
  // Same rule as a rewrite, applied by the server: a queued item takes the new text, its approval comes off.
  const saveHand = async () => {
    if (!hand || handBusy) return;
    setHandBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/drafts/${encodeURIComponent(date)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option: hand.n, text: hand.text }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setHand(null);
      setMsg(!j.changed ? "No change to save." : j.unapproved ? "Text saved. It was approved with the old text, so the approval is off: approve it again." : "Text saved.");
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setHandBusy(false);
    }
  };
  const handLength = hand ? humanizeText(hand.text.trim()).length : 0;
  const handMax = TEXT_RULES.linkedin.maxLength;

  // The same box, for the media: the Media box takes the instruction and starts the render.
  const mediaEdit = async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || aiBusy !== null) return;
    setMsg(null);
    try {
      // Same rule as a text rewrite: new media the author has not seen never goes out on an old approval.
      const wasApproved = item?.status === "queued" && item.approved;
      if (wasApproved) await api({ action: "approve", id: item.id, approved: false });
      setMediaAsk({ n: active.n, text: prompt });
      setAiPrompt("");
      setAiOpen(false);
      setMsg(`Media change sent: follow it in the Media box.${wasApproved ? " The approval is off: look at the new media, then approve it again." : ""}`);
      if (wasApproved) router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const pickCard = async (id: string) => {
    // A post with no link can go back to no comment: a second click on its card removes it.
    const next = !active.firstComment && id === chosen ? "" : id;
    setPicks((p) => ({ ...p, [active.n]: next }));
    if (!item) return; // held, sent with Approve / Post now
    setMsg(null);
    try {
      await api({ action: "cards", id: item.id, author: next });
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const media = active.video
    ? { videoSrc: `/api/asset?which=video&date=${date}&option=${active.n}` }
    : rendered.includes(active.n)
      ? { imageSrc: `/api/asset?which=visual&date=${date}&option=${active.n}&v=${mediaNonce}` }
      : {};

  return (
    <section className="mb-8">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
        <div role="group" aria-label="Which list" className="flex items-center gap-2">
          {(
            [
              ["top", `Top ${Math.min(limit, open.length - ideaCount)} to post`, false],
              ["ideas", `Top ${Math.min(limit, ideaCount)} viral ideas`, !ideaCount],
            ] as const
          ).map(([key, label, off]) => (
            <button
              key={key}
              type="button"
              aria-pressed={list === key}
              disabled={off}
              onClick={() => {
                setList(key);
                setSel(0);
              }}
              className={`cursor-pointer whitespace-nowrap rounded-full border px-3 py-1 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 ${
                list === key ? "border-accent bg-accent text-bg" : "border-border bg-surface text-fg hover:border-accent"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="font-mono text-xs text-muted">
          {posted.length} posted · {bench.length} on the bench · ↑↓ to browse, ⏎ to open
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] 2xl:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
        <ul ref={listRef} className="space-y-2 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto lg:pr-1">
          {shown.map((o, i) => {
            const on = o.n === active.n;
            const hook = o.companyPost.split("\n").find((l) => l.trim()) ?? "";
            return (
              <li key={o.n} data-i={i}>
                <button
                  type="button"
                  onClick={() => setSel(i)}
                  onMouseEnter={() => setSel(i)}
                  className={`relative w-full rounded-xl border p-3 text-left transition duration-150 ${
                    on ? "border-accent bg-elevated shadow-glow" : "border-border bg-surface hover:border-accent/60"
                  }`}
                >
                  {on && !reduce && (
                    <motion.span layoutId="top-pick-bar" className="absolute inset-y-2 left-0 w-1 rounded-full bg-accent" />
                  )}
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-accent">#{i + 1}</span>
                    <span className="truncate font-medium text-fg">{o.topic}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      <MediaBadge kind={makingVideo(o.n) ? "making" : o.video ? "video" : rendered.includes(o.n) ? "image" : "none"} />
                      {queue.find((q) => q.option === o.n)?.approved && (
                        <span className="rounded-full bg-good/15 px-1.5 py-0.5 text-[10px] font-semibold text-good">approved</span>
                      )}
                      <ScoreBadge score={o.score} />
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-muted">{hook}</p>
                </button>
              </li>
            );
          })}
          {bench.length > 0 && (
            <li className="px-1 pt-2 text-xs text-muted">
              Next up when one goes out: {bench.map((o) => o.topic).join(" · ")}
            </li>
          )}
        </ul>

        <div className="lg:sticky lg:top-4 lg:self-start">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={active.n}
              initial={reduce ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              className="space-y-3 rounded-2xl border border-border bg-surface p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <PillarTag pillar={active.pillar} />
                <ScoreBadge score={active.score} />
                <div className="ml-auto flex gap-2">
                  <button type="button" onClick={() => move(-1)} disabled={sel === 0} className="rounded-md border border-border px-2 py-1 text-xs text-muted hover:text-fg disabled:opacity-40" aria-label="Previous">
                    ↑
                  </button>
                  <button type="button" onClick={() => move(1)} disabled={sel >= shown.length - 1} className="rounded-md border border-border px-2 py-1 text-xs text-muted hover:text-fg disabled:opacity-40" aria-label="Next">
                    ↓
                  </button>
                  {item?.status === "posting" ? (
                    <Link href={`/draft/${date}?option=${active.n}`} className="rounded-md border border-border px-2 py-1 text-xs text-muted hover:text-fg">
                      Edit
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAiOpen((v) => !v)}
                      aria-expanded={aiOpen}
                      // A rewrite landing under the open editor would be overwritten by its Save.
                      disabled={editing}
                      title={editing ? "Save or cancel the text you are editing first" : undefined}
                      className="rounded-md border border-border px-2 py-1 text-xs text-muted hover:border-accent/60 hover:text-fg disabled:opacity-40"
                    >
                      Edit
                    </button>
                  )}
                  {item?.status !== "posting" && (
                    <button type="button" disabled={!!busy} onClick={remove} title="Not relevant: take it off the list, the next pick slides in" className="rounded-md border border-border px-2 py-1 text-xs text-muted hover:border-red-400/60 hover:text-red-400 disabled:opacity-50">
                      {busy === "remove" ? "…" : "Remove"}
                    </button>
                  )}
                  {item?.status === "posting" ? (
                    <span className="rounded-md bg-elevated px-3 py-1 text-xs text-muted">Posting…</span>
                  ) : item?.approved ? (
                    <button type="button" disabled={!!busy} onClick={() => act("unapprove")} className="rounded-md border border-good/50 px-3 py-1 text-xs font-semibold text-good hover:opacity-80 disabled:opacity-50">
                      ✓ Approved · undo
                    </button>
                  ) : (
                    <button type="button" disabled={!!busy} onClick={() => act("approve")} className="rounded-md border border-accent px-3 py-1 text-xs font-semibold text-accent hover:bg-accent/10 disabled:opacity-50">
                      {busy === "approve" ? "…" : "Approve for next slot"}
                    </button>
                  )}
                  <button type="button" disabled={!!busy || item?.status === "posting"} onClick={() => act("post")} className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
                    {busy === "post" ? "Starting…" : "Post now"}
                  </button>
                </div>
              </div>

              {aiOpen && !editing && item?.status !== "posting" && (
                <div className="flex flex-wrap items-end gap-2 rounded-md border border-border bg-elevated p-3">
                  <label className="min-w-0 flex-1 text-xs text-muted">
                    What should change? Say it in your own words, then pick what it applies to.
                    <textarea
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      rows={2}
                      maxLength={800}
                      disabled={aiBusy !== null}
                      placeholder="e.g. shorter, drop the demo line / a photo of a messy desk at night, no text in the image"
                      className="mt-1 block w-full rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
                    />
                  </label>
                  <button type="button" onClick={aiEdit} disabled={aiBusy !== null || !aiPrompt.trim()} className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
                    {aiBusy !== null ? "Rewriting… (about a minute)" : "Update the text"}
                  </button>
                  <button type="button" onClick={mediaEdit} disabled={aiBusy !== null || !aiPrompt.trim()} className="rounded-md border border-accent px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/10 disabled:opacity-50">
                    {media.videoSrc || media.imageSrc ? "Update the media" : "Make the media"}
                  </button>
                  <Link href={`/draft/${date}?option=${active.n}`} className="px-1 py-1.5 text-xs text-muted underline-offset-2 hover:text-fg hover:underline">
                    Edit by hand
                  </Link>
                </div>
              )}
              {msg && <p className="rounded-md bg-elevated px-3 py-2 text-xs text-fg">{msg}</p>}
              {/* Wide screens: the post (3/5) on the left, the video panel and the
                  rest of the option beside it, so nothing hides behind a scroll. */}
              <div className="grid gap-4 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div className="relative max-h-[calc(100vh-13rem)] overflow-y-auto">
                  {editing && hand ? (
                    <div className="space-y-2">
                      <textarea
                        aria-label="The post text"
                        value={hand.text}
                        onChange={(e) => setHand({ n: hand.n, text: e.target.value })}
                        onKeyDown={(e) => {
                          if (handBusy) return;
                          if (e.key === "Escape") (e.preventDefault(), setHand(null));
                          else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), saveHand());
                        }}
                        rows={16}
                        autoFocus
                        disabled={handBusy}
                        className="block w-full resize-y rounded-md border border-border bg-bg px-3 py-2 text-sm leading-snug text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" onClick={saveHand} disabled={handBusy || !hand.text.trim() || handLength > handMax} className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
                          {handBusy ? "Saving…" : "Save"}
                        </button>
                        <button type="button" onClick={() => setHand(null)} disabled={handBusy} className="rounded-md border border-border px-3 py-1.5 text-xs text-muted hover:text-fg disabled:opacity-50">
                          Cancel
                        </button>
                        <span className="text-xs text-muted">⌘⏎ saves · Esc cancels</span>
                        <span className={`ml-auto font-mono text-xs ${handLength > handMax ? "text-red-400" : "text-muted"}`}>
                          {handLength}/{handMax}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* key remounts the preview per post */}
                      <LinkedInPreview key={active.n} companyPost={active.companyPost} brandName={brandName} hasLogo={hasLogo} companyMode={false} authorName={authorName} hasAvatar={hasAvatar} {...media} />
                      {item?.status !== "posting" && (
                        <button
                          type="button"
                          aria-label="Edit the text by hand"
                          title="Edit the text by hand"
                          disabled={aiBusy !== null}
                          onClick={() => {
                            setAiOpen(false);
                            setMsg(null);
                            setHand({ n: active.n, text: active.companyPost });
                          }}
                          className="absolute right-2 top-2 rounded-md border border-border bg-surface p-1.5 text-muted shadow-sm hover:border-accent/60 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
                        >
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                          </svg>
                        </button>
                      )}
                    </>
                  )}
                </div>
                <div className="space-y-3">
                  <VideoStudio key={`v${active.n}`} date={date} option={active.n} hasVideo={Boolean(active.video)} hasImage={rendered.includes(active.n)} onImage={() => setMediaNonce((v) => v + 1)} topic={active.topic} visual={active.visual} ask={mediaAsk?.n === active.n ? mediaAsk.text : null} onAskTaken={() => setMediaAsk(null)} />
                  {!active.firstComment && (
                    <Section label="First comment">
                      {known(chosen)
                        ? "Added by you. Click the card again to post without a comment."
                        : `None: posted on its own, like the post that went viral.${cards.length > 0 ? " Pick a card below to add one." : ""}`}
                    </Section>
                  )}
                  {cards.length > 0 ? (
                    <CommentCards cards={cards} slots={["author"]} value={{ page: "", author: chosen }} onPick={(_, id) => pickCard(id)} disabled={item?.status === "posting"} />
                  ) : (
                    active.firstComment && <Section label="First comment">{active.firstComment}</Section>
                  )}
                  {active.why && <Section label="Why it works">{active.why.replace(/^_?Why it works:_?\s*/i, "")}</Section>}
                </div>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
}

// The scheduler slot: Tue + Thu at 9:00 (the launchd job that runs app/scripts/post-next.mjs).
function nextSlot(): string {
  const d = new Date();
  for (let i = 0; i < 8; i++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, 9);
    if ((c.getDay() === 2 || c.getDay() === 4) && c > d) return c.toLocaleString(undefined, { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }
  return "at the next slot";
}

const MEDIA = {
  making: { label: "making video", cls: "bg-accent/15 text-accent animate-pulse motion-reduce:animate-none" },
  video: { label: "video", cls: "bg-accent/15 text-accent" },
  image: { label: "image", cls: "bg-good/15 text-good" },
  none: { label: "no media", cls: "border border-border text-muted" },
} as const;

/** What the post would go out with: its video, a rendered image, nothing yet, or a video on the way. */
function MediaBadge({ kind }: { kind: keyof typeof MEDIA }) {
  const m = MEDIA[kind];
  return <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${m.cls}`}>{m.label}</span>;
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</div>
      <p className="whitespace-pre-wrap text-sm text-fg">{children}</p>
    </div>
  );
}
