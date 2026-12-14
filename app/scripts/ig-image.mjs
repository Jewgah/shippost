#!/usr/bin/env node
/**
 * ig-image.mjs - put a local image of an Instagram post on a public JPEG address, the only image
 * Instagram takes (it fetches the image itself, app/scripts/ig-post.mjs never uploads one).
 *
 * POST /api/queue {channel: "instagram", action: "approve"} calls hostImage when config.json
 * `instagram.imageBucket` names a Cloud Storage bucket (the default Firebase Storage bucket of one of
 * your Google Cloud projects) and the post's only image is local: its own .png/.jpg/.jpeg/.webp/.heic/.heif
 * file (any letter case), else its first candidate image. Then:
 *  1. macOS `sips -s format jpeg <image> --out <tmp>/image.jpg` converts it; an image outside Instagram's
 *     4:5 to 1.91:1 is converted again from the original, padded with white to that bound (left and right
 *     when taller, top and bottom when wider, never cropped), and one whose width would pass 1440 px is
 *     scaled down first, keeping its ratio (a camera photo is judged as shown, its EXIF rotation applied,
 *     and that JPEG is stored upright); the 8 MB check is on that final JPEG;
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
// Checked on the JPEG that goes online, after the pad and the scale below.
const IG_JPEG_MAX = 8_000_000;
// Meta, IG User Media reference, Image Specifications
// (developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media, read 2026-12-14):
// "Aspect ratio: Must be within a 4:5 to 1.91:1 range" and "Maximum width: 1440 (will be scaled down to the
// maximum if necessary)". 1800 is 1440 at 4:5, the tallest image at that width.
const IG_MAX_WIDTH = 1440;
const IG_MAX_HEIGHT = 1800;
// A 1x1 PNG: --check converts it like a post's image, so the whole chain is checked.
const CHECK_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const run = promisify(execFile);
const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const isJpeg = (buf) => buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8;

/**
 * The EXIF Orientation (tag 0x0112 of IFD0) in the APP1 payload buf[start, end): its value and where to write
 * a new one, or null when there is none.
 */
function exifOrientation(buf, start, end) {
  if (end > buf.length || end - start < 14 || buf.toString('latin1', start, start + 6) !== 'Exif\0\0') return null;
  const t = start + 6;
  const le = buf.toString('latin1', t, t + 2) === 'II';
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const ifd = t + (le ? buf.readUInt32LE(t + 4) : buf.readUInt32BE(t + 4));
  if (ifd + 2 > end) return null;
  for (let k = 0, n = u16(ifd); k < n && ifd + 14 + k * 12 <= end; k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) return { value: u16(e + 8), reset: (b) => (le ? b.writeUInt16LE(1, e + 8) : b.writeUInt16BE(1, e + 8)) };
  }
  return null;
}

/**
 * A JPEG's stored width and height (its first SOFn frame header) and its EXIF orientation (null when none),
 * or null when it has no frame header.
 */
function jpegInfo(buf) {
  let i = 2;
  let orientation = null;
  while (i + 9 <= buf.length && buf[i] === 0xff) {
    const m = buf[i + 1];
    if (m === 0xff) i += 1;
    else if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) i += 2;
    else if (m === 0xd9 || m === 0xda) return null;
    else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      return width && height ? { width, height, orientation } : null;
    } else {
      const len = buf.readUInt16BE(i + 2);
      if (m === 0xe1 && !orientation) orientation = exifOrientation(buf, i + 4, i + 2 + len);
      i += 2 + len;
    }
  }
  return null;
}

// A camera stores a portrait photo as a landscape grid with EXIF Orientation 6 (or 8, or 3 upside down), and
// sips keeps that grid and that tag when it converts or rotates (checked on macOS 27.0.1, 2026-12-14). The
// ratio is judged on the picture as shown; when the image is converted again, sips turns the grid upright
// (-r) and the tag is set back to 1, so the JPEG is right whether or not Instagram reads the tag. A mirrored orientation (2, 4, 5, 7, which cameras do not write) is left as today.
const ROTATE = { 1: null, 3: '180', 6: '90', 8: '270' };

/**
 * The sips arguments that bring a width x height image inside Instagram's 4:5 to 1.91:1 and 1440 px width,
 * none when it already is. Taller than 4:5: white left and right up to 4:5; wider than 1.91:1: white top and
 * bottom up to 1.91:1; never a crop. An image whose width, once padded, would pass 1440 is scaled first,
 * keeping its ratio: to 1440 wide, or to 1800 high (1440 wide at 4:5) when it is taller than 4:5.
 * Measured with sips on macOS 27.0.1 (2026-12-14): it resamples before it pads whatever the argument order;
 * a pad smaller than the image crops it, so every pad here is at least the (scaled) size; its own
 * --resampleWidth/--resampleHeight round either way (480.64 gave 480, 481.44 gave 481), so the scaled size is
 * ours, given to -z (its ratio is off by under half a pixel).
 */
function fitArgs(width, height) {
  let [w, h] = [width, height];
  const args = [];
  const tall = 5 * w < 4 * h;
  if ((tall ? Math.ceil((4 * h) / 5) : w) > IG_MAX_WIDTH) {
    [w, h] = tall ? [Math.max(1, Math.round((w * IG_MAX_HEIGHT) / h)), IG_MAX_HEIGHT] : [IG_MAX_WIDTH, Math.max(1, Math.round((h * IG_MAX_WIDTH) / w))];
    args.push('-z', String(h), String(w));
  }
  if (5 * w < 4 * h) args.push('--padToHeightWidth', String(h), String(Math.ceil((4 * h) / 5)), '--padColor', 'FFFFFF');
  else if (100 * w > 191 * h) args.push('--padToHeightWidth', String(Math.ceil((100 * w) / 191)), String(w), '--padColor', 'FFFFFF');
  return args;
}

/**
 * The image as JPEG bytes, through macOS sips: converted at its own size, then, when that JPEG as shown (its
 * EXIF rotation applied) is outside Instagram's ratio or width (fitArgs), converted again from the original,
 * turned upright, scaled and padded, so the image is encoded once. Throws with what failed.
 */
async function toJpeg(file) {
  const dir = mkdtempSync(join(tmpdir(), 'shippost-ig-'));
  const sips = async (args, out) => {
    try {
      await run('sips', ['-s', 'format', 'jpeg', ...args, file, '--out', out], { timeout: 60_000 });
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
  };
  try {
    const buf = await sips([], join(dir, 'image.jpg'));
    const info = jpegInfo(buf);
    const turn = ROTATE[info?.orientation?.value ?? 1];
    if (!info || turn === undefined) return buf;
    const quarter = turn === '90' || turn === '270';
    const fit = quarter ? fitArgs(info.height, info.width) : fitArgs(info.width, info.height);
    if (!fit.length) return buf;
    // sips scales the stored grid, then turns it, then pads (macOS 27.0.1, 2026-12-14: a stored 400x300 tagged 6
    // with `-r 90 -z 150 200` came out an upright 150x200): the -z size is given as stored, the pad as shown.
    if (quarter && fit[0] === '-z') [fit[1], fit[2]] = [fit[2], fit[1]];
    const out = await sips([...(turn ? ['-r', turn] : []), ...fit], join(dir, 'fit.jpg'));
    if (turn) jpegInfo(out)?.orientation?.reset(out);
    return out;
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
