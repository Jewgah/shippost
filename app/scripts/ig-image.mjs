#!/usr/bin/env node
/**
 * ig-image.mjs - put a local image of an Instagram post on a public JPEG address, the only image
 * Instagram takes (it fetches the image itself, app/scripts/ig-post.mjs never uploads one).
 *
 * POST /api/queue {channel: "instagram", action: "approve"} calls hostImage when config.json
 * `instagram.imageBucket` names a Cloud Storage bucket (the default Firebase Storage bucket of one of
 * your Google Cloud projects) and the post's only image is local: its own .png/.jpg/.jpeg/.webp/.heic/.heif
 * file (any letter case), else its first candidate image. Then:
 *  1. macOS `sips -s format jpeg <image> --out <tmp>/image.jpg` converts it;
 *  2. the Application Default Credentials file (~/.config/gcloud/application_default_credentials.json,
 *     written by `gcloud auth application-default login`, type authorized_user) gives a refresh token,
 *     exchanged for an access token at Google's token endpoint;
 *  3. one multipart upload (Cloud Storage JSON API) writes shippost/<project>/<item id>.jpg with a new
 *     Firebase download token (custom metadata firebaseStorageDownloadTokens); a second upload of the
 *     same item replaces the object and its token;
 *  4. the post's asset becomes
 *     https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<encoded path>?alt=media&token=<token>.
 *
 *   node app/scripts/ig-image.mjs --check   once, after setting the bucket: converts and uploads a tiny
 *                                           test image as shippost/_check/check.jpg, then reads it back
 *                                           from its public address with no credentials
 *
 * Nothing here prints or logs a token: not the refresh token, the client secret, the access token, nor
 * the download token (the public address is only written into the queue item). Error messages are
 * scrubbed of all four.
 *
 * Read 2026-12-14:
 *  - docs.cloud.google.com/storage/docs/uploading-objects, JSON API: POST
 *    https://storage.googleapis.com/upload/storage/v1/b/BUCKET_NAME/o?uploadType=multipart,
 *    "Content-Type: multipart/related; boundary=BOUNDARY_STRING", a metadata part
 *    "Content-Type: application/json; charset=UTF-8" that includes "a `name` attribute for the
 *    object", then the data part with the object's own Content-Type, closed by the boundary and "--";
 *  - docs.cloud.google.com/storage/docs/json_api/v1/objects: `metadata` "User-provided metadata, in
 *    key-value pairs", `contentType`;
 *  - developers.google.com/identity/protocols/oauth2/native-app, refreshing an access token: POST
 *    https://oauth2.googleapis.com/token, application/x-www-form-urlencoded, client_id, client_secret,
 *    refresh_token, grant_type=refresh_token, answering access_token.
 *  - `sips --formats` on macOS 27.0.1: webp (read), heic (read and write), heif (read); a real HEIC and a
 *    lossy and a lossless WebP converted to JPEG at their own size; an unreadable file exits 13 with
 *    "Error: Cannot extract image from file." as its first stderr line.
 * The public address and the metadata key are Firebase's own code (its JS SDK builds
 * /v0/b/<bucket>/o/<encoded path>?alt=media&token=<token>, its Storage emulator reads
 * firebaseStorageDownloadTokens); no Firebase page we could read documents them: ASSUMED until --check passes.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ADC_HELP = 'run `gcloud auth application-default login` (it writes ~/.config/gcloud/application_default_credentials.json)';
// A Cloud Storage bucket name: lowercase letters, digits, - _ and dots, starting and ending with a letter or digit.
const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const SEGMENT_RE = /^[A-Za-z0-9_-]{1,120}$/;
// Meta, ig-user/media reference (read 2026-12-14): "File size: 8 MB maximum." Counted as 8,000,000 bytes, the lower reading.
const IG_JPEG_MAX = 8_000_000;
// A 1x1 PNG: --check converts it like a post's image, so the whole chain is checked.
const CHECK_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const run = promisify(execFile);
const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const isJpeg = (buf) => buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8;

/** The image as JPEG bytes, through macOS sips. Throws with what failed. */
async function toJpeg(file) {
  const dir = mkdtempSync(join(tmpdir(), 'shippost-ig-'));
  try {
    const out = join(dir, 'image.jpg');
    try {
      await run('sips', ['-s', 'format', 'jpeg', file, '--out', out], { timeout: 60_000 });
    } catch (e) {
      const why = e?.code === 'ENOENT' ? 'sips was not found: the conversion needs macOS' : String(e?.stderr || e?.message || e).trim().split('\n')[0];
      throw new Error(`the image could not be converted to JPEG (${basename(file)}: ${why.slice(0, 200)})`);
    }
    let buf;
    try {
      buf = readFileSync(out);
    } catch {
      buf = Buffer.alloc(0);
    }
    if (!isJpeg(buf)) throw new Error(`the image could not be converted to JPEG (${basename(file)}: sips wrote no JPEG)`);
    return buf;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One request answering JSON. Throws `<what> answered HTTP <status>: <its message>` or `no answer from <what>`, scrubbed of `secrets`. */
async function call(what, url, init, timeoutMs, secrets) {
  const scrub = (m) => secrets.filter(Boolean).reduce((s, x) => s.split(x).join('[secret]'), String(m));
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(scrub(`no answer from ${what} (${e?.message || e})`));
  }
  let body = {};
  try {
    body = JSON.parse(await res.text());
  } catch {
    body = {};
  }
  if (!res.ok) {
    const e = body?.error;
    const detail = body?.error_description || (typeof e?.message === 'string' ? e.message : typeof e === 'string' ? e : '');
    throw new Error(scrub(`${what} answered HTTP ${res.status}${detail ? `: ${scrub(detail).slice(0, 300)}` : ''}`));
  }
  return body;
}

/** An access token from the authorized_user Application Default Credentials. The file's content never leaves this function. */
async function accessToken() {
  let adc;
  try {
    adc = JSON.parse(readFileSync(join(homedir(), '.config', 'gcloud', 'application_default_credentials.json'), 'utf8'));
  } catch {
    throw new Error(`no Google credentials on this machine: ${ADC_HELP}`);
  }
  const { client_id, client_secret, refresh_token } = adc ?? {};
  if (adc?.type !== 'authorized_user' || typeof client_id !== 'string' || typeof refresh_token !== 'string' || !client_id || !refresh_token)
    throw new Error(`the Google credentials on this machine are not a signed-in user's: ${ADC_HELP}`);
  const secrets = [refresh_token, typeof client_secret === 'string' ? client_secret : ''];
  const fields = { grant_type: 'refresh_token', client_id, refresh_token, ...(typeof client_secret === 'string' && client_secret ? { client_secret } : {}) };
  const body = await call(
    'Google sign-in',
    TOKEN_URL,
    { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() },
    30_000,
    secrets
  );
  if (typeof body?.access_token !== 'string' || !body.access_token) throw new Error('Google sign-in answered with no access token');
  return body.access_token;
}

/**
 * The local image `file` as shippost/<project>/<id>.jpg in `bucket`, with a new download token.
 * Resolves its public address; throws with what failed (the conversion, the credentials, the upload).
 */
export async function hostImage({ bucket, project, id, file }) {
  if (typeof bucket !== 'string' || !BUCKET_RE.test(bucket)) throw new Error('config.json instagram.imageBucket is not a Cloud Storage bucket name');
  if (!SEGMENT_RE.test(String(project)) || !SEGMENT_RE.test(String(id))) throw new Error('invalid project or post id');
  const jpeg = await toJpeg(file);
  if (jpeg.length > IG_JPEG_MAX) throw new Error(`the JPEG of ${basename(file)} is ${(jpeg.length / 1e6).toFixed(1)} MB, over Instagram's 8 MB: use a smaller image`);
  const token = await accessToken();
  const name = `shippost/${project}/${id}.jpg`;
  const downloadToken = randomUUID();
  const boundary = `shippost-${randomBytes(12).toString('hex')}`;
  const meta = JSON.stringify({ name, contentType: 'image/jpeg', metadata: { firebaseStorageDownloadTokens: downloadToken } });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: image/jpeg\r\n\r\n`),
    jpeg,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  await call(
    `Cloud Storage (bucket ${bucket})`,
    `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=multipart`,
    { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/related; boundary=${boundary}` }, body },
    120_000,
    [token, downloadToken]
  );
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}?alt=media&token=${downloadToken}`;
}

/** --check: exit 0 when the test image went up and its public address answers with a JPEG; 1 when not; 2 with no bucket set. */
export async function main(argv = process.argv.slice(2)) {
  if (!argv.includes('--check')) {
    console.error('usage: ig-image.mjs --check');
    return 1;
  }
  let bucket = '';
  try {
    const cfg = JSON.parse(readFileSync(process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json'), 'utf8'));
    bucket = typeof cfg?.instagram?.imageBucket === 'string' ? cfg.instagram.imageBucket.trim() : '';
  } catch {
    /* no config: no bucket */
  }
  if (!bucket) {
    console.error('no image host: set instagram.imageBucket in config.json (README, Instagram)');
    return 2;
  }
  const dir = mkdtempSync(join(tmpdir(), 'shippost-ig-check-'));
  try {
    const png = join(dir, 'check.png');
    writeFileSync(png, Buffer.from(CHECK_PNG, 'base64'));
    const url = await hostImage({ bucket, project: '_check', id: 'check', file: png });
    // No credentials: what Instagram does. The address (it holds the download token) is never printed.
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      console.error(`not ok: shippost/_check/check.jpg was uploaded, but its public address did not answer (${e?.cause?.code || e?.name || 'network error'})`);
      return 1;
    }
    const got = Buffer.from(await res.arrayBuffer());
    if (!res.ok || !isJpeg(got)) {
      console.error(`not ok: shippost/_check/check.jpg was uploaded, but its public address answered HTTP ${res.status}${res.ok ? ' with no JPEG' : ''}`);
      return 1;
    }
    console.log(`ok: shippost/_check/check.jpg is in bucket ${bucket} and its public address answers with the JPEG (${got.length} bytes)`);
    return 0;
  } catch (e) {
    console.error(`not ok: ${e?.message || e}`);
    return 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Run only as a script: the queue route imports hostImage.
const realPath = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) main().then((code) => process.exit(code));
