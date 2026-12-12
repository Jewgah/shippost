// The posting channels, client-safe (no node imports): the top bar builds its channel switch from
// CHANNELS, one entry per tab. lib/channel.ts re-exports these and adds the server-side paths.

export const CHANNELS = ["linkedin", "x", "facebook", "instagram", "reddit", "tiktok"] as const;
export type Channel = (typeof CHANNELS)[number];

export function isChannel(v: unknown): v is Channel {
  return typeof v === "string" && (CHANNELS as readonly string[]).includes(v);
}

/**
 * The channels served by the one generic queue (/api/queue). LinkedIn and X keep their own queue
 * routes and posters (/api/linkedin, /api/x-queue). Facebook posts through this queue's trigger
 * (app/scripts/fb-post.mjs, to the project's own Page); Instagram through its own poster;
 * TikTok and Reddit are posted by hand ("Post by hand" / "Open in Reddit", then "Mark as posted").
 */
export const QUEUE_CHANNELS = ["facebook", "instagram", "reddit", "tiktok"] as const;
export type QueueOnlyChannel = (typeof QUEUE_CHANNELS)[number];
export const isQueueChannel = (v: unknown): v is QueueOnlyChannel =>
  typeof v === "string" && (QUEUE_CHANNELS as readonly string[]).includes(v);

export const CHANNEL_LABEL: Record<Channel, string> = {
  linkedin: "LinkedIn",
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  reddit: "Reddit",
  tiktok: "TikTok",
};

/**
 * The socials posted by hand from their queue (Post by hand, then Mark as posted): they never have
 * keys, so on the Projects page an account that exists counts as plugged, and nothing offers to
 * connect keys for them.
 */
export const HAND_POSTED: readonly string[] = ["tiktok"];
export const isHandPosted = (v: unknown): boolean => typeof v === "string" && HAND_POSTED.includes(v);

/**
 * TikTok's upload page, opened in a new tab by "Post by hand" (the app never uploads anything).
 * ASSUMED: no TikTok help page we could read prints this address (support.tiktok.com redirects to a
 * page that renders only with JavaScript). Fetched 2026-12-11, it served a page titled "TikTok Studio".
 */
export const TIKTOK_UPLOAD_URL = "https://www.tiktok.com/tiktokstudio/upload";

/** A channel's home page: LinkedIn is the app's root, every other channel its own `/<channel>`. */
export const channelHref = (c: Channel): string => (c === "linkedin" ? "/" : `/${c}`);

/** A draft's page: `/draft/<id>` for LinkedIn, `/<channel>/draft/<id>` for the others. */
export const draftHref = (c: Channel, id: string): string => (c === "linkedin" ? `/draft/${id}` : `/${c}/draft/${id}`);

/** The `?channel=` suffix for API calls: none for LinkedIn (the routes' default). */
export const channelQuery = (c: Channel): string => (c === "linkedin" ? "" : `?channel=${c}`);

/** The channel a page path belongs to: `/x/...` is X, `/facebook/...` Facebook, anything else LinkedIn. */
export function channelFromPath(p: string): Channel {
  const first = p.split("/")[1] ?? "";
  return isChannel(first) && first !== "linkedin" ? first : "linkedin";
}
