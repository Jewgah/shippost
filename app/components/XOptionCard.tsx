"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DraftOption } from "@/lib/draftParser";
import { splitThread, xComposeUrl } from "@/lib/xText";
import { CHANNEL_LABEL, channelQuery, type Channel } from "@/lib/channelMeta";
import { TEXT_RULES, hashtagCount, textLength } from "@/lib/channelRules";
import { PillarTag, ScoreBadge, StarBadge } from "./badges";

// One option of a short-form channel: X, and Facebook, Instagram and Reddit (`channel`). The post,
// on X an optional numbered thread, the first reply or comment, and the actions.
// X: "Open in X" hands the post to X's own compose window (text only). "Add to queue" puts the
// option in the X queue (top bar), which renders its 16:9 images and posts the whole chain through
// the X API on a click there. The other channels add the post to their queue (/api/queue), where it
// is approved (Facebook and Instagram then post on a click there; TikTok and Reddit are posted by hand).
// Reddit's card also takes the target subreddit and the title. The counter follows lib/channelRules.ts.

function PostBox({ label, text, openInX, channel }: { label: string; text: string; openInX?: boolean; channel: Channel }) {
  const [copied, setCopied] = useState(false);
  const rule = TEXT_RULES[channel];
  const len = textLength(channel, text);
  const over = len > rule.maxLength;
  const tags = rule.maxHashtags === null ? null : hashtagCount(text);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked: select manually */
    }
  };
  return (
    <div className="rounded-lg border border-border bg-bg/40">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="text-xs font-semibold text-fg">{label}</span>
        <div className="flex items-center gap-2">
          <span
            className={`font-mono text-[11px] ${over ? "font-semibold text-red-400" : "text-muted"}`}
            title={
              channel === "x"
                ? "Counted the way X counts: a link is 23, an emoji is 2"
                : `${CHANNEL_LABEL[channel]}: ${rule.maxLength} characters${rule.assumed ? " (assumed: the platform's docs we could read print no limit)" : ""}`
            }
            aria-live="polite"
          >
            {len}/{rule.maxLength}
            {tags !== null && <span className={tags > (rule.maxHashtags ?? 0) ? " font-semibold text-red-400" : ""}> · {tags}/{rule.maxHashtags} #</span>}
          </span>
          {openInX && (
            <a
              href={xComposeUrl(text)}
              target="_blank"
              rel="noopener noreferrer"
              className="cursor-pointer rounded-md border border-border bg-elevated px-2.5 py-1 text-xs text-fg transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Open in X
            </a>
          )}
          <button
            type="button"
            onClick={copy}
            className="cursor-pointer rounded-md border border-border bg-elevated px-2.5 py-1 text-xs text-fg transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {copied ? "✓ copied" : "copy"}
          </button>
        </div>
      </div>
      <p className="whitespace-pre-line px-3 py-3 text-sm leading-relaxed text-fg/90">{text}</p>
    </div>
  );
}

export default function XOptionCard({
  option,
  date,
  initiallyRejected = false,
  channel = "x",
}: {
  option: DraftOption;
  date: string;
  initiallyRejected?: boolean;
  channel?: Channel;
}) {
  const router = useRouter();
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const [posted, setPosted] = useState(false);
  const [queued, setQueued] = useState(false);
  const [rejected, setRejected] = useState(initiallyRejected);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editPrompt, setEditPrompt] = useState("");
  const [editRunning, setEditRunning] = useState(false);
  // Reddit: the target subreddit and the post's title, sent with Add to queue. One option can be
  // queued once per subreddit, so the button stays usable after an add.
  const [subreddit, setSubreddit] = useState("");
  const [title, setTitle] = useState(option.topic);
  const [queuedFor, setQueuedFor] = useState<string[]>([]);

  const thread = channel === "x" ? splitThread(option.repostCaption) : [];

  const call = async (url: string, body: Record<string, unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, channel }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setErr(j.error || "That did not work, try again.");
      return res.ok ? j : null;
    } catch (e) {
      setErr(String((e as Error).message));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const markPosted = async () => {
    const j = await call("/api/pick", {
      date,
      option: option.n,
      pillar: option.pillar,
      topic: option.topic,
      companyPost: option.companyPost,
      repostCaption: option.repostCaption,
    });
    if (j) setPosted(true);
  };

  // The post, its thread and its link reply as written in the draft; the X queue renders the images.
  const addToQueue = async () => {
    const j =
      channel === "x"
        ? await call("/api/x-queue", { date, option: option.n, text: option.companyPost, thread, reply: option.firstComment })
        : channel === "reddit"
          ? await call("/api/queue", { date, option: option.n, text: option.companyPost, title, subreddit })
          : await call("/api/queue", { date, option: option.n, text: option.companyPost });
    if (!j) return;
    if (channel === "reddit") {
      setQueuedFor((l) => [...l, j.item?.subreddit ? `r/${j.item.subreddit}` : "no subreddit"]);
      setSubreddit("");
    } else setQueued(true);
    window.dispatchEvent(new Event("shippost:queue-changed"));
  };

  const markRejected = async () => {
    const j = await call("/api/reject", { date, option: option.n, pillar: option.pillar, topic: option.topic });
    if (j) setRejected(true);
  };

  const applyEdit = async () => {
    const p = editPrompt.trim();
    if (!p || editRunning) return;
    setErr(null);
    setEditRunning(true);
    const j = await call("/api/edit", { date, option: option.n, prompt: p });
    if (!j || j.started === false) {
      setEditRunning(false);
      if (j) setErr("Another run is in progress, try again shortly.");
      return;
    }
    pollRef.current = setInterval(async () => {
      try {
        const s = await (await fetch(`/api/generate${channelQuery(channel)}`, { cache: "no-store" })).json();
        if (s.running) return;
        if (pollRef.current) clearInterval(pollRef.current);
        setEditRunning(false);
        if (s.lastResult?.ok) {
          setEditing(false);
          setEditPrompt("");
          router.refresh();
        } else {
          setErr(s.lastResult?.error || `Edit failed, check ${channel}/.run.log in your drafts folder`);
        }
      } catch {
        /* transient: keep polling */
      }
    }, 3000);
  };

  const btn =
    "cursor-pointer rounded-md border border-border bg-elevated px-3 py-1.5 text-xs text-fg transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <article
      className={`flex h-full flex-col rounded-2xl border border-border bg-surface p-4 ${rejected ? "opacity-50" : ""}`}
    >
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-muted">Option {option.n}</span>
        {option.star && <StarBadge />}
        <PillarTag pillar={option.pillar} />
        <ScoreBadge score={option.score} />
        <span className="min-w-0 truncate text-sm font-semibold text-fg">{option.topic}</span>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        <PostBox label={channel === "reddit" && option.topic ? `Post: ${option.topic}` : "Post"} text={option.companyPost} openInX={channel === "x"} channel={channel} />
        {thread.map((t, i) => (
          <PostBox key={i} label={`Thread ${i + 2}/`} text={t} channel={channel} />
        ))}
        {option.firstComment && <PostBox label={channel === "x" ? "First reply (the link)" : "First comment (the link)"} text={option.firstComment} channel={channel} />}
        {option.why && <p className="text-xs text-muted">Why it works: {option.why}</p>}
      </div>

      {editing && (
        <div className="mt-3 space-y-2">
          <textarea
            value={editPrompt}
            onChange={(e) => setEditPrompt(e.target.value)}
            rows={2}
            maxLength={800}
            aria-label="How should this post change?"
            placeholder="e.g. shorter, punchier hook"
            className="w-full rounded-lg border border-border bg-bg p-2 text-sm text-fg outline-none focus:border-accent"
          />
          <button type="button" className={btn} onClick={applyEdit} disabled={editRunning || !editPrompt.trim()}>
            {editRunning ? "Rewriting…" : "Rewrite"}
          </button>
        </div>
      )}

      {channel === "reddit" && (
        <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <label className="min-w-0 space-y-1">
            <span className="block text-xs text-muted">Subreddit</span>
            <input
              value={subreddit}
              onChange={(e) => setSubreddit(e.target.value)}
              maxLength={24}
              autoCapitalize="none"
              spellCheck={false}
              placeholder="r/acme_dev"
              className="min-h-[44px] w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          </label>
          <label className="min-w-0 space-y-1">
            <span className="block text-xs text-muted">Title (at most {TEXT_RULES.reddit.titleMax} characters)</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={TEXT_RULES.reddit.titleMax}
              placeholder={option.topic}
              className="min-h-[44px] w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          </label>
          {queuedFor.length > 0 && <p className="text-xs text-muted sm:col-span-2">Queued for {queuedFor.join(", ")}. Add it again for another subreddit.</p>}
        </div>
      )}

      <footer className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={addToQueue} disabled={busy || queued}>
          {queued ? "✓ queued" : "Add to queue"}
        </button>
        <button type="button" className={btn} onClick={markPosted} disabled={busy || posted}>
          {posted ? "✓ logged" : "I posted this"}
        </button>
        <button type="button" className={btn} onClick={() => setEditing((v) => !v)}>
          Edit with AI
        </button>
        <button type="button" className={btn} onClick={markRejected} disabled={busy || rejected}>
          {rejected ? "Not for me ✓" : "Not for me"}
        </button>
        {err && (
          <span role="alert" className="text-xs text-red-400">
            {err}
          </span>
        )}
      </footer>
    </article>
  );
}
