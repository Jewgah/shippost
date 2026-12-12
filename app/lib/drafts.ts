import type { CommentLinks } from "./firstComment";
import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { normalizeDraftMarkdown, parseDraft, parseDraftMeta, removeOptionFromMarkdown, type Draft } from "./draftParser";
import { isDraftId } from "./draftId";
import { channelDir, type Channel } from "./channel";
import { recentPostCount, pickedOptionsByDraftId } from "./voice";
import { effectiveLogoPath, readSettings, uploadedAvatarPath } from "./settings";

export interface DraftSummary {
  date: string;
  optionCount: number;
  pillars: string[];
  topPick: string | null;
  topScore: number | null;
  topics: string[];
  /** Option numbers the author marked "I posted this" for this run (deduped). Empty = unused. */
  postedOptions: number[];
}

// `picked` can be passed in by a caller that already read the picks log (e.g. the home page,
// which also needs cadence from the same read) — otherwise we read it ourselves.
export function listDrafts(picked?: Record<string, number[]>, channel: Channel = "linkedin", brandId?: string): DraftSummary[] {
  const dir = channelDir(channel, brandId);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && isDraftId(f.slice(0, -3)))
    .sort()
    .reverse();

  const pickedMap = picked ?? pickedOptionsByDraftId(channel, brandId);

  return files
    .map((f): DraftSummary | null => {
      try {
        const md = fs.readFileSync(path.join(dir, f), "utf8");
        const d = parseDraftMeta(md); // headers only — the list never needs post bodies
        const id = f.replace(/\.md$/, "");
        const pillars = Array.from(new Set(d.options.map((o) => o.pillar).filter(Boolean)));
        const top = d.options.find((o) => o.star) ?? d.options[0];
        // Topics in ranked order (Option 1 first) — the only thing that meaningfully
        // distinguishes one run from another. Pillars repeat almost every run.
        const topics = d.options.map((o) => o.topic.trim()).filter(Boolean);
        return {
          date: id,
          optionCount: d.options.length,
          pillars,
          topPick: top?.topic.trim() || null,
          topScore: top?.score ?? null,
          topics,
          postedOptions: pickedMap[id] ?? [],
        };
      } catch (e) {
        // A draft that vanished between readdir and read, or is unreadable, shouldn't 500
        // the whole list — drop it and render the rest, but log so it's diagnosable.
        console.error(`listDrafts: skipping unreadable draft ${f}:`, e);
        return null;
      }
    })
    .filter((d): d is DraftSummary => d !== null);
}

export function readDraft(date: string, channel: Channel = "linkedin", brandId?: string): Draft | null {
  if (!isDraftId(date)) return null; // guard against path traversal
  const file = path.join(channelDir(channel, brandId), `${date}.md`);
  if (!fs.existsSync(file)) {
    // An old batch moved to archive/ (scripts/archive-drafts.mjs) stays readable, e.g. from a posted queue item's link. Read-only: never normalized or edited there.
    const archived = path.join(channelDir(channel, brandId), "archive", `${date}.md`);
    return channel === "linkedin" && fs.existsSync(archived) ? parseDraft(fs.readFileSync(archived, "utf8")) : null;
  }
  // Freeze slipped generic headers into explicit `Option N` BEFORE the user can pick/reject/
  // edit/delete — the option number is the join identity for all of those, and position-derived
  // numbers would shift after a delete. The draft page (this read) is the only place those
  // buttons exist, so normalizing here guarantees stable numbers everywhere downstream.
  const { md, changed } = normalizeDraftMarkdown(fs.readFileSync(file, "utf8"));
  if (changed) {
    try {
      fs.writeFileSync(file, md, "utf8");
    } catch (e) {
      // Persisting the freeze failed (read-only dir?) — still render from the normalized
      // text so this view is correct; the rewrite will be retried on the next read.
      console.error(`readDraft: could not persist normalized headers for ${date}:`, e);
    }
  }
  return parseDraft(md);
}

/**
 * Delete an entire draft package (the dated .md file). The picks/rejects logs are left untouched
 * on purpose: a pick already fed the voice corpus and counts toward your streak, and a logged
 * reject still teaches future runs which angles to avoid — neither should vanish because you
 * cleared a card. Returns true if a file was removed, false if it was already gone or the id is
 * malformed (the same path-traversal guard readDraft uses).
 */
export function deleteDraft(date: string, channel: Channel = "linkedin", brandId?: string): boolean {
  if (!isDraftId(date)) return false;
  const file = path.join(channelDir(channel, brandId), `${date}.md`);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}

/**
 * Remove a single option from a draft, rewriting the file in place. Options are NOT renumbered:
 * the option number is an identity the picks/rejects logs and the edit route join on, so deleting
 * Option 2 leaves 1, 3, 4, 5. If the removed option was the last one, the whole draft file is
 * deleted instead of leaving an empty husk. Returns the option count left and whether the package
 * itself was deleted, or null if the draft/option wasn't found.
 */
export function deleteOption(date: string, option: number, channel: Channel = "linkedin", brandId?: string): { remaining: number; draftDeleted: boolean } | null {
  if (!isDraftId(date)) return null;
  const file = path.join(channelDir(channel, brandId), `${date}.md`);
  if (!fs.existsSync(file)) return null;
  const { md, remaining, removed } = removeOptionFromMarkdown(fs.readFileSync(file, "utf8"), option);
  if (!removed) return null;
  if (remaining === 0) {
    fs.rmSync(file);
    return { remaining: 0, draftDeleted: true };
  }
  fs.writeFileSync(file, md, "utf8");
  return { remaining, draftDeleted: false };
}

/**
 * Replace a draft file's whole text: written under a temp name next to it, then renamed over it,
 * so no reader (the board, the engine, the poster) ever sees half a file. The file's mode is kept,
 * and a symlinked draft keeps its link (the real file is the one replaced).
 */
export function writeDraftFile(file: string, md: string): void {
  const real = fs.realpathSync(file);
  const mode = fs.statSync(real).mode & 0o7777;
  const tmp = `${real}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, md, { encoding: "utf8", mode });
    fs.chmodSync(tmp, mode); // the umask may have narrowed it
    fs.renameSync(tmp, real);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Option numbers with an asset of extension `ext` on disk under `.visuals/<id>-o<N>.<ext>`.
 * Read once, server-side, when the draft page renders, so a card knows to offer the asset
 * instead of firing a request that 404s. `date` is validated first, so it can't inject
 * anything into the filename pattern; `.tmp` half-written files never match.
 */
function assetOptions(date: string, ext: string): number[] {
  if (!isDraftId(date)) return [];
  const { resolved } = loadConfig();
  const re = new RegExp(`^${date}-o(\\d+)\\.${ext}$`);
  try {
    return fs
      .readdirSync(path.join(resolved.draftsDir, ".visuals"))
      .map((f) => re.exec(f)?.[1])
      .filter((n): n is string => Boolean(n))
      .map(Number)
      .sort((a, b) => a - b);
  } catch {
    return []; // no .visuals dir yet - nothing rendered
  }
}

/** Option numbers that already have a rendered hero image (`.visuals/<id>-o<N>.png`). */
export function renderedVisualOptions(date: string): number[] {
  return assetOptions(date, "png");
}

/**
 * Option numbers that already have a built carousel (`.visuals/<id>-o<N>.pdf`), written by
 * `app/scripts/build-carousel.mjs`. The app only ever LINKS to these - it never builds one,
 * so there is no lock and no spawn on this path.
 *
 * A carousel older than the draft file is NOT listed. "Edit with AI" rewrites an option in
 * place and keeps its number, so a PDF built before an edit would keep the same filename while
 * containing copy the post no longer says - and unlike the hero PNG, this artefact carries the
 * post text itself. Stale means gone from the card; rebuild to get it back.
 */
export function carouselOptions(date: string): number[] {
  const built = assetOptions(date, "pdf");
  if (!built.length) return built;
  const { resolved } = loadConfig();
  let draftMtime: number;
  try {
    draftMtime = fs.statSync(path.join(resolved.draftsDir, `${date}.md`)).mtimeMs;
  } catch {
    return built; // no draft file to compare against - do not hide what exists
  }
  return built.filter((n) => {
    try {
      return fs.statSync(path.join(resolved.draftsDir, ".visuals", `${date}-o${n}.pdf`)).mtimeMs >= draftMtime;
    } catch {
      return false;
    }
  });
}

export interface Status {
  firstLaunch: boolean;
  draftsDirExists: boolean;
  recentPostsExists: boolean;
  draftCount: number;
  latestDate: string | null;
  brandName: string;
  authorName: string;
  theme: string;
  hasLogo: boolean;
  hasAvatar: boolean;
  companyMode: boolean;
  /** brand.linkedinPageUrl is set, so "Post to LinkedIn" can target the company page. */
  hasCompanyPage: boolean;
  /** brand.siteUrl and brand.landingUrl: the default first comment picks one (lib/firstComment.ts). */
  commentLinks: CommentLinks;
  recentPostCount: number;
}

/** How many batch files archive/ holds (moved there by scripts/archive-drafts.mjs); they are not listed as drafts. */
export function archivedCount(): number {
  try {
    return fs.readdirSync(path.join(channelDir("linkedin"), "archive")).filter((f) => f.endsWith(".md") && isDraftId(f.slice(0, -3))).length;
  } catch {
    return 0;
  }
}

export function getStatus(): Status {
  const c = loadConfig();
  const draftsDirExists = fs.existsSync(c.resolved.draftsDir);
  const recentPostsExists = fs.existsSync(c.resolved.recentPostsPath);
  const onboarded = fs.existsSync(c.resolved.onboardedMarker);
  const drafts = listDrafts();
  return {
    firstLaunch: !recentPostsExists && !onboarded,
    draftsDirExists,
    recentPostsExists,
    draftCount: drafts.length,
    latestDate: drafts[0]?.date ?? null,
    brandName: c.brand.name,
    authorName: c.author.name,
    theme: c.app.theme,
    hasLogo: Boolean(effectiveLogoPath()),
    hasAvatar: Boolean(uploadedAvatarPath()),
    companyMode: readSettings().companyMode,
    hasCompanyPage: Boolean(c.brand.linkedinPageUrl),
    commentLinks: { siteUrl: c.brand.siteUrl, landingUrl: c.brand.landingUrl, companyUrl: c.brand.companyUrl },
    recentPostCount: recentPostCount(),
  };
}
