import "server-only";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { channelPaths, type Channel } from "./channel";

const SEP = "\n\n---\n\n";
const STORE_CAP = 100; // keep the file from growing forever (harvest only reads the last ~12)
export const PICKS_CAP = 2000; // bound the picks log too (~years of an every-2-days habit)

function ensureDir(channel: Channel = "linkedin", brandId?: string) {
  fs.mkdirSync(channelPaths(channel, brandId).dir, { recursive: true });
}

function readBlocks(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, "utf8");
  return raw
    .split(/\n-{3,}\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
}

function writeBlocks(file: string, blocks: string[]) {
  const kept = blocks.slice(-STORE_CAP);
  fs.writeFileSync(file, kept.join(SEP) + "\n", "utf8");
}

const MIN_POST_CHARS = 150;
// An X post is at most 280 characters: the LinkedIn floor would drop most of them.
const X_MIN_POST_CHARS = 40;
// A real tag (opening, closing or self-closing), not a "n<m" comparison in prose.
const HTML_TAG_RE = /<\/?[a-z][a-z0-9-]*(\s[^<>]*)?\/?>/i;
const MERGE_TOKEN_RE = /%[A-Z_]+%/;

/**
 * Is this block worth learning a voice from? Long enough to carry one, and not a DM or a
 * mail-merge template (HTML from a mail tool, %FIRSTNAME% tokens). Second line of defence
 * behind the import's Shares.csv-only rule: a 30-block batch of LinkedIn DMs once got in
 * through the CSV fallback, and 29 of them fail at least one of these three checks. A real
 * LinkedIn post that literally quotes an HTML tag is an accepted false positive (the routes
 * report it as `skipped`, nothing is silent).
 */
export function looksLikePost(p: string, channel: Channel = "linkedin"): boolean {
  const t = p.trim();
  // The short-form floor for every channel but LinkedIn: an Instagram caption or a Facebook post is often short.
  return t.length >= (channel === "linkedin" ? MIN_POST_CHARS : X_MIN_POST_CHARS) && !HTML_TAG_RE.test(t) && !MERGE_TOKEN_RE.test(t);
}

/** Append posts (dedup against what's already there, drop what fails looksLikePost), capped. Returns count added. */
export function addRecentPosts(posts: string[], channel: Channel = "linkedin", brandId?: string): number {
  ensureDir(channel, brandId);
  const corpus = channelPaths(channel, brandId).corpus;
  const existing = readBlocks(corpus);
  const seen = new Set(existing.map((b) => b.replace(/\s+/g, " ").trim().toLowerCase()));
  let added = 0;
  for (const p of posts) {
    const norm = p.replace(/\s+/g, " ").trim().toLowerCase();
    if (!norm || seen.has(norm) || !looksLikePost(p, channel)) continue;
    existing.push(p.trim());
    seen.add(norm);
    added++;
  }
  writeBlocks(corpus, existing);
  return added;
}

export function recentPostCount(): number {
  const { resolved } = loadConfig();
  return readBlocks(resolved.recentPostsPath).length;
}

interface LogEntry {
  date: string; // the EXACT draft id (incl. _HHMMSS), as recorded
  option: number;
  pillar: string;
  topic: string;
  ts: string; // ISO timestamp; "" if a legacy/garbage line had none
}

/**
 * Append one JSON line to a JSONL log, then cap it. The common path is a plain append (which
 * never risks more than a torn last line); only when the log has actually grown past `cap` do we
 * rewrite a trimmed copy — so the one op that could truncate history on a crash happens seldom.
 */
function appendCappedJsonl(file: string, obj: unknown, cap: number): void {
  fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8");
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length > cap) fs.writeFileSync(file, lines.slice(-cap).join("\n") + "\n", "utf8");
}

/**
 * Read a picks/rejects JSONL log into typed entries. Tolerates blank, malformed/partial, and
 * valid-JSON-but-non-object lines (e.g. a literal `null`) without throwing. Requires a string
 * date + numeric option; pillar/topic/ts are best-effort. Returns [] if the file is absent.
 */
function readLogEntries(file: string): LogEntry[] {
  if (!fs.existsSync(file)) return [];
  const out: LogEntry[] = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(t);
    } catch {
      continue; // skip a malformed/partial line rather than failing the whole read
    }
    if (!parsed || typeof parsed !== "object") continue; // guard before property access
    const e = parsed as { date?: unknown; option?: unknown; pillar?: unknown; topic?: unknown; ts?: unknown };
    if (typeof e.date !== "string" || typeof e.option !== "number") continue;
    out.push({
      date: e.date,
      option: e.option,
      pillar: typeof e.pillar === "string" ? e.pillar : "",
      topic: typeof e.topic === "string" ? e.topic : "",
      ts: typeof e.ts === "string" ? e.ts : "",
    });
  }
  return out;
}

function groupOptionsByDraftId(entries: LogEntry[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const e of entries) {
    const arr = out[e.date] ?? (out[e.date] = []);
    if (!arr.includes(e.option)) arr.push(e.option); // dedupe repeats of the same option
  }
  return out;
}

/** Record that the author published a given option: log it + add it to the voice corpus. */
export function recordPick(args: {
  date: string;
  option: number;
  pillar: string;
  topic: string;
  companyPost: string;
  repostCaption?: string;
  channel?: Channel;
  brand?: string;
}): void {
  const channel = args.channel ?? "linkedin";
  ensureDir(channel, args.brand);
  appendCappedJsonl(
    channelPaths(channel, args.brand).picks,
    { ts: new Date().toISOString(), date: args.date, option: args.option, pillar: args.pillar, topic: args.topic },
    PICKS_CAP
  );
  // Add the published company post to the voice corpus so future runs match it.
  if (args.companyPost?.trim()) addRecentPosts([args.companyPost], channel, args.brand);
}

/**
 * Record that the author thumbed an option down. Logged (not added to the voice corpus) so the
 * harvest can tell future runs to avoid these angles. Same exact-id join + cap as picks.
 */
export function recordReject(args: { date: string; option: number; pillar: string; topic: string; channel?: Channel; brand?: string }): void {
  const channel = args.channel ?? "linkedin";
  ensureDir(channel, args.brand);
  appendCappedJsonl(
    channelPaths(channel, args.brand).rejects,
    { ts: new Date().toISOString(), date: args.date, option: args.option, pillar: args.pillar, topic: args.topic },
    PICKS_CAP
  );
}

/**
 * Map of draft id → posted option numbers. Joined on the EXACT draft id so same-day runs
 * (2026-05-31_185437 vs _190218) don't bleed into each other.
 */
export function pickedOptionsByDraftId(channel: Channel = "linkedin", brandId?: string): Record<string, number[]> {
  return groupOptionsByDraftId(readLogEntries(channelPaths(channel, brandId).picks));
}

/** Map of draft id → rejected option numbers, for showing what you've already dismissed. */
export function rejectedOptionsByDraftId(channel: Channel = "linkedin", brandId?: string): Record<string, number[]> {
  return groupOptionsByDraftId(readLogEntries(channelPaths(channel, brandId).rejects));
}

/**
 * Posted-options map AND posting cadence from a SINGLE read of the picks log — the home page
 * needs both, so this avoids reading/parsing the log twice per render.
 */
export function pickData(channel: Channel = "linkedin", brandId?: string): { pickedByDraftId: Record<string, number[]>; cadence: Cadence } {
  const entries = readLogEntries(channelPaths(channel, brandId).picks);
  return { pickedByDraftId: groupOptionsByDraftId(entries), cadence: cadenceFromPicks(entries, Date.now()) };
}

export interface PickLike {
  date: string;
  option: number;
  ts: string;
}

/**
 * Cadence from raw pick entries, deduped on (date, option) keeping the EARLIEST ts. The same
 * pick can be logged twice (a re-click on "I posted this" weeks later); counting it again
 * inflated the total and, worse, moved "last posted" forward to a day nothing was posted.
 */
export function cadenceFromPicks(picks: PickLike[], nowMs: number): Cadence {
  const earliest = new Map<string, number>();
  for (const p of picks) {
    const ms = Date.parse(p.ts);
    if (!Number.isFinite(ms)) continue;
    const key = `${p.date}#${p.option}`;
    const prev = earliest.get(key);
    if (prev === undefined || ms < prev) earliest.set(key, ms);
  }
  return computeCadence(Array.from(earliest.values()), nowMs);
}

export interface Cadence {
  lastPostedAt: string | null; // ISO of the most recent post, or null if none
  daysSince: number | null; // whole days since the last post
  due: boolean; // true if it's been >= 2 days (the every-2-days habit), or nothing posted yet
  streak: number; // consecutive on-cadence posting days ending at the most recent post
  total: number; // total posts logged
}

const DAY_MS = 86_400_000;
const CADENCE_DAYS = 2; // the every-2-days posting habit
const STREAK_GAP_DAYS = 3; // a streak survives a gap of up to this many days (cadence + a day of slack)

/**
 * Pure cadence math, separated from disk I/O so it's trivially testable. `nowMs` is injected.
 * Streak = how many consecutive distinct posting-days, walking back from the most recent, stayed
 * within STREAK_GAP_DAYS of each other.
 */
export function computeCadence(postTimestampsMs: number[], nowMs: number): Cadence {
  const ts = postTimestampsMs.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (ts.length === 0) return { lastPostedAt: null, daysSince: null, due: true, streak: 0, total: 0 };

  const last = ts[ts.length - 1];
  const daysSince = Math.max(0, Math.floor((nowMs - last) / DAY_MS));
  const due = nowMs - last >= CADENCE_DAYS * DAY_MS;

  const days = Array.from(new Set(ts.map((t) => Math.floor(t / DAY_MS)))).sort((a, b) => b - a);
  let streak = 1;
  for (let i = 1; i < days.length; i++) {
    if (days[i - 1] - days[i] <= STREAK_GAP_DAYS) streak++;
    else break;
  }
  return { lastPostedAt: new Date(last).toISOString(), daysSince, due, streak, total: ts.length };
}

export function markOnboarded(): void {
  ensureDir();
  const { resolved } = loadConfig();
  fs.writeFileSync(resolved.onboardedMarker, new Date().toISOString() + "\n", "utf8");
}
