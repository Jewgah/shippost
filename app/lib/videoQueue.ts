// Video job queue helpers, shared by lib/videoStart.ts and scripts/make-video.mjs. No imports at
// all: the script loads this file directly (`../lib/videoQueue.ts`, Node type stripping).

/** Minutes added after the announced reset, so the retry lands after the limit really lifts. */
const RESET_MARGIN_MS = 2 * 60 * 1000;

/**
 * When a Claude subscription limit message says it resets, the epoch ms to retry at: the next
 * occurrence of that time on this machine's clock, plus 2 minutes. Null when the text is not a
 * limit message or carries no readable reset time (the job then fails as before).
 * Seen: "You've hit your 5-hour limit · resets 1:30am (Asia/Jerusalem)". The zone in brackets is
 * the machine's own, so the time is read as local time.
 */
export function limitRetryAt(text: string, now: number = Date.now()): number | null {
  const m = String(text ?? "").match(/\blimit\b[^\n]*?\bresets\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?![\d:])/i);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const ampm = m[3]?.toLowerCase();
  if (minute > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ampm === "pm" ? 12 : 0);
  } else if (!m[2] || hour > 23) {
    return null; // "resets 5" with no minutes and no am/pm is not a time
  }
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime() + RESET_MARGIN_MS;
}

export type QueuedJob = { draft: string; option: number; state?: string; queuedAt?: number };

/** The job that waited longest among those in state "queued", or null when none waits. */
export function oldestQueued<T extends QueuedJob>(jobs: T[]): T | null {
  let best: T | null = null;
  for (const j of jobs) {
    if (j?.state !== "queued" || typeof j.draft !== "string" || !Number.isInteger(j.option)) continue;
    if (!best || (j.queuedAt ?? 0) < (best.queuedAt ?? 0)) best = j;
  }
  return best;
}
