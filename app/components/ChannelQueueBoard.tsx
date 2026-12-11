"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CHANNEL_LABEL, TIKTOK_UPLOAD_URL, draftHref, type QueueOnlyChannel } from "@/lib/channelMeta";
import { TEXT_RULES } from "@/lib/channelRules";

type Item = {
  id: string;
  draft: string;
  option: number;
  topic: string;
  title?: string;
  text: string;
  status: "queued" | "posting" | "posted" | "failed";
  approved?: boolean;
  media: boolean;
  /** The author's own video (`_Video:_`), an absolute path on this machine. */
  attachVideo?: string;
  /** The post's own file: a path or an address; Instagram, a list of addresses is a carousel. */
  asset?: string | string[] | null;
  error?: string;
  /** Facebook and Instagram, once posted: the post's address. */
  url?: string;
  postedAt?: string;
};
type Queue = { items: Item[]; hasKeys: boolean };

const isPublicJpeg = (v: unknown) => {
  if (typeof v !== "string") return false;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && /\.jpe?g$/i.test(u.pathname);
  } catch {
    return false;
  }
};
const isLocalMp4 = (v: unknown) => typeof v === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(v) && /\.mp4$/i.test(v);

/**
 * Instagram takes what app/scripts/ig-post.mjs can send (it decides; this only hides a Post that would
 * bounce): one public JPEG address, a list of 1 to 20, or a local .mp4 (the item's own, else its `_Video:_`).
 */
function instagramCanPost(i: Item): boolean {
  const a = i.asset;
  if (Array.isArray(a)) return a.length > 0 && a.length <= 20 && a.every(isPublicJpeg);
  if (a) return isPublicJpeg(a) || isLocalMp4(a);
  return isLocalMp4(i.attachVideo);
}

/** The channels shippost posts to itself on a Post click (POST /api/queue trigger), and what each posts to. */
const POSTED: Partial<Record<QueueOnlyChannel, { target: string; look: string }>> = {
  facebook: { target: "this project's Facebook Page", look: "Look at the Page first: the post may already be on it." },
  instagram: { target: "this project's Instagram account", look: "Look at the account first: the post may already be on it." },
};

const btn =
  "min-h-[44px] cursor-pointer rounded-lg px-3 py-2 text-sm text-muted transition duration-200 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default disabled:opacity-50";

/**
 * The account line, shared by the channel page and its queue, from ONE test: does the selected
 * project have a keys file for this channel (lib/brands.ts keysFileFor). Facebook and Instagram with
 * keys post an approved item on Post; Reddit has no poster yet, so approved posts wait.
 */
export function ConnectionLine({ channel, hasKeys }: { channel: QueueOnlyChannel; hasKeys: boolean }) {
  // TikTok is posted by hand: there are no keys to connect, so no Settings link.
  if (channel === "tiktok")
    return (
      <p role="status" className="rounded-lg border border-border bg-surface/60 px-3 py-2 text-sm text-muted">
        Posted by hand: approve a post, use Post by hand to open TikTok&apos;s upload page, then Mark as posted with the post&apos;s address. Nothing is uploaded by shippost.
      </p>
    );
  return (
    <p role="status" className="rounded-lg border border-border bg-surface/60 px-3 py-2 text-sm text-muted">
      {hasKeys
        ? POSTED[channel]
          ? `Connected: an approved post goes to ${POSTED[channel]!.target} when you press Post.`
          : `Keys found: posting to ${CHANNEL_LABEL[channel]} is not built yet, approved posts wait in the queue.`
        : "Not connected: approved posts wait in the queue."}{" "}
      {channel === "instagram" && "Instagram takes an image only from a public JPEG address (https, .jpg): a local image is refused, a Reel is sent from its .mp4."}{" "}
      <Link href="/settings" className="cursor-pointer text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {hasKeys ? "Settings" : `Connect ${CHANNEL_LABEL[channel]} in Settings`}
      </Link>
    </p>
  );
}

// The Facebook / Instagram / Reddit / TikTok queue (POST /api/queue). Items are approved here.
// Facebook and Instagram: an approved item gets a Post button when the project has its keys file, and
// the board also lists the posts going out, posted (with their link) and failed (with Back to the queue).
// Reddit has no poster: approved items wait. TikTok's approved items get "Post by
// hand" instead (HandPost below): the app copies, links and records, never uploads.
export default function ChannelQueueBoard({
  channel,
  pollMs = 3_000,
  onCount,
}: {
  channel: QueueOnlyChannel;
  pollMs?: number;
  onCount?: (queued: number) => void;
}) {
  const [q, setQ] = useState<Queue | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const label = CHANNEL_LABEL[channel];

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/queue?channel=${channel}`, { cache: "no-store" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      setQ(await r.json());
      setLoadErr(null);
    } catch (e) {
      setLoadErr(String((e as Error).message));
    }
  }, [channel]);

  useEffect(() => {
    load();
    const t = setInterval(load, pollMs);
    window.addEventListener("shippost:queue-changed", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("shippost:queue-changed", load);
    };
  }, [load, pollMs]);

  const queued = (q?.items ?? []).filter((i) => i.status === "queued");
  const posted = POSTED[channel];
  // Only Facebook and Instagram have a poster here: the other boards keep showing their queued items only.
  // The 10 most recent: posted items stay in the queue folder for good.
  const done = posted ? (q?.items ?? []).filter((i) => i.status !== "queued").reverse().slice(0, 10) : [];
  useEffect(() => onCount?.(queued.length), [queued.length, onCount]);

  const send = async (id: string, body: Record<string, unknown> | null) => {
    if (busyId) return;
    setBusyId(id);
    setErrs((m) => ({ ...m, [id]: "" }));
    try {
      const r = body
        ? await fetch("/api/queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, channel, id }) })
        : await fetch(`/api/queue?channel=${channel}&id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))).error || "That did not work.";
        setErrs((m) => ({ ...m, [id]: e }));
      }
      await load();
    } catch (e) {
      setErrs((m) => ({ ...m, [id]: String((e as Error).message) }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {loadErr && <p className="text-sm text-red-400">Couldn&apos;t load the {label} queue: {loadErr}</p>}
      {q && <ConnectionLine channel={channel} hasKeys={q.hasKeys} />}
      {q && queued.length === 0 && (
        <p className="rounded-lg border border-border p-4 text-sm text-muted">Nothing queued. Add a post from a {label} option card.</p>
      )}
      {queued.map((i) => (
        <section key={i.id} className="space-y-3 rounded-2xl border border-border bg-surface p-4">
          <div>
            <div className="truncate text-sm font-semibold text-fg">{i.topic || i.draft}</div>
            {i.title && <div className="text-xs text-muted">Title for now: the option&apos;s topic (a real title field comes with Reddit posting)</div>}
            <div className="text-xs text-muted">
              {i.approved ? "Approved, waiting to be posted" : "Not approved yet"}
              {TEXT_RULES[channel].mediaRequired &&
                !i.media &&
                ` · ${label} needs ${TEXT_RULES[channel].videoOnly ? "a video" : "an image or a video"}: add a _Video:_ line with an .mp4 path to the option in its draft, then Approve`}
            </div>
          </div>
          <p className="line-clamp-3 whitespace-pre-line text-sm text-fg/90">{i.text}</p>
          {posted && i.error && (
            <p role="alert" className="break-words text-xs text-red-400">
              Not posted: {i.error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => send(i.id, { action: "approve", approved: !i.approved })}
              disabled={Boolean(busyId)}
              aria-pressed={Boolean(i.approved)}
              className="min-h-[44px] cursor-pointer rounded-lg border border-accent bg-accent/15 px-5 py-2 text-sm font-semibold text-accent transition duration-200 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default disabled:opacity-50"
            >
              {busyId === i.id ? "Saving…" : i.approved ? "Unapprove" : "Approve"}
            </button>
            <button type="button" onClick={() => send(i.id, null)} disabled={Boolean(busyId)} className={`${btn} hover:text-red-400`}>
              Remove
            </button>
            <Link href={`${draftHref(channel, encodeURIComponent(i.draft))}?option=${i.option}`} className={btn}>
              Open the draft
            </Link>
          </div>
          {channel === "instagram" && i.approved && q?.hasKeys && !instagramCanPost(i) && (
            <p className="text-xs text-muted">
              Not postable yet: Instagram takes an image only from a public JPEG address, and shippost has no image host. Add a _Video:_ line with an .mp4 to the option for a Reel, or put the image&apos;s https .jpg address in this post&apos;s queue file (see the README).
            </p>
          )}
          {posted && i.approved && q?.hasKeys && (channel !== "instagram" || instagramCanPost(i)) && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => send(i.id, { action: "trigger" })} disabled={Boolean(busyId)} className={primary}>
                {busyId === i.id ? "Starting…" : "Post"}
              </button>
              <span className="text-xs text-muted">Posts it now to {posted.target}.</span>
            </div>
          )}
          {channel === "tiktok" && i.approved && <HandPost item={i} busy={Boolean(busyId)} onPosted={(url) => send(i.id, { action: "posted", url })} />}
          {errs[i.id] && (
            <p role="alert" className="text-xs text-red-400">
              {errs[i.id]}
            </p>
          )}
        </section>
      ))}
      {done.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-muted">Sent</h3>
          {done.map((i) => (
            <section key={i.id} className="space-y-2 rounded-2xl border border-border bg-surface/60 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{i.topic || i.draft}</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs ${
                    i.status === "posted" ? "border-emerald-500/40 text-emerald-400" : i.status === "failed" ? "border-red-500/40 text-red-400" : "border-accent/40 text-accent"
                  }`}
                >
                  {i.status === "posting" ? "Posting…" : i.status === "posted" ? "Posted" : "Failed"}
                </span>
              </div>
              <p className="line-clamp-2 whitespace-pre-line text-sm text-fg/80">{i.text}</p>
              {i.status === "posted" && i.url && (
                <a href={i.url} target="_blank" rel="noopener noreferrer" className={`${btn} inline-flex items-center text-accent`}>
                  Open the post on {label}
                </a>
              )}
              {i.status === "failed" && (
                <>
                  {i.error && (
                    <p role="alert" className="break-words text-xs text-red-400">
                      {i.error}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => send(i.id, { action: "requeue" })} disabled={Boolean(busyId)} className={btn}>
                      Back to the queue
                    </button>
                    <button type="button" onClick={() => send(i.id, null)} disabled={Boolean(busyId)} className={`${btn} hover:text-red-400`}>
                      Remove
                    </button>
                    <span className="text-xs text-muted">{posted?.look}</span>
                  </div>
                </>
              )}
              {errs[i.id] && (
                <p role="alert" className="text-xs text-red-400">
                  {errs[i.id]}
                </p>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

const primary =
  "inline-flex min-h-[44px] cursor-pointer items-center rounded-lg border border-accent bg-accent/15 px-5 py-2 text-sm font-semibold text-accent transition duration-200 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default disabled:opacity-50";

/**
 * TikTok, by hand. "Post by hand" is a link to TikTok's upload page (new tab); its click also copies
 * the caption. Below it, always shown so a reload loses nothing: Copy caption again (Copy path
 * overwrites the clipboard), the video's full path with a Copy control (a browser page cannot reveal
 * a file in Finder), and "Mark as posted", which asks for the post's address. No upload here.
 */
function HandPost({ item, busy, onPosted }: { item: Item; busy: boolean; onPosted: (url: string) => void }) {
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNote(done);
    } catch {
      setNote("Copy did not work here: select the text and copy it by hand.");
    }
  };
  return (
    <div className="space-y-3 rounded-xl border border-border bg-bg/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <a href={TIKTOK_UPLOAD_URL} target="_blank" rel="noopener noreferrer" onClick={() => copy(item.text, "Caption copied. Paste it on TikTok's upload page.")} className={primary}>
          Post by hand
        </a>
        <button type="button" onClick={() => copy(item.text, "Caption copied.")} className={btn}>
          Copy caption
        </button>
        <span className="text-xs text-muted">Post by hand copies the caption and opens TikTok&apos;s upload page in a new tab.</span>
      </div>
      {note && (
        <p role="status" className="text-xs text-muted">
          {note}
        </p>
      )}
      <div className="space-y-1">
        <div className="text-xs text-muted">The video to upload</div>
        {item.attachVideo ? (
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 max-w-full break-all rounded bg-surface px-2 py-1 text-xs text-fg">{item.attachVideo}</code>
            <button type="button" onClick={() => copy(item.attachVideo!, "Video path copied: in the upload dialog, press Cmd+Shift+G and paste it.")} className={btn}>
              Copy path
            </button>
          </div>
        ) : (
          <p className="text-xs text-muted">The video is a candidate of this post: find it in the queue&apos;s visuals folder.</p>
        )}
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) onPosted(url.trim());
        }}
      >
        <label className="min-w-0 flex-1 basis-56 space-y-1">
          <span className="block text-xs text-muted">Address of the TikTok post</span>
          <input
            type="url"
            required
            inputMode="url"
            placeholder="https://www.tiktok.com/@acme/video/..."
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </label>
        <button type="submit" disabled={busy || !url.trim()} className={primary}>
          Mark as posted
        </button>
      </form>
    </div>
  );
}
