// The ledger: one line per post that went out, every project, every channel, in
// `<draftsDir>/ledger.jsonl`. The ONE writer for it is appendLedger below, so the Facebook and
// Instagram posters (SP-FB, SP-IG) call it when they land, exactly like the X and LinkedIn posters.
//
// Imported by app/scripts/x-post.mjs, app/scripts/fb-post.mjs, app/scripts/linkedin-post.mjs and app/scripts/build-carousel.mjs through Node's type
// stripping (like lib/xOauth.ts), so this file uses erasable TypeScript only, node built-ins only,
// and no relative import. No `server-only`: the scripts run outside Next.
//
// Who writes a line:
//  - x-post.mjs, when a job ends posted (the whole chain is on X): channel "x", the chain's first id;
//  - fb-post.mjs, when a Facebook job ends posted: channel "facebook", the Graph post id (a Reel: its video id), cost null;
//  - linkedin-post.mjs, when a run ends posted with no error (an error means half posted: it is
//    rolled back, the same rule as GET /api/linkedin);
//  - POST /api/pick ("I posted this", any channel): a hand line, no post id, cost null;
//  - POST /api/queue {channel: "tiktok", action: "posted", url}: a hand line with the address, kind video;
//  - POST /api/queue {channel: "reddit", action: "posted", url}: a hand line with the post's reddit.com
//    address (/r/<sub>/comments/<id>/, its <id> as post id), kind "text" unless the item has a file;
//  - the backfill (backfillLines), from the posted LinkedIn and X queue items, on /activity.
// A line never makes a post fail: appendLedger never throws.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const LEDGER_FILE = "ledger.jsonl";
export const LEDGER_KINDS = ["text", "image", "video", "carousel", "thread"] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export interface LedgerCost {
  amount: number;
  currency: string;
  why: string;
}

export interface LedgerLine {
  /** ISO time the post went out (or was marked as posted). */
  at: string;
  /** Project id (lib/brands.ts). */
  brand: string;
  channel: string;
  /** The account's handle or name as the registry holds it ("" when the registry has none). */
  account: string;
  /** The platform's id for the post ("" for a hand mark). */
  postId: string;
  url: string;
  draft: string;
  option: number;
  kind: LedgerKind;
  cost: LedgerCost | null;
}

export const ledgerPath = (draftsDir: string) => path.join(draftsDir, LEDGER_FILE);

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** An http(s) address or "": the page renders it as a link, and the ledger can be edited by hand. */
const httpOnly = (v: unknown) => (/^https?:\/\/\S+$/i.test(str(v).trim()) ? str(v).trim() : "");

/** PURE. A well-formed cost or null. */
export function cleanCost(v: unknown): LedgerCost | null {
  if (!v || typeof v !== "object") return null;
  const { amount, currency, why } = v as Record<string, unknown>;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return null;
  if (typeof currency !== "string" || !currency.trim() || typeof why !== "string" || !why.trim()) return null;
  return { amount, currency: currency.trim(), why: why.trim() };
}

/** PURE. One parsed line, or null when it is not a ledger line (no time, no channel, no project). */
export function parseLedgerLine(text: string): LedgerLine | null {
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(text);
  } catch {
    return null;
  }
  if (!r || typeof r !== "object" || !str(r.at) || !str(r.channel) || !str(r.brand)) return null;
  const kind = (LEDGER_KINDS as readonly string[]).includes(str(r.kind)) ? (r.kind as LedgerKind) : "text";
  return {
    at: str(r.at),
    brand: str(r.brand),
    channel: str(r.channel),
    account: str(r.account),
    postId: str(r.postId),
    url: httpOnly(r.url),
    draft: str(r.draft),
    option: typeof r.option === "number" ? r.option : 0,
    kind,
    cost: cleanCost(r.cost),
  };
}

/**
 * PURE. Same post twice? Same channel, and the same post id when both carry one; otherwise (a hand
 * mark has no id) the same project, draft and option.
 */
export function samePost(a: LedgerLine, b: LedgerLine): boolean {
  if (a.channel !== b.channel) return false;
  if (a.postId && b.postId) return a.postId === b.postId;
  return a.brand === b.brand && a.draft === b.draft && a.option === b.option;
}

/**
 * PURE. One line per post, in file order. A line with an id wins over a hand mark of the same draft
 * and option (it has the link), whichever came first; two writers that raced keep the first line.
 */
export function collapse(lines: LedgerLine[]): LedgerLine[] {
  const out: LedgerLine[] = [];
  for (const l of lines) {
    if (l.postId) {
      if (out.some((o) => o.channel === l.channel && o.postId === l.postId)) continue;
      // A hand mark of the same draft and option is this post: the line with the id replaces it.
      const hand = out.findIndex((o) => !o.postId && samePost(o, l));
      if (hand >= 0) out.splice(hand, 1);
      out.push(l);
    } else if (!out.some((o) => samePost(o, l))) out.push(l);
  }
  return out;
}

/** Every post in the ledger, one line each, file order (oldest first). A missing or unreadable file is an empty ledger. */
export function readLedger(draftsDir: string): LedgerLine[] {
  let text: string;
  try {
    text = fs.readFileSync(ledgerPath(draftsDir), "utf8");
  } catch {
    return [];
  }
  const lines: LedgerLine[] = [];
  for (const t of text.split("\n")) {
    const l = t.trim() ? parseLedgerLine(t) : null;
    if (l) lines.push(l);
  }
  return collapse(lines);
}

/**
 * Append one line, unless the ledger already holds that post (samePost). A hand mark never blocks
 * the line with the id that comes later (collapse keeps that one). NEVER throws: a ledger that
 * cannot be written (a folder where the file should be, a full disk) is reported, never a failed post.
 */
export function appendLedger(draftsDir: string, line: LedgerLine): "added" | "duplicate" | "error" {
  try {
    const existing = readLedger(draftsDir);
    const dup = line.postId ? existing.some((o) => o.postId && samePost(o, line)) : existing.some((o) => samePost(o, line));
    if (dup) return "duplicate";
    fs.mkdirSync(draftsDir, { recursive: true });
    fs.appendFileSync(ledgerPath(draftsDir), JSON.stringify(line) + "\n");
    return "added";
  } catch (e) {
    console.error(`ledger: could not record the post (${(e as Error)?.message ?? e})`);
    return "error";
  }
}

// --- what a post is and what it cost ---

/** PURE. "thread" when more than one post carries the text, else by the attached file, else "text". */
export function kindOf(asset: string | null | undefined, posts = 1): LedgerKind {
  if (posts > 1) return "thread";
  const ext = path.extname(str(asset)).toLowerCase();
  if (!ext) return "text";
  if (ext === ".mp4" || ext === ".mov") return "video";
  if (ext === ".pdf") return "carousel";
  return "image";
}

/**
 * X's pay-per-use prices, per post created (docs.x.com x-api/getting-started/pricing, read 2026-12-10):
 * "Post: Create $0.015 per request", "Post: Create (with URL) $0.200 per request". Whether attached
 * media counts as "with URL" is NOT stated there: only a link in the text is counted here.
 */
export const X_PRICE = { post: 0.015, withUrl: 0.2, currency: "USD", readOn: "2026-12-10" } as const;

/** PURE. The text holds an http(s) address (X's "with URL" price class). */
export const hasUrl = (text: string) => /https?:\/\/\S/i.test(text);

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * PURE. The ONE X price function, for the ledger line and the queue card: what the posts of a job
 * cost (the post, each thread post, the link reply: each is one post on X). Default: X's two price
 * classes per post (X_PRICE). Config `x.costPerPost` (a number >= 0) overrides with a flat price per
 * post, in `x.costCurrency` (default "USD").
 */
export function xCost(cfg: unknown, texts: string[]): LedgerCost {
  const x = ((cfg as Record<string, unknown> | null)?.x ?? {}) as Record<string, unknown>;
  const posts = Math.max(1, texts.length);
  const price = x.costPerPost;
  if (typeof price === "number" && Number.isFinite(price) && price >= 0) {
    const currency = typeof x.costCurrency === "string" && x.costCurrency.trim() ? x.costCurrency.trim().toUpperCase() : "USD";
    return {
      amount: round6(price * posts),
      currency,
      why: posts === 1 ? `single post at ${price} ${currency} per post` : `thread of ${posts} posts: ${posts} times ${price} ${currency}`,
    };
  }
  const withUrl = texts.filter((t) => hasUrl(t)).length;
  const plain = posts - withUrl;
  const parts = [
    withUrl ? `${withUrl} with a URL at ${X_PRICE.withUrl.toFixed(2)}` : "",
    plain ? `${plain} without at ${X_PRICE.post}` : "",
  ].filter(Boolean);
  return {
    amount: round6(withUrl * X_PRICE.withUrl + plain * X_PRICE.post),
    currency: X_PRICE.currency,
    why: `${posts === 1 ? "1 post" : `${posts} posts`}: ${parts.join(", ")} ${X_PRICE.currency} (X prices read ${X_PRICE.readOn})`,
  };
}

/** PURE. The texts an X queue item sends, in chain order: the post, the thread, the link reply. Empty ones dropped. */
export function xChainTexts(item: { text?: unknown; thread?: unknown; comment?: unknown }): string[] {
  return [item.text, ...(Array.isArray(item.thread) ? item.thread : []), item.comment].filter(nonEmpty).map((t) => (t as string).trim());
}

// --- the project that posts (the posters run outside Next, so they read the registry here) ---

const BRAND_ID_RE = /^[a-z0-9-]{1,40}$/;

/** `config.brand.name` as an id: lowercase, anything else a dash, at most 40 chars, "default" when nothing is left. */
export function slugId(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return s || "default";
}

export type AccountsOf = Record<string, Record<string, unknown>>;

/**
 * PURE. The default project's id and accounts, from the registry text (null: no registry) and
 * `config.brand.name`. Same rule as lib/brands.ts defaultBrandId: the registry's `default` when it
 * names a listed project, else the config name as an id (that project has no accounts here).
 */
export function postingProject(registryText: string | null, brandName: string | undefined): { id: string; accounts: AccountsOf } {
  const fallback = { id: slugId(brandName ?? "Your Brand"), accounts: {} };
  if (!registryText) return fallback;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(registryText);
  } catch {
    return fallback;
  }
  const brands = Array.isArray(raw?.brands) ? (raw.brands as Record<string, unknown>[]).filter((b) => b && typeof b === "object" && BRAND_ID_RE.test(str(b.id))) : [];
  const def = str(raw?.default);
  const entry = BRAND_ID_RE.test(def) ? brands.find((b) => b.id === def) : undefined;
  if (!entry) return fallback;
  const accounts = entry.accounts && typeof entry.accounts === "object" ? (entry.accounts as AccountsOf) : {};
  return { id: def, accounts };
}

/**
 * PURE. The accounts of project `id` in the registry text, or {} when it is not listed (or there is
 * no registry). The project's own entry only: another project's accounts never stand in for it.
 */
export function projectAccounts(registryText: string | null, id: string): AccountsOf {
  if (!registryText || !BRAND_ID_RE.test(id)) return {};
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(registryText);
  } catch {
    return {};
  }
  const brands = Array.isArray(raw?.brands) ? (raw.brands as Record<string, unknown>[]) : [];
  const entry = brands.find((b) => b && typeof b === "object" && b.id === id);
  return entry?.accounts && typeof entry.accounts === "object" ? (entry.accounts as AccountsOf) : {};
}

/**
 * PURE. Project `id`'s name and site as the app shows them (lib/brands.ts parseBrand: the name trimmed, at most
 * 80 characters, the id when it has none; the site trimmed, "" when it has none), or null when the registry text
 * does not list it (or there is none). The first entry of an id wins, as in parseRegistry. For
 * app/scripts/build-carousel.mjs `--project`, which runs outside Next and does not import lib/brands.ts (it is
 * `server-only`: only a process-wide resolve hook, as in scripts/socials.mjs, gets past that, and the carousel's
 * main build stays free of one). test/igSlidesProject.test.ts checks this against parseBrand.
 */
export function projectProfile(registryText: string | null, id: string): { id: string; name: string; siteUrl: string } | null {
  if (!registryText || !BRAND_ID_RE.test(id)) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(registryText);
  } catch {
    return null;
  }
  const brands = Array.isArray(raw?.brands) ? (raw.brands as Record<string, unknown>[]) : [];
  const entry = brands.find((b) => b && typeof b === "object" && b.id === id);
  if (!entry) return null;
  const name = str(entry.name).trim();
  return { id, name: name ? name.slice(0, 80) : id, siteUrl: str(entry.siteUrl).trim() };
}

/** `~/.shippost/brands.json` (HOME decides), or null when it is absent. */
export function readRegistryText(): string | null {
  try {
    return fs.readFileSync(path.join(os.homedir(), ".shippost", "brands.json"), "utf8");
  } catch {
    return null;
  }
}

/** The default project for a poster: reads `~/.shippost/brands.json` (HOME decides). */
export function readPostingProject(brandName: string | undefined): { id: string; accounts: AccountsOf } {
  return postingProject(readRegistryText(), brandName);
}

/** PURE. An account's name: its handle (no leading @), else username, page id, address, else "". */
export function accountName(entry: unknown): string {
  const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
  for (const k of ["handle", "username", "pageId", "url"]) {
    const v = str(e[k]).trim();
    if (v) return k === "handle" ? v.replace(/^@+/, "") : v;
  }
  return "";
}

// --- lines from queue items (the posters and the backfill) ---

export interface QueueLike {
  draft?: unknown;
  option?: unknown;
  status?: unknown;
  postedAt?: unknown;
  urn?: unknown;
  error?: unknown;
  asset?: unknown;
  mode?: unknown;
  thread?: unknown;
  comment?: unknown;
  text?: unknown;
  xIds?: unknown;
  url?: unknown;
}

export interface LineContext {
  brand: string;
  accounts: AccountsOf;
  /** The config, for the X price and the LinkedIn fallback names. */
  cfg: unknown;
}

const opt = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const nonEmpty = (v: unknown) => typeof v === "string" && v.trim() !== "";

/** PURE. The LinkedIn line for an item, or null when it is not a finished post (posted, an urn, no error). */
export function linkedinLine(item: QueueLike, ctx: LineContext): LedgerLine | null {
  // `error` on a posted item = half posted: rolled back, never counted (GET /api/linkedin, post-next.mjs).
  if (item.status !== "posted" || !nonEmpty(item.urn) || nonEmpty(item.error)) return null;
  const cfg = (ctx.cfg ?? {}) as { brand?: { linkedinPageUrl?: string }; author?: { name?: string } };
  const account =
    accountName(ctx.accounts.linkedin) || (item.mode === "company" ? str(cfg.brand?.linkedinPageUrl) : str(cfg.author?.name));
  const urn = str(item.urn);
  return {
    at: str(item.postedAt) || new Date().toISOString(),
    brand: ctx.brand,
    channel: "linkedin",
    account,
    postId: urn,
    url: `https://www.linkedin.com/feed/update/${urn}/`,
    draft: str(item.draft),
    option: opt(item.option),
    kind: kindOf(str(item.asset)),
    cost: null,
  };
}

/** PURE. The X line for an item, or null when it is not posted with ids. Kind counts the thread; the price counts every post (the link reply too). */
export function xLine(item: QueueLike, ctx: LineContext): LedgerLine | null {
  const ids = Array.isArray(item.xIds) ? item.xIds.map(String).filter(Boolean) : [];
  if (item.status !== "posted" || !ids.length) return null;
  const thread = Array.isArray(item.thread) ? item.thread.filter(nonEmpty).length : 0;
  // Each id is one post sent; an id with no text left on the item is priced as a post without a URL.
  const texts = xChainTexts(item);
  while (texts.length < ids.length) texts.push("");
  return {
    at: str(item.postedAt) || new Date().toISOString(),
    brand: ctx.brand,
    channel: "x",
    account: accountName(ctx.accounts.x),
    postId: ids[0],
    url: httpOnly(item.url) || `https://x.com/i/status/${ids[0]}`,
    draft: str(item.draft),
    option: opt(item.option),
    kind: kindOf(str(item.asset), 1 + thread),
    cost: xCost(ctx.cfg, texts),
  };
}

/** PURE. The backfill: the posted LinkedIn and X items not yet in the ledger (samePost), in that order. */
export function backfillLines(existing: LedgerLine[], linkedin: QueueLike[], x: QueueLike[], ctx: LineContext): LedgerLine[] {
  const have = [...existing];
  const out: LedgerLine[] = [];
  for (const l of [...linkedin.map((i) => linkedinLine(i, ctx)), ...x.map((i) => xLine(i, ctx))]) {
    if (!l || have.some((o) => o.postId && samePost(o, l))) continue;
    have.push(l);
    out.push(l);
  }
  return out;
}

/** PURE. Posts sent per project and channel (the Projects page's "post sent" check). */
export function postCounts(lines: LedgerLine[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const l of lines) {
    out[l.brand] ??= {};
    out[l.brand][l.channel] = (out[l.brand][l.channel] ?? 0) + 1;
  }
  return out;
}
