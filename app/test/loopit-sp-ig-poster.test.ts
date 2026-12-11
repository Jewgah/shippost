import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-IG): app/scripts/ig-post.mjs publishes ONE queued Instagram item of ONE
// project to that project's Instagram professional account through the Instagram API with Facebook
// Login (graph.facebook.com, resumable video bytes to rupload.facebook.com):
//   node app/scripts/ig-post.mjs --job <id> [--brand <project id>]   (no --brand: the main project)
// The account id and token come from the project's own keys file, `~/.shippost/keys/<id>/instagram.json`
// ({igUserId, accessToken}); facebook.json is never read for Instagram. The item comes from that
// project's Instagram queue (`<draftsDir>/instagram/.queue/` for the main project,
// `<draftsDir>/brands/<id>/instagram/.queue/` for another). The item's `asset` picks the kind: one
// https JPEG URL = an image post, a list of https JPEG URLs = a carousel, a local .mp4 = a Reel sent
// through the resumable upload. Every kind: GET /{ig}/content_publishing_limit first, then the
// container(s) (POST /{ig}/media), wait for the container's status_code FINISHED, then
// POST /{ig}/media_publish with creation_id.
// Meta pages read 2026-12-11: developers.facebook.com/docs/instagram-platform/content-publishing/,
// .../instagram-graph-api/reference/ig-user/media (caption: "Maximum 2200 characters, 30 hashtags")
// and .../reference/ig-user/content_publishing_limit (data[0].quota_usage, data[0].config.quota_total;
// quota_usage is the default field, config must be asked for).
//
// NEVER a real network call: the script runs with a preload that replaces global fetch with a fake
// Graph API (only graph.facebook.com / rupload.facebook.com answer, everything else, the image host
// included, throws), disables node:http(s), and points any env proxy at a dead local port. HOME is a
// temp dir, so the real ~/.shippost is never read; the config and drafts dir are temp too. The status
// poll is made fast with SHIPPOST_IG_POLL_MS (the delay between two status reads, in milliseconds).
//
// Not pinned on purpose: the Graph API version in the path, Meta's error wording, the quota numbers,
// which parameter carries the token (query, body or header) on graph.facebook.com, the poll delay,
// the exact caption cut, the exact url format of a post beyond its instagram.com host.

const script = path.resolve(__dirname, "..", "scripts", "ig-post.mjs");
const MAIN_IG = "17800000000000002";
const ACME_IG = "17800000000000001";
const MAIN_TOKEN = "fake-main-ig-token-SHOULD-NEVER-PRINT";
const ACME_TOKEN = "fake-acme-ig-token-SHOULD-NEVER-PRINT";
const BETA_FB_TOKEN = "fake-beta-facebook-token-SHOULD-NEVER-PRINT";
const TOKENS = [MAIN_TOKEN, ACME_TOKEN, BETA_FB_TOKEN];
const REFUSAL = "acme fake refusal: this account cannot publish that media";
const MP4_MARK = "ACME-FAKE-MP4-BYTES-0001";
const IMG = (n: number, ext = "jpg") => `https://cdn.acme.example/shippost/launch-${n}.${ext}`;
const RETRY = /check the account before retrying/i;

const FAKE_GRAPH = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.FAKE_IG_LOG;
const USERS = JSON.parse(process.env.FAKE_IG_USERS || '{}');
const FAIL = process.env.FAKE_IG_FAIL || '';
const STATUS = process.env.FAKE_IG_STATUS || '';
const QUOTA = JSON.parse(process.env.FAKE_IG_QUOTA || '{"usage":1,"total":100}');
const rec = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const refuse = (name) => () => { rec({ blocked: name }); throw new Error('the test blocks node:' + name); };
for (const [mod, name] of [[http, 'http'], [https, 'https']]) { mod.request = refuse(name); mod.get = refuse(name); }
syncBuiltinESMExports();
let n = 0;
const uid = () => String(process.pid) + String(++n) + String(Date.now() % 100000);
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const latin = (buf) => Buffer.from(buf).toString('latin1');
async function readBody(b, params) {
  if (b == null) return '';
  if (typeof b === 'string') return b;
  if (b instanceof URLSearchParams) { for (const [k, v] of b) params[k] = v; return b.toString(); }
  if (b instanceof FormData) {
    const parts = [];
    for (const [k, v] of b.entries()) {
      if (typeof v === 'string') { params[k] = v; parts.push(k + '=' + v); }
      else parts.push(k + '=[file ' + (v.type || '') + '] ' + latin(await v.arrayBuffer()));
    }
    return parts.join('&');
  }
  if (b instanceof Blob) return latin(await b.arrayBuffer());
  if (b instanceof ArrayBuffer) return latin(b);
  if (ArrayBuffer.isView(b)) return latin(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
  if (typeof b.getReader === 'function') return latin(await new Response(b).arrayBuffer());
  if (typeof b[Symbol.asyncIterator] === 'function') { const c = []; for await (const x of b) c.push(Buffer.from(x)); return latin(Buffer.concat(c)); }
  return String(b);
}
const containers = {};
const media = {};
const truthy = (v) => v === true || v === 'true' || v === '1';
globalThis.fetch = async (input, init = {}) => {
  let url, method, headers, rawBody;
  if (input instanceof Request) { url = input.url; method = input.method; headers = new Headers(input.headers); rawBody = input.body ? await input.clone().arrayBuffer() : null; }
  else { url = String(input instanceof URL ? input.href : input); method = String(init.method || 'GET').toUpperCase(); headers = new Headers(init.headers || {}); rawBody = init.body; }
  const u = new URL(url);
  const params = {};
  for (const [k, v] of u.searchParams) params[k] = v;
  const body = await readBody(rawBody, params);
  if (typeof rawBody === 'string' || (rawBody && !(rawBody instanceof FormData) && !(rawBody instanceof URLSearchParams) && body.length < 20000)) {
    try { const j = JSON.parse(body); if (j && typeof j === 'object') for (const [k, v] of Object.entries(j)) params[k] = typeof v === 'string' ? v : JSON.stringify(v); }
    catch { if (/^[\w.%+-]+=/.test(body) && !/[\x00-\x08]/.test(body)) for (const [k, v] of new URLSearchParams(body)) params[k] = v; }
  }
  const auth = headers.get('authorization') || '';
  const token = params.access_token || auth.replace(/^(Bearer|OAuth)\s+/i, '');
  const entry = { method, url, host: u.hostname, path: u.pathname, auth, offset: headers.get('offset'), fileSize: headers.get('file_size'), params, body: body.slice(0, 6000), token };
  if (!/^(graph|rupload)\.facebook\.com$/.test(u.hostname)) { rec(entry); throw new TypeError('fetch failed: the test blocks ' + u.hostname); }
  const out = (status, obj) => { rec({ ...entry, status, returned: obj }); return reply(status, obj); };
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] && /^v\d+(\.\d+)?$/.test(segs[0])) segs.shift();
  const fail = (what) => {
    if (FAIL === what + ':500') return out(500, { error: { message: 'fake Graph: an unexpected error has occurred', type: 'OAuthException', code: 2, is_transient: true } });
    if (FAIL === what + ':400') return out(400, { error: { message: '${REFUSAL}', type: 'OAuthException', code: 100 } });
    if (FAIL === what + ':timeout') { rec({ ...entry, status: 'timeout' }); throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }
    return null;
  };
  const igOfToken = Object.keys(USERS).find((k) => USERS[k].token === token);
  if (u.hostname === 'rupload.facebook.com') {
    const cid = segs[segs.length - 1];
    const c = containers[cid];
    if (method !== 'POST' || !c || !c.resumable) return out(404, { debug_info: { retriable: false, type: 'NotFound', message: 'fake upload host: no such upload session ' + cid } });
    if (!/^OAuth\s+/i.test(auth) || token !== USERS[c.ig].token) return out(401, { debug_info: { retriable: false, type: 'AuthorizationError', message: 'fake upload host: wrong token' } });
    c.uploaded = true;
    return out(200, { success: true, message: 'Upload successful.' });
  }
  if (!token || !igOfToken) return out(400, { error: { message: 'fake Graph: invalid OAuth access token', type: 'OAuthException', code: 190 } });
  const [id, edge] = segs;
  if (USERS[id] && id !== igOfToken) return out(403, { error: { message: 'fake Graph: this token is not for account ' + id, code: 10 } });
  if (method === 'GET' && USERS[id] && edge === 'content_publishing_limit') {
    const fields = String(params.fields || 'quota_usage').split(',');
    const row = { quota_usage: QUOTA.usage };
    if (fields.includes('config')) row.config = { quota_total: QUOTA.total, quota_duration: 86400 };
    return out(200, { data: [row] });
  }
  if (method === 'GET' && USERS[id] && !edge) return out(200, { id, username: USERS[id].username });
  if (method === 'POST' && USERS[id] && edge === 'media') {
    const f = fail('container'); if (f) return f;
    const cid = 'cont' + uid();
    if (truthy(params.is_carousel_item)) {
      if (!/^https:\/\//.test(params.image_url || '')) return out(400, { error: { message: 'fake Graph: a carousel item needs a public image_url', code: 100 } });
      containers[cid] = { ig: id, child: true, finished: true, reads: 0 };
      return out(200, { id: cid });
    }
    const type = String(params.media_type || '').toUpperCase();
    if (type === 'CAROUSEL') {
      const kids = String(params.children || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (kids.length < 2 || kids.some((k) => !containers[k] || !containers[k].child || containers[k].ig !== id)) return out(400, { error: { message: 'fake Graph: invalid children', code: 100 } });
      containers[cid] = { ig: id, kind: 'carousel', reads: 0, finished: false };
      return out(200, { id: cid });
    }
    if (type === 'REELS') {
      if (params.upload_type === 'resumable') {
        containers[cid] = { ig: id, kind: 'video', resumable: true, uploaded: false, reads: 0, finished: false };
        return out(200, { id: cid, uri: 'https://rupload.facebook.com/ig-api-upload/v27.0/' + cid });
      }
      if (!/^https:\/\//.test(params.video_url || '')) return out(400, { error: { message: 'fake Graph: video_url must be on a public server', code: 100 } });
      containers[cid] = { ig: id, kind: 'video', uploaded: true, reads: 0, finished: false };
      return out(200, { id: cid });
    }
    if (!/^https:\/\/.+\.jpe?g$/i.test(params.image_url || '')) return out(400, { error: { message: 'fake Graph: only a public JPEG image_url is supported', code: 100 } });
    containers[cid] = { ig: id, kind: 'image', reads: 0, finished: false };
    return out(200, { id: cid });
  }
  if (method === 'POST' && USERS[id] && edge === 'media_publish') {
    const f = fail('publish'); if (f) return f;
    const c = containers[params.creation_id];
    if (!c || c.ig !== id || c.child) return out(400, { error: { message: 'fake Graph: no such container', code: 100 } });
    if (!c.finished) return out(400, { error: { message: 'fake Graph: the media is not ready for publishing, please wait for a moment', code: 9007 } });
    const mid = 'media' + uid();
    media[mid] = { ig: id, kind: c.kind };
    c.published = true;
    return out(200, { id: mid });
  }
  if (method === 'GET' && !edge && containers[id]) {
    const c = containers[id];
    if (c.ig !== igOfToken) return out(403, { error: { message: 'fake Graph: not your container', code: 10 } });
    c.reads++;
    let code;
    if (c.published) code = 'PUBLISHED';
    else if (c.child) code = 'FINISHED';
    else if (STATUS === 'STUCK') code = 'IN_PROGRESS';
    else if (STATUS === 'ERROR' || STATUS === 'EXPIRED') code = STATUS;
    else if (c.kind === 'video' && !c.uploaded) code = 'IN_PROGRESS';
    else code = c.reads >= 2 ? 'FINISHED' : 'IN_PROGRESS';
    if (code === 'FINISHED') c.finished = true;
    return out(200, { id, status_code: code, ...(code === 'ERROR' ? { status: 'Error: fake processing error' } : {}) });
  }
  if (method === 'GET' && !edge && media[id]) {
    const m = media[id];
    return out(200, { id, permalink: 'https://www.instagram.com/' + (m.kind === 'video' ? 'reel' : 'p') + '/FAKE' + id + '/', media_type: m.kind === 'video' ? 'VIDEO' : m.kind === 'carousel' ? 'CAROUSEL_ALBUM' : 'IMAGE' });
  }
  return out(404, { error: { message: 'fake Graph has no ' + method + ' ' + u.pathname } });
};
`;

type Req = {
  method?: string;
  url?: string;
  host?: string;
  path?: string;
  auth?: string;
  offset?: string | null;
  fileSize?: string | null;
  params?: Record<string, string>;
  body?: string;
  token?: string;
  status?: number | string;
  returned?: Record<string, unknown>;
  blocked?: string;
};
type Line = Record<string, unknown>;

let tmp: string;
let home: string;
let drafts: string;
let preload: string;
let logFile: string;

const queueDirOf = (brand?: string) => (brand ? path.join(drafts, "brands", brand, "instagram", ".queue") : path.join(drafts, "instagram", ".queue"));
const visualsOf = (brand?: string) => (brand ? path.join(drafts, "brands", brand, "instagram", ".visuals") : path.join(drafts, "instagram", ".visuals"));
const writeKeys = (brand: string, file: string, o: Record<string, string>) => {
  const dir = path.join(home, ".shippost", "keys", brand);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify(o), { mode: 0o600 });
};
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  channel: "instagram",
  draft: "2031-03-01_120000",
  option: 2,
  topic: "the instagram queue",
  mode: "personal",
  text: `Post ${id}: an approved Instagram post goes out to the account.`,
  repost: "",
  status: "queued",
  approved: true,
  createdAt: "2031-03-01T12:00:00.000Z",
  ...extra,
});
const writeItem = (o: Record<string, unknown>, brand?: string) => {
  fs.mkdirSync(queueDirOf(brand), { recursive: true });
  fs.writeFileSync(path.join(queueDirOf(brand), `${o.id}.json`), JSON.stringify(o, null, 2));
};
const readItem = (id: string, brand?: string) => JSON.parse(fs.readFileSync(path.join(queueDirOf(brand), `${id}.json`), "utf8")) as Record<string, unknown>;
const requests = (): Req[] =>
  fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Req) : [];
const ledgerFile = () => path.join(drafts, "ledger.jsonl");
const ledger = (): Line[] =>
  fs.existsSync(ledgerFile()) && fs.statSync(ledgerFile()).isFile()
    ? fs.readFileSync(ledgerFile(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line)
    : [];
const segsOf = (r: Req) => {
  const segs = (r.path ?? "").split("/").filter(Boolean);
  if (segs[0] && /^v\d+(\.\d+)?$/.test(segs[0])) segs.shift();
  return segs;
};
const graph = (r: Req) => r.host === "graph.facebook.com";
const containersOf = (rs: Req[]) => rs.filter((r) => r.method === "POST" && graph(r) && segsOf(r)[1] === "media");
const publishes = (rs: Req[]) => rs.filter((r) => r.method === "POST" && graph(r) && segsOf(r)[1] === "media_publish");
const limits = (rs: Req[]) => rs.filter((r) => r.method === "GET" && graph(r) && segsOf(r)[1] === "content_publishing_limit");
const uploads = (rs: Req[]) => rs.filter((r) => r.method === "POST" && r.host === "rupload.facebook.com");
const statusReads = (rs: Req[], cid: string) => rs.filter((r) => r.method === "GET" && graph(r) && segsOf(r)[0] === cid && !segsOf(r)[1]);
const posts = (rs: Req[]) => rs.filter((r) => r.method === "POST");
const idOf = (r: Req | undefined) => String(r?.returned?.id ?? "");
const isTrue = (v: unknown) => v === "true" || v === "1" || v === true;
const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []))
    : [];
const tokensIn = (s: string) => TOKENS.filter((t) => s.includes(t));

function run(args: string[], extra: Record<string, string> = {}) {
  fs.rmSync(logFile, { force: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SHIPPOST_CONFIG: path.join(tmp, "config.json"),
    SHIPPOST_IG_POLL_MS: "5",
    FAKE_IG_LOG: logFile,
    FAKE_IG_USERS: JSON.stringify({
      [MAIN_IG]: { token: MAIN_TOKEN, username: "main_fake_ig" },
      [ACME_IG]: { token: ACME_TOKEN, username: "acme_fake_ig" },
    }),
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "",
    ...extra,
  };
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args],
    { env, encoding: "utf8", timeout: 60_000 }
  );
  return { code: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}`, rs: requests() };
}

/** No token on stdout/stderr, nor in any file under the drafts dir (queue items, logs, ledger). */
function expectNoLeak(where: string, outs: string[]) {
  for (const out of outs) expect(tokensIn(out), `IG-TOKEN: ${where}: a token was printed`).toEqual([]);
  for (const f of filesUnder(drafts)) expect(tokensIn(fs.readFileSync(f, "latin1")), `IG-TOKEN: ${where}: a token was written to ${path.relative(tmp, f)}`).toEqual([]);
}

const expectOnlyGraph = (rs: Req[], where: string) =>
  expect(
    rs.filter((r) => r.blocked || !/^(graph|rupload)\.facebook\.com$/.test(r.host ?? "")).map((r) => r.blocked ?? r.url),
    `IG-HOSTS: ${where}: a request went somewhere other than the fake Graph API (the image host is never fetched)`
  ).toEqual([]);

/** The limit read comes before the first container, the container before its publish. */
const expectOrder = (rs: Req[], seq: (Req | undefined)[], what: string) => {
  const idx = seq.map((r) => (r ? rs.indexOf(r) : -1));
  expect(idx.every((i) => i >= 0) && idx.every((v, i) => i === 0 || v > idx[i - 1]), what).toBe(true);
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ig-post-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: drafts, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main", kind: "personal", siteUrl: "", repos: [], accounts: { instagram: { handle: "main_ig", instagramId: MAIN_IG, created: true } } },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { instagram: { handle: "acme_ig", instagramId: ACME_IG, created: true } } },
        { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: { facebook: { pageId: "100000000000003", created: true }, instagram: { created: true } } },
      ],
    })
  );
  writeKeys("main", "instagram.json", { igUserId: MAIN_IG, accessToken: MAIN_TOKEN });
  writeKeys("acme", "instagram.json", { igUserId: ACME_IG, accessToken: ACME_TOKEN });
  // Beta has a Facebook keys file only: it must never stand in for Instagram.
  writeKeys("beta", "facebook.json", { pageId: "100000000000003", pageToken: BETA_FB_TOKEN });
  preload = path.join(tmp, "fake-graph.mjs");
  fs.writeFileSync(preload, FAKE_GRAPH);
  logFile = path.join(tmp, "fetch.jsonl");
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("ig-post.mjs publishes", () => {
  it("IG-PUBLISH: an image, a carousel and a Reel, each to its own project's account with that project's token, quota read first, wait for FINISHED, one ledger line each, never twice", () => {
    // 1. Acme, one public JPEG: limit read, one container with image_url, wait FINISHED, media_publish.
    writeItem(item("i1", { asset: IMG(1) }), "acme");
    const r1 = run(["--job", "i1", "--brand", "acme"]);
    expectOnlyGraph(r1.rs, "image post");
    const c1 = containersOf(r1.rs);
    const p1 = publishes(r1.rs);
    expect(
      { code: r1.code, status: readItem("i1", "acme").status, containers: c1.map((r) => segsOf(r)[0]), publishes: p1.map((r) => segsOf(r)[0]) },
      `IG-PUBLISH-IMAGE: an Acme JPEG goes out as one container then one media_publish on the Acme account (${r1.out.slice(0, 600)})`
    ).toEqual({ code: 0, status: "posted", containers: [ACME_IG], publishes: [ACME_IG] });
    expect(c1[0].params?.image_url, "IG-PUBLISH-IMAGE: the container carries the public JPEG address").toBe(IMG(1));
    expect(c1[0].params?.caption, "IG-CAPTION: a caption under the limit is sent as written").toBe(item("i1").text);
    expect(p1[0].params?.creation_id, "IG-PUBLISH-IMAGE: media_publish names the container").toBe(idOf(c1[0]));
    const ready1 = statusReads(r1.rs, idOf(c1[0])).find((r) => r.returned?.status_code === "FINISHED");
    expectOrder(r1.rs, [limits(r1.rs)[0], c1[0], ready1, p1[0]], "IG-ORDER: the publishing limit is read, then the container, then its status FINISHED, then media_publish");
    expect([...new Set(r1.rs.map((r) => r.token))], "IG-PROJECT: every request of an Acme post carries Acme's token, never the main one").toEqual([ACME_TOKEN]);
    expect(r1.rs.some((r) => (r.url ?? "").includes(MAIN_IG) || (r.body ?? "").includes(MAIN_IG)), "IG-PROJECT: an Acme post never addresses the main account").toBe(false);

    const l1 = ledger();
    expect(l1.length, "IG-LEDGER: one line for the published post").toBe(1);
    expect(l1[0], "IG-LEDGER: the line names the project, the channel, the account, the draft and option, the kind, no cost").toMatchObject({
      brand: "acme",
      channel: "instagram",
      account: "acme_ig",
      draft: "2031-03-01_120000",
      option: 2,
      kind: "image",
      cost: null,
    });
    expect(l1[0].postId, "IG-LEDGER: postId is the media id media_publish returned").toBe(idOf(p1[0]));
    expect(String(l1[0].url), "IG-LEDGER: the line has the post's https address on instagram.com").toMatch(/^https:\/\/(www\.)?instagram\.com\//);
    expect(Number.isNaN(Date.parse(String(l1[0].at))), "IG-LEDGER: `at` is a date").toBe(false);
    expect(readItem("i1", "acme").url, "the posted item keeps the same address").toBe(l1[0].url);

    // 2. Main project (no --brand), a carousel of three public JPEGs.
    const imgs = [IMG(2), IMG(3, "jpeg"), IMG(4)];
    writeItem(item("c1", { asset: imgs, option: 3 }));
    const r2 = run(["--job", "c1"]);
    expectOnlyGraph(r2.rs, "carousel");
    const c2 = containersOf(r2.rs);
    const kids = c2.filter((r) => isTrue(r.params?.is_carousel_item));
    const album = c2.filter((r) => String(r.params?.media_type ?? "").toUpperCase() === "CAROUSEL");
    const p2 = publishes(r2.rs);
    expect(
      { code: r2.code, status: readItem("c1").status, kids: kids.map((r) => r.params?.image_url), albums: album.length, publishes: p2.length },
      `IG-PUBLISH-CAROUSEL: a list of JPEG addresses goes out as one carousel item container per image, one CAROUSEL container, one media_publish (${r2.out.slice(0, 600)})`
    ).toEqual({ code: 0, status: "posted", kids: imgs, albums: 1, publishes: 1 });
    expect(String(album[0].params?.children ?? "").split(",").map((s) => s.trim()), "IG-PUBLISH-CAROUSEL: the carousel's children are the item containers, in order").toEqual(kids.map(idOf));
    expect(album[0].params?.caption, "IG-PUBLISH-CAROUSEL: the text is the carousel's caption").toBe(item("c1").text);
    expect(p2[0].params?.creation_id, "IG-PUBLISH-CAROUSEL: media_publish names the carousel container").toBe(idOf(album[0]));
    expect(c2.concat(p2).every((r) => segsOf(r)[0] === MAIN_IG), "IG-PROJECT: a main-project carousel goes to the main account").toBe(true);
    expect([...new Set(r2.rs.map((r) => r.token))], "IG-PROJECT: a main-project post carries the main token only").toEqual([MAIN_TOKEN]);
    expectOrder(r2.rs, [limits(r2.rs)[0], c2[0]], "IG-ORDER: the publishing limit is read before the first container");

    // 3. Acme, a Reel from a local .mp4: resumable container, bytes to rupload, wait FINISHED, publish.
    fs.mkdirSync(visualsOf("acme"), { recursive: true });
    const mp4 = path.join(visualsOf("acme"), "v1-v5.mp4");
    const bytes = Buffer.concat([Buffer.from("000000186674797069736f6d", "hex"), Buffer.from(MP4_MARK), Buffer.alloc(4096, 7)]);
    fs.writeFileSync(mp4, bytes);
    writeItem(item("v1", { asset: mp4, option: 4 }), "acme");
    const r3 = run(["--job", "v1", "--brand", "acme"]);
    expectOnlyGraph(r3.rs, "reel");
    const c3 = containersOf(r3.rs);
    const up = uploads(r3.rs);
    const p3 = publishes(r3.rs);
    const cid = idOf(c3[0]);
    expect(
      {
        code: r3.code,
        status: readItem("v1", "acme").status,
        containers: c3.length,
        type: String(c3[0]?.params?.media_type ?? "").toUpperCase(),
        upload: c3[0]?.params?.upload_type,
        uploads: up.length > 0,
        publishes: p3.length,
      },
      `IG-PUBLISH-REEL: a local .mp4 goes out as a REELS container with upload_type resumable, its bytes to rupload.facebook.com, one media_publish (${r3.out.slice(0, 600)})`
    ).toEqual({ code: 0, status: "posted", containers: 1, type: "REELS", upload: "resumable", uploads: true, publishes: 1 });
    expect(c3[0].params?.caption, "IG-PUBLISH-REEL: the text is the Reel's caption").toBe(item("v1").text);
    expect(up.every((r) => (r.path ?? "").endsWith(`/${cid}`)), "IG-PUBLISH-REEL: the bytes go to the upload address of the container").toBe(true);
    expect(up.every((r) => /^OAuth\s+/i.test(r.auth ?? "") && r.token === ACME_TOKEN), "IG-PUBLISH-REEL: the upload is authorized with `OAuth <Acme token>`").toBe(true);
    expect(up.map((r) => r.body ?? "").join(""), "IG-PUBLISH-REEL: the video's bytes are uploaded").toContain(MP4_MARK);
    expect(up[0].fileSize, "IG-PUBLISH-REEL: file_size is the file's byte count").toBe(String(bytes.length));
    expect(p3[0].params?.creation_id, "IG-PUBLISH-REEL: media_publish names the Reel container").toBe(cid);
    const ready3 = statusReads(r3.rs, cid).find((r) => r.returned?.status_code === "FINISHED");
    expectOrder(r3.rs, [limits(r3.rs)[0], c3[0], up[0], ready3, p3[0]], "IG-ORDER: limit, container, upload, status FINISHED, then media_publish");
    expect([...new Set(r3.rs.map((r) => r.token))], "IG-PROJECT: an Acme Reel carries Acme's token only").toEqual([ACME_TOKEN]);

    // 4. A caption over Instagram's 2,200 characters is cut, and the hashtags at its end stay at its end.
    const tags = "#acme #shipping #buildinpublic";
    const long = `${"Long launch story, sentence after sentence. ".repeat(60).trim()}\n\n${tags}`;
    writeItem(item("l1", { asset: IMG(5), text: long, option: 5 }), "acme");
    const r4 = run(["--job", "l1", "--brand", "acme"]);
    const cap = String(containersOf(r4.rs)[0]?.params?.caption ?? "");
    expect(
      { code: r4.code, status: readItem("l1", "acme").status, fits: cap.length > 0 && cap.length <= 2200, tagsLast: cap.trimEnd().endsWith(tags) },
      `IG-CAPTION: a ${long.length}-character caption is cut to at most 2,200 with its trailing hashtags still last (got ${cap.length}: ...${cap.slice(-80)}) (${r4.out.slice(0, 300)})`
    ).toEqual({ code: 0, status: "posted", fits: true, tagsLast: true });
    expect(cap.startsWith("Long launch story"), "IG-CAPTION: the cut keeps the start of the text").toBe(true);

    const all = ledger();
    expect(all.map((l) => [l.brand, l.account, l.kind, l.option]), "IG-LEDGER: one line per published post, with its kind").toEqual([
      ["acme", "acme_ig", "image", 2],
      ["main", "main_ig", "carousel", 3],
      ["acme", "acme_ig", "video", 4],
      ["acme", "acme_ig", "image", 5],
    ]);
    expect(all.every((l) => l.channel === "instagram" && l.cost === null && typeof l.postId === "string" && l.postId !== ""), "IG-LEDGER: channel instagram, no cost, a media id").toBe(true);
    expect([all[1].postId, all[2].postId], "IG-LEDGER: postId is the media id media_publish returned").toEqual([idOf(p2[0]), idOf(p3[0])]);

    // 5. A second run of an item already posted sends nothing and records nothing.
    const again = run(["--job", "i1", "--brand", "acme"]);
    expect(
      { posts: posts(again.rs).length, status: readItem("i1", "acme").status, lines: ledger().length },
      "IG-ONCE: running a posted item again publishes nothing and adds no ledger line"
    ).toEqual({ posts: 0, status: "posted", lines: 4 });

    expectNoLeak("after four posts", [r1.out, r2.out, r3.out, r4.out, again.out]);
  }, 180_000);
});

describe("ig-post.mjs refusals and failures", () => {
  it("IG-FAIL: a local or non-JPEG image and a used-up quota send nothing, a 4xx goes back to the queue, a 5xx or an ERROR/EXPIRED container fails (check the account), no keys of its own sends nothing", () => {
    // A local image file: Instagram needs a public JPEG address. Refused before any request.
    fs.mkdirSync(visualsOf(), { recursive: true });
    const jpg = path.join(visualsOf(), "x1-v1.jpg");
    fs.writeFileSync(jpg, Buffer.from("ffd8ffe000104a464946", "hex"));
    writeItem(item("x1", { asset: jpg }));
    const r1 = run(["--job", "x1"]);
    const i1 = readItem("x1");
    expect(
      { requests: r1.rs.length, status: i1.status, publicJpeg: /public/i.test(String(i1.error ?? "")) && /JPE?G/i.test(String(i1.error ?? "")) },
      `IG-LOCAL-IMAGE: a local image is refused before any request, left queued with a message that Instagram needs a public JPEG address (${String(i1.error ?? "").slice(0, 200)} | ${r1.out.slice(0, 300)})`
    ).toEqual({ requests: 0, status: "queued", publicJpeg: true });
    expect(r1.code, "a refused post is a non-zero exit").not.toBe(0);

    // A public address that is not a JPEG, and a carousel with one local file among its URLs: same refusal, no container.
    writeItem(item("x2", { asset: IMG(6, "png") }), "acme");
    const r2 = run(["--job", "x2", "--brand", "acme"]);
    writeItem(item("x3", { asset: [IMG(7), jpg] }), "acme");
    const r3 = run(["--job", "x3", "--brand", "acme"]);
    expect(
      {
        png: [posts(r2.rs).length, readItem("x2", "acme").status, /JPE?G/i.test(String(readItem("x2", "acme").error ?? ""))],
        mixed: [posts(r3.rs).length, readItem("x3", "acme").status, /public/i.test(String(readItem("x3", "acme").error ?? ""))],
      },
      `IG-LOCAL-IMAGE: a PNG address, or a carousel holding a local file, creates no container and stays queued with the message (${r2.out.slice(0, 200)} | ${r3.out.slice(0, 200)})`
    ).toEqual({ png: [0, "queued", true], mixed: [0, "queued", true] });

    // The day's quota is used: the limit is read (the stub sees it), no container, left queued with a message.
    writeItem(item("q1", { asset: IMG(8) }), "acme");
    const r4 = run(["--job", "q1", "--brand", "acme"], { FAKE_IG_QUOTA: JSON.stringify({ usage: 25, total: 25 }) });
    const i4 = readItem("q1", "acme");
    expect(
      { limitRead: limits(r4.rs).length > 0, posts: posts(r4.rs).length, status: i4.status, says: /quota|limit/i.test(String(i4.error ?? "")) },
      `IG-QUOTA: with the publishing limit used up, the limit is read, nothing is created, the item stays queued with a message (${String(i4.error ?? "").slice(0, 200)} | ${r4.out.slice(0, 300)})`
    ).toEqual({ limitRead: true, posts: 0, status: "queued", says: true });

    // A 4xx on the container: refused, nothing went out: back to the queue with the error text.
    writeItem(item("f1", { asset: IMG(9) }), "acme");
    const r5 = run(["--job", "f1", "--brand", "acme"], { FAKE_IG_FAIL: "container:400" });
    const i5 = readItem("f1", "acme");
    expect(
      { status: i5.status, hasText: String(i5.error ?? "").includes(REFUSAL), containers: containersOf(r5.rs).length, publishes: publishes(r5.rs).length },
      `IG-FAIL-4XX: a refused container puts the item back in the queue with the error text, nothing published (${r5.out.slice(0, 400)})`
    ).toEqual({ status: "queued", hasText: true, containers: 1, publishes: 0 });

    // A 4xx on a Reel's container: nothing uploaded.
    fs.mkdirSync(visualsOf("acme"), { recursive: true });
    const mp4 = path.join(visualsOf("acme"), "f2-v5.mp4");
    fs.writeFileSync(mp4, Buffer.concat([Buffer.from(MP4_MARK), Buffer.alloc(2048, 3)]));
    writeItem(item("f2", { asset: mp4 }), "acme");
    const r6 = run(["--job", "f2", "--brand", "acme"], { FAKE_IG_FAIL: "container:400" });
    expect(
      { status: readItem("f2", "acme").status, uploads: uploads(r6.rs).length, publishes: publishes(r6.rs).length },
      `IG-FAIL-4XX: a Reel refused at its container goes back to the queue, nothing uploaded (${r6.out.slice(0, 400)})`
    ).toEqual({ status: "queued", uploads: 0, publishes: 0 });

    // A 5xx on media_publish: it may have gone out: failed, sent once.
    writeItem(item("f3", { asset: IMG(10) }), "acme");
    const r7 = run(["--job", "f3", "--brand", "acme"], { FAKE_IG_FAIL: "publish:500" });
    const i7 = readItem("f3", "acme");
    expect(
      { status: i7.status, checkAccount: RETRY.test(String(i7.error ?? "")), publishes: publishes(r7.rs).length },
      `IG-FAIL-5XX: a 5xx on media_publish marks the item failed with "check the account before retrying", sent once (${r7.out.slice(0, 400)})`
    ).toEqual({ status: "failed", checkAccount: true, publishes: 1 });

    // A timeout on media_publish: same rule.
    writeItem(item("f4", { asset: [IMG(11), IMG(12)] }));
    const r8 = run(["--job", "f4"], { FAKE_IG_FAIL: "publish:timeout" });
    const i8 = readItem("f4");
    expect(
      { status: i8.status, checkAccount: RETRY.test(String(i8.error ?? "")), publishes: publishes(r8.rs).length },
      `IG-FAIL-TIMEOUT: a timeout on media_publish marks the item failed with "check the account before retrying", sent once (${r8.out.slice(0, 400)})`
    ).toEqual({ status: "failed", checkAccount: true, publishes: 1 });

    // A container that ends ERROR (an image) or EXPIRED (a Reel): failed, never published.
    writeItem(item("e1", { asset: IMG(13) }), "acme");
    const r9 = run(["--job", "e1", "--brand", "acme"], { FAKE_IG_STATUS: "ERROR" });
    const mp4b = path.join(visualsOf("acme"), "e2-v5.mp4");
    fs.writeFileSync(mp4b, Buffer.concat([Buffer.from(MP4_MARK), Buffer.alloc(2048, 4)]));
    writeItem(item("e2", { asset: mp4b }), "acme");
    const r10 = run(["--job", "e2", "--brand", "acme"], { FAKE_IG_STATUS: "EXPIRED" });
    const e1 = readItem("e1", "acme");
    const e2 = readItem("e2", "acme");
    expect(
      {
        error: [e1.status, RETRY.test(String(e1.error ?? "")), publishes(r9.rs).length],
        expired: [e2.status, RETRY.test(String(e2.error ?? "")), publishes(r10.rs).length],
      },
      `IG-FAIL-STATUS: a container ending ERROR or EXPIRED marks the item failed with "check the account before retrying", nothing published (${r9.out.slice(0, 300)} | ${r10.out.slice(0, 300)})`
    ).toEqual({ error: ["failed", true, 0], expired: ["failed", true, 0] });

    // A container that never finishes: the poll is bounded, the run ends, nothing is published.
    writeItem(item("s1", { asset: IMG(14) }), "acme");
    const r11 = run(["--job", "s1", "--brand", "acme"], { FAKE_IG_STATUS: "STUCK" });
    const s1 = readItem("s1", "acme");
    expect(
      { ended: r11.code !== null && r11.code !== 0, polled: statusReads(r11.rs, idOf(containersOf(r11.rs)[0])).length > 1, publishes: publishes(r11.rs).length, settled: !["posted", "posting"].includes(String(s1.status)) },
      `IG-FAIL-STUCK: a container stuck IN_PROGRESS is read a bounded number of times, the run ends non-zero, nothing published, the item not left posting (${String(s1.status)} ${r11.out.slice(0, 300)})`
    ).toEqual({ ended: true, polled: true, publishes: 0, settled: true });

    expect(ledger(), "IG-FAIL: a failed or refused post writes no ledger line").toEqual([]);

    // Positive control on the same fake: the re-queued item goes out on the next run, and only then is it in the ledger.
    const r12 = run(["--job", "f1", "--brand", "acme"]);
    expect(
      { code: r12.code, status: readItem("f1", "acme").status, publishes: publishes(r12.rs).length, lines: ledger().length },
      `IG-FAIL-4XX: the re-queued post goes out on the next run (${r12.out.slice(0, 400)})`
    ).toEqual({ code: 0, status: "posted", publishes: 1, lines: 1 });

    // Beta has a facebook.json but no instagram.json: nothing is sent, the item is left queued.
    writeItem(item("b1", { asset: IMG(15) }), "beta");
    const r13 = run(["--job", "b1", "--brand", "beta"]);
    expect(
      { nonZero: r13.code !== 0, requests: r13.rs.length, status: readItem("b1", "beta").status },
      `IG-NOKEYS: a project with no instagram.json of its own (its facebook.json does not count) sends nothing (${r13.out.slice(0, 300)})`
    ).toEqual({ nonZero: true, requests: 0, status: "queued" });

    // A ledger that cannot be written never fails the post.
    fs.rmSync(ledgerFile(), { force: true });
    fs.mkdirSync(ledgerFile());
    writeItem(item("f6", { asset: IMG(16) }), "acme");
    const r14 = run(["--job", "f6", "--brand", "acme"]);
    expect({ code: r14.code, status: readItem("f6", "acme").status }, `IG-LEDGER-ERROR: an unwritable ledger never fails a published post (${r14.out.slice(0, 400)})`).toEqual({
      code: 0,
      status: "posted",
    });

    for (const r of [r1, r2, r3, r4, r5, r6, r7, r8, r9, r10, r11, r12, r13, r14]) expectOnlyGraph(r.rs, "failures");
    expectNoLeak("after the failures", [r1, r2, r3, r4, r5, r6, r7, r8, r9, r10, r11, r12, r13, r14].map((r) => r.out));
  }, 240_000);
});
