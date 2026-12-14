import { NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { brandArg, brandFromRequest, getBrand, httpUrl, keysFileFor } from "@/lib/brands";
import { blockCrossSite, refuseManaged, refuseNotPlanned } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { slidePngName } from "@/lib/carousel";
import { parseDraft } from "@/lib/draftParser";
import { channelDir } from "@/lib/channel";
import { CHANNEL_LABEL, isQueueChannel, type QueueOnlyChannel } from "@/lib/channelMeta";
import { TEXT_RULES, instagramCanPost, isPublicJpeg, mediaProblem, textProblem, titleProblem } from "@/lib/channelRules";
import { loadConfig } from "@/lib/config";
import { accountName, appendLedger, kindOf, readLedger } from "@/lib/ledger";
import { NOTE_MAX, lastRedditPostAt, postedRecently, redditPostOf, subredditName } from "@/lib/reddit";
import { recordPick } from "@/lib/voice";
import { ATTACHED, VIDEO, attachVideoError, imagesFor, isQueueId, itemPath, listQueue, queueDir, readItem, variantImagePath, visualsDir, writeItem, type QueueItem } from "@/lib/linkedinQueue";
import { spawnDetached } from "@/lib/spawnDetached";
import { hostImage } from "@/scripts/ig-image.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The one queue for Facebook, Instagram, Reddit and TikTok (lib/channelMeta.ts QUEUE_CHANNELS).
// LinkedIn and X keep /api/linkedin and /api/x-queue. Items live in `<channel dir>/.queue/` of the
// selected project (the `shippost-brand` cookie). Nothing here talks to a social network:
//  - GET ?channel=c lists the items and whether the project has a keys file for c (never its content);
//  - POST {channel, date, option, text} adds a "queued" item from that channel's own draft;
//  - POST {channel, action: "approve", id, approved?} approves (or un-approves) a queued item; an Instagram
//    item whose image is local, or whose carousel list holds local images, gets them put online first when
//    config.json `instagram.imageBucket` is set (scripts/ig-image.mjs: the only request this route sends, to
//    Google, never to a social network);
//  - POST {channel: "instagram", action: "carousel", id} sets a queued item's asset to its option's slide PNGs
//    (`npm run carousel`, `--project <id>` for another project), paths built here from the item's own draft and
//    option in the selected project's own folder, never from the body;
//  - POST {channel: "facebook" | "instagram", action: "trigger", id} starts that channel's poster
//    (app/scripts/fb-post.mjs, app/scripts/ig-post.mjs) for an approved, queued item of a project that
//    has its OWN keys file for that channel (lib/brands.ts keysFileFor); the poster posts to that
//    project's Page or Instagram account with that project's token. On Reddit and TikTok it is
//    refused: those are posted by hand, never by the app;
//  - POST {channel: "facebook" | "instagram", action: "requeue", id} puts a failed item back in the
//    queue, for a retry the author decided on after checking the Page or the account;
//  - POST {channel: "tiktok" | "reddit", action: "posted", id, url} records an approved item the author
//    posted by hand (Post by hand / Open in Reddit on the board): the item becomes "posted" and the
//    ledger gets ONE line (lib/ledger.ts appendLedger). Nothing is uploaded: no request leaves the server;
//  - Reddit: the add body takes an optional `subreddit` and `title`; POST {channel: "reddit", action:
//    "note", subreddit, note} saves the project's note for a subreddit, and GET ?channel=reddit also
//    returns `subreddits` (note, last post, posted in the last 7 days) from the notes and the ledger;
//  - every POST is refused (409) for a project with `managedBy` set: tracked here, never posted from here;
//  - every POST but an un-approve is refused (409) on a social the project marked not planned (lib/guard.ts refuseNotPlanned);
//  - DELETE ?channel=c&id= removes a queued or failed item.
// The channel comes as `?channel=` and/or `channel` in the body; both given and different is a 400.

const validOption = (n: number) => Number.isInteger(n) && n >= 1 && n <= 99;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

function channelOf(req: Request, body?: Record<string, unknown>): QueueOnlyChannel | NextResponse {
  const q = new URL(req.url).searchParams.get("channel");
  const b = body?.channel;
  if (q !== null && b !== undefined && b !== q) return bad("the channel in the address and in the body differ");
  const c = b ?? q;
  return isQueueChannel(c) ? c : bad("unknown channel: one of facebook, instagram, reddit, tiktok");
}

/** A keys file for this project and channel exists. Its content is never read here. */
const hasKeys = (req: Request, c: QueueOnlyChannel) => fs.existsSync(keysFileFor(brandFromRequest(req), c));

/** The item names its own file: a path or an address, or (Instagram, a carousel) a non-empty list of addresses. */
const hasAsset = (asset: QueueItem["asset"]): boolean => (Array.isArray(asset) ? asset.length > 0 : Boolean(asset));

/**
 * An image or a video goes with the post: the one picked, the author's own (`_Video:_`), or a
 * candidate on disk. On a video-only channel (TikTok) an image never counts. Instagram: only what its
 * poster can send (lib/channelRules.ts instagramCanPost), so a post never passes approval to fail at
 * posting; a candidate on disk is a local image, which Instagram is never sent (approve puts it online first
 * when an image bucket is set).
 */
function hasMedia(item: QueueItem, c: QueueOnlyChannel, brand?: string): boolean {
  if (c === "instagram") return instagramCanPost({ asset: item.asset, attachVideo: item.attachVideo && attachVideoError(item.attachVideo) === null ? item.attachVideo : undefined });
  const videoOnly = TEXT_RULES[c].videoOnly === true;
  if (hasAsset(item.asset) && (!videoOnly || (typeof item.asset === "string" && path.extname(item.asset).toLowerCase() === ".mp4"))) return true;
  if (item.attachVideo && attachVideoError(item.attachVideo) === null) return true;
  return imagesFor(item.id, c, brand).some((v) => !videoOnly || v === VIDEO || v === ATTACHED);
}

/** One option of this channel's own draft in the project's folder: undefined when the draft is missing, null when the option is. */
function optionOf(c: QueueOnlyChannel, brand: string | undefined, date: string, option: number) {
  if (!isDraftId(date)) return undefined;
  let md: string;
  try {
    md = fs.readFileSync(path.join(channelDir(c, brand), `${date}.md`), "utf8");
  } catch {
    return undefined;
  }
  return parseDraft(md).options.find((o) => o.n === option) ?? null;
}

/** The channels the app posts to itself, their poster script, and where to look when a run went wrong. */
const POSTERS = {
  facebook: { script: "fb-post.mjs", look: "check the Page before retrying" },
  instagram: { script: "ig-post.mjs", look: "check the account before retrying" },
} as const;
type PostedChannel = keyof typeof POSTERS;
const isPosted = (c: QueueOnlyChannel): c is PostedChannel => Object.hasOwn(POSTERS, c);

// A poster holds `<queue>/.lock` for a whole run and touches it every minute.
const STALE_MS = 15 * 60 * 1000;
const runAlive = (c: PostedChannel, brand?: string): boolean => {
  try {
    return Date.now() - fs.statSync(path.join(queueDir(c, brand), ".lock")).mtimeMs < STALE_MS;
  } catch {
    return false;
  }
};

/**
 * Facebook and Instagram: "posting" with no fresh lock means the run died (killed, machine asleep):
 * marked failed, so Back to the queue and Remove work on it. It may have gone out, so the error says to look.
 */
function settleDeadRuns(items: QueueItem[], c: PostedChannel, brand?: string): QueueItem[] {
  if (!items.some((i) => i.status === "posting") || runAlive(c, brand)) return items;
  return items.map((item) => {
    if (item.status !== "posting") return item;
    // Re-read: the run may have finished between the listing and the lock check.
    const now = readItem(item.id, c, brand);
    if (now?.status !== "posting") return now ? { ...now, channel: c } : item;
    const failed: QueueItem = { ...now, channel: c, status: "failed", error: `the posting run stopped before finishing: ${POSTERS[c].look}, it may have gone out` };
    writeItem(failed, brand);
    return failed;
  });
}

export async function GET(req: Request) {
  const c = channelOf(req);
  if (c instanceof NextResponse) return c;
  const brand = brandArg(req);
  const items = isPosted(c) ? settleDeadRuns(listQueue(c, brand), c, brand) : listQueue(c, brand);
  // Instagram with an image bucket set: a local image counts, since approval puts it online.
  const hosted = c === "instagram" && loadConfig().instagram.imageBucket !== "";
  return NextResponse.json({
    items: items.map((i) => ({
      ...i,
      media: hasMedia(i, c, brand) || (hosted && (localImageOf(i, brand) !== null || localListOf(i) !== null)),
      // Instagram: how many slide PNGs make this option's carousel, 0 when they cannot (none, one, over 20).
      ...(c === "instagram" && i.status === "queued" ? { slides: carouselSize(slidesOf(i, brand).length) } : {}),
    })),
    hasKeys: hasKeys(req, c),
    ...(c === "reddit" ? { subreddits: subredditsView(req, items, brand) } : {}),
  });
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  // A project whose socials someone else runs: no add, approve or trigger (lib/guard.ts).
  const managed = refuseManaged(req);
  if (managed) return managed;
  let b: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") b = parsed as Record<string, unknown>;
  } catch {
    /* validated below */
  }
  const c = channelOf(req, b);
  if (c instanceof NextResponse) return c;
  // A social the project marked not planned: no add, approve or trigger. An un-approve stays open.
  if (!(b.action === "approve" && b.approved === false)) {
    const notPlanned = refuseNotPlanned(req, c);
    if (notPlanned) return notPlanned;
  }
  const brand = brandArg(req);
  if (b.action === "approve") return approve(b, c, brand, brandFromRequest(req));
  if (b.action === "trigger") return trigger(req, b, c, brand);
  if (b.action === "posted") return posted(req, b, c, brand);
  if (b.action === "requeue") return requeue(b, c, brand);
  if (b.action === "carousel") return useSlides(b, c, brand);
  if (b.action === "note") return saveNote(b, c, brand);
  if (b.action !== undefined) return bad("unknown action");
  return add(b, c, brand);
}

function add(b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  const date = typeof b.date === "string" ? b.date : "";
  const option = Number(b.option);
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!isDraftId(date) || !validOption(option)) return bad("invalid draft or option");
  if (!text) return bad("the post has no text");
  const problem = textProblem(c, text);
  if (problem) return bad(problem);

  // Only this channel's own drafts, in the selected project's folder.
  const opt = optionOf(c, brand, date, option);
  if (opt === undefined) return bad(`that ${CHANNEL_LABEL[c]} draft does not exist`, 404);
  if (!opt) return bad(`that option is not in the ${CHANNEL_LABEL[c]} draft`, 404);

  // Reddit: the author's title (an empty one falls back to the option's topic) and an optional subreddit.
  const ownTitle = typeof b.title === "string" ? b.title.trim() : "";
  const title = c === "reddit" ? ownTitle || opt.topic.trim() : undefined;
  const badTitle = title === undefined ? null : titleProblem(c, title);
  if (badTitle) return bad(badTitle);
  let subreddit: string | undefined;
  if (c === "reddit" && b.subreddit !== undefined && b.subreddit !== null && !(typeof b.subreddit === "string" && !b.subreddit.trim())) {
    const name = subredditName(b.subreddit);
    if (!name) return bad("the subreddit is 3 to 21 letters, digits or underscores (r/ is optional)");
    subreddit = name;
  }

  const item: QueueItem = {
    id: `${date}-o${option}-${crypto.randomBytes(3).toString("hex")}`,
    channel: c,
    draft: date,
    option,
    topic: opt.topic,
    pillar: opt.pillar,
    mode: "personal",
    text,
    repost: "",
    ...(title ? { title } : {}),
    ...(subreddit ? { subreddit } : {}),
    // The author's own video (`_Video:_`), the same source LinkedIn uses. Read at approval, never copied.
    ...(opt.video && attachVideoError(opt.video) === null ? { attachVideo: opt.video } : {}),
    status: "queued",
    createdAt: new Date().toISOString(),
  };
  writeItem(item, brand);
  return NextResponse.json({ ok: true, item });
}

// The local formats macOS sips converts to JPEG for Instagram (`sips --formats` reads webp, heic and heif), any letter case.
const LOCAL_IMAGE_RE = /\.(png|jpe?g|webp|heic|heif)$/i;

/** The local image Instagram approval puts online: the item's own existing .png/.jpg/.jpeg/.webp/.heic/.heif file, else its first candidate image (1 to 3). */
function localImageOf(item: QueueItem, brand?: string): string | null {
  const a = item.asset;
  if (hasAsset(a)) return typeof a === "string" && path.isAbsolute(a) && LOCAL_IMAGE_RE.test(a) && fs.existsSync(a) ? a : null;
  const v = imagesFor(item.id, "instagram", brand).find((n) => n !== VIDEO && n !== ATTACHED);
  return v === undefined ? null : variantImagePath(item.id, v, "instagram", brand);
}

// Instagram's carousel holds 1 to 20 images (scripts/ig-post.mjs CAROUSEL_MAX).
const CAROUSEL_MAX = 20;
const carouselSize = (n: number) => (n >= 2 && n <= CAROUSEL_MAX ? n : 0);
const isLocalImage = (v: unknown): v is string => typeof v === "string" && path.isAbsolute(v) && LOCAL_IMAGE_RE.test(v);

/**
 * The carousel Instagram approval puts online: the item's list of 1 to 20 entries, each a public JPEG address
 * or an absolute path to a local image, at least one local. Whether each file exists is checked at approval,
 * so a missing one is named there rather than counted as no media.
 */
function localListOf(item: QueueItem): string[] | null {
  const a = item.asset;
  if (!Array.isArray(a) || a.length === 0 || a.length > CAROUSEL_MAX) return null;
  if (!a.every((v) => isPublicJpeg(v) || isLocalImage(v)) || !a.some(isLocalImage)) return null;
  return a;
}

/**
 * The slide PNGs `npm run carousel` (scripts/build-carousel.mjs) wrote for the item's own draft and option:
 * `<dir>/<draft>-o<N>-<k>.png`, k = 1, 2, ... in order, up to the first missing one. Built from the item's
 * validated draft id and option only. `<dir>` is the selected project's own: `<draftsDir>/.visuals` for the main
 * project (beside its carousel PDF), `<draftsDir>/brands/<id>/instagram/.visuals` for another (`--project <id>`),
 * so a project never gets another one's slides, even for the same draft id.
 */
function slidesOf(item: QueueItem, brand?: string): string[] {
  if (!isDraftId(item.draft) || !validOption(item.option)) return [];
  const dir = brand ? visualsDir("instagram", brand) : path.join(loadConfig().resolved.draftsDir, ".visuals");
  const out: string[] = [];
  for (let k = 1; k <= CAROUSEL_MAX + 1; k++) {
    const f = path.join(dir, slidePngName(item.draft, item.option, k));
    if (!fs.existsSync(f)) break;
    out.push(f);
  }
  return out;
}

/**
 * Put each local entry of an Instagram carousel online (scripts/ig-image.mjs hostImage, the same conversion a
 * single image gets) as `<item id>-<n>`, n its position from 1; public addresses are kept as they are, never
 * fetched. Resolves the list in the same order, or the reason the approval is refused, naming the entry.
 */
async function hostList(list: string[], bucket: string, project: string, id: string): Promise<string[] | NextResponse> {
  const missing = list.find((v) => isLocalImage(v) && !fs.statSync(v, { throwIfNoEntry: false })?.isFile());
  if (missing) return bad(`${path.basename(missing)} (image ${list.indexOf(missing) + 1} of ${list.length}) does not exist or is not a file, so this post is not approved: ${missing}`);
  const out: string[] = [];
  for (const [k, v] of list.entries()) {
    if (!isLocalImage(v)) {
      out.push(v);
      continue;
    }
    try {
      out.push(await hostImage({ bucket, project, id: `${id}-${k + 1}`, file: v }));
    } catch (e) {
      return bad(`${path.basename(v)} (image ${k + 1} of ${list.length}) was not put online, so this post is not approved: ${(e as Error)?.message ?? e}`, 502);
    }
  }
  return out;
}

/**
 * Instagram: the item's asset becomes its option's slide PNGs (slidesOf: 2 to 20), replacing any earlier one.
 * Nothing is converted or sent here: approval puts them online. An approved item goes back to unapproved, so
 * its new files get that approval before any slot posts it. The body only names the item.
 */
function useSlides(b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (c !== "instagram") return bad(`slides as a carousel are for Instagram only, not ${CHANNEL_LABEL[c]}`);
  if (!isQueueId(b.id)) return bad("invalid id");
  const item = readItem(b.id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued") return bad(`this post is ${item.status}, not queued`, 409);
  const files = slidesOf(item, brand);
  const build = `npm run carousel -- ${item.draft} ${item.option}${brand ? ` --project ${brand}` : ""}`;
  if (files.length < 2) return bad(`option ${item.option} has ${files.length ? "one slide" : "no slides"}: a carousel needs 2 to ${CAROUSEL_MAX} (build them with \`${build}\` in app/)`, 409);
  if (files.length > CAROUSEL_MAX) return bad(`option ${item.option} has more than ${CAROUSEL_MAX} slides, Instagram's most for a carousel`, 409);
  const next: QueueItem = { ...item, channel: c, asset: files, ...(item.approved ? { approved: false } : {}) };
  writeItem(next, brand);
  return NextResponse.json({ ok: true, item: next });
}

/**
 * Approve (or un-approve with approved: false). Instagram refuses a post with no image or video here, not at posting.
 * With config.json `instagram.imageBucket` set, an Instagram post whose image is local gets it converted to JPEG and
 * uploaded (scripts/ig-image.mjs), and its public address as its asset; a carousel list gets each local entry
 * uploaded the same way (hostList), in place; a failure refuses, nothing written.
 */
async function approve(b: Record<string, unknown>, c: QueueOnlyChannel, brand: string | undefined, project: string) {
  if (!isQueueId(b.id)) return bad("invalid id");
  const item = readItem(b.id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued") return bad(`this post is ${item.status}, not queued`, 409);
  const approving = b.approved !== false;
  let next: QueueItem = { ...item, channel: c, approved: approving };
  if (approving) {
    // A `_Video:_` line added to the option after queueing counts: re-read from the draft.
    if (!hasMedia(next, c, brand)) {
      const video = optionOf(c, brand, item.draft, item.option)?.video;
      if (video && attachVideoError(video) === null) next.attachVideo = video;
    }
    const bucket = c === "instagram" && !hasMedia(next, c, brand) ? loadConfig().instagram.imageBucket : "";
    const list = bucket ? localListOf(next) : null;
    const file = bucket && !list ? localImageOf(next, brand) : null;
    if (list) {
      const hosted = await hostList(list, bucket, project, item.id);
      if (hosted instanceof NextResponse) return hosted;
      // The uploads took a moment: a post removed or sent meanwhile is not written back.
      const now = readItem(item.id, c, brand);
      if (now?.status !== "queued") return bad("this post was removed or sent while its images were uploading: nothing was approved", 409);
      next = { ...now, channel: c, approved: true, asset: hosted, ...(next.attachVideo ? { attachVideo: next.attachVideo } : {}) };
    } else if (file) {
      let asset: string;
      try {
        asset = await hostImage({ bucket, project, id: item.id, file });
      } catch (e) {
        return bad(`the image was not put online, so this post is not approved: ${(e as Error)?.message ?? e}`, 502);
      }
      // The upload took a moment: a post removed or sent meanwhile is not written back.
      const now = readItem(item.id, c, brand);
      if (now?.status !== "queued") return bad("this post was removed or sent while its image was uploading: nothing was approved", 409);
      next = { ...now, channel: c, approved: true, asset, ...(next.attachVideo ? { attachVideo: next.attachVideo } : {}) };
    }
    const missing = mediaProblem(c, hasMedia(next, c, brand));
    if (missing) return bad(missing);
  }
  writeItem(next, brand);
  return NextResponse.json({ ok: true, item: next });
}

/**
 * Facebook and Instagram: start the channel's poster for an approved, queued item, when the selected
 * project has its own keys file for that channel. The other channels have no poster: refused, the item
 * not touched. Nothing is started on a refusal.
 */
function trigger(req: Request, b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (!isQueueId(b.id)) return bad("invalid id");
  const item = readItem(b.id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (!hasKeys(req, c)) return bad(`${CHANNEL_LABEL[c]} is not connected: approved posts wait in the queue`, 409);
  if (!isPosted(c)) return bad(`posting to ${CHANNEL_LABEL[c]} is not built yet: approved posts wait in the queue`, 409);
  if (item.status !== "queued") return bad(`this post is ${item.status}, not queued`, 409);
  if (!item.approved) return bad("approve this post before posting it", 409);
  if (runAlive(c, brand)) return bad(`a ${CHANNEL_LABEL[c]} post of this project is going out right now, wait for it`, 409);
  // The author's own video (`_Video:_`) goes out as a Reel when no file was set on the item.
  const asset = hasAsset(item.asset) ? item.asset : item.attachVideo && attachVideoError(item.attachVideo) === null ? item.attachVideo : null;
  writeItem({ ...item, channel: c, asset, error: undefined }, brand);
  // Built from the validated id and the cookie's listed project only. The main project gets no --brand.
  spawnDetached(posterOf(c), ["--job", item.id, ...(brand ? ["--brand", brand] : [])], path.join(queueDir(c, brand), `${item.id}.log`));
  return NextResponse.json({ ok: true, started: true, id: item.id });
}

/** A failed Facebook or Instagram item goes back to the queue, still approved: the author checked the Page or the account first. */
function requeue(b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (!isPosted(c)) return bad(`only a failed Facebook or Instagram post goes back to the queue, not ${CHANNEL_LABEL[c]}`);
  if (!isQueueId(b.id)) return bad("invalid id");
  const item = readItem(b.id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "failed") return bad(`this post is ${item.status}: only a failed one goes back`, 409);
  const next: QueueItem = { ...item, channel: c, status: "queued", error: undefined };
  writeItem(next, brand);
  return NextResponse.json({ ok: true, item: next });
}

const posterOf = (c: PostedChannel) => path.join(loadConfig().resolved.repoRoot, "app", "scripts", POSTERS[c].script);

const URL_MAX = 2000;

/**
 * TikTok and Reddit, posted by hand: the author posted on the platform's own page and pastes the
 * post's address here. Only an approved, still queued item; marking it again adds nothing (409).
 *  - TikTok: any http(s) address; kind "video"; post id = the video id (`/video/<digits>`, "" when none).
 *  - Reddit: an https post address on reddit.com (www., old., new.) shaped /r/<sub>/comments/<id>/,
 *    in the item's own subreddit (an item queued with none takes the address's); post id = <id>;
 *    kind from the item's own file, "text" when it has none.
 * With a post id, the line replaces an earlier "I posted this" mark of the same option (lib/ledger.ts
 * collapse) instead of being dropped as its duplicate. The ledger is written FIRST: when it cannot
 * be, the item stays approved for a retry. The pick is recorded too, as "I posted this" does, so the
 * tab's cadence and posted badge follow. No request leaves the server.
 */
function posted(req: Request, b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (c !== "tiktok" && c !== "reddit") return bad(`marking a post as posted by hand is for TikTok and Reddit only, not ${CHANNEL_LABEL[c]}`);
  if (!isQueueId(b.id)) return bad("invalid id");
  const url = typeof b.url === "string" ? b.url.trim() : "";
  let postId = "";
  let subreddit: string | undefined;
  if (c === "tiktok") {
    if (!url || url.length > URL_MAX || !httpUrl(url)) return bad("paste the address of the TikTok post (http or https)");
    postId = /\/video\/(\d{1,30})(?:[/?#]|$)/.exec(url)?.[1] ?? "";
  } else {
    const post = url.length > URL_MAX ? null : redditPostOf(url);
    if (!post) return bad("paste the Reddit post's address from the browser bar: https://www.reddit.com/r/<subreddit>/comments/<id>/...");
    postId = post.id;
    subreddit = post.subreddit;
  }
  const item = readItem(b.id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (item.status === "posted") return bad("this post is already marked as posted", 409);
  if (item.status !== "queued" || !item.approved) return bad("approve this post before marking it as posted", 409);
  if (c === "reddit" && item.subreddit && item.subreddit.toLowerCase() !== subreddit!.toLowerCase())
    return bad(`that post is in r/${subreddit}, but this draft targets r/${item.subreddit}`);
  const at = new Date().toISOString();
  const project = brandFromRequest(req);
  const ledger = appendLedger(loadConfig().resolved.draftsDir, {
    at,
    brand: project,
    channel: c,
    account: accountName(getBrand(project)?.accounts[c]),
    postId,
    url,
    draft: item.draft,
    option: item.option,
    kind: c === "tiktok" ? "video" : kindOf(typeof item.asset === "string" ? item.asset : item.attachVideo),
    cost: null,
  });
  if (ledger === "error") return bad("the post could not be recorded in the ledger (see the server log): nothing changed, try again", 500);
  const next: QueueItem = { ...item, channel: c, status: "posted", postedAt: at, url, ...(c === "reddit" && !item.subreddit ? { subreddit } : {}) };
  writeItem(next, brand);
  // The post is out and recorded: a picks log that cannot be written is reported, never a failed mark.
  try {
    recordPick({ date: item.draft, option: item.option, pillar: item.pillar ?? "", topic: item.topic, companyPost: item.text, channel: c, brand });
  } catch (e) {
    console.error(`queue: ${CHANNEL_LABEL[c]} post ${item.id} marked posted, but its pick could not be recorded (${(e as Error)?.message ?? e})`);
  }
  // "duplicate": this option was already in the ledger (an earlier hand mark with no post id in the address).
  return NextResponse.json({ ok: true, item: next, ledger });
}

// --- Reddit: a note per subreddit, and when the project last posted there ---

/** The project's notes, `<project's reddit folder>/.subreddits.json`: { "<lowercase name>": "note" }. */
const notesPath = (brand?: string) => path.join(channelDir("reddit", brand), ".subreddits.json");

function readNotes(brand?: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  try {
    const raw = JSON.parse(fs.readFileSync(notesPath(brand), "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw))
      for (const [k, v] of Object.entries(raw)) {
        const name = subredditName(k);
        if (name && typeof v === "string" && v) out[name.toLowerCase()] = v;
      }
  } catch {
    /* no notes yet, or a file edited by hand into something unreadable: no notes */
  }
  return out;
}

/** POST {channel: "reddit", action: "note", subreddit, note}: saves (an empty note clears) the project's note. */
function saveNote(b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (c !== "reddit") return bad(`subreddit notes are for Reddit only, not ${CHANNEL_LABEL[c]}`);
  const name = subredditName(b.subreddit);
  if (!name) return bad("the subreddit is 3 to 21 letters, digits or underscores (r/ is optional)");
  if (b.note !== undefined && typeof b.note !== "string") return bad("the note is text");
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if ([...note].length > NOTE_MAX) return bad(`the note is over ${NOTE_MAX} characters: keep the rule and the last post short`);
  const notes = readNotes(brand);
  const key = name.toLowerCase();
  if (note) notes[key] = note;
  else delete notes[key];
  const file = notesPath(brand);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(notes, null, 2) + "\n");
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    console.error(`queue: the note for r/${key} could not be saved (${(e as Error)?.message ?? e})`);
    return bad("the note could not be saved (see the server log): nothing changed, try again", 500);
  }
  return NextResponse.json({ ok: true, subreddit: key, note });
}

/**
 * GET ?channel=reddit's `subreddits`: one entry per subreddit with a note or targeted by one of the
 * project's items, keyed by its lowercase name. The last post and the 7-day flag come from the
 * Reddit lines in the ledger (by the address's subreddit) of that project, or of its Reddit account
 * under any project.
 */
function subredditsView(req: Request, items: QueueItem[], brand?: string) {
  const notes = readNotes(brand);
  const keys = new Set(Object.keys(notes));
  for (const i of items) {
    const name = subredditName(i.subreddit);
    if (name) keys.add(name.toLowerCase());
  }
  const lines = keys.size ? readLedger(loadConfig().resolved.draftsDir) : [];
  const project = brandFromRequest(req);
  const account = accountName(getBrand(project)?.accounts.reddit);
  const now = new Date();
  const out: Record<string, { note: string; lastPostedAt: string | null; recent: boolean }> = Object.create(null);
  for (const k of [...keys].sort()) {
    out[k] = {
      note: Object.hasOwn(notes, k) ? notes[k] : "",
      lastPostedAt: lastRedditPostAt(lines, project, k, account),
      recent: postedRecently(lines, project, k, now, account),
    };
  }
  return out;
}

export async function DELETE(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const c = channelOf(req);
  if (c instanceof NextResponse) return c;
  const brand = brandArg(req);
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!isQueueId(id)) return bad("invalid id");
  const item = readItem(id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued" && item.status !== "failed") return bad("only a queued or failed post can be removed", 409);
  fs.unlinkSync(itemPath(id, c, brand));
  return NextResponse.json({ ok: true });
}
