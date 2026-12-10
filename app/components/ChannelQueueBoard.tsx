"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CHANNEL_LABEL, draftHref, type QueueOnlyChannel } from "@/lib/channelMeta";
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
  error?: string;
};
type Queue = { items: Item[]; hasKeys: boolean };

const btn =
  "min-h-[44px] cursor-pointer rounded-lg px-3 py-2 text-sm text-muted transition duration-200 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default disabled:opacity-50";

/**
 * The account line, shared by the channel page and its queue, from ONE test: does the selected
 * project have a keys file for this channel (lib/brands.ts keysFileFor). No poster exists yet, so
 * either way approved posts wait.
 */
export function ConnectionLine({ channel, hasKeys }: { channel: QueueOnlyChannel; hasKeys: boolean }) {
  return (
    <p role="status" className="rounded-lg border border-border bg-surface/60 px-3 py-2 text-sm text-muted">
      {hasKeys ? `Keys found: posting to ${CHANNEL_LABEL[channel]} is not built yet, approved posts wait in the queue.` : "Not connected: approved posts wait in the queue."}{" "}
      <Link href="/settings" className="cursor-pointer text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {hasKeys ? "Settings" : `Connect ${CHANNEL_LABEL[channel]} in Settings`}
      </Link>
    </p>
  );
}

// The Facebook / Instagram / Reddit queue (POST /api/queue). Items are approved here and wait:
// there is no poster for these channels yet, so this board has no Post button.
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
              {TEXT_RULES[channel].mediaRequired && !i.media && ` · ${label} needs an image or a video: add a _Video:_ line with an .mp4 path to the option in its draft, then Approve`}
            </div>
          </div>
          <p className="line-clamp-3 whitespace-pre-line text-sm text-fg/90">{i.text}</p>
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
          {errs[i.id] && (
            <p role="alert" className="text-xs text-red-400">
              {errs[i.id]}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
