import { NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { brandArg, brandFromRequest, keysFileFor } from "@/lib/brands";
import { blockCrossSite, refuseManaged, refuseNotPlanned } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { parseDraft } from "@/lib/draftParser";
import { channelDir } from "@/lib/channel";
import { CHANNEL_LABEL, isQueueChannel, type QueueOnlyChannel } from "@/lib/channelMeta";
import { mediaProblem, textProblem, titleProblem } from "@/lib/channelRules";
import { attachVideoError, imagesFor, isQueueId, itemPath, listQueue, readItem, writeItem, type QueueItem } from "@/lib/linkedinQueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The one queue for the channels that have no poster yet: Facebook, Instagram and Reddit
// (lib/channelMeta.ts QUEUE_CHANNELS). LinkedIn and X keep /api/linkedin and /api/x-queue.
// Items live in `<channel dir>/.queue/` of the selected project (the `shippost-brand` cookie).
// Nothing here posts and nothing here starts a process:
//  - GET ?channel=c lists the items and whether the project has a keys file for c (never its content);
//  - POST {channel, date, option, text} adds a "queued" item from that channel's own draft;
//  - POST {channel, action: "approve", id, approved?} approves (or un-approves) a queued item;
//  - POST {channel, action: "trigger", id} is refused: nothing is posted on these channels yet;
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
  return isQueueChannel(c) ? c : bad("unknown channel: one of facebook, instagram, reddit");
}

/** A keys file for this project and channel exists. Its content is never read here. */
const hasKeys = (req: Request, c: QueueOnlyChannel) => fs.existsSync(keysFileFor(brandFromRequest(req), c));

/** An image or a video goes with the post: the one picked, the author's own (`_Video:_`), or a candidate on disk. */
function hasMedia(item: QueueItem, c: QueueOnlyChannel, brand?: string): boolean {
  if (item.asset) return true;
  if (item.attachVideo && attachVideoError(item.attachVideo) === null) return true;
  return imagesFor(item.id, c, brand).length > 0;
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

export async function GET(req: Request) {
  const c = channelOf(req);
  if (c instanceof NextResponse) return c;
  const brand = brandArg(req);
  return NextResponse.json({
    items: listQueue(c, brand).map((i) => ({ ...i, media: hasMedia(i, c, brand) })),
    hasKeys: hasKeys(req, c),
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
  if (b.action === "approve") return approve(b, c, brand);
  if (b.action === "trigger") return trigger(req, b, c, brand);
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

  const title = c === "reddit" ? opt.topic.trim() : undefined;
  const badTitle = title === undefined ? null : titleProblem(c, title);
  if (badTitle) return bad(badTitle);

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
    // The author's own video (`_Video:_`), the same source LinkedIn uses. Read at approval, never copied.
    ...(opt.video && attachVideoError(opt.video) === null ? { attachVideo: opt.video } : {}),
    status: "queued",
    createdAt: new Date().toISOString(),
  };
  writeItem(item, brand);
  return NextResponse.json({ ok: true, item });
}

/** Approve (or un-approve with approved: false). Instagram refuses a post with no image or video here, not at posting. */
function approve(b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (!isQueueId(b.id)) return bad("invalid id");
  const item = readItem(b.id, c, brand);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued") return bad(`this post is ${item.status}, not queued`, 409);
  const approving = b.approved !== false;
  const next: QueueItem = { ...item, channel: c, approved: approving };
  if (approving) {
    // A `_Video:_` line added to the option after queueing counts: re-read from the draft.
    if (!hasMedia(next, c, brand)) {
      const video = optionOf(c, brand, item.draft, item.option)?.video;
      if (video && attachVideoError(video) === null) next.attachVideo = video;
    }
    const missing = mediaProblem(c, hasMedia(next, c, brand));
    if (missing) return bad(missing);
  }
  writeItem(next, brand);
  return NextResponse.json({ ok: true, item: next });
}

/** No poster exists for these channels: a post never goes out from here, with or without keys. The item is not touched. */
function trigger(req: Request, b: Record<string, unknown>, c: QueueOnlyChannel, brand?: string) {
  if (!isQueueId(b.id)) return bad("invalid id");
  if (!readItem(b.id, c, brand)) return bad("no such queue item", 404);
  if (!hasKeys(req, c)) return bad(`${CHANNEL_LABEL[c]} is not connected: approved posts wait in the queue`, 409);
  return bad(`posting to ${CHANNEL_LABEL[c]} is not built yet: approved posts wait in the queue`, 409);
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
