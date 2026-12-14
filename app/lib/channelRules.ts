// The text rules of every channel, in ONE table. Pure and client-safe: the option card shows the
// counter from it, /api/queue enforces it, and the engine gets the same line in its prompt
// (rulesPrompt, passed by /api/generate and /api/edit).
//
// Where each value comes from (read 2026-12-10 unless said otherwise). A value marked ASSUMED is
// not printed by the platform's own documentation we could read; it is the conservative choice.
//  - Instagram: developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
//    "Maximum 2200 characters, 30 hashtags, and 20 @ tags"; images "Format: JPEG", fetched from a
//    public URL; Reels "15 mins maximum, 3 seconds minimum", 9:16 recommended. Whether a link in a
//    caption is clickable is not on that page: ASSUMED not clickable (link in the bio).
//  - Facebook: the Graph API page/feed reference and the Pages API posts guide print no maximum
//    for `message` and no hashtag rule; a link goes in its own `link` field. 63,206 is the limit
//    Facebook announced in 2011 (only third-party copies of that announcement were readable): ASSUMED.
//  - Reddit: reddit.com refuses automated reads. Title 300 and self-text 40,000 are the values in
//    Reddit's own open-source code (github.com/reddit-archive/reddit, r2 VTitle and
//    Link.SELFTEXT_MAX_LENGTH, archived 2017): ASSUMED still current. Reddit has no hashtags.
//  - TikTok (read 2026-12-11): developers.tiktok.com/doc/content-posting-api-reference-direct-post,
//    `title` (the caption): "The maximum length is 2200 in UTF-16 runes", so its length counts UTF-16
//    code units (an emoji is 2). Creators report 4000 in the app; no TikTok help page we could read
//    says so (they render only with JavaScript), so 2200 is the value TikTok prints. A post is a video
//    (shippost posts it by hand, no photo mode). No hashtag cap is printed there. Whether a link in
//    a caption is clickable is not printed: ASSUMED not clickable.
//  - LinkedIn: the Posts API reference only says a too-long `commentary` is FIELD_LENGTH_TOO_LONG;
//    3000 is the limit engine/edit.sh already writes to: ASSUMED. Enforced by the board's hand edit
//    (PATCH /api/drafts/[date]); /api/linkedin checks the same 3000 on the queued text.
//  - X: lib/xText.ts (twitter-text v3 weights, 280).

import { CHANNEL_LABEL as LABEL, type Channel } from "./channelMeta";
import { X_LIMIT, xLength } from "./xText";

export interface TextRule {
  /** Most characters in the post body (X: weighted, see xText.ts). */
  maxLength: number;
  /** Most hashtags in the body, or null when the platform sets none (or has none). */
  maxHashtags: number | null;
  /** How a link in the body behaves. */
  links: "clickable" | "not-clickable";
  /** A post with no image or video is refused at approval (never at posting). */
  mediaRequired: boolean;
  /** Only a video counts as the media (TikTok): an image does not. */
  videoOnly?: true;
  /** A post also needs a title of at most this many characters (Reddit). */
  titleMax?: number;
  /** Image format the platform accepts, when it restricts it. */
  imageFormat?: "JPEG";
  /** The max length is not printed by the platform docs we could read (see the header): the UI says so. */
  assumed?: true;
}

export const TEXT_RULES: Record<Channel, TextRule> = {
  linkedin: { maxLength: 3000, maxHashtags: null, links: "clickable", mediaRequired: false, assumed: true },
  x: { maxLength: X_LIMIT, maxHashtags: null, links: "clickable", mediaRequired: false },
  facebook: { maxLength: 63206, maxHashtags: null, links: "clickable", mediaRequired: false, assumed: true },
  instagram: { maxLength: 2200, maxHashtags: 30, links: "not-clickable", mediaRequired: true, imageFormat: "JPEG" },
  reddit: { maxLength: 40000, maxHashtags: null, links: "clickable", mediaRequired: false, titleMax: 300, assumed: true },
  tiktok: { maxLength: 2200, maxHashtags: null, links: "not-clickable", mediaRequired: true, videoOnly: true },
};

/** Characters as the platform counts them: code points (an emoji is one), X weighted, TikTok in UTF-16 units. */
export function textLength(channel: Channel, text: string): number {
  if (channel === "x") return xLength(text);
  return channel === "tiktok" ? text.length : [...text].length;
}

const HASHTAG_RE = /(^|[^\p{L}\p{N}_&#])#[\p{L}\p{N}_]+/gu;
export function hashtagCount(text: string): number {
  return [...text.matchAll(HASHTAG_RE)].length;
}

/** Why `text` breaks the channel's rules (length, hashtags), or null when it does not. */
export function textProblem(channel: Channel, text: string): string | null {
  const r = TEXT_RULES[channel];
  const n = textLength(channel, text);
  if (n > r.maxLength) return `the post is ${n} characters, over ${LABEL[channel]}'s ${r.maxLength}`;
  if (r.maxHashtags !== null) {
    const h = hashtagCount(text);
    if (h > r.maxHashtags) return `the post has ${h} hashtags, over ${LABEL[channel]}'s ${r.maxHashtags}`;
  }
  return null;
}

/** Why the title breaks the channel's rules (Reddit needs one of at most 300), or null; null on a channel with no title. */
export function titleProblem(channel: Channel, title: string): string | null {
  const max = TEXT_RULES[channel].titleMax;
  if (max === undefined) return null;
  const n = [...title.trim()].length;
  if (n === 0) return `a ${LABEL[channel]} post needs a title`;
  return n > max ? `the title is ${n} characters, over ${LABEL[channel]}'s ${max}` : null;
}

/** Why the item cannot be approved for lack of media, or null. */
export function mediaProblem(channel: Channel, hasMedia: boolean): string | null {
  if (!TEXT_RULES[channel].mediaRequired || hasMedia) return null;
  if (TEXT_RULES[channel].videoOnly)
    return `${LABEL[channel]} needs a video: this post has none, so it cannot be approved yet (add a _Video:_ line with an .mp4 path to the option in its draft, then approve again)`;
  const jpeg = TEXT_RULES[channel].imageFormat === "JPEG" ? ", or write the image's public https .jpg address as the post's asset in its queue file (a local image, the queue's candidates included, is not sent)" : "";
  return `${LABEL[channel]} needs an image or a video it can post: this post has none, so it cannot be approved yet (add a _Video:_ line with an .mp4 path to the option in its draft${jpeg}, then approve again)`;
}

/** An https address whose path ends in .jpg or .jpeg (any letter case): the only image Instagram fetches. */
export const isPublicJpeg = (v: unknown) => {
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
 * Instagram takes what app/scripts/ig-post.mjs can send (it decides; approval and the board follow it):
 * one public JPEG address, a list of 1 to 20, or a local .mp4 (the item's own, else its `_Video:_`).
 */
export function instagramCanPost(i: { asset?: string | string[] | null; attachVideo?: string }): boolean {
  const a = i.asset;
  if (Array.isArray(a)) return a.length > 0 && a.length <= 20 && a.every(isPublicJpeg);
  if (a) return isPublicJpeg(a) || isLocalMp4(a);
  return isLocalMp4(i.attachVideo);
}

/** The same rules as one line for the engine's prompt, so the drafts are written to them. */
export function rulesPrompt(channel: Channel): string {
  const r = TEXT_RULES[channel];
  const parts = [`${LABEL[channel]} post: at most ${r.maxLength} characters`];
  if (r.maxHashtags !== null) parts.push(`at most ${r.maxHashtags} hashtags`);
  if (r.links === "not-clickable") parts.push("links in the text are not clickable, so never rely on one (say 'link in bio' instead)");
  if (r.titleMax !== undefined) parts.push(`the option's topic is the default post title (at most ${r.titleMax} characters), no hashtags`);
  if (r.mediaRequired) parts.push(r.videoOnly ? "the post goes out with a video, so write it as a caption for one" : "the post goes out with an image or a video, so write it as a caption for one");
  return parts.join("; ") + ".";
}
