#!/usr/bin/env node
/**
 * ig-post.mjs - publish ONE queued Instagram item of one project to that project's Instagram
 * professional account (business or creator, linked to the project's Facebook Page).
 *
 * Usage (from the repo root):
 *   node app/scripts/ig-post.mjs --job <id> [--brand <project id>]   post one queued item now
 *
 * POST /api/queue {channel: "instagram", action: "trigger", id} (the Post button of the Instagram queue,
 * or the Tue/Thu slot of app/scripts/post-next.mjs) spawns this for an approved, queued item. No `--brand`, `--brand <main id>`
 * or `--brand main` is the main project; any other id is that project (fb-post.mjs resolveProject).
 *
 * Where things are (lib/brands.ts keysFileFor and lib/linkedinQueue.ts queueDir):
 *  - the item: <draftsDir>/instagram/.queue/<id>.json for the main project,
 *    <draftsDir>/brands/<project>/instagram/.queue/<id>.json for any other;
 *  - the keys: ~/.shippost/keys/<project>/instagram.json, `{igUserId, accessToken}`, for EVERY project,
 *    the main one included. facebook.json is never read: a project with no instagram.json of its own
 *    posts nothing, and another project's file never stands in for it.
 * The token is never printed, logged, written into an item or the ledger, nor put in a URL that is
 * printed: it travels in the POST bodies, the GET queries, and the upload's Authorization header.
 *
 * What gets posted (the item's `asset` decides; checked BEFORE any request):
 *  - one https address ending in .jpg/.jpeg: an image post;
 *  - a list of 2 to 20 such addresses: a carousel, in that order (a list of one is an image post);
 *  - a local .mp4 file: a Reel, its bytes sent through the resumable upload.
 * Anything else (a local image, a .png address, a local file inside a list, no file) is refused and the
 * item stays queued: Instagram fetches images itself from a public server. This poster uploads no image:
 * approval does, when config.json instagram.imageBucket is set (app/scripts/ig-image.mjs). The image's
 * own host is never fetched from here.
 *
 * The flow: GET /{ig}/content_publishing_limit (refused when quota_usage >= config.quota_total), one
 * container (POST /{ig}/media; a carousel first makes one is_carousel_item container per image), for a
 * Reel the bytes to rupload.facebook.com, GET /{container}?fields=status_code until FINISHED, then ONE
 * POST /{ig}/media_publish with creation_id, then GET /{media}?fields=permalink for the post's address.
 *
 * Meta pages read 2026-12-11 (examples on v27.0, host graph.facebook.com for the Facebook Login flavour):
 *  - developers.facebook.com/docs/instagram-platform/content-publishing/: POST /<IG_ID>/media with
 *    image_url; "JPEG is the only image format supported"; "the media must be hosted on a publicly
 *    accessible server"; carousel items `is_carousel_item=true`, then `media_type=CAROUSEL` with
 *    `children` "A comma separated list of up to 20 container IDs"; Reels `media_type=REELS`,
 *    `upload_type=resumable`, the upload to "https://rupload.facebook.com/ig-api-upload/<API_VERSION>/
 *    <IG_MEDIA_CONTAINER_ID>" with "Authorization: OAuth <ACCESS_TOKEN>", "offset: 0", "file_size",
 *    answering "success":true; GET /<IG_CONTAINER_ID>?fields=status_code, values EXPIRED, ERROR,
 *    FINISHED, IN_PROGRESS, PUBLISHED, "We recommend querying a container's status once per minute,
 *    for no more than 5 minutes"; POST /<IG_ID>/media_publish with `creation_id`, answering {"id"};
 *    the page gives both "limited to 100 API-published posts" and "limited to 50": the limit endpoint decides;
 *  - .../instagram-graph-api/reference/ig-user/media: caption "Maximum 2200 characters, 30 hashtags,
 *    and 20 @ tags"; JPEG, 8 MB, 4:5 to 1.91:1; Reels MOV or MP4, 3 s to 15 min, 300 MB; a resumable
 *    container answers {"id", "uri": "https://rupload.facebook.com/ig-api-upload/v27.0/<IG_CONTAINER_ID>"};
 *  - .../instagram-graph-api/reference/ig-user/content_publishing_limit: GET with `fields`,
 *    answers {"data": [{"quota_usage", "config": {"quota_total", "quota_duration"}}]};
 *  - .../instagram-graph-api/reference/ig-container: EXPIRED "not published within 24 hours", ERROR
 *    "failed to complete the publishing process", FINISHED "ready to be published";
 *  - .../instagram-graph-api/reference/ig-media: field `permalink`, "Permanent URL to the media".
 * ASSUMED: that a carousel's image children need no status read of their own (the page does not say;
 * only the carousel container is read), and that a list needs at least 2 entries to be a carousel.
 *
 * Status after a run:
 *  - posted: `postedAt`, `url`, `igId`, and ONE line in <draftsDir>/ledger.jsonl (app/lib/ledger.ts);
 *  - refused before media_publish (a bad file, the quota used, any Graph error on the limit, a
 *    container, the upload or a status read, or still IN_PROGRESS after the last read): back to queued
 *    with the error. Nothing can be public before media_publish, so the next run simply starts over;
 *  - a container whose status_code is ERROR, EXPIRED or PUBLISHED: failed, "check the account before
 *    retrying". media_publish is not sent;
 *  - media_publish answered 5xx or 408, not answered (network, timeout), or answered with no id: failed,
 *    "check the account before retrying, it may have gone out". It is never sent twice. A 4xx there
 *    (nothing published) goes back to queued with Instagram's message.
 * A failed or refused post writes no ledger line; a ledger that cannot be written never fails a post.
 *
 * Every HTTP call goes through the global `fetch`, to graph.facebook.com and rupload.facebook.com only.
 * Node >= 22.18 (it imports app/lib/ledger.ts through type stripping).
 *
 * Exit codes: 0 ok · 1 the post failed, was refused, or bad input · 2 no keys for this project ·
 * 3 another Instagram run of this project holds the lock.
 */
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lock, resolveProject } from './fb-post.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The version of the Meta pages' examples (read 2026-12-11). One constant: bump it here when Meta retires it.
const VERSION = 'v27.0';
const GRAPH = `https://graph.facebook.com/${VERSION}`;
const RUPLOAD_HOST = 'rupload.facebook.com';
const GRAPH_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
// Meta: once a minute, for at most 5 minutes. A COUNT of reads, so a short SHIPPOST_IG_POLL_MS ends fast.
const POLL_MS_DEFAULT = 60_000;
const STATUS_READS = 6;
export const CAPTION_MAX = 2200;
const CAROUSEL_MAX = 20;
const RETRY_HINT = 'check the account before retrying';
const JPEG_HELP =
  'Instagram needs a public JPEG address for every image (an https address ending in .jpg or .jpeg): unapprove and approve the post again with an image host set (README, Instagram), or put the image on a public server and write its address in the post';

const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const log = (...m) => console.log(new Date().toISOString(), ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadConfig() {
  const file = process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function pollMs() {
  const n = Number(process.env.SHIPPOST_IG_POLL_MS);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 10 * 60_000) : POLL_MS_DEFAULT;
}

let ledgerLib;
const ledger = async () => (ledgerLib ??= await import(pathToFileURL(join(ROOT, 'app', 'lib', 'ledger.ts')).href));

// The token of this run: every message printed or saved is scrubbed of it.
let secret = '';
const scrub = (m) => {
  let s = String(m);
  if (secret) s = s.split(secret).join('[token]');
  return s;
};
const msgOf = (e) => scrub((e && e.message) || e);

export const keysFileOf = (projectId) => join(homedir(), '.shippost', 'keys', projectId, 'instagram.json');

/** `{igUserId, accessToken}` from the project's own instagram.json, or null when it is missing or incomplete. */
export function readKeys(projectId) {
  const file = keysFileOf(projectId);
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const igUserId = typeof raw?.igUserId === 'string' || typeof raw?.igUserId === 'number' ? String(raw.igUserId).trim() : '';
  const accessToken = typeof raw?.accessToken === 'string' ? raw.accessToken.trim() : '';
  if (!/^[0-9A-Za-z_.-]{1,100}$/.test(igUserId) || !accessToken) return null;
  secret = accessToken;
  try {
    if (statSync(file).mode & 0o077) console.error(`warning: ${file} is readable by other users: run chmod 600 on it`);
  } catch {
    /* read above, so it exists */
  }
  return { igUserId, accessToken };
}

const keysHelp = (projectId) =>
  `Instagram is not connected for project "${projectId}": write ~/.shippost/keys/${projectId}/instagram.json with igUserId and accessToken (see README, Facebook and Instagram posting)`;

/** Graph refused the request (HTTP error): carries the status. Never holds the token. */
class GraphHttpError extends Error {
  constructor(status, body) {
    const e = body?.error;
    const detail = typeof e?.message === 'string' && e.message ? e.message : typeof e === 'string' ? e : '';
    super(scrub(`Instagram answered HTTP ${status}${detail ? `: ${detail}` : ''}`));
    this.status = status;
  }
}
/** The request may have reached Meta, but no answer came back. */
class GraphNetworkError extends Error {}
/** The item is marked failed (the account must be looked at); every other error sends it back to queued. */
class FailedError extends Error {}

/** One request. Resolves the parsed JSON answer ({} for an empty one); throws GraphHttpError or GraphNetworkError. */
async function call(url, init, timeoutMs = GRAPH_TIMEOUT_MS) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new GraphNetworkError(scrub(`no answer from Instagram (${(e && e.message) || e})`));
  }
  let text = '';
  try {
    text = await res.text();
  } catch {
    /* an empty body */
  }
  let parsed = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  if (!res.ok) throw new GraphHttpError(res.status, parsed);
  return parsed;
}

const form = (fields) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});
const get = (path, fields, token) => call(`${GRAPH}/${path}?${new URLSearchParams({ ...fields, access_token: token })}`, { method: 'GET' });

/** An https address ending in .jpg or .jpeg (the path, a query string allowed), with no user:password. */
export function isPublicJpeg(v) {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password && /\.jpe?g$/i.test(u.pathname);
  } catch {
    return false;
  }
}

const nameOf = (v) => {
  const s = String(v ?? '');
  try {
    const u = new URL(s);
    return `${u.hostname}${u.pathname}`.slice(0, 120);
  } catch {
    return basename(s).slice(0, 120);
  }
};

/**
 * What the item's asset makes: `{kind: "image", urls: [url]}`, `{kind: "carousel", urls}` or
 * `{kind: "video", file}`. Throws (nothing sent) for anything Instagram is not sent.
 */
export function planOf(asset) {
  if (Array.isArray(asset)) {
    if (asset.length === 0) throw new Error(`this post has no image or video. ${JPEG_HELP}`);
    if (asset.length > CAROUSEL_MAX) throw new Error(`an Instagram carousel holds at most ${CAROUSEL_MAX} images, this post has ${asset.length}`);
    const badOne = asset.find((a) => !isPublicJpeg(a));
    if (badOne !== undefined) throw new Error(`${nameOf(badOne)} is not a public JPEG address. ${JPEG_HELP}`);
    const urls = asset.map((a) => a.trim());
    return urls.length === 1 ? { kind: 'image', urls } : { kind: 'carousel', urls };
  }
  if (!asset) throw new Error(`this post has no image or video. ${JPEG_HELP}, or add an .mp4 for a Reel`);
  const s = String(asset);
  if (isPublicJpeg(s)) return { kind: 'image', urls: [s.trim()] };
  let remote = false;
  try {
    remote = /^[a-z][a-z0-9+.-]*:$/i.test(new URL(s).protocol);
  } catch {
    remote = false;
  }
  if (!remote && extname(s).toLowerCase() === '.mp4') return { kind: 'video', file: s };
  if (extname(s).toLowerCase() === '.mp4') throw new Error(`a Reel is sent from a local .mp4 file, not an address: ${nameOf(s)}`);
  throw new Error(`${nameOf(s)} is not a public JPEG address. ${JPEG_HELP}`);
}

const HASHTAG_TAIL_RE = /(^|\s)((?:#[\p{L}\p{N}_]+\s*)+)$/u;
const cps = (s) => [...s];

/**
 * The caption cut to `max` characters (code points). Unchanged when it fits. Otherwise the start is
 * kept and cut with an ellipsis, and the hashtags that ended the text stay at the end (whole tags
 * dropped from the end only when they alone would not leave room for any text).
 */
export function fitCaption(text, max = CAPTION_MAX) {
  const t = String(text ?? '');
  if (cps(t).length <= max) return t;
  const m = HASHTAG_TAIL_RE.exec(t);
  let head = t;
  let sep = '';
  let tags = '';
  if (m) {
    const tagsAt = m.index + m[1].length;
    head = t.slice(0, tagsAt).trimEnd();
    sep = t.slice(head.length, tagsAt) || (head ? ' ' : '');
    tags = m[2].trimEnd();
  }
  let list = tags ? tags.split(/\s+/) : [];
  // The tags may take at most half the room: a caption of nothing but tags keeps the first ones.
  while (list.length && cps(sep + list.join(' ')).length > Math.floor(max / 2)) list = list.slice(0, -1);
  const tail = list.length ? sep + list.join(' ') : '';
  const room = max - cps(tail).length;
  const cut = cps(head).length > room ? cps(head).slice(0, Math.max(0, room - 1)).join('').trimEnd() + '…' : head;
  return cut + tail;
}

/** The upload address of a Reel: the `uri` the container returned when it is on rupload.facebook.com, else built from the container id. */
function uploadUrlOf(created, containerId) {
  try {
    const u = new URL(String(created?.uri ?? ''));
    if (u.protocol === 'https:' && u.hostname === RUPLOAD_HOST && u.pathname.endsWith(`/${containerId}`)) return u.href;
  } catch {
    /* none or not a URL */
  }
  return `https://${RUPLOAD_HOST}/ig-api-upload/${VERSION}/${encodeURIComponent(containerId)}`;
}

/** The post's address: the media's permalink when Instagram gives one on instagram.com, else the account's profile. Never throws. */
async function addressOf(mediaId, token, handle) {
  try {
    const r = await get(encodeURIComponent(mediaId), { fields: 'permalink' }, token);
    const u = new URL(String(r?.permalink ?? ''));
    if (u.protocol === 'https:' && (u.hostname === 'instagram.com' || u.hostname.endsWith('.instagram.com'))) return u.href;
  } catch {
    /* fall back below */
  }
  const h = String(handle ?? '').replace(/^@+/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(h) ? `https://www.instagram.com/${h}/` : 'https://www.instagram.com/';
}

/**
 * Publish one item. Resolves `{mediaId}`. A FailedError marks the item failed; any other throw sends it
 * back to queued (nothing published).
 */
async function publish(keys, plan, caption, buf) {
  const { igUserId, accessToken } = keys;
  const ig = encodeURIComponent(igUserId);
  const need = (v, what) => {
    if (v === undefined || v === null || v === '') throw new Error(`Instagram accepted the ${what} but returned no id`);
    return String(v);
  };

  // 1. The day's quota. Refused when used up; numbers missing: go on (Graph refuses an over-quota post itself).
  const lim = await get(`${ig}/content_publishing_limit`, { fields: 'config,quota_usage' }, accessToken);
  const row = Array.isArray(lim?.data) ? lim.data[0] : undefined;
  const num = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
  const used = num(row?.quota_usage);
  const total = num(row?.config?.quota_total);
  if (Number.isFinite(used) && Number.isFinite(total) && used >= total)
    throw new Error(`the Instagram publishing limit is used up (${used} of ${total} posts in 24 hours): nothing was sent, press Post again later`);

  // 2. The container to publish.
  let container;
  if (plan.kind === 'image') {
    const r = await call(`${GRAPH}/${ig}/media`, form({ image_url: plan.urls[0], caption, access_token: accessToken }));
    container = need(r?.id, 'image');
  } else if (plan.kind === 'carousel') {
    const children = [];
    for (const url of plan.urls) {
      const r = await call(`${GRAPH}/${ig}/media`, form({ image_url: url, is_carousel_item: 'true', access_token: accessToken }));
      children.push(need(r?.id, 'carousel image'));
    }
    const r = await call(`${GRAPH}/${ig}/media`, form({ media_type: 'CAROUSEL', children: children.join(','), caption, access_token: accessToken }));
    container = need(r?.id, 'carousel');
  } else {
    // A refused container (4xx) throws here, before anything is uploaded.
    const r = await call(`${GRAPH}/${ig}/media`, form({ media_type: 'REELS', upload_type: 'resumable', caption, access_token: accessToken }));
    container = need(r?.id, 'Reel');
    const up = await call(
      uploadUrlOf(r, container),
      {
        method: 'POST',
        headers: { authorization: `OAuth ${accessToken}`, offset: '0', file_size: String(buf.length), 'content-type': 'application/octet-stream' },
        body: buf,
      },
      UPLOAD_TIMEOUT_MS
    );
    if (up?.success === false) throw new Error('Instagram did not take the video upload');
  }

  // 3. Wait for FINISHED, a bounded number of reads.
  const wait = pollMs();
  let finished = false;
  for (let i = 0; i < STATUS_READS && !finished; i++) {
    if (i > 0) await sleep(wait);
    const s = await get(encodeURIComponent(container), { fields: 'status_code' }, accessToken);
    const code = String(s?.status_code ?? '');
    if (code === 'FINISHED') finished = true;
    else if (code === 'ERROR' || code === 'EXPIRED')
      throw new FailedError(`Instagram could not process the media (status ${code}): nothing was published, ${RETRY_HINT}`);
    else if (code === 'PUBLISHED')
      throw new FailedError(`Instagram says this media is already published (status PUBLISHED), so it was not sent again: ${RETRY_HINT}, it may have gone out`);
  }
  if (!finished) throw new Error(`Instagram was still processing the media after ${STATUS_READS} checks: nothing was published, press Post again later`);

  // 4. Publish, once.
  let pub;
  try {
    pub = await call(`${GRAPH}/${ig}/media_publish`, form({ creation_id: container, access_token: accessToken }));
  } catch (e) {
    const lost = e instanceof GraphNetworkError || (e instanceof GraphHttpError && (e.status >= 500 || e.status === 408));
    if (lost) throw new FailedError(`${e.message}: ${RETRY_HINT}, it may have gone out`);
    throw e;
  }
  const mediaId = pub?.id;
  if (mediaId === undefined || mediaId === null || mediaId === '')
    throw new FailedError(`Instagram accepted the publish but returned no id: ${RETRY_HINT}, it may have gone out`);
  return { mediaId: String(mediaId) };
}

/** One ledger line for a job that ended posted. Never throws: the post is out. */
async function recordLedger(draftsDir, project, item, kind, igAccount) {
  try {
    const lib = await ledger();
    const line = {
      at: item.postedAt,
      brand: project.id,
      channel: 'instagram',
      account: lib.accountName(igAccount),
      postId: item.igId,
      url: item.url,
      draft: typeof item.draft === 'string' ? item.draft : '',
      option: typeof item.option === 'number' ? item.option : Number(item.option) || 0,
      kind,
      cost: null,
    };
    if (lib.appendLedger(draftsDir, line) === 'added') log(`ledger: instagram ${kind}`);
  } catch (e) {
    console.error(scrub(`ledger: could not record the post (${(e && e.message) || e})`));
  }
}

async function postJob(queueDir, id, keys, draftsDir, project, igAccount) {
  const file = join(queueDir, `${id}.json`);
  const save = (item) => {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(item, null, 2));
    renameSync(tmp, file);
  };
  const item = JSON.parse(readFileSync(file, 'utf8'));
  if (item.status !== 'queued') {
    log(`item ${id} is ${item.status}, not queued: not posting it`);
    return 1;
  }
  // Local checks first: a bad or missing file sends nothing and leaves the item queued.
  let plan;
  let buf = null;
  try {
    plan = planOf(item.asset);
    if (plan.kind === 'video') {
      try {
        buf = readFileSync(plan.file);
      } catch {
        throw new Error(`the video to post is gone: ${basename(plan.file)}`);
      }
      if (buf.length === 0) throw new Error(`the video to post is empty: ${basename(plan.file)}`);
    }
  } catch (e) {
    save({ ...item, error: msgOf(e) });
    log(`job ${id}: nothing went out: ${msgOf(e)}`);
    return 1;
  }
  const caption = fitCaption(String(item.text ?? '').trim());

  delete item.error;
  item.status = 'posting';
  item.startedAt = new Date().toISOString();
  save(item);
  let mediaId;
  try {
    log(`job ${id}: posting a ${plan.kind} post to the Instagram account of project ${project.id}`);
    ({ mediaId } = await publish(keys, plan, caption, buf));
  } catch (e) {
    const failed = e instanceof FailedError;
    const msg = msgOf(e);
    save({ ...item, status: failed ? 'failed' : 'queued', error: msg });
    log(`job ${id}: ${failed ? 'failed' : 'nothing published'}: ${msg}`);
    return 1;
  }
  // Out: saved as posted before anything else can go wrong.
  const posted = { ...item, status: 'posted', postedAt: new Date().toISOString(), igId: mediaId, url: 'https://www.instagram.com/' };
  save(posted);
  posted.url = await addressOf(mediaId, keys.accessToken, igAccount?.handle ?? igAccount?.username);
  save(posted);
  log(`job ${id}: posted ${posted.url}`);
  await recordLedger(draftsDir, project, posted, plan.kind, igAccount);
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const cfg = loadConfig();
  const draftsDir = expandTilde(cfg?.output?.draftsDir || '~/Downloads/shippost-drafts');
  const lib = await ledger();
  const registryText = lib.readRegistryText();
  const brandFlag = argv.includes('--brand') ? flag('--brand') ?? '' : null;
  const project = resolveProject(brandFlag, registryText, cfg?.brand?.name, lib);
  if (!project) {
    console.error(`not a project id: ${String(brandFlag).slice(0, 60)}`);
    return 1;
  }
  const queueDir = project.main ? join(draftsDir, 'instagram', '.queue') : join(draftsDir, 'brands', project.id, 'instagram', '.queue');

  const id = flag('--job');
  if (!id || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || !existsSync(join(queueDir, `${id}.json`))) {
    console.error(id ? `no such Instagram queue item for project ${project.id}: ${id}` : 'usage: ig-post.mjs --job <id> [--brand <project id>]');
    return 1;
  }
  const keys = readKeys(project.id);
  if (!keys) {
    console.error(keysHelp(project.id));
    return 2;
  }
  // Lock BEFORE reading the item: two runs must never both see it "queued".
  const unlock = lock(queueDir);
  if (!unlock) {
    console.error('another Instagram post run of this project is in progress');
    return 3;
  }
  try {
    // This project's own registry entry: its Instagram account (the ledger's account name, the fallback address).
    const igAccount = lib.projectAccounts(registryText, project.id)?.instagram;
    return await postJob(queueDir, id, keys, draftsDir, project, igAccount);
  } finally {
    unlock();
  }
}

// Run only as a script: importing it (the tests) must not start a job.
const realPath = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) process.exit(await main());
