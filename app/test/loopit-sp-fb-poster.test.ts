import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-FB): app/scripts/fb-post.mjs publishes ONE queued Facebook item of ONE
// project to that project's Page through the Graph API:
//   node app/scripts/fb-post.mjs --job <id> [--brand <project id>]   (no --brand: the main project)
//   node app/scripts/fb-post.mjs --check [--brand <project id>]
// The project's Page id and Page token come from its own keys file, `~/.shippost/keys/<id>/facebook.json`
// ({pageId, pageToken}); the item from that project's Facebook queue (`<draftsDir>/facebook/.queue/` for
// the main project, `<draftsDir>/brands/<id>/facebook/.queue/` for another). The item's `asset` picks the
// kind: none = a text post (POST /{page}/feed), an image = a photo post (POST /{page}/photos), an .mp4 =
// a Reel (/{page}/video_reels start, the bytes to the upload host, finish).
//
// NEVER a real network call: the script runs with a preload that replaces global fetch with a fake
// Graph API (only graph.facebook.com / rupload.facebook.com answer, everything else throws), disables
// node:http(s), and points any env proxy at a dead local port. HOME is a temp dir, so the real
// ~/.shippost is never read; the config and drafts dir are temp too.
//
// Not pinned on purpose: the Graph API version in the path, Meta's error wording, rate limits, which
// parameter carries the token (query, body or header), the exact url format of a post.

const script = path.resolve(__dirname, "..", "scripts", "fb-post.mjs");
const MAIN_PAGE = "100000000000002";
const ACME_PAGE = "100000000000001";
const MAIN_TOKEN = "fake-main-page-token-SHOULD-NEVER-PRINT";
const ACME_TOKEN = "fake-acme-page-token-SHOULD-NEVER-PRINT";
const BETA_PAGE = "100000000000003";
const TOKENS = [MAIN_TOKEN, ACME_TOKEN];
const REFUSAL = "acme fake refusal: this Page cannot publish that post";
const PNG_MARK = "ACME-FAKE-PNG-BYTES-0001";
const MP4_MARK = "ACME-FAKE-MP4-BYTES-0001";

const FAKE_GRAPH = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.FAKE_FB_LOG;
const PAGES = JSON.parse(process.env.FAKE_FB_PAGES || '{}');
const FAIL = process.env.FAKE_FB_FAIL || '';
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
const reels = {};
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
  const entry = { method, url, host: u.hostname, path: u.pathname, auth, params, body: body.slice(0, 6000), token };
  if (!/^(graph|rupload)\.facebook\.com$/.test(u.hostname)) { rec(entry); throw new TypeError('fetch failed: the test blocks ' + u.hostname); }
  const out = (status, obj) => { rec({ ...entry, status, returned: obj }); return reply(status, obj); };
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] && /^v\d+(\.\d+)?$/.test(segs[0])) segs.shift();
  const pageOfToken = Object.keys(PAGES).find((p) => PAGES[p].token === token);
  const fail = (what) => {
    if (FAIL === what + ':500') return out(500, { error: { message: 'fake Graph: an unknown error occurred', type: 'OAuthException', code: 1, is_transient: true } });
    if (FAIL === what + ':400') return out(400, { error: { message: '${REFUSAL}', type: 'OAuthException', code: 200 } });
    if (FAIL === what + ':timeout') { rec({ ...entry, status: 'timeout' }); throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }
    return null;
  };
  if (u.hostname === 'rupload.facebook.com') {
    const vid = segs[segs.length - 1];
    const r = reels[vid];
    if (method !== 'POST' || !r) return out(404, { error: { message: 'fake upload host: no such video ' + vid } });
    if (token !== PAGES[r.page].token) return out(401, { error: { message: 'fake upload host: wrong token', code: 190 } });
    r.uploaded = true;
    return out(200, { success: true });
  }
  if (!token || !pageOfToken) return out(400, { error: { message: 'fake Graph: invalid OAuth access token', type: 'OAuthException', code: 190 } });
  const [id, edge] = segs;
  if (method === 'GET' && (id === 'me' || id === pageOfToken) && !edge) return out(200, { id: pageOfToken, name: PAGES[pageOfToken].name });
  if (method === 'GET' && !edge && reels[id]) return out(200, { id, permalink_url: 'https://www.facebook.com/reel/' + id, status: { video_status: 'ready', uploading_phase: { status: 'complete' }, processing_phase: { status: 'complete' }, publishing_phase: { status: 'complete' } } });
  if (method === 'GET' && !edge) return out(200, { id, permalink_url: 'https://www.facebook.com/' + pageOfToken + '/posts/' + id });
  if (PAGES[id] && id !== pageOfToken) return out(403, { error: { message: 'fake Graph: this token is not for Page ' + id, code: 200 } });
  if (method === 'POST' && edge === 'feed' && PAGES[id]) { const f = fail('feed'); if (f) return f; return out(200, { id: id + '_' + uid() }); }
  if (method === 'POST' && edge === 'photos' && PAGES[id]) { const f = fail('photos'); if (f) return f; const pid = uid(); return out(200, { id: 'photo' + pid, post_id: id + '_' + pid }); }
  if (method === 'POST' && edge === 'video_reels' && PAGES[id]) {
    if (params.upload_phase === 'start') {
      const f = fail('start'); if (f) return f;
      const vid = 'reel' + uid();
      reels[vid] = { page: id, uploaded: false };
      return out(200, { video_id: vid, upload_url: 'https://rupload.facebook.com/video-upload/v27.0/' + vid });
    }
    if (params.upload_phase === 'finish') {
      const f = fail('finish'); if (f) return f;
      const r = reels[params.video_id];
      if (!r || !r.uploaded) return out(400, { error: { message: 'fake Graph: the video was not uploaded' } });
      return out(200, { success: true });
    }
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

const queueDirOf = (brand?: string) => (brand ? path.join(drafts, "brands", brand, "facebook", ".queue") : path.join(drafts, "facebook", ".queue"));
const visualsOf = (brand?: string) => (brand ? path.join(drafts, "brands", brand, "facebook", ".visuals") : path.join(drafts, "facebook", ".visuals"));
const writeKeys = (brand: string, o: Record<string, string>) => {
  const dir = path.join(home, ".shippost", "keys", brand);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "facebook.json"), JSON.stringify(o), { mode: 0o600 });
};
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  channel: "facebook",
  draft: "2031-03-01_120000",
  option: 2,
  topic: "the facebook queue",
  mode: "personal",
  text: `Post ${id}: an approved Facebook post goes out to the Page.`,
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
const edgeOf = (r: Req) => {
  const segs = (r.path ?? "").split("/").filter(Boolean);
  if (segs[0] && /^v\d+(\.\d+)?$/.test(segs[0])) segs.shift();
  return segs;
};
const posts = (rs: Req[], edge: string) => rs.filter((r) => r.method === "POST" && r.host === "graph.facebook.com" && edgeOf(r)[1] === edge);
const uploads = (rs: Req[]) => rs.filter((r) => r.method === "POST" && r.host === "rupload.facebook.com");
const returnedIds = (rs: Req[]) =>
  rs.flatMap((r) => ["id", "post_id", "video_id"].map((k) => r.returned?.[k]).filter((v): v is string => typeof v === "string"));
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
    FAKE_FB_LOG: logFile,
    FAKE_FB_PAGES: JSON.stringify({
      [MAIN_PAGE]: { token: MAIN_TOKEN, name: "Main Fake Page" },
      [ACME_PAGE]: { token: ACME_TOKEN, name: "Acme Fake Page" },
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

/** No token on stdout/stderr, in any file under the drafts dir (queue items, logs, ledger), and only Graph hosts ever asked. */
function expectNoLeak(where: string, outs: string[]) {
  for (const out of outs) expect(tokensIn(out), `FB-TOKEN: ${where}: a Page token was printed`).toEqual([]);
  for (const f of filesUnder(drafts)) expect(tokensIn(fs.readFileSync(f, "latin1")), `FB-TOKEN: ${where}: a Page token was written to ${path.relative(tmp, f)}`).toEqual([]);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-fb-post-"));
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
        { id: "main", name: "Main", kind: "personal", siteUrl: "", repos: [], accounts: { facebook: { handle: "main_page", pageId: MAIN_PAGE, created: true } } },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { facebook: { handle: "acme_page", pageId: ACME_PAGE, created: true } } },
        { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: { facebook: { pageId: BETA_PAGE, created: true } } },
      ],
    })
  );
  writeKeys("main", { pageId: MAIN_PAGE, pageToken: MAIN_TOKEN });
  writeKeys("acme", { pageId: ACME_PAGE, pageToken: ACME_TOKEN });
  preload = path.join(tmp, "fake-graph.mjs");
  fs.writeFileSync(preload, FAKE_GRAPH);
  logFile = path.join(tmp, "fetch.jsonl");
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const expectOnlyGraph = (rs: Req[], where: string) =>
  expect(
    rs.filter((r) => r.blocked || !/^(graph|rupload)\.facebook\.com$/.test(r.host ?? "")).map((r) => r.blocked ?? r.url),
    `${where}: a request went somewhere other than the fake Graph API`
  ).toEqual([]);

describe("fb-post.mjs publishes", () => {
  it("FB-PUBLISH: a text post, a photo post and a Reel, each to its own project's Page with that project's token, one ledger line each, never twice", () => {
    // 1. Acme, text: one POST /{acme page}/feed with the text, acme's token only.
    writeItem(item("t1"), "acme");
    const r1 = run(["--job", "t1", "--brand", "acme"]);
    expectOnlyGraph(r1.rs, "text post");
    const feed1 = posts(r1.rs, "feed");
    expect(
      { code: r1.code, status: readItem("t1", "acme").status, feed: feed1.map((r) => edgeOf(r)[0]) },
      `FB-PUBLISH-TEXT: an Acme text post goes out in one POST /{Acme Page}/feed (${r1.out.slice(0, 500)})`
    ).toEqual({ code: 0, status: "posted", feed: [ACME_PAGE] });
    expect(feed1[0].params?.message, "FB-PUBLISH-TEXT: the post's text is the message").toBe(item("t1").text);
    expect(posts(r1.rs, "photos").length + posts(r1.rs, "video_reels").length, "a text post uploads nothing").toBe(0);
    expect([...new Set(r1.rs.map((r) => r.token))], "FB-PROJECT: every request of an Acme post carries Acme's token, never the main one").toEqual([ACME_TOKEN]);
    expect(r1.rs.some((r) => (r.url ?? "").includes(MAIN_PAGE) || (r.body ?? "").includes(MAIN_PAGE)), "FB-PROJECT: an Acme post never addresses the main Page").toBe(false);

    const l1 = ledger();
    expect(l1.length, "FB-LEDGER: one line for the published post").toBe(1);
    expect(l1[0], "FB-LEDGER: the line names the project, the channel, the account, the draft and option, the kind, no cost").toMatchObject({
      brand: "acme",
      channel: "facebook",
      account: "acme_page",
      draft: "2031-03-01_120000",
      option: 2,
      kind: "text",
      cost: null,
    });
    expect(returnedIds(r1.rs), "FB-LEDGER: postId is the id the Graph API returned").toContain(l1[0].postId);
    expect(String(l1[0].url), "FB-LEDGER: the line has the post's https address on facebook.com").toMatch(/^https:\/\/(www\.|m\.)?facebook\.com\//);
    expect(Number.isNaN(Date.parse(String(l1[0].at))), "FB-LEDGER: `at` is a date").toBe(false);
    expect(readItem("t1", "acme").url, "the posted item keeps the same address").toBe(l1[0].url);

    // 2. Main project (no --brand), photo: one POST /{main page}/photos carrying the image bytes and the text.
    fs.mkdirSync(visualsOf(), { recursive: true });
    const png = path.join(visualsOf(), "p1-v1.png");
    fs.writeFileSync(png, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(PNG_MARK)]));
    writeItem(item("p1", { asset: png, option: 3 }));
    const r2 = run(["--job", "p1"]);
    expectOnlyGraph(r2.rs, "photo post");
    const photos = posts(r2.rs, "photos");
    expect(
      { code: r2.code, status: readItem("p1").status, photos: photos.map((r) => edgeOf(r)[0]), feed: posts(r2.rs, "feed").length },
      `FB-PUBLISH-PHOTO: an image goes out in one POST /{main Page}/photos, no feed post (${r2.out.slice(0, 500)})`
    ).toEqual({ code: 0, status: "posted", photos: [MAIN_PAGE], feed: 0 });
    expect(photos[0].body ?? "", "FB-PUBLISH-PHOTO: the image's bytes are uploaded").toContain(PNG_MARK);
    expect(Object.values(photos[0].params ?? {}), "FB-PUBLISH-PHOTO: the post's text goes with the photo").toContain(item("p1").text);
    expect([...new Set(r2.rs.map((r) => r.token))], "FB-PROJECT: a main-project post carries the main token only").toEqual([MAIN_TOKEN]);

    // 3. Acme, Reel: start, the bytes to the upload host for that video id, finish (published, with the text).
    fs.mkdirSync(visualsOf("acme"), { recursive: true });
    const mp4 = path.join(visualsOf("acme"), "v1-v5.mp4");
    fs.writeFileSync(mp4, Buffer.concat([Buffer.from("000000186674797069736f6d", "hex"), Buffer.from(MP4_MARK), Buffer.alloc(4096, 7)]));
    writeItem(item("v1", { asset: mp4, option: 4 }), "acme");
    const r3 = run(["--job", "v1", "--brand", "acme"]);
    expectOnlyGraph(r3.rs, "reel");
    const reels = posts(r3.rs, "video_reels");
    const start = reels.find((r) => r.params?.upload_phase === "start");
    const finish = reels.find((r) => r.params?.upload_phase === "finish");
    const up = uploads(r3.rs);
    const vid = String(start?.returned?.video_id ?? "");
    expect(
      { code: r3.code, status: readItem("v1", "acme").status, start: Boolean(start), upload: up.length > 0, finish: Boolean(finish), feed: posts(r3.rs, "feed").length, photos: posts(r3.rs, "photos").length },
      `FB-PUBLISH-REEL: an .mp4 goes out as a Reel: start, upload, finish on /{Acme Page}/video_reels (${r3.out.slice(0, 500)})`
    ).toEqual({ code: 0, status: "posted", start: true, upload: true, finish: true, feed: 0, photos: 0 });
    expect(reels.map((r) => edgeOf(r)[0]).every((p) => p === ACME_PAGE), "FB-PROJECT: the Reel goes to the Acme Page").toBe(true);
    expect(up.every((r) => (r.path ?? "").endsWith(`/${vid}`)), "FB-PUBLISH-REEL: the bytes go to the upload address of the video id start returned").toBe(true);
    expect(up.map((r) => r.body ?? "").join(""), "FB-PUBLISH-REEL: the video's bytes are uploaded").toContain(MP4_MARK);
    expect(finish?.params?.video_id, "FB-PUBLISH-REEL: finish names the started video").toBe(vid);
    expect(String(finish?.params?.video_state ?? "").toUpperCase(), "FB-PUBLISH-REEL: the Reel is published, not a draft").toBe("PUBLISHED");
    expect(Object.values(finish?.params ?? {}), "FB-PUBLISH-REEL: the post's text goes with the Reel").toContain(item("v1").text);
    const order = [start, up[0], finish].map((r) => r3.rs.indexOf(r as Req));
    expect(order, "FB-PUBLISH-REEL: start, then upload, then finish").toEqual([...order].sort((a, b) => a - b));
    expect([...new Set(r3.rs.map((r) => r.token))], "FB-PROJECT: an Acme Reel carries Acme's token only").toEqual([ACME_TOKEN]);

    const all = ledger();
    expect(all.map((l) => [l.brand, l.account, l.kind, l.option]), "FB-LEDGER: one line per published post, with its kind").toEqual([
      ["acme", "acme_page", "text", 2],
      ["main", "main_page", "image", 3],
      ["acme", "acme_page", "video", 4],
    ]);
    expect(all.every((l) => l.channel === "facebook" && l.cost === null && typeof l.postId === "string" && l.postId !== ""), "FB-LEDGER: channel facebook, no cost, a post id").toBe(true);
    expect(all[2].postId, "FB-LEDGER: a Reel's post id is the id the Graph API returned for it").toBe(vid);

    // 4. A second run of an item already posted sends nothing and records nothing.
    const again = run(["--job", "t1", "--brand", "acme"]);
    expect(
      { posts: again.rs.filter((r) => r.method === "POST").length, status: readItem("t1", "acme").status, lines: ledger().length },
      "FB-ONCE: running a posted item again publishes nothing and adds no ledger line"
    ).toEqual({ posts: 0, status: "posted", lines: 3 });

    expectNoLeak("after three posts", [r1.out, r2.out, r3.out, again.out]);
  }, 180_000);

  it("FB-CHECK: --check reads the project's Page name once, with that project's token, and prints the name, never the token", () => {
    const c = run(["--check", "--brand", "acme"]);
    expectOnlyGraph(c.rs, "--check");
    expect({ code: c.code, named: c.out.includes("Acme Fake Page") }, `FB-CHECK: --check prints the Acme Page name (${c.out.slice(0, 300)})`).toEqual({ code: 0, named: true });
    expect(c.rs.length, "FB-CHECK: one request").toBe(1);
    expect(c.rs[0].method, "FB-CHECK: a read").toBe("GET");
    expect(c.rs[0].token, "FB-CHECK: with Acme's token").toBe(ACME_TOKEN);
    const m = run(["--check"]);
    expect({ code: m.code, named: m.out.includes("Main Fake Page") }, `FB-CHECK: --check with no project reads the main Page (${m.out.slice(0, 300)})`).toEqual({ code: 0, named: true });
    expectNoLeak("--check", [c.out, m.out]);
  }, 60_000);
});

describe("fb-post.mjs failures", () => {
  it("FB-FAIL: a 5xx or a timeout marks the item failed (check the Page, no retry), a 4xx puts it back in the queue with the error text, no keys sends nothing", () => {
    // A 5xx on the publish request: it may have gone out, so failed, one request, no ledger line.
    writeItem(item("f1"), "acme");
    const r1 = run(["--job", "f1", "--brand", "acme"], { FAKE_FB_FAIL: "feed:500" });
    expectOnlyGraph(r1.rs, "5xx");
    const i1 = readItem("f1", "acme");
    expect(
      { status: i1.status, checkPage: /check the Page before retrying/i.test(String(i1.error ?? "")), feed: posts(r1.rs, "feed").length },
      `FB-FAIL-5XX: a 5xx marks the item failed with "check the Page before retrying", and is not retried (${r1.out.slice(0, 400)})`
    ).toEqual({ status: "failed", checkPage: true, feed: 1 });
    expect(r1.code, "a failed post is a non-zero exit").not.toBe(0);

    // A timeout on a photo post: same rule.
    fs.mkdirSync(visualsOf(), { recursive: true });
    const png = path.join(visualsOf(), "f2-v2.png");
    fs.writeFileSync(png, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(PNG_MARK)]));
    writeItem(item("f2", { asset: png }));
    const r2 = run(["--job", "f2"], { FAKE_FB_FAIL: "photos:timeout" });
    expectOnlyGraph(r2.rs, "timeout");
    const i2 = readItem("f2");
    expect(
      { status: i2.status, checkPage: /check the Page before retrying/i.test(String(i2.error ?? "")), photos: posts(r2.rs, "photos").length },
      `FB-FAIL-TIMEOUT: a timeout marks the item failed with "check the Page before retrying", and is not retried (${r2.out.slice(0, 400)})`
    ).toEqual({ status: "failed", checkPage: true, photos: 1 });

    // A 4xx: refused, nothing went out: back to the queue with the error text.
    writeItem(item("f3"), "acme");
    const r3 = run(["--job", "f3", "--brand", "acme"], { FAKE_FB_FAIL: "feed:400" });
    const i3 = readItem("f3", "acme");
    expect(
      { status: i3.status, hasText: String(i3.error ?? "").includes(REFUSAL), feed: posts(r3.rs, "feed").length },
      `FB-FAIL-4XX: a 4xx puts the item back in the queue with the error text (${r3.out.slice(0, 400)})`
    ).toEqual({ status: "queued", hasText: true, feed: 1 });

    // A 4xx when a Reel starts: back to the queue, nothing uploaded, nothing finished.
    fs.mkdirSync(visualsOf("acme"), { recursive: true });
    const mp4 = path.join(visualsOf("acme"), "f4-v4.mp4");
    fs.writeFileSync(mp4, Buffer.concat([Buffer.from(MP4_MARK), Buffer.alloc(2048, 3)]));
    writeItem(item("f4", { asset: mp4 }), "acme");
    const r4 = run(["--job", "f4", "--brand", "acme"], { FAKE_FB_FAIL: "start:400" });
    const i4 = readItem("f4", "acme");
    expect(
      { status: i4.status, hasText: String(i4.error ?? "").includes(REFUSAL), uploads: uploads(r4.rs).length, finish: posts(r4.rs, "video_reels").filter((r) => r.params?.upload_phase === "finish").length },
      `FB-FAIL-4XX: a Reel refused at start goes back to the queue with the error text, nothing uploaded (${r4.out.slice(0, 400)})`
    ).toEqual({ status: "queued", hasText: true, uploads: 0, finish: 0 });

    expect(ledger(), "FB-FAIL: a failed or refused post writes no ledger line").toEqual([]);

    // The re-queued item goes out on the next run, and only then is it in the ledger.
    const r5 = run(["--job", "f3", "--brand", "acme"]);
    expect({ code: r5.code, status: readItem("f3", "acme").status, lines: ledger().length }, `FB-FAIL-4XX: the re-queued post goes out on the next run (${r5.out.slice(0, 400)})`).toEqual({
      code: 0,
      status: "posted",
      lines: 1,
    });

    // No keys file for the project: nothing is sent, the item is left queued. (Main and Acme keys exist.)
    writeItem(item("b1"), "beta");
    const r6 = run(["--job", "b1", "--brand", "beta"]);
    expect({ nonZero: r6.code !== 0, requests: r6.rs.length, status: readItem("b1", "beta").status }, `FB-NOKEYS: a project with no keys file sends nothing (${r6.out.slice(0, 300)})`).toEqual({
      nonZero: true,
      requests: 0,
      status: "queued",
    });

    // A ledger that cannot be written never fails the post.
    fs.rmSync(ledgerFile(), { force: true });
    fs.mkdirSync(ledgerFile());
    writeItem(item("f6"), "acme");
    const r7 = run(["--job", "f6", "--brand", "acme"]);
    expect({ code: r7.code, status: readItem("f6", "acme").status }, `FB-LEDGER-ERROR: an unwritable ledger never fails a published post (${r7.out.slice(0, 400)})`).toEqual({
      code: 0,
      status: "posted",
    });

    expectNoLeak("after the failures", [r1.out, r2.out, r3.out, r4.out, r5.out, r6.out, r7.out]);
  }, 180_000);
});
