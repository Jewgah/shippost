// The posting channels, client-safe (no node imports): the top bar builds its channel switch from
// CHANNELS, one entry per tab. lib/channel.ts re-exports these and adds the server-side paths.

export const CHANNELS = ["linkedin", "x", "facebook", "instagram", "reddit"] as const;
export type Channel = (typeof CHANNELS)[number];

export function isChannel(v: unknown): v is Channel {
  return typeof v === "string" && (CHANNELS as readonly string[]).includes(v);
}

/**
 * The channels served by the one generic queue (/api/queue). LinkedIn and X keep their own queue
 * routes and posters (/api/linkedin, /api/x-queue). Nothing is posted on these three yet.
 */
export const QUEUE_CHANNELS = ["facebook", "instagram", "reddit"] as const;
export type QueueOnlyChannel = (typeof QUEUE_CHANNELS)[number];
export const isQueueChannel = (v: unknown): v is QueueOnlyChannel =>
  typeof v === "string" && (QUEUE_CHANNELS as readonly string[]).includes(v);

export const CHANNEL_LABEL: Record<Channel, string> = {
  linkedin: "LinkedIn",
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  reddit: "Reddit",
};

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
