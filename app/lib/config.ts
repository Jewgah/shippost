import "server-only";
import fs from "node:fs";
import path from "node:path";
import { configPath, expandTilde, findRepoRoot } from "./paths";

export interface ShippostConfig {
  author: { name: string; bio: string; portfolioDataDir: string };
  brand: { name: string; tagline: string; offers: string; vibe: string; logoPath: string; linkedinPageUrl: string; siteUrl: string; landingUrl: string; companyUrl: string };
  scrub: { clientNames: string[]; extraTerms: string[] };
  output: {
    draftsDir: string;
    recentPostsFile: string;
    voiceSampleFile: string;
    picksLogFile: string;
  };
  app: { port: number; theme: string };
  /** The marketing-studio checkout the video job runs in (empty when not set up). */
  video: { studioDir: string; brandId: string; cta: string };
  engine: { claudeBin: string; model: string };
  /** X price override for the ledger and the X queue (lib/ledger.ts xCost): a flat price per post and its currency, as typed. Unset: X's two price classes (X_PRICE). */
  x: { costPerPost?: unknown; costCurrency?: unknown };
  /** The Cloud Storage bucket Instagram approval puts a local image in (scripts/ig-image.mjs), "" for none: approval then refuses a local image. */
  instagram: { imageBucket: string };
  /** The comment cards the board offers (app GIF + link). Card `id`'s GIF is `<draftsDir>/.cards/<id>.gif`. */
  commentCards: CommentCard[];
  // resolved absolute paths (convenience)
  resolved: {
    draftsDir: string;
    recentPostsPath: string;
    voiceSamplePath: string;
    picksLogPath: string;
    rejectsLogPath: string;
    onboardedMarker: string;
    logoPath: string;
    repoRoot: string;
  };
}

export interface CommentCard {
  id: string;
  name: string;
  url: string;
  /** The comment line posted with the card. */
  text: string;
}

export const isCardId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9-]{1,60}$/.test(id);

/** Only well-formed entries (id shape, string fields), first one wins on a repeated id. */
function parseCards(raw: unknown): CommentCard[] {
  if (!Array.isArray(raw)) return [];
  const out: CommentCard[] = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    const { id, name, url, text } = c as Record<string, unknown>;
    if (!isCardId(id) || typeof url !== "string" || typeof text !== "string" || out.some((o) => o.id === id)) continue;
    out.push({ id, name: typeof name === "string" && name ? name : id, url, text });
  }
  return out;
}

let cached: ShippostConfig | null = null;
let cachedMtime = 0;

export function loadConfig(): ShippostConfig {
  const cfgPath = configPath();
  // Re-read when config.json changes on disk, so an edit shows up without restarting the server.
  let mtime = 0;
  try {
    mtime = fs.statSync(cfgPath).mtimeMs;
  } catch {
    /* missing: the read below throws the real error */
  }
  if (cached && mtime === cachedMtime) return cached;
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));

  const author = {
    name: raw.author?.name ?? "Your Name",
    bio: raw.author?.bio ?? "",
    portfolioDataDir: expandTilde(raw.author?.portfolioDataDir ?? ""),
  };
  const brand = {
    name: raw.brand?.name ?? "Your Brand",
    tagline: raw.brand?.tagline ?? "",
    offers: raw.brand?.offers ?? "",
    vibe: raw.brand?.vibe ?? "",
    logoPath: expandTilde(raw.brand?.logoPath ?? ""),
    linkedinPageUrl: raw.brand?.linkedinPageUrl ?? "",
    siteUrl: raw.brand?.siteUrl ?? "",
    landingUrl: raw.brand?.landingUrl ?? "",
    companyUrl: raw.brand?.companyUrl ?? "",
  };
  const scrub = {
    clientNames: Array.isArray(raw.scrub?.clientNames) ? raw.scrub.clientNames : [],
    extraTerms: Array.isArray(raw.scrub?.extraTerms) ? raw.scrub.extraTerms : [],
  };
  const output = {
    draftsDir: raw.output?.draftsDir ?? "~/Downloads/shippost-drafts",
    recentPostsFile: raw.output?.recentPostsFile ?? "recent-posts.md",
    voiceSampleFile: raw.output?.voiceSampleFile ?? "voice-sample.md",
    picksLogFile: raw.output?.picksLogFile ?? ".picks.jsonl",
  };
  const app = {
    port: raw.app?.port ?? 3030,
    theme: raw.app?.theme ?? "neutral",
  };

  const video = {
    studioDir: expandTilde(raw.video?.studioDir ?? ""),
    brandId: raw.video?.brandId ?? "",
    cta: raw.video?.cta ?? "",
  };
  const engine = { claudeBin: expandTilde(raw.engine?.claudeBin ?? ""), model: raw.engine?.model ?? "" };

  const draftsDir = expandTilde(output.draftsDir);
  cached = {
    author,
    brand,
    scrub,
    output,
    app,
    video,
    engine,
    x: raw.x && typeof raw.x === "object" ? { costPerPost: raw.x.costPerPost, costCurrency: raw.x.costCurrency } : {},
    instagram: { imageBucket: typeof raw.instagram?.imageBucket === "string" ? raw.instagram.imageBucket.trim() : "" },
    commentCards: parseCards(raw.commentCards),
    resolved: {
      draftsDir,
      recentPostsPath: path.join(draftsDir, output.recentPostsFile),
      voiceSamplePath: path.join(draftsDir, output.voiceSampleFile),
      picksLogPath: path.join(draftsDir, output.picksLogFile),
      rejectsLogPath: path.join(draftsDir, ".rejects.jsonl"),
      onboardedMarker: path.join(draftsDir, ".onboarded"),
      logoPath: brand.logoPath,
      repoRoot: findRepoRoot(),
    },
  };
  // Only now: a half-saved or broken file throws on every call until fixed, never silently ignored.
  cachedMtime = mtime;
  return cached;
}

/** The safe subset exposed to the client (never the bio / client list). */
export function publicConfig() {
  const c = loadConfig();
  return {
    brandName: c.brand.name,
    brandTagline: c.brand.tagline,
    authorName: c.author.name,
    theme: c.app.theme,
    hasLogo: Boolean(c.brand.logoPath) && fs.existsSync(c.brand.logoPath),
  };
}
