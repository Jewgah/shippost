import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-X2): app/scripts/x-post.mjs posts with the OAuth 2.0 keys of a newly
// created X app ({clientId, clientSecret, refreshToken} in ~/.shippost/x-keys.json), and the four
// OAuth 1.0a keys keep working. The access token comes from the refresh token at
// POST /2/oauth2/token; the fake X rotates the refresh token on every refresh and accepts each one
// ONCE, so a poster that does not save the rotated token fails on its next run. Access tokens
// expire (FAKE_X_TTL seconds); an expired one is answered 401.
//
// NEVER a real network call: the script runs with a preload that replaces global fetch with a fake
// X (only x.com / twitter.com hosts answer, everything else throws), disables node:http(s) requests,
// and points any env proxy at a dead local port. HOME is a temp dir, so the real keys file is never
// read. The fake X state lives in a temp file, so it carries across runs.

const script = path.resolve(__dirname, "..", "scripts", "x-post.mjs");
const CLIENT_ID = "acme-client-id-0001";
const CLIENT_SECRET = "acme-client-secret-SHOULD-NEVER-PRINT";
const RT0 = "fake-refresh-0-SHOULD-NEVER-PRINT";
const OAUTH1 = {
  apiKey: "acme-consumer-key-0001",
  apiSecret: "acme-consumer-secret-SHOULD-NEVER-PRINT",
  accessToken: "100-acme-access-token-0001",
  accessSecret: "acme-access-secret-SHOULD-NEVER-PRINT",
};

const FAKE_X = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.FAKE_X_LOG;
const STATE = process.env.FAKE_X_STATE;
const CLIENT_ID = process.env.FAKE_X_CLIENT_ID;
const CLIENT_SECRET = process.env.FAKE_X_CLIENT_SECRET;
const TTL = Number(process.env.FAKE_X_TTL || 7200);
const rec = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const load = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const save = (s) => fs.writeFileSync(STATE, JSON.stringify(s));
const refuse = (name) => () => { rec({ blocked: name }); throw new Error('the test blocks node:' + name); };
for (const [mod, name] of [[http, 'http'], [https, 'https']]) { mod.request = refuse(name); mod.get = refuse(name); }
syncBuiltinESMExports();
const bodyText = async (b) => {
  if (b == null) return '';
  if (typeof b === 'string') return b;
  if (b instanceof URLSearchParams) return b.toString();
  if (b instanceof FormData) { const p = []; for (const [k, v] of b.entries()) p.push(k + '=' + (typeof v === 'string' ? v : '[blob ' + (v.type || '') + ']')); return p.join('&'); }
  if (b instanceof Blob) return Buffer.from(await b.arrayBuffer()).toString('latin1');
  if (b instanceof ArrayBuffer) return Buffer.from(b).toString('latin1');
  if (ArrayBuffer.isView(b)) return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');
  return String(b);
};
const reply = (status, obj) => new Response(obj === undefined ? null : JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const unauthorized = () => reply(401, { title: 'Unauthorized', type: 'about:blank', status: 401, detail: 'Unauthorized' });
globalThis.fetch = async (input, init = {}) => {
  let url, method, headers, body;
  if (input instanceof Request) { url = input.url; method = input.method; headers = new Headers(input.headers); body = await input.clone().text(); }
  else { url = String(input instanceof URL ? input.href : input); method = String(init.method || 'GET').toUpperCase(); headers = new Headers(init.headers || {}); body = await bodyText(init.body); }
  const u = new URL(url);
  const auth = headers.get('authorization') || '';
  rec({ method, url, auth, body: body.slice(0, 4000) });
  if (!/(^|\.)(x|twitter)\.com$/.test(u.hostname)) throw new TypeError('fetch failed: the test blocks ' + u.hostname);
  const p = u.pathname;
  const s = load();
  if (p === '/2/oauth2/token' && method === 'POST') {
    const f = new URLSearchParams(body);
    const basic = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : null;
    const clientOk = basic !== null ? basic === CLIENT_ID + ':' + CLIENT_SECRET : f.get('client_id') === CLIENT_ID;
    if (!clientOk) return reply(401, { error: 'unauthorized_client', error_description: 'Missing valid authorization header' });
    if (f.get('grant_type') !== 'refresh_token') return reply(400, { error: 'unsupported_grant_type' });
    if (!f.get('refresh_token') || f.get('refresh_token') !== s.refresh) return reply(400, { error: 'invalid_request', error_description: 'Value passed for the token was invalid.' });
    s.n += 1;
    s.refresh = 'fake-refresh-' + s.n + '-SHOULD-NEVER-PRINT';
    const access = 'fake-access-' + s.n;
    s.access[access] = Date.now() + TTL * 1000;
    save(s);
    return reply(200, { token_type: 'bearer', expires_in: TTL, access_token: access, scope: 'tweet.read tweet.write users.read media offline.access', refresh_token: s.refresh });
  }
  // Every API call: a live bearer token issued by this fake, or an OAuth 1.0a header.
  const bearer = auth.startsWith('Bearer ');
  if (bearer) {
    const exp = s.access[auth.slice(7)];
    if (!exp || Date.now() >= exp) return unauthorized();
  } else if (!auth.startsWith('OAuth ')) return unauthorized();
  if (p.startsWith('/1.1/')) return reply(403, { title: 'Forbidden', status: 403, detail: 'the fake X has no v1.1 for this token' });
  if (p === '/2/users/me' && method === 'GET') return reply(200, { data: { id: '42', name: 'Acme', username: 'acme_social' } });
  if (p === '/2/tweets' && method === 'POST') {
    s.tweets = (s.tweets || 0) + 1;
    save(s);
    let text = ''; try { text = JSON.parse(body).text; } catch {}
    return reply(201, { data: { id: String(1000 + s.tweets), text } });
  }
  const done = { state: 'succeeded', progress_percent: 100 };
  if (p === '/2/media/upload' && method === 'POST') return reply(200, { data: { id: '888', media_key: '3_888', expires_after_secs: 86400 } });
  if (p === '/2/media/upload' && method === 'GET') return reply(200, { data: { id: '777', media_key: '7_777', processing_info: done } });
  if (p === '/2/media/upload/initialize' && method === 'POST') return reply(200, { data: { id: '777', media_key: '7_777', expires_after_secs: 86400 } });
  if (p === '/2/media/upload/777/append' && method === 'POST') return reply(200, { data: { expires_at: 1 } });
  if (p === '/2/media/upload/777/finalize' && method === 'POST') return reply(200, { data: { id: '777', media_key: '7_777', processing_info: done } });
  return reply(404, { title: 'Not Found Error', detail: 'the fake X has no ' + method + ' ' + p });
};
`;

type Req = { method?: string; url?: string; auth?: string; body?: string; blocked?: string };

let tmp: string;
let home: string;
let drafts: string;
let qdir: string;
let vdir: string;
let preload: string;
let logFile: string;
let stateFile: string;

const keysFile = () => path.join(home, ".shippost", "x-keys.json");
const writeKeys = (o: Record<string, string>) => {
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(keysFile(), JSON.stringify(o), { mode: 0o600 });
  fs.chmodSync(keysFile(), 0o600);
};
const oauth2Keys = () => writeKeys({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: RT0 });
const readKeysFile = () => JSON.parse(fs.readFileSync(keysFile(), "utf8")) as Record<string, string>;
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  channel: "x",
  draft: "2031-03-01_120000",
  option: 1,
  topic: "the x queue",
  mode: "personal",
  text: `Main post of ${id}: the X queue posts with OAuth 2.0.`,
  thread: [],
  comment: "",
  repost: "",
  status: "queued",
  asset: null,
  createdAt: "2031-03-01T12:00:00.000Z",
  ...extra,
});
const writeItem = (o: Record<string, unknown>) => fs.writeFileSync(path.join(qdir, `${o.id}.json`), JSON.stringify(o, null, 2));
const readItem = (id: string) => JSON.parse(fs.readFileSync(path.join(qdir, `${id}.json`), "utf8"));
const requests = (): Req[] =>
  fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Req) : [];
const pathOf = (r: Req) => (r.url ? new URL(r.url).pathname : "");
const isToken = (r: Req) => pathOf(r) === "/2/oauth2/token";
const tweetsOf = (rs: Req[]) => rs.filter((r) => r.method === "POST" && pathOf(r) === "/2/tweets");
const bodyOf = (r: Req) => JSON.parse(r.body || "{}");
const refreshSent = (r: Req) => new URLSearchParams(r.body || "").get("refresh_token");
const fakeState = () => JSON.parse(fs.readFileSync(stateFile, "utf8")) as { n: number; refresh: string };

function run(args: string[], extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SHIPPOST_CONFIG: path.join(tmp, "config.json"),
    FAKE_X_LOG: logFile,
    FAKE_X_STATE: stateFile,
    FAKE_X_CLIENT_ID: CLIENT_ID,
    FAKE_X_CLIENT_SECRET: CLIENT_SECRET,
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "",
    ...extra,
  };
  delete env.SHIPPOST_X_KEYS;
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args],
    { env, encoding: "utf8", timeout: 60_000 }
  );
  return { code: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

const secretsIn = (s: string) => [CLIENT_SECRET, ...Array.from({ length: 12 }, (_, n) => `fake-refresh-${n}-SHOULD-NEVER-PRINT`)].filter((x) => s.includes(x));
const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)]))
    : [];
const expectKeysFileSafe = (where: string) => {
  expect(fs.statSync(keysFile()).mode & 0o777, `${where}: the keys file stays mode 600`).toBe(0o600);
  const leftovers = fs.readdirSync(path.join(home, ".shippost")).filter((f) => /tmp|\.swp$|~$/i.test(f));
  expect(leftovers, `${where}: an atomic rewrite leaves no temp file behind`).toEqual([]);
  for (const f of filesUnder(drafts)) expect(secretsIn(fs.readFileSync(f, "latin1")), `${where}: no secret in ${path.relative(tmp, f)}`).toEqual([]);
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-x2-post-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  drafts = path.join(tmp, "drafts");
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Acme" }, output: { draftsDir: drafts, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  qdir = path.join(drafts, "x", ".queue");
  vdir = path.join(drafts, "x", ".visuals");
  fs.mkdirSync(qdir, { recursive: true });
  fs.mkdirSync(vdir, { recursive: true });
  preload = path.join(tmp, "fake-x.mjs");
  fs.writeFileSync(preload, FAKE_X);
  logFile = path.join(tmp, "fetch.jsonl");
  stateFile = path.join(tmp, "fake-x-state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ n: 0, refresh: RT0, access: {} }));
});

afterEach(() => {
  // Not one request may have escaped to a real host, in any test.
  const leaked = requests().filter((r) => r.blocked || (r.url && !/^https:\/\/([a-z0-9-]+\.)*(x|twitter)\.com\//.test(r.url)));
  fs.rmSync(tmp, { recursive: true, force: true });
  expect(leaked, "a request went somewhere other than the fake X").toEqual([]);
});

describe("x-post.mjs with OAuth 2.0 keys", () => {
  it("--check refreshes the access token, prints the handle, saves the rotated refresh token atomically; an expired token is refreshed on the next run", async () => {
    oauth2Keys();
    const inoBefore = fs.statSync(keysFile()).ino;
    const r1 = run(["--check"], { FAKE_X_TTL: "1" });
    expect(`${r1.code} ${r1.out.includes("acme_social")}`, `X2-OAUTH2-CHECK: --check works with {clientId, clientSecret, refreshToken} and prints the handle (${r1.out.slice(0, 400)})`).toBe("0 true");
    const rs1 = requests();
    const tokens1 = rs1.filter(isToken);
    expect(tokens1.map(refreshSent)[0], "the stored refresh token is exchanged at /2/oauth2/token").toBe(RT0);
    const me = rs1.filter((r) => pathOf(r) === "/2/users/me");
    expect(me.length, "the handle is read from /2/users/me").toBeGreaterThan(0);
    expect(me[me.length - 1].auth ?? "", "the API call carries a bearer token the fake issued").toMatch(/^Bearer fake-access-\d+$/);
    expect(rs1.some((r) => (r.auth ?? "").startsWith("OAuth ")), "no OAuth 1.0a signature with OAuth 2.0 keys").toBe(false);
    const k1 = readKeysFile();
    expect(k1.refreshToken, "X2-OAUTH2-ROTATE: the rotated refresh token is saved back to the keys file").toBe(fakeState().refresh);
    expect([k1.clientId, k1.clientSecret], "the client id and secret are kept").toEqual([CLIENT_ID, CLIENT_SECRET]);
    expect(fs.statSync(keysFile()).ino, "the keys file is replaced (written aside, then renamed), not edited in place").not.toBe(inoBefore);
    expectKeysFileSafe("after --check");
    expect(secretsIn(r1.out), "no refresh token or client secret on stdout or stderr").toEqual([]);

    // The access token issued above lives 1 second. The next run must still work: it refreshes with
    // the ROTATED token (the first one is spent), whether it saw the expiry coming or got a 401.
    await new Promise((res) => setTimeout(res, 2_200));
    fs.rmSync(logFile, { force: true });
    const r2 = run(["--check"]);
    expect(`${r2.code} ${r2.out.includes("acme_social")}`, `X2-OAUTH2-EXPIRED: a run after the access token expired still works (${r2.out.slice(0, 400)})`).toBe("0 true");
    const sent2 = requests().filter(isToken).map(refreshSent);
    expect(sent2, "the expired token is refreshed with the rotated refresh token saved by the first run").toContain(k1.refreshToken);
    expect(sent2, "the spent refresh token is never sent again").not.toContain(RT0);
    expect(readKeysFile().refreshToken, "the newest rotated refresh token is saved").toBe(fakeState().refresh);
    expectKeysFileSafe("after the second --check");
    expect(secretsIn(r2.out)).toEqual([]);
  }, 120_000);

  it("posts a text chain, an image (one-shot /2/media/upload) and a video (initialize, append, finalize) with the bearer token", () => {
    oauth2Keys();
    // 1. A text chain: the post, a thread post, the link reply.
    writeItem(item("t1", { thread: ["Thread one: the refresh token rotates."], comment: "Link reply https://acme.example/x" }));
    const r1 = run(["--job", "t1"]);
    const rs1 = requests();
    const tweets1 = tweetsOf(rs1);
    expect(
      { code: r1.code, status: readItem("t1").status, texts: tweets1.map((t) => bodyOf(t).text) },
      `X2-OAUTH2-TEXT: the chain goes out with OAuth 2.0 keys (${r1.out.slice(0, 400)})`
    ).toEqual({ code: 0, status: "posted", texts: [item("t1").text, "Thread one: the refresh token rotates.", "Link reply https://acme.example/x"] });
    for (let i = 1; i < tweets1.length; i++) expect(bodyOf(tweets1[i]).reply?.in_reply_to_tweet_id).toBe(readItem("t1").xIds[i - 1]);

    // 2. An image: the one-request v2 upload, never the chunked commands nor v1.1.
    fs.rmSync(logFile, { force: true });
    const png = path.join(vdir, "i1-v1.png");
    fs.writeFileSync(png, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082", "hex"));
    writeItem(item("i1", { asset: png }));
    const r2 = run(["--job", "i1"]);
    const rs2 = requests();
    const media2 = rs2.filter((r) => r.method === "POST" && pathOf(r).includes("media/upload"));
    expect(
      { code: r2.code, status: readItem("i1").status, uploads: media2.map((r) => `${r.method} ${pathOf(r)}`) },
      `X2-OAUTH2-IMAGE: an image goes up in one POST /2/media/upload (${r2.out.slice(0, 400)})`
    ).toEqual({ code: 0, status: "posted", uploads: ["POST /2/media/upload"] });
    const tweets2 = tweetsOf(rs2);
    expect(tweets2.length).toBe(1);
    expect(bodyOf(tweets2[0]).media?.media_ids, "the post carries the uploaded image id").toEqual(["888"]);
    expect(rs2.indexOf(media2[0]), "the image is uploaded before the post").toBeLessThan(rs2.indexOf(tweets2[0]));

    // 3. A video: initialize, append, finalize (status polls allowed), before the post.
    fs.rmSync(logFile, { force: true });
    const mp4 = path.join(vdir, "v1-v4.mp4");
    fs.writeFileSync(mp4, Buffer.alloc(64 * 1024, 7));
    writeItem(item("v1", { asset: mp4 }));
    const r3 = run(["--job", "v1"]);
    const rs3 = requests();
    const steps = rs3
      .filter((r) => r.method === "POST" && pathOf(r).includes("media/upload"))
      .map((r) => pathOf(r).replace(/^\/2\/media\/upload\/?/, "").replace(/^777\//, "") || "one-shot");
    expect(
      { code: r3.code, status: readItem("v1").status, steps: [...new Set(steps)] },
      `X2-OAUTH2-VIDEO: a video goes up through initialize, append, finalize (${r3.out.slice(0, 400)})`
    ).toEqual({ code: 0, status: "posted", steps: ["initialize", "append", "finalize"] });
    const tweets3 = tweetsOf(rs3);
    expect(bodyOf(tweets3[0]).media?.media_ids, "the post carries the video id").toEqual(["777"]);
    const lastMedia = rs3.map((r) => pathOf(r).includes("media/upload")).lastIndexOf(true);
    expect(lastMedia, "the video is finalized before the post").toBeLessThan(rs3.indexOf(tweets3[0]));

    // Every call to the X API, in all three runs, used a bearer token the fake issued; no v1.1, no OAuth 1.0a.
    for (const rs of [rs1, rs2, rs3])
      for (const r of rs.filter((q) => !isToken(q))) {
        expect(r.auth ?? "", `${r.method} ${pathOf(r)} carries a bearer token`).toMatch(/^Bearer fake-access-\d+$/);
        expect(pathOf(r).startsWith("/1.1/"), `${r.method} ${pathOf(r)}: no v1.1 endpoint with OAuth 2.0`).toBe(false);
      }
    expect(readKeysFile().refreshToken, "the last rotated refresh token is the one on disk").toBe(fakeState().refresh);
    expectKeysFileSafe("after three posts");
    for (const out of [r1.out, r2.out, r3.out]) expect(secretsIn(out), "no refresh token or client secret printed").toEqual([]);
  }, 180_000);

  it("the method follows the keys present: incomplete OAuth 2.0 keys exit 2 with no request, the four OAuth 1.0a keys still sign, full OAuth 2.0 keys refresh", () => {
    writeKeys({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const r0 = run(["--check"]);
    expect(r0.code, `X2-OAUTH2-KEYS: no refresh token yet is "no X keys" (${r0.out.slice(0, 300)})`).toBe(2);
    expect(requests(), "nothing is sent without a usable key set").toEqual([]);

    // Positive control on the same path: the old OAuth 1.0a keys sign, no token request.
    writeKeys(OAUTH1);
    const r1 = run(["--check"]);
    const rs1 = requests();
    expect(`${r1.code} ${r1.out.includes("acme_social")}`, `the OAuth 1.0a keys keep working (${r1.out.slice(0, 300)})`).toBe("0 true");
    const me1 = rs1.find((r) => pathOf(r) === "/2/users/me");
    expect(me1?.auth ?? "", "signed with OAuth 1.0a").toMatch(/^OAuth .*oauth_consumer_key="acme-consumer-key-0001"/);
    expect(rs1.filter(isToken), "no OAuth 2.0 token request with OAuth 1.0a keys").toEqual([]);

    fs.rmSync(logFile, { force: true });
    oauth2Keys();
    const r2 = run(["--check"]);
    expect(`${r2.code} ${r2.out.includes("acme_social")}`, `X2-OAUTH2-KEYS: full OAuth 2.0 keys work (${r2.out.slice(0, 300)})`).toBe("0 true");
    expect(requests().filter(isToken).length, "the OAuth 2.0 keys go through a refresh").toBeGreaterThan(0);
    for (const out of [r0.out, r1.out, r2.out]) expect(secretsIn(out)).toEqual([]);
    for (const s of [OAUTH1.apiSecret, OAUTH1.accessSecret]) expect(r1.out.includes(s)).toBe(false);
  }, 120_000);
});
