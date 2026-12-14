#!/usr/bin/env node
/**
 * x-post.mjs - publish ONE queued X post (and its thread and link reply) through the X API.
 *
 * Usage (from the repo root):
 *   node app/scripts/x-post.mjs --job <id>              post one queued item now
 *   node app/scripts/x-post.mjs --job <id> --dry-run    print the chain in order, send nothing
 *   node app/scripts/x-post.mjs --check                 prove the keys: GET /2/users/me, print the handle
 *
 * POST /api/x-queue {action: "trigger"} (the Post button in the X queue, or the Tue/Thu slot of
 * app/scripts/post-next.mjs for an approved item) spawns this after setting the picked candidate as `asset`. Items are one JSON file each in
 * <draftsDir>/x/.queue/<id>.json (see app/lib/linkedinQueue.ts):
 *   { id, channel: "x", text, thread: [..], comment, status, asset?, xIds?, url?, error? }
 *
 * Keys: ~/.shippost/x-keys.json (or SHIPPOST_X_KEYS), read and rewritten through app/lib/xKeys.ts, in
 * one of two shapes (the method is picked from the keys present, OAuth 2.0 first):
 *  - OAuth 2.0, every X app created now: {clientId, clientSecret, refreshToken}. The refresh token is
 *    written once by app/scripts/x-auth.mjs. Each run gets an access token at POST /2/oauth2/token
 *    (grant_type=refresh_token, Basic client auth) and sends it as `Authorization: Bearer`. X rotates
 *    the refresh token on every refresh and takes each one once, so the new one is saved back at once
 *    (written aside, renamed, mode 600), with the access token and its expiry cached beside it
 *    (`oauth2AccessToken`, `oauth2ExpiresAt`). A 401 refreshes once and retries that one request.
 *  - OAuth 1.0a, older apps: {apiKey, apiSecret, accessToken, accessSecret}, signed by app/lib/xOauth.ts.
 * Two processes refreshing at once (the scheduled poster and a manual run or the Check button) take
 * `<keys file>.lock` in turn; the second one re-reads the file under the lock and uses the token the
 * first one just saved, so a spent refresh token is never sent again nor written over a newer one.
 * No secret (client secret, refresh token, access token) is printed, logged or written into an item.
 *
 * The chain: the post (with the uploaded media), then each thread post as a reply to the previous
 * one, then the link reply last. Each new id is saved to `xIds` the moment X returns it, so a run
 * that dies mid-chain never re-posts: a retry (the item set back to queued, ids kept) posts only
 * what is missing. Status after a run:
 *  - posted: `postedAt` and `url` (the first post), and ONE line in <draftsDir>/ledger.jsonl
 *    (app/lib/ledger.ts: the default project, the registry's X handle, the first id, the price
 *    class from config `x.costPerPost`); a failed or refused post writes no line;
 *  - an X refusal (HTTP error) before the first id: back to queued, nothing went out;
 *  - anything after the first id, or a lost answer to a post request (it may have gone out): failed.
 *
 * Media (docs.x.com, read 2026-12-10): with OAuth 2.0 an image or a GIF is ONE POST /2/media/upload
 * (x-api/media/upload-media), a video the chunked initialize, append, finalize, then STATUS while it
 * processes (x-api/media/quickstart/media-upload-chunked); the v1.1 endpoint is never called. With
 * OAuth 1.0a, as before: the chunked v2 upload for every file, and if initialize answers 403 or 404 the
 * v1.1 upload endpoint is tried once instead (not verified before the first real post, README).
 *
 * Every HTTP call goes through the global `fetch`. Node >= 22.18 (it imports app/lib/xOauth.ts
 * through type stripping).
 *
 * Exit codes: 0 ok · 1 the post failed or bad input · 2 no X keys · 3 another X run holds the lock.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = 'https://api.x.com/2';
const UPLOAD_V1 = 'https://upload.x.com/1.1/media/upload.json';
const CHUNK = 5 * 1024 * 1024;
const ONE_SHOT_MAX = 5 * 1024 * 1024;
const STALE_MS = 15 * 60 * 1000;
// A video that is still processing after this many STATUS polls is reported, not waited on forever.
const MAX_POLLS = 60;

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

// SHIPPOST_X_KEYS: another project's keys file (lib/accountCheck.ts runs --check with it).
export const keysPath = () => process.env.SHIPPOST_X_KEYS || join(homedir(), '.shippost', 'x-keys.json');
const KEYS_HELP =
  'X keys not set: write ~/.shippost/x-keys.json with clientId and clientSecret, then run node app/scripts/x-auth.mjs once (OAuth 2.0), or with the four OAuth 1.0a keys apiKey, apiSecret, accessToken and accessSecret (see README, X posting)';
// Refresh a cached access token this long before X's expiry.
const EXPIRY_MARGIN_MS = 60_000;

let xKeysLib;
const xKeys = async () => (xKeysLib ??= await import(pathToFileURL(join(ROOT, 'app', 'lib', 'xKeys.ts')).href));

// Every secret read or received is registered here, and every message printed or saved is scrubbed.
let redact = { add() {}, scrub: (m) => m };
const scrub = (m) => redact.scrub(String(m));

/**
 * The auth the keys file holds ({kind: "oauth2" | "oauth1", ...}), or null when it is missing or
 * neither set is complete. Warns when the file is readable by others.
 */
export async function readKeys() {
  const lib = await xKeys();
  redact = lib.redactor();
  const file = keysPath();
  const raw = lib.readKeysFile(file);
  const auth = lib.xAuthOf(raw);
  if (!auth) return null;
  redact.add(auth.clientSecret, auth.refreshToken, auth.apiSecret, auth.accessSecret, auth.accessToken, raw.oauth2AccessToken);
  try {
    if (statSync(file).mode & 0o077) console.error(`warning: ${file} is readable by other users: run chmod 600 on it`);
  } catch {
    /* read above, so it exists */
  }
  if (auth.kind === 'oauth2') auth.session = oauth2Session(file, lib);
  return auth;
}

/**
 * The OAuth 2.0 access token of this run. Under the keys lock it re-reads the file: a cached token
 * still valid (and not the one X just refused) is used as is, since another process may have just
 * refreshed; otherwise the file's CURRENT refresh token is spent and the rotated one saved at once.
 */
function oauth2Session(file, lib) {
  let token = null;
  let expiresAt = 0;
  const fresh = (exp) => exp > 0 && exp - Date.now() > EXPIRY_MARGIN_MS;
  return {
    async token(rejected = null) {
      // In this run, a token X gave no lifetime for is kept until X refuses it.
      if (!rejected && token && (expiresAt === 0 || fresh(expiresAt))) return token;
      return lib.withKeysLock(file, async () => {
        const raw = lib.readKeysFile(file);
        const auth = lib.xAuthOf(raw);
        if (auth?.kind !== 'oauth2') throw new Error('the X keys file no longer holds the OAuth 2.0 keys (clientId, clientSecret, refreshToken)');
        redact.add(auth.clientSecret, auth.refreshToken);
        const cached = typeof raw.oauth2AccessToken === 'string' ? raw.oauth2AccessToken : '';
        const cachedExp = Number(raw.oauth2ExpiresAt) || 0;
        if (cached && cached !== rejected && fresh(cachedExp)) {
          redact.add(cached);
          token = cached;
          expiresAt = cachedExp;
          return token;
        }
        let r;
        try {
          r = await lib.tokenRequest(auth.clientId, auth.clientSecret, { grant_type: 'refresh_token', refresh_token: auth.refreshToken });
        } catch (e) {
          const again =
            e?.status === 400 || e?.status === 401
              ? ': the refresh token may be spent or revoked, run node app/scripts/x-auth.mjs again'
              : !e?.status
                ? ': if X took the request anyway the refresh token is spent, so if the next try is refused run node app/scripts/x-auth.mjs again'
                : '';
          throw new Error(`${(e && e.message) || e}${again}`);
        }
        redact.add(r.accessToken, r.refreshToken);
        try {
          lib.writeKeysFile(file, { ...raw, refreshToken: r.refreshToken ?? auth.refreshToken, oauth2AccessToken: r.accessToken, oauth2ExpiresAt: r.expiresAt }, { keepMtime: true });
        } catch (e) {
          throw new Error(`${(e && e.message) || e}: X already rotated the refresh token, run node app/scripts/x-auth.mjs again`);
        }
        token = r.accessToken;
        expiresAt = r.expiresAt;
        return token;
      });
    },
  };
}

/** X refused the request: carries the HTTP status. Never holds a request header. */
class XHttpError extends Error {
  constructor(status, statusText, body) {
    const detail = [body?.title, body?.detail, body?.errors?.[0]?.message, body?.error].filter((s) => typeof s === 'string' && s).join(': ');
    super(scrub(`X answered HTTP ${status}${statusText ? ` ${statusText}` : ''}${detail ? `: ${detail}` : ''}`));
    this.status = status;
  }
}
/** The request may have reached X, but no answer came back. */
class XNetworkError extends Error {}

let oauth1Header;
async function signer() {
  if (!oauth1Header) ({ oauth1Header } = await import(pathToFileURL(join(ROOT, 'app', 'lib', 'xOauth.ts')).href));
  return oauth1Header;
}

/**
 * One authenticated request. OAuth 1.0a: `form` params are form-encoded AND signed; `json` and
 * `multipart` bodies are not signed (RFC 5849). OAuth 2.0: `Authorization: Bearer`, and a 401 gets a
 * fresh token and one retry (a refused request created nothing). Resolves the parsed JSON answer
 * (or {} for an empty one).
 */
async function xFetch(auth, method, url, { json, form, multipart } = {}) {
  let bearer = auth.kind === 'oauth2' ? await auth.session.token() : null;
  for (let attempt = 0; ; attempt++) {
    const headers = { authorization: bearer ? `Bearer ${bearer}` : (await signer())(method, url, form ?? {}, auth) };
    let body;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    } else if (multipart) body = multipart;
    let res;
    try {
      res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(120_000) });
    } catch (e) {
      throw new XNetworkError(scrub(`no answer from X (${(e && e.message) || e})`));
    }
    let text = '';
    try {
      text = await res.text();
    } catch {
      /* an empty body */
    }
    if (res.status === 401 && bearer && attempt === 0) {
      bearer = await auth.session.token(bearer);
      continue;
    }
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!res.ok) throw new XHttpError(res.status, res.statusText, parsed);
    return parsed;
  }
}

// Both answer shapes: v2 nests under `data` (`id`, `processing_info`), v1.1 is flat (`media_id_string`).
const mediaIdOf = (r) => {
  const id = r?.data?.id ?? r?.data?.media_id_string ?? r?.media_id_string ?? r?.data?.media_id ?? r?.media_id;
  if (id === undefined || id === null || id === '') throw new Error('X gave no media id for the upload');
  return String(id);
};
const processingOf = (r) => r?.data?.processing_info ?? r?.processing_info ?? null;

const MEDIA = {
  '.png': ['image/png', 'tweet_image'],
  '.jpg': ['image/jpeg', 'tweet_image'],
  '.jpeg': ['image/jpeg', 'tweet_image'],
  '.webp': ['image/webp', 'tweet_image'],
  '.gif': ['image/gif', 'tweet_gif'],
  '.mp4': ['video/mp4', 'tweet_video'],
};

/** Poll STATUS while X says the media is still processing (a video). Throws when processing failed. */
async function waitProcessed(keys, info, statusUrl) {
  for (let n = 0; info && (info.state === 'pending' || info.state === 'in_progress'); n++) {
    if (n >= MAX_POLLS) throw new Error('X was still processing the video after the last status check: try again later');
    const secs = Number(info.check_after_secs);
    await sleep(Math.min(Number.isFinite(secs) && secs >= 1 ? secs : 1, 30) * 1000);
    info = processingOf(await xFetch(keys, 'GET', statusUrl));
  }
  if (info?.state === 'failed') throw new Error(`X could not process the media: ${info.error?.message || info.error?.name || 'no reason given'}`);
}

/** Chunks of the file, at least one (an append always carries a segment). */
const chunks = (buf) => {
  const out = [];
  for (let off = 0; off < buf.length || out.length === 0; off += CHUNK) out.push(buf.subarray(off, off + CHUNK));
  return out;
};

async function uploadV2(keys, file, buf, mediaType, category) {
  let init;
  try {
    init = await xFetch(keys, 'POST', `${API}/media/upload/initialize`, {
      json: { media_type: mediaType, total_bytes: buf.length, media_category: category },
    });
  } catch (e) {
    // Nothing is uploaded yet: the only point where another endpoint may be tried.
    if (e instanceof XHttpError && (e.status === 403 || e.status === 404)) e.tryV1 = true;
    throw e;
  }
  const id = mediaIdOf(init);
  for (const [segment, part] of chunks(buf).entries()) {
    const fd = new FormData();
    fd.append('segment_index', String(segment));
    fd.append('media', new Blob([part], { type: mediaType }), basename(file));
    await xFetch(keys, 'POST', `${API}/media/upload/${encodeURIComponent(id)}/append`, { multipart: fd });
  }
  const fin = await xFetch(keys, 'POST', `${API}/media/upload/${encodeURIComponent(id)}/finalize`);
  await waitProcessed(keys, processingOf(fin), `${API}/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`);
  return id;
}

async function uploadV1(keys, file, buf, mediaType, category) {
  const init = await xFetch(keys, 'POST', UPLOAD_V1, {
    form: { command: 'INIT', total_bytes: String(buf.length), media_type: mediaType, media_category: category },
  });
  const id = mediaIdOf(init);
  for (const [segment, part] of chunks(buf).entries()) {
    const fd = new FormData();
    fd.append('command', 'APPEND');
    fd.append('media_id', id);
    fd.append('segment_index', String(segment));
    fd.append('media', new Blob([part], { type: mediaType }), basename(file));
    await xFetch(keys, 'POST', UPLOAD_V1, { multipart: fd });
  }
  const fin = await xFetch(keys, 'POST', UPLOAD_V1, { form: { command: 'FINALIZE', media_id: id } });
  await waitProcessed(keys, processingOf(fin), `${UPLOAD_V1}?command=STATUS&media_id=${encodeURIComponent(id)}`);
  return id;
}

/**
 * One image or GIF in a single POST /2/media/upload, raw bytes in a multipart body with `media` and
 * `media_category` (docs.x.com x-api/media/upload-media, read 2026-12-10: "Uploads a media file in one
 * request and returns its id ... For video, use Initialize Media Upload").
 */
async function uploadOneShot(auth, file, buf, mediaType, category) {
  const fd = new FormData();
  fd.append('media_category', category);
  fd.append('media', new Blob([buf], { type: mediaType }), basename(file));
  const r = await xFetch(auth, 'POST', `${API}/media/upload`, { multipart: fd });
  const id = mediaIdOf(r);
  await waitProcessed(auth, processingOf(r), `${API}/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`);
  return id;
}

/** Upload one file; resolves its media id. */
export async function uploadMedia(auth, file) {
  const kind = MEDIA[extname(file).toLowerCase()];
  if (!kind) throw new Error(`X cannot attach a ${extname(file) || 'file without extension'}: ${basename(file)}`);
  let buf;
  try {
    buf = readFileSync(file);
  } catch {
    throw new Error(`the picked candidate is gone: ${basename(file)}`);
  }
  // OAuth 2.0: the v2 paths only. One request for an image up to 5 MB (the one-shot limit, docs
  // upload-media and media/quickstart/best-practices), the chunked paths for a video or a bigger file.
  if (auth.kind === 'oauth2') return kind[1] !== 'tweet_video' && buf.length <= ONE_SHOT_MAX ? uploadOneShot(auth, file, buf, ...kind) : uploadV2(auth, file, buf, ...kind);
  try {
    return await uploadV2(auth, file, buf, ...kind);
  } catch (e) {
    if (!e?.tryV1) throw e;
    log(`v2 media upload answered ${e.status}, trying the v1.1 upload endpoint`);
    return uploadV1(auth, file, buf, ...kind);
  }
}

/** The posts of an item in chain order: the post, the thread, the link reply. Empty ones dropped. */
export const chainOf = (item) =>
  [item.text, ...(Array.isArray(item.thread) ? item.thread : []), item.comment]
    .filter((t) => typeof t === 'string' && t.trim())
    .map((t) => t.trim());

// --- the X lock: one X run at a time (O_EXCL create, stale after 15 min, pid as owner) ---
function lock(dir) {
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

/**
 * One ledger line for a job that ended posted (app/lib/ledger.ts, the shared writer). Never throws:
 * the post is out, a ledger that cannot be written must not turn it into a failure.
 */
async function recordLedger(draftsDir, cfg, item) {
  try {
    const ledger = await import(pathToFileURL(join(ROOT, 'app', 'lib', 'ledger.ts')).href);
    const project = ledger.readPostingProject(cfg?.brand?.name);
    const line = ledger.xLine(item, { brand: project.id, accounts: project.accounts, cfg });
    if (line && ledger.appendLedger(draftsDir, line) === 'added') log(`ledger: ${line.kind}, ${line.cost.why}`);
  } catch (e) {
    console.error(`ledger: could not record the post (${(e && e.message) || e})`);
  }
}

async function postJob(queueDir, id, keys, draftsDir, cfg) {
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
  const chain = chainOf(item);
  const xIds = Array.isArray(item.xIds) ? item.xIds.map(String) : [];
  if (!chain.length) {
    save({ ...item, error: 'this item has no text to post' });
    return 1;
  }
  delete item.error;
  item.status = 'posting';
  item.startedAt = new Date().toISOString();
  item.xIds = xIds;
  save(item);

  // Set when a post request was sent and no answer came back: it may be on X already.
  let lost = false;
  try {
    // The media rides on the first post only, so a retry past it uploads nothing.
    let mediaId = null;
    if (xIds.length === 0 && item.asset) {
      log(`job ${id}: uploading ${basename(item.asset)}`);
      mediaId = await uploadMedia(keys, item.asset);
    }
    for (let n = xIds.length; n < chain.length; n++) {
      const body = { text: chain[n] };
      if (n === 0 && mediaId) body.media = { media_ids: [mediaId] };
      if (n > 0) body.reply = { in_reply_to_tweet_id: xIds[n - 1] };
      let r;
      try {
        r = await xFetch(keys, 'POST', `${API}/tweets`, { json: body });
      } catch (e) {
        // A 5xx or a timeout may come back after X created the post: never treat it as not sent.
        if (e instanceof XNetworkError || (e instanceof XHttpError && (e.status >= 500 || e.status === 408))) lost = true;
        throw e;
      }
      const postId = r?.data?.id;
      if (postId === undefined || postId === null || postId === '') {
        lost = true;
        throw new Error('X accepted the post but returned no id');
      }
      xIds.push(String(postId));
      item.xIds = xIds;
      save(item);
      log(`job ${id}: post ${n + 1}/${chain.length} is ${postId}`);
    }
    const posted = { ...item, status: 'posted', postedAt: new Date().toISOString(), url: `https://x.com/i/status/${xIds[0]}`, xIds };
    save(posted);
    log(`job ${id}: posted https://x.com/i/status/${xIds[0]}`);
    await recordLedger(draftsDir, cfg, posted);
    return 0;
  } catch (e) {
    let msg = scrub((e && e.message) || e);
    if (lost) msg += ': check x.com before retrying, it may have gone out';
    const status = xIds.length === 0 && !lost ? 'queued' : 'failed';
    save({ ...item, status, xIds, error: msg });
    log(`job ${id}: ${status === 'queued' ? 'nothing went out' : `failed after ${xIds.length} of ${chain.length} posts`}: ${msg}`);
    return 1;
  }
}

function dryRun(queueDir, id) {
  const item = JSON.parse(readFileSync(join(queueDir, `${id}.json`), 'utf8'));
  const chain = chainOf(item);
  const done = Array.isArray(item.xIds) ? item.xIds.length : 0;
  console.log(`dry run, nothing is sent. Item ${id} (${item.status}), ${chain.length} posts${done ? `, ${done} already on X` : ''}:`);
  if (item.asset && done === 0) console.log(`  media: ${basename(item.asset)} (uploaded first, attached to post 1)`);
  chain.forEach((t, n) => {
    const where = n === 0 ? 'post' : n === chain.length - 1 && item.comment && t === String(item.comment).trim() ? 'link reply' : `thread ${n + 1}/`;
    console.log(`  ${n + 1}. ${n < done ? '[already posted] ' : ''}${where}: ${t.replace(/\n/g, ' / ')}`);
  });
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const cfg = loadConfig();
  const draftsDir = expandTilde(cfg?.output?.draftsDir || '~/Downloads/shippost-drafts');
  const queueDir = join(draftsDir, 'x', '.queue');

  if (argv.includes('--check')) {
    const keys = await readKeys();
    if (!keys) {
      console.error(KEYS_HELP);
      return 2;
    }
    try {
      const r = await xFetch(keys, 'GET', `${API}/users/me`);
      const name = r?.data?.username;
      if (!name) throw new Error('X answered without a username');
      console.log(`X keys work: @${name}`);
      return 0;
    } catch (e) {
      console.error(scrub(`X keys check failed: ${(e && e.message) || e}`));
      return 1;
    }
  }

  const id = flag('--job');
  if (!id || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || !existsSync(join(queueDir, `${id}.json`))) {
    console.error(id ? `no such X queue item: ${id}` : 'usage: x-post.mjs --job <id> [--dry-run] | --check');
    return 1;
  }
  if (argv.includes('--dry-run')) return dryRun(queueDir, id);

  const keys = await readKeys();
  if (!keys) {
    console.error(KEYS_HELP);
    return 2;
  }
  // Lock BEFORE reading the item: two runs must never both see it "queued".
  const unlock = lock(queueDir);
  if (!unlock) {
    console.error('another X post run is in progress');
    return 3;
  }
  try {
    return await postJob(queueDir, id, keys, draftsDir, cfg);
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
