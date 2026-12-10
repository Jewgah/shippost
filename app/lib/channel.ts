import path from "node:path";
import { loadConfig } from "./config";
import { isBrandId, isDefaultBrand } from "./brands";

import { isChannel, type Channel } from "./channelMeta";

/** A posting channel (lib/channelMeta.ts). LinkedIn is the original, flat layout; every other channel lives in its own `<channel>/` subfolder. */
export { CHANNELS, isChannel, type Channel } from "./channelMeta";

/**
 * Resolve a request's channel value: absent (undefined, null or "") means LinkedIn, a known value
 * is itself, anything else is null so the route can answer 400.
 */
export function resolveChannel(v: unknown): Channel | null {
  if (v === undefined || v === null || v === "") return "linkedin";
  return isChannel(v) ? v : null;
}

export interface ChannelPaths {
  dir: string;
  picks: string;
  rejects: string;
  corpus: string;
  result: string;
}

/**
 * Every file a channel owns, for one brand (lib/brands.ts). No brand, or the default brand: LinkedIn
 * in the drafts root, every other channel in `<draftsDir>/<channel>/` (X in `x/`, Facebook in
 * `facebook/`, ...). Any other brand: `<draftsDir>/brands/<id>/<channel>/`,
 * picks, rejects, corpus and result inside it. An id that is not `[a-z0-9-]{1,40}` throws: it is never
 * a folder name. The generation lock `.generating` stays in the root, shared.
 */
export function channelPaths(channel: Channel = "linkedin", brandId?: string): ChannelPaths {
  const { resolved } = loadConfig();
  if (brandId !== undefined && brandId !== "" && !isBrandId(brandId)) throw new Error("invalid brand id");
  if (isDefaultBrand(brandId) && channel === "linkedin") {
    return {
      dir: resolved.draftsDir,
      picks: resolved.picksLogPath,
      rejects: resolved.rejectsLogPath,
      corpus: resolved.recentPostsPath,
      result: path.join(resolved.draftsDir, ".last_generate.json"),
    };
  }
  if (!isChannel(channel)) throw new Error("invalid channel"); // a folder name: only the five known ones
  const dir = isDefaultBrand(brandId) ? path.join(resolved.draftsDir, channel) : path.join(resolved.draftsDir, "brands", brandId as string, channel);
  return {
    dir,
    picks: path.join(dir, path.basename(resolved.picksLogPath)),
    rejects: path.join(dir, path.basename(resolved.rejectsLogPath)),
    corpus: path.join(dir, path.basename(resolved.recentPostsPath)),
    result: path.join(dir, ".last_generate.json"),
  };
}

export function channelDir(channel: Channel = "linkedin", brandId?: string): string {
  return channelPaths(channel, brandId).dir;
}
