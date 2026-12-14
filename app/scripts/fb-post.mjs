#!/usr/bin/env node
/**
 * fb-post.mjs - publish ONE queued Facebook item of one project to that project's Facebook Page.
 *
 * Usage (from the repo root):
 *   node app/scripts/fb-post.mjs --job <id> [--brand <project id>]   post one queued item now
 *   node app/scripts/fb-post.mjs --check [--brand <project id>]      read the Page name once, print it
 *
 * POST /api/queue {channel: "facebook", action: "trigger", id} (the Post button of the Facebook queue,
 * or the Tue/Thu slot of app/scripts/post-next.mjs) spawns this for an approved, queued item. No `--brand`, `--brand <main id>`
 * or `--brand main` is the main project; any other id is that project.
 *
 * Where things are (the same layout as lib/brands.ts keysFileFor and lib/linkedinQueue.ts queueDir):
 *  - the item: <draftsDir>/facebook/.queue/<id>.json for the main project,
 *    <draftsDir>/brands/<project>/facebook/.queue/<id>.json for any other;
 *  - the keys: ~/.shippost/keys/<project>/facebook.json, `{pageId, pageToken}`, for EVERY project, the
 *    main one included. One Page token per project: a project with no file of its own posts nothing,
 *    another project's file never stands in for it.
 * The Page token is never printed, logged, written into an item or the ledger, nor put in a URL that is
 * printed: it travels in the POST body, the --check GET's query, and the upload's Authorization header.
 *
 * What gets posted (the item's `asset` decides):
 *  - none: a text post, POST /{page-id}/feed with `message`;
 *  - an image: ONE POST /{page-id}/photos, multipart with the bytes as `source` and the text as `caption`;
 *  - an .mp4: a Reel, POST /{page-id}/video_reels upload_phase=start (answers video_id, upload_url), the
 *    bytes POSTed to rupload.facebook.com, then upload_phase=finish with video_state=PUBLISHED and the
 *    text as `description`.
 * Meta pages read 2026-12-11 (examples on v27.0):
 *  - developers.facebook.com/docs/pages-api/posts: "send a POST request to the /page_id/feed endpoint",
 *    `message`, answers {"id": "page_post_id"}; POST /page_id/photos answers {"id", "post_id"};
 *  - developers.facebook.com/docs/graph-api/reference/page/photos/: a file goes as multipart/form-data,
 *    "historically people have used `source`"; `caption` is the text ("message: Deprecated. Please use
 *    the caption param instead");
 *  - developers.facebook.com/docs/video-api/guides/reels-publishing: start returns video_id and
 *    upload_url (https://rupload.facebook.com/video-upload/...); the upload is a POST with
 *    "Authorization: OAuth <token>", "offset: 0", "file_size: <bytes>", application/octet-stream, raw
 *    bytes, answering {"success": true}; finish takes video_id, upload_phase=finish, video_state=PUBLISHED
 *    and an optional `description`, answering {"success": true}. Reels: 3 to 90 s, 9:16, 30 API posts
 *    per 24 h;
 *  - developers.facebook.com/docs/graph-api/reference/page/: GET /{page-id}, field `name`;
 *  - developers.facebook.com/docs/graph-api/guides/error-handling: errors are {"error": {"message", "type", "code", ...}}.
 * ASSUMED (no Meta page read states it): the post's address. A feed or photo post is
 * https://www.facebook.com/<post id>, a Reel https://www.facebook.com/reel/<video id>.
 *
 * Status after a run (the X poster's rules, app/scripts/x-post.mjs):
 *  - posted: `postedAt`, `url`, `fbId`, and ONE line in <draftsDir>/ledger.jsonl (app/lib/ledger.ts);
 *  - a Graph refusal (HTTP 4xx), or a file that cannot be read before anything was sent: back to
 *    queued with the error. Nothing is public: a refused start uploads and finishes nothing;
 *  - a 5xx, a 408, a request that throws (network error, the timeout) or a success with no id: failed,
 *    "check the Page before retrying". The request is never sent twice: it may have gone out.
 * A failed or refused post writes no ledger line; a ledger that cannot be written never fails a post.
 *
 * Every HTTP call goes through the global `fetch`, to graph.facebook.com and rupload.facebook.com only.
 * Node >= 22.18 (it imports app/lib/ledger.ts through type stripping).
 *
 * Exit codes: 0 ok · 1 the post failed or bad input · 2 no keys for this project · 3 another Facebook run of this project holds the lock.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The version of the Meta pages' examples (read 2026-12-11). One constant: bump it here when Meta retires it.
const GRAPH = 'https://graph.facebook.com/v27.0';
const RUPLOAD_HOST = 'rupload.facebook.com';
const STALE_MS = 15 * 60 * 1000;
const GRAPH_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;
const BRAND_ID_RE = /^[a-z0-9-]{1,40}$/;
const RETRY_HINT = 'check the Page before retrying, it may have gone out';

const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const log = (...m) => console.log(new Date().toISOString(), ...m);

function loadConfig() {
  const file = process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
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

/**
 * The project of a run: `{id, main}`. `--brand` absent, the main project's id, or "main" (when no
 * other listed project is called that) is the main project, whose id is the registry's `default`, else
 * config.brand.name as an id (the lib/brands.ts defaultBrandId rule). Null for an invalid id.
 */
export function resolveProject(brandFlag, registryText, brandName, lib) {
  const mainId = lib.postingProject(registryText, brandName).id;
  if (brandFlag === null || brandFlag === undefined || brandFlag === '' || brandFlag === mainId) return { id: mainId, main: true };
  if (!BRAND_ID_RE.test(brandFlag)) return null;
  if (brandFlag === 'main' && !listed(registryText, 'main')) return { id: mainId, main: true };
  return { id: brandFlag, main: false };
}

function listed(registryText, id) {
  try {
    const raw = JSON.parse(registryText ?? '');
    return Array.isArray(raw?.brands) && raw.brands.some((b) => b && b.id === id);
  } catch {
    return false;
  }
}

export const keysFileOf = (projectId) => join(homedir(), '.shippost', 'keys', projectId, 'facebook.json');

/** `{pageId, pageToken}` from the project's own keys file, or null when it is missing or incomplete. */
export function readKeys(projectId) {
  const file = keysFileOf(projectId);
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const pageId = typeof raw?.pageId === 'string' || typeof raw?.pageId === 'number' ? String(raw.pageId).trim() : '';
  const pageToken = typeof raw?.pageToken === 'string' ? raw.pageToken.trim() : '';
  if (!/^[0-9A-Za-z_.-]{1,100}$/.test(pageId) || !pageToken) return null;
  secret = pageToken;
  try {
    if (statSync(file).mode & 0o077) console.error(`warning: ${file} is readable by other users: run chmod 600 on it`);
  } catch {
    /* read above, so it exists */
  }
  return { pageId, pageToken };
}

const keysHelp = (projectId) =>
  `Facebook is not connected for project "${projectId}": write ~/.shippost/keys/${projectId}/facebook.json with pageId and pageToken (see README, Facebook and Instagram posting)`;

/** Graph refused the request (HTTP error): carries the status. Never holds the token. */
class GraphHttpError extends Error {
  constructor(status, body) {
    const e = body?.error;
    const detail = typeof e?.message === 'string' && e.message ? e.message : typeof e === 'string' ? e : '';
    super(scrub(`Facebook answered HTTP ${status}${detail ? `: ${detail}` : ''}`));
    this.status = status;
  }
}
/** The request may have reached Facebook, but no answer came back. */
class GraphNetworkError extends Error {}

/** One request. Resolves the parsed JSON answer ({} for an empty one); throws GraphHttpError or GraphNetworkError. */
async function call(url, init, timeoutMs = GRAPH_TIMEOUT_MS) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new GraphNetworkError(scrub(`no answer from Facebook (${(e && e.message) || e})`));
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

/** Set when a request went out and its answer says it may have been taken: a 5xx, a 408, no answer at all. */
const isLost = (e) => e instanceof GraphNetworkError || (e instanceof GraphHttpError && (e.status >= 500 || e.status === 408));

class LostError extends Error {}

/** The kind of post an asset makes: "text", "image" or "video". Throws for a file Facebook is not sent. */
export function kindOfAsset(asset) {
  if (!asset) return 'text';
  const ext = extname(String(asset)).toLowerCase();
  if (ext === '.mp4') return 'video';
  if (IMAGE[ext]) return 'image';
  throw new Error(`Facebook is not sent a ${ext || 'file without extension'}: ${basename(String(asset))}`);
}

/** The upload address of a Reel: the one start returned when it is on rupload.facebook.com, else built from the video id. */
function uploadUrlOf(start, videoId) {
  try {
    const u = new URL(String(start?.upload_url ?? ''));
    if (u.protocol === 'https:' && u.hostname === RUPLOAD_HOST) return u.href;
  } catch {
    /* none or not a URL */
  }
  return `https://${RUPLOAD_HOST}/video-upload/${encodeURIComponent(videoId)}`;
}

/**
 * Publish one item. Resolves `{postId, url}`. A throw before any request is a local problem (nothing
 * went out); a LostError means a request may have gone out.
 */
async function publish(keys, item, kind, buf) {
  const { pageId, pageToken } = keys;
  const page = `${GRAPH}/${encodeURIComponent(pageId)}`;
  const text = String(item.text ?? '').trim();
  const sent = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (isLost(e)) throw new LostError(e.message);
      throw e;
    }
  };
  const need = (v, what) => {
    if (v === undefined || v === null || v === '') throw new LostError(`Facebook accepted the ${what} but returned no id`);
    return String(v);
  };

  if (kind === 'text') {
    const r = await sent(() => call(`${page}/feed`, form({ message: text, access_token: pageToken })));
    const postId = need(r?.id, 'post');
    return { postId, url: `https://www.facebook.com/${encodeURIComponent(postId)}` };
  }
  if (kind === 'image') {
    const fd = new FormData();
    fd.append('caption', text);
    fd.append('access_token', pageToken);
    fd.append('source', new Blob([buf], { type: IMAGE[extname(item.asset).toLowerCase()] }), basename(item.asset));
    const r = await sent(() => call(`${page}/photos`, { method: 'POST', body: fd }));
    const postId = need(r?.post_id ?? r?.id, 'photo');
    return { postId, url: `https://www.facebook.com/${encodeURIComponent(postId)}` };
  }
  // A Reel: start, upload, finish. A refused start (4xx) throws here, before anything is uploaded.
  const start = await sent(() => call(`${page}/video_reels`, form({ upload_phase: 'start', access_token: pageToken })));
  const videoId = need(start?.video_id, 'Reel upload');
  const up = await sent(() =>
    call(
      uploadUrlOf(start, videoId),
      {
        method: 'POST',
        headers: { authorization: `OAuth ${pageToken}`, offset: '0', file_size: String(buf.length), 'content-type': 'application/octet-stream' },
        body: buf,
      },
      UPLOAD_TIMEOUT_MS
    )
  );
  if (up?.success === false) throw new Error('Facebook did not take the video upload');
  const fin = await sent(() =>
    call(`${page}/video_reels`, form({ video_id: videoId, upload_phase: 'finish', video_state: 'PUBLISHED', description: text, access_token: pageToken }))
  );
  if (fin?.success === false) throw new LostError('Facebook answered the Reel publish with success: false');
  return { postId: videoId, url: `https://www.facebook.com/reel/${encodeURIComponent(videoId)}` };
}

// --- one Facebook run per project at a time (O_EXCL create, stale after 15 min, pid as owner) ---
// Exported for app/scripts/ig-post.mjs, which holds the same kind of lock on its own queue folder.
export function lock(dir) {
  const file = join(dir, '.lock');
  mkdirSync(dir, { recursive: true });
  try {
    if (Date.now() - statSync(file).mtimeMs > STALE_MS) unlinkSync(file);
  } catch {
    /* no lock */
  }
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' });
  } catch {
    return null;
  }
  const beat = setInterval(() => {
    try {
      utimesSync(file, new Date(), new Date());
    } catch {
      /* gone */
    }
  }, 60_000);
  beat.unref();
  return () => {
    clearInterval(beat);
    try {
      if (readFileSync(file, 'utf8') === String(process.pid)) unlinkSync(file);
    } catch {
      /* already gone */
    }
  };
}

/** One ledger line for a job that ended posted. Never throws: the post is out. */
async function recordLedger(draftsDir, project, item, kind, registryText) {
  // `account`: the registry's handle, else username, page id, address (lib/ledger.ts accountName).
  try {
    const lib = await ledger();
    // This project's own registry entry ({} when it is not listed): its Facebook account name.
    const own = lib.projectAccounts(registryText, project.id);
    const line = {
      at: item.postedAt,
      brand: project.id,
      channel: 'facebook',
      account: lib.accountName(own?.facebook),
      postId: item.fbId,
      url: item.url,
      draft: typeof item.draft === 'string' ? item.draft : '',
      option: typeof item.option === 'number' ? item.option : Number(item.option) || 0,
      kind,
      cost: null,
    };
    if (lib.appendLedger(draftsDir, line) === 'added') log(`ledger: facebook ${kind}`);
  } catch (e) {
    console.error(scrub(`ledger: could not record the post (${(e && e.message) || e})`));
  }
}

async function postJob(queueDir, id, keys, draftsDir, project, registryText) {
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
  if (!String(item.text ?? '').trim() && !item.asset) {
    save({ ...item, error: 'this item has no text to post' });
    return 1;
  }
  // Local checks first: a bad or missing file sends nothing and leaves the item queued.
  let kind;
  let buf = null;
  try {
    kind = kindOfAsset(item.asset);
    if (kind !== 'text') {
      try {
        buf = readFileSync(item.asset);
      } catch {
        throw new Error(`the file to post is gone: ${basename(String(item.asset))}`);
      }
    }
  } catch (e) {
    save({ ...item, error: scrub((e && e.message) || e) });
    log(`job ${id}: nothing went out: ${scrub((e && e.message) || e)}`);
    return 1;
  }

  delete item.error;
  item.status = 'posting';
  item.startedAt = new Date().toISOString();
  save(item);
  try {
    log(`job ${id}: posting a ${kind} post to the Page of project ${project.id}`);
    const { postId, url } = await publish(keys, item, kind, buf);
    const posted = { ...item, status: 'posted', postedAt: new Date().toISOString(), fbId: postId, url };
    save(posted);
    log(`job ${id}: posted ${url}`);
    await recordLedger(draftsDir, project, posted, kind, registryText);
    return 0;
  } catch (e) {
    const lost = e instanceof LostError;
    let msg = scrub((e && e.message) || e);
    if (lost) msg += `: ${RETRY_HINT}`;
    const status = lost ? 'failed' : 'queued';
    save({ ...item, status, error: msg });
    log(`job ${id}: ${lost ? 'failed' : 'nothing went out'}: ${msg}`);
    return 1;
  }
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
  const queueDir = project.main ? join(draftsDir, 'facebook', '.queue') : join(draftsDir, 'brands', project.id, 'facebook', '.queue');

  if (argv.includes('--check')) {
    const keys = readKeys(project.id);
    if (!keys) {
      console.error(keysHelp(project.id));
      return 2;
    }
    try {
      const r = await call(`${GRAPH}/${encodeURIComponent(keys.pageId)}?${new URLSearchParams({ fields: 'name', access_token: keys.pageToken })}`, { method: 'GET' });
      const name = typeof r?.name === 'string' ? r.name.trim() : '';
      if (!name) throw new Error('Facebook answered without a Page name');
      console.log(scrub(`Facebook Page works: ${name}`));
      return 0;
    } catch (e) {
      console.error(scrub(`Facebook check failed: ${(e && e.message) || e}`));
      return 1;
    }
  }

  const id = flag('--job');
  if (!id || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || !existsSync(join(queueDir, `${id}.json`))) {
    console.error(id ? `no such Facebook queue item for project ${project.id}: ${id}` : 'usage: fb-post.mjs --job <id> [--brand <project id>] | --check [--brand <project id>]');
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
    console.error('another Facebook post run of this project is in progress');
    return 3;
  }
  try {
    return await postJob(queueDir, id, keys, draftsDir, project, registryText);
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
