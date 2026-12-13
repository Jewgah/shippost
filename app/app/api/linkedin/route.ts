import { NextResponse } from "next/server";
import { brandArg } from "@/lib/brands";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "@/lib/config";
import { blockCrossSite, refuseManaged, refuseNotPlanned, refuseOtherProject } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { parseDraft } from "@/lib/draftParser";
import { defaultComment, defaultPageComment } from "@/lib/firstComment";
import { cardByGif, cardGif, findCard } from "@/lib/commentCards";
import { recordPick } from "@/lib/voice";
import { appendVoiceEdit } from "@/scripts/voice-examples.mjs";
import { STALE_MS } from "@/lib/runLock";
import { comfyBaseUrl } from "@/lib/comfy";
import { spawnDetached } from "@/lib/spawnDetached";
import { startVideo, videoBusy } from "@/lib/videoStart";
import {
  attachVideo,
  attachVideoError,
  cardPath,
  cardsFor,
  imagesFor,
  isQueueId,
  itemPath,
  listQueue,
  nextQueued,
  queueDir,
  readItem,
  readRenderState,
  variantImagePath,
  writeItem,
  type QueueItem,
} from "@/lib/linkedinQueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The manual LinkedIn post queue (see lib/linkedinQueue.ts). Nothing here is scheduled:
//  - POST {date, option, mode, text, repost} adds an item and starts its 3 image renders;
//  - POST {action: "trigger", id, image} posts the NEXT item, and only that one;
//  - POST {action: "cards", id, page?, author?} picks the comment cards (lib/commentCards.ts), "" removes one;
//  - POST {action: "text", id} re-reads a queued or failed profile post's text from its draft (after an edit);
//  - POST {action: "approve", id, autoVideo: true} (and an add with approved + autoVideo) also
//    starts the option's video when it has none (lib/videoStart.ts), queued behind a running one;
//  - GET lists the queue, and records a pick for every item that has been posted since.

const validOption = (n: number) => Number.isInteger(n) && n >= 1 && n <= 99;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** The LinkedIn runner holds `.linkedin/.lock` for a whole run (a login window, a post, a repost). */
function runnerBusy(): boolean {
  try {
    return Date.now() - fs.statSync(path.join(queueDir(), ".lock")).mtimeMs < STALE_MS;
  } catch {
    return false;
  }
}
const BUSY = "the LinkedIn browser is already open (a login, a post or a repost): wait for it to close";

function renderingNow(): boolean {
  try {
    return Date.now() - fs.statSync(path.join(loadConfig().resolved.draftsDir, ".rendering")).mtimeMs < STALE_MS;
  } catch {
    return false;
  }
}

/**
 * The runner sets "posting" only AFTER taking its `.linkedin/.lock` and settles the status before
 * releasing it, so "posting" with no fresh lock means the run died (killed, machine restarted).
 * Left alone it would block every trigger forever, and only a queued or failed item can be
 * removed, so it is marked failed instead. It may or may not have gone out: the message says so.
 */
function settleDeadRuns(items: QueueItem[]): void {
  let alive = false;
  try {
    alive = Date.now() - fs.statSync(path.join(queueDir(), ".lock")).mtimeMs < STALE_MS;
  } catch {
    /* no lock: no run */
  }
  if (alive) return;
  for (const item of items) {
    if (item.status !== "posting") continue;
    item.status = "failed";
    item.error = "the posting run stopped before finishing: check LinkedIn before adding this post again";
    writeItem(item);
  }
}

// Another project (lib/brands.ts) lists its own queue; posting for it arrives with its poster.
function brandQueue(brand: string, q: URLSearchParams) {
  const date = q.get("date");
  const option = Number(q.get("option"));
  const items = listQueue("linkedin", brand).filter((i) => q.get("date") === null || (i.draft === date && i.option === option));
  return NextResponse.json({
    items: items.map((i) => ({ ...i, position: null, images: [], cards: { post: false, repost: false }, render: null })),
    nextId: null,
    rendering: false,
    hasCompanyPage: false,
  });
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const managed = refuseManaged(req);
  if (managed) return managed;

  let b: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") b = parsed as Record<string, unknown>;
  } catch {
    /* validated below */
  }
  // A project that marked LinkedIn not planned: nothing is added, approved or posted, whichever
  // project it is (before refuseOtherProject, so the reason given is this one). The login and an
  // un-approve stay open.
  if (b.action !== "login" && !(b.action === "approve" && b.approved === false)) {
    const notPlanned = refuseNotPlanned(req, "linkedin");
    if (notPlanned) return notPlanned;
  }
  const other = refuseOtherProject(req);
  if (other) return other;
  if (b.action === "login") return login();
  if (b.action === "mode") return switchMode(b);
  if (b.action === "requeue") return requeue(b);
  if (b.action === "followups") return followups(b);
  if (b.action === "approve") return approve(b);
  if (b.action === "cards") return pickCards(b);
  if (b.action === "text") return syncText(b);
  return b.action === "trigger" ? trigger(b) : addToQueue(b);
}

// "Log in to LinkedIn": opens the poster's own browser on the LinkedIn login page, for the user to
// log in by hand (5 min). The session is kept in ~/.shippost/linkedin-profile; no password is stored.
function login() {
  if (listQueue().some((i) => i.status === "posting")) return bad("a post is going out right now, wait for it", 409);
  // Without this the runner would exit on the lock and the page would claim a window opened.
  if (runnerBusy()) return bad(BUSY, 409);
  const { repoRoot } = loadConfig().resolved;
  spawnDetached(path.join(repoRoot, "app", "scripts", "linkedin-post.mjs"), ["--login"], path.join(queueDir(), "login.log"));
  return NextResponse.json({ ok: true, started: true });
}

async function addToQueue(b: Record<string, unknown>) {
  const date = typeof b.date === "string" ? b.date : "";
  const option = Number(b.option);
  const mode = b.mode === "company" ? "company" : b.mode === "personal" ? "personal" : null;
  const text = typeof b.text === "string" ? b.text.trim() : "";
  const repost = typeof b.repost === "string" ? b.repost.trim() : "";
  const comment = typeof b.comment === "string" ? b.comment.trim() : "";
  const pageComment = typeof b.pageComment === "string" ? b.pageComment.trim() : "";

  if (!isDraftId(date) || !validOption(option)) return bad("invalid draft or option");
  if (!mode) return bad("mode must be personal or company");
  if (!text || text.length > 3000) return bad("post text must be 1-3000 characters");
  if (repost.length > 3000) return bad("repost caption is over 3000 characters");
  if (comment.length > 1250 || pageComment.length > 1250) return bad("a first comment is over 1250 characters (LinkedIn's comment limit)");
  const picked = pickedCards(b);
  if ("error" in picked) return bad(picked.error);

  const c = loadConfig();
  if (mode === "company" && !c.brand.linkedinPageUrl)
    return bad("set brand.linkedinPageUrl in config.json to post as the company");

  let md: string;
  try {
    md = fs.readFileSync(path.join(c.resolved.draftsDir, `${date}.md`), "utf8");
  } catch {
    return bad("draft not found", 404);
  }
  const opt = parseDraft(md).options.find((o) => o.n === option);
  if (!opt) return bad("that option is not in the draft", 404);
  // The option (or its batch) declares the author's own video: checked before anything is written,
  // so a bad path is a clear refusal, not a queued post missing its video.
  if (opt.video) {
    const err = attachVideoError(opt.video);
    if (err) return bad(`${err} (fix the _Video:_ line in the draft)`);
  }

  const id = `${date}-o${option}-${crypto.randomBytes(3).toString("hex")}`;
  const item: QueueItem = {
    id,
    draft: date,
    option,
    topic: opt.topic,
    pillar: opt.pillar,
    mode,
    text,
    repost: mode === "company" ? repost : "",
    comment,
    pageComment: mode === "company" ? pageComment : "",
    status: "queued",
    ...picked.fields,
    ...(b.approved === true ? { approved: true } : {}),
    createdAt: new Date().toISOString(),
    ...(opt.video ? { attachVideo: opt.video } : {}),
  };
  if (opt.video) {
    try {
      attachVideo(id, opt.video);
    } catch (e) {
      return bad(`couldn't copy the video: ${(e as Error).message}`, 500);
    }
  }
  writeItem(item);
  // The text the author sends vs the draft's: a hand edit, kept as a voice example (only when it differs).
  if (mode === "personal") appendVoiceEdit(c.resolved.draftsDir, { draft: date, option, before: opt.companyPost, after: text });

  // Adding is the deliberate click that may start ComfyUI, like "Render image". The URL is
  // resolved here and passed down so the renderer probes the same engine this app would.
  spawnDetached(
    path.join(c.resolved.repoRoot, "engine", "render-variants.mjs"),
    ["--job", id],
    path.join(queueDir(), `${id}.render.log`),
    { ...process.env, SHIPPOST_COMFY_URL: comfyBaseUrl() }
  );
  const video = b.approved === true && b.autoVideo === true ? autoVideo(date, opt) : null;
  return NextResponse.json({ ok: true, item, video });
}

/**
 * Re-read a queued profile post's text from its draft. The queue keeps the text an item was created
 * with, so without this a post edited after "Approve" would go out with its old wording. Comments,
 * cards and the approval stay as they are.
 */
function syncText(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  // A failed item too: approved again, the scheduler requeues it and posts its stored text.
  if (item.status !== "queued" && item.status !== "failed") return bad(`this post is ${item.status}, not queued or failed`, 409);
  if (item.mode !== "personal") return bad("only a post on your profile is refreshed from its draft", 409);
  let md: string;
  try {
    md = fs.readFileSync(path.join(loadConfig().resolved.draftsDir, `${item.draft}.md`), "utf8");
  } catch {
    return bad("the draft is gone", 404);
  }
  const text = parseDraft(md).options.find((o) => o.n === item.option)?.companyPost.trim() ?? "";
  if (!text || text.length > 3000) return bad("the draft's post text must be 1-3000 characters");
  writeItem({ ...item, text });
  return NextResponse.json({ ok: true, item: readItem(id) });
}

/**
 * Switch a queued item between "personal" (the post on the author's profile) and "company" (the
 * page post, then a repost with its caption on the profile): the texts and comments are re-read
 * from the draft option, the rendered candidates stay. Company needs the option's page version
 * (section D) and a repost caption (B): "Generate for company" on the draft writes both.
 */
function switchMode(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  const mode = b.mode === "company" ? "company" : b.mode === "personal" ? "personal" : null;
  if (!mode) return bad("mode must be personal or company");
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued") return bad(`this post is ${item.status}, not queued`, 409);
  const c = loadConfig();
  if (mode === "company" && !c.brand.linkedinPageUrl) return bad("set brand.linkedinPageUrl in config.json to post as the company");
  let md: string;
  try {
    md = fs.readFileSync(path.join(c.resolved.draftsDir, `${item.draft}.md`), "utf8");
  } catch {
    return bad("the draft is gone", 404);
  }
  const opt = parseDraft(md).options.find((o) => o.n === item.option);
  if (!opt) return bad("that option is no longer in the draft", 404);
  const links = { siteUrl: c.brand.siteUrl, landingUrl: c.brand.landingUrl, companyUrl: c.brand.companyUrl };
  // A picked card keeps its own line, so its GIF never goes out under another app's link.
  const pageText = cardByGif(item.pageCard)?.text;
  const authorText = cardByGif(item.authorCard)?.text;
  if (mode === "company") {
    // needsCompany: the queue card offers its own "Generate for company" button on this answer.
    if (!opt.companyPage.trim()) return NextResponse.json({ error: "this option has no company-page version yet", needsCompany: true }, { status: 409 });
    writeItem({ ...item, mode, text: opt.companyPage, repost: opt.repostCaption, comment: authorText ?? defaultComment(opt, "company", links), pageComment: pageText ?? defaultPageComment(links) });
  } else {
    writeItem({ ...item, mode, text: opt.companyPost, repost: "", comment: authorText ?? defaultComment(opt, "personal", links), pageComment: "" });
  }
  return NextResponse.json({ ok: true, item: readItem(id) });
}

/**
 * Put a posted or failed item back in the queue, keeping its rendered candidates. For a posted
 * item this means posting it AGAIN: the user deletes the LinkedIn post first (the card says so).
 */
function requeue(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "posted" && item.status !== "failed") return bad(`this post is ${item.status}: only a posted or failed one goes back`, 409);
  const { urn, postedAt, startedAt, commented, reposted, repostCommented, repostUrn, error, asset, postCard, repostCard, ...rest } = item as QueueItem & Record<string, unknown>;
  void [urn, postedAt, startedAt, commented, reposted, repostCommented, repostUrn, error, asset, postCard, repostCard];
  writeItem({ ...(rest as QueueItem), status: "queued" });
  return NextResponse.json({ ok: true, item: readItem(id) });
}

/** Run only the follow-ups still missing on a posted item (repost, comments): never posts again. */
function followups(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "posted" || !item.urn) return bad("only a posted item has follow-ups to finish", 409);
  if (runnerBusy()) return bad(BUSY, 409);
  const { repoRoot } = loadConfig().resolved;
  spawnDetached(path.join(repoRoot, "app", "scripts", "linkedin-post.mjs"), ["--followups", id], path.join(queueDir(), `${id}.log`));
  return NextResponse.json({ ok: true, started: true, id });
}

/** Approve (or un-approve) a queued item for the scheduler. Nothing is posted without this flag. */
function approve(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued" && item.status !== "failed") return bad(`this post is ${item.status}`, 409);
  const approving = b.approved !== false;
  writeItem({ ...item, approved: approving });
  let video: "started" | "queued" | null = null;
  if (approving && b.autoVideo === true) {
    let opt: ReturnType<typeof parseDraft>["options"][number] | undefined;
    try {
      opt = parseDraft(fs.readFileSync(path.join(loadConfig().resolved.draftsDir, `${item.draft}.md`), "utf8")).options.find((o) => o.n === item.option);
    } catch {
      /* the draft is gone: approve without a video */
    }
    if (opt) video = autoVideo(item.draft, opt);
  }
  return NextResponse.json({ ok: true, video });
}

/**
 * The board's Approve (`autoVideo: true`) makes the post's video when it has none, so no approved
 * post goes out bare. "Post now" never sends the flag: its post is already gone.
 */
function autoVideo(draft: string, opt: { n: number; video?: string }): "started" | "queued" | null {
  if (opt.video || videoBusy(draft, opt.n)) return null;
  return startVideo(draft, opt.n);
}

/**
 * The `page` / `author` card ids of a request, checked against the catalog. A slot not sent is left
 * out (the item keeps what it has); an id the catalog does not hold is an error, so nothing is written.
 */
function pickedCards(b: Record<string, unknown>): { fields: Partial<QueueItem> } | { error: string } {
  const fields: Partial<QueueItem> = {};
  for (const [slot, field, textField] of [["page", "pageCard", "pageComment"], ["author", "authorCard", "comment"]] as const) {
    if (b[slot] === undefined || b[slot] === null) continue;
    // "" takes the card off: no GIF and no comment line for that slot (the board's second click on a card).
    if (b[slot] === "") {
      fields[field] = undefined;
      fields[textField] = "";
      continue;
    }
    const card = findCard(b[slot]);
    if (!card) return { error: `unknown comment card: ${String(b[slot]).slice(0, 60)}` };
    fields[field] = cardGif(card.id);
    fields[textField] = card.text;
  }
  return { fields };
}

/** Pick the comment cards of an item: the card's GIF and its comment line, per slot. Not while it posts. */
function pickCards(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  const picked = pickedCards(b);
  if ("error" in picked) return bad(picked.error);
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  if (item.status === "posting") return bad("this post is going out right now: its comments can no longer change", 409);
  writeItem({ ...item, ...picked.fields });
  return NextResponse.json({ ok: true, item: readItem(id) });
}

async function trigger(b: Record<string, unknown>) {
  const id = b.id;
  if (!isQueueId(id)) return bad("invalid id");
  // "auto": your video, else the first rendered image, else none (what the scheduler picks).
  const auto = b.image === "auto" && isQueueId(id) ? imagesFor(id) : null;
  const image = auto ? (auto.includes(5) ? 5 : auto.includes(1) ? 1 : null) : b.image === null || b.image === undefined ? null : Number(b.image);
  if (image !== null && !(Number.isInteger(image) && image >= 1 && image <= 5))
    return bad("image must be 1, 2, 3, 4 (the clip), 5 (your video) or null");

  const items = listQueue();
  settleDeadRuns(items);
  const item = items.find((i) => i.id === id);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued") return bad(`this post is ${item.status}, not queued`, 409);
  if (items.some((i) => i.status === "posting")) return bad("a post is being published right now, wait for it", 409);
  // Any queued post can go out, in any order (Jordan, 2026-10-14: "this queue is limiting").
  // Renders never block a post (Jordan's call, 2026-10-14): it goes out as soon as the image it
  // uses exists (checked below), or with no image when that was picked. Posting while a render
  // runs is slower (chromium + a resident ~20 GB flux model swap the machine), never wrong.
  // A held lock means the spawned runner would exit at once and the item would silently stay queued.
  if (runnerBusy()) return bad(BUSY, 409);

  // The asset path is BUILT here from the validated id and integer, never taken from the client.
  let asset: string | null = null;
  if (image !== null) {
    asset = variantImagePath(id, image);
    if (!fs.existsSync(asset)) return bad("that image does not exist (yet)");
  }
  // A picked card (board) wins; else the clip's cards ride along when it produced them, the logo card
  // as the page's signature and the takeaway card under the author's comment (on the repost, or on a
  // personal post). Each slot falls back on its own; no card at all means a text-only comment.
  const cards = cardsFor(id);
  const card = (kind: "post" | "repost") => (cards[kind] ? cardPath(id, kind) : null);
  const company = item.mode === "company";
  writeItem({
    ...item,
    asset,
    postCard: company ? item.pageCard ?? card("post") : item.authorCard ?? card("repost"),
    repostCard: company ? item.authorCard ?? card("repost") : null,
    error: undefined,
  });

  const { repoRoot } = loadConfig().resolved;
  spawnDetached(path.join(repoRoot, "app", "scripts", "linkedin-post.mjs"), ["--job", id], path.join(queueDir(), `${id}.log`));
  return NextResponse.json({ ok: true, started: true, id });
}

/**
 * The queue, oldest first, each item with its candidate images and render progress.
 * `?date&option` narrows it to one option (the card). Posted items are recorded as picks here,
 * the first time the app sees them, so the cadence bar and the voice corpus learn about a post
 * even when the page was closed while it went out.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const brand = brandArg(req);
  if (brand) return brandQueue(brand, q);
  const date = q.get("date");
  const optionParam = q.get("option");

  let items = listQueue();
  settleDeadRuns(items);
  // Not while the runner works: a post whose follow-ups fail is deleted and requeued before the
  // runner exits, and must never reach the picks log or the voice corpus (2026-12-06).
  const busy = runnerBusy();
  for (const item of items) {
    // `error` on a posted item = half posted: it is rolled back, never counted as published.
    if (busy || item.status !== "posted" || item.picked || item.error) continue;
    // Marked first: a crash between the two would at worst miss one pick, never record it twice.
    writeItem({ ...item, picked: true });
    item.picked = true;
    recordPick({
      date: item.draft,
      option: item.option,
      pillar: item.pillar ?? "",
      topic: item.topic ?? "",
      companyPost: item.text,
      repostCaption: item.repost,
    });
  }

  if (date !== null || optionParam !== null) {
    const option = Number(optionParam);
    if (!date || !isDraftId(date) || !validOption(option)) return bad("invalid draft or option");
    const next = nextQueued(items);
    const position = new Map(items.filter((i) => i.status === "queued").map((i, n) => [i.id, n + 1]));
    items = items.filter((i) => i.draft === date && i.option === option);
    return NextResponse.json({
      items: items.map((i) => ({ ...i, position: position.get(i.id) ?? null, images: imagesFor(i.id), cards: cardsFor(i.id), render: readRenderState(i.id) })),
      nextId: next?.id ?? null,
    });
  }

  return NextResponse.json({
    items: items.map((i) => ({ ...i, images: imagesFor(i.id), cards: cardsFor(i.id), render: readRenderState(i.id) })),
    nextId: nextQueued(items)?.id ?? null,
    rendering: renderingNow(),
    hasCompanyPage: Boolean(loadConfig().brand.linkedinPageUrl),
  });
}

// Remove an item that was never posted (queued, or a post that failed before going out). Its
// images stay in .visuals.
export async function DELETE(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const other = refuseOtherProject(req);
  if (other) return other;
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!isQueueId(id)) return bad("invalid id");
  const item = readItem(id);
  if (!item) return bad("no such queue item", 404);
  if (item.status !== "queued" && item.status !== "failed") return bad("only a queued or failed post can be removed", 409);
  fs.unlinkSync(itemPath(id));
  return NextResponse.json({ ok: true });
}
