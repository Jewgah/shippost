import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// fb-post.mjs publishes one queued Facebook item to its project's Page. The Graph API is a fake
// (global fetch replaced by a preload that records every request, node:http(s) blocked), HOME and
// the config are temp: nothing real is read or sent. No Graph version is pinned here: the fake
// drops a leading /vNN.N from the path.

const script = path.resolve(__dirname, "..", "scripts", "fb-post.mjs");
const FAKE = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
for (const m of [http, https]) { m.request = () => { throw new Error('blocked'); }; m.get = m.request; }
syncBuiltinESMExports();
const rec = process.env.FAKE_LOG;
const plan = JSON.parse(process.env.FAKE_PLAN || '{}');
const bodyText = async (b) => {
  if (b === undefined || b === null) return '';
  if (typeof b === 'string') return b;
  if (b instanceof FormData) {
    const out = [];
    for (const [k, v] of b.entries()) out.push(k + '=' + (typeof v === 'string' ? v : '<file ' + v.size + ' bytes>'));
    return out.join('&');
  }
  if (b instanceof Uint8Array) return '<bytes ' + b.length + '>';
  return String(b);
};
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(String(input));
  const p = u.pathname.replace(/^\/v\d+(\.\d+)?(?=\/)/, '');
  const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const body = await bodyText(init.body);
  const params = Object.fromEntries(new URLSearchParams(typeof init.body === 'string' ? init.body : u.search));
  const key = (init.method || 'GET') + ' ' + u.hostname + ' ' + p.replace(/\/video-upload\/.*/, '/video-upload') + (params.upload_phase ? ' ' + params.upload_phase : '');
  fs.appendFileSync(rec, JSON.stringify({ key, url: u.href, headers, body }) + '\n');
  if (u.hostname !== 'graph.facebook.com' && u.hostname !== 'rupload.facebook.com') throw new TypeError('blocked ' + u.hostname);
  const r = plan[key];
  if (r === 'throw') throw new TypeError('fetch failed');
  if (r) return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  return new Response(JSON.stringify({ error: { message: 'unplanned ' + key } }), { status: 404 });
};
`;

const PAGE = "100000000000001";
const TOKEN = "EAA-fake-page-token-acme-0001";
const MAIN_TOKEN = "EAA-fake-page-token-main-0002";
let tmp: string, home: string, drafts: string, preload: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-fbpost-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main", accounts: { facebook: { handle: "@mainpage" } } },
        { id: "acme", name: "Acme", accounts: { facebook: { handle: "acmeco", pageId: PAGE } } },
      ],
    })
  );
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Main" }, output: { draftsDir: drafts } }));
  preload = path.join(tmp, "fake.mjs");
  fs.writeFileSync(preload, FAKE);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const writeKeys = (project: string, token: string, pageId = PAGE) => {
  const dir = path.join(home, ".shippost", "keys", project);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "facebook.json"), JSON.stringify({ pageId, pageToken: token }), { mode: 0o600 });
};
const qdir = (project?: string) => (project ? path.join(drafts, "brands", project, "facebook", ".queue") : path.join(drafts, "facebook", ".queue"));
const writeItem = (id: string, extra: Record<string, unknown> = {}, project?: string) => {
  fs.mkdirSync(qdir(project), { recursive: true });
  fs.writeFileSync(
    path.join(qdir(project), `${id}.json`),
    JSON.stringify({ id, channel: "facebook", draft: "2031-03-01_120000", option: 2, topic: "t", mode: "personal", text: "Hello Page", repost: "", status: "queued", approved: true, createdAt: "2031-03-01T12:00:00Z", ...extra })
  );
};
const readItem = (id: string, project?: string) => JSON.parse(fs.readFileSync(path.join(qdir(project), `${id}.json`), "utf8"));
const ledger = () => {
  const f = path.join(drafts, "ledger.jsonl");
  return fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
type Req = { key: string; url: string; headers: Record<string, string>; body: string };
const requests = (): Req[] => {
  const f = path.join(tmp, "requests.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const run = (args: string[], plan: Record<string, unknown> = {}) =>
  spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args], {
    env: { ...process.env, HOME: home, SHIPPOST_CONFIG: path.join(tmp, "config.json"), FAKE_LOG: path.join(tmp, "requests.jsonl"), FAKE_PLAN: JSON.stringify(plan) },
    encoding: "utf8",
    timeout: 60_000,
  });
const everythingWritten = () => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(fs.readFileSync(p, "utf8"));
    }
  };
  walk(drafts);
  return out.join("\n");
};

const FEED = `POST graph.facebook.com /${PAGE}/feed`;
const PHOTOS = `POST graph.facebook.com /${PAGE}/photos`;
const START = `POST graph.facebook.com /${PAGE}/video_reels start`;
const UPLOAD = "POST rupload.facebook.com /video-upload";
const FINISH = `POST graph.facebook.com /${PAGE}/video_reels finish`;

describe("fb-post.mjs", () => {
  it("a text post of another project goes to /feed with its own token, and the ledger gets one line", () => {
    writeKeys("acme", TOKEN);
    writeKeys("main", MAIN_TOKEN, "200000000000002");
    writeItem("t1", {}, "acme");
    const r = run(["--job", "t1", "--brand", "acme"], { [FEED]: { body: { id: `${PAGE}_777` } } });
    expect(r.status, r.stderr).toBe(0);
    const reqs = requests();
    expect(reqs.map((q) => q.key)).toEqual([FEED]);
    const params = new URLSearchParams(reqs[0].body);
    expect(params.get("message")).toBe("Hello Page");
    expect(params.get("access_token")).toBe(TOKEN);
    const item = readItem("t1", "acme");
    expect(item).toMatchObject({ status: "posted", url: `https://www.facebook.com/${PAGE}_777` });
    expect(ledger()).toEqual([
      { at: item.postedAt, brand: "acme", channel: "facebook", account: "acmeco", postId: `${PAGE}_777`, url: item.url, draft: "2031-03-01_120000", option: 2, kind: "text", cost: null },
    ]);
    expect(r.stdout + r.stderr + everythingWritten()).not.toContain(TOKEN);
    expect(r.stdout + r.stderr + JSON.stringify(reqs)).not.toContain(MAIN_TOKEN);
  });

  it("the main project: no --brand reads facebook/.queue and keys/main; a second run sends nothing and adds no line", () => {
    writeKeys("main", MAIN_TOKEN);
    writeItem("m1");
    expect(run(["--job", "m1"], { [FEED]: { body: { id: `${PAGE}_1` } } }).status).toBe(0);
    expect(ledger()).toHaveLength(1);
    expect(ledger()[0]).toMatchObject({ brand: "main", account: "mainpage" });
    const again = run(["--job", "m1"], { [FEED]: { body: { id: `${PAGE}_2` } } });
    expect(again.status).not.toBe(0);
    expect(requests()).toHaveLength(1);
    expect(ledger()).toHaveLength(1);
  });

  it("an image is ONE multipart POST to /photos with the bytes and the caption", () => {
    writeKeys("acme", TOKEN);
    const img = path.join(tmp, "pic.png");
    fs.writeFileSync(img, Buffer.alloc(321, 1));
    writeItem("i1", { asset: img }, "acme");
    const r = run(["--job", "i1", "--brand", "acme"], { [PHOTOS]: { body: { id: "555", post_id: `${PAGE}_888` } } });
    expect(r.status, r.stderr).toBe(0);
    const reqs = requests();
    expect(reqs.map((q) => q.key)).toEqual([PHOTOS]);
    expect(reqs[0].body).toContain("caption=Hello Page");
    expect(reqs[0].body).toContain("source=<file 321 bytes>");
    expect(reqs[0].body).toContain(`access_token=${TOKEN}`);
    expect(ledger()[0]).toMatchObject({ kind: "image", postId: `${PAGE}_888` });
  });

  it("an .mp4 is a Reel: start, the bytes to rupload with the OAuth header, finish PUBLISHED with the text", () => {
    writeKeys("acme", TOKEN);
    const mp4 = path.join(tmp, "clip.mp4");
    fs.writeFileSync(mp4, Buffer.alloc(1000, 2));
    writeItem("v1", { asset: mp4 }, "acme");
    const r = run(["--job", "v1", "--brand", "acme"], {
      [START]: { body: { video_id: "9001", upload_url: "https://rupload.facebook.com/video-upload/v99.0/9001" } },
      [UPLOAD]: { body: { success: true } },
      [FINISH]: { body: { success: true } },
    });
    expect(r.status, r.stderr).toBe(0);
    const reqs = requests();
    expect(reqs.map((q) => q.key)).toEqual([START, UPLOAD, FINISH]);
    expect(reqs[1].url).toContain("9001");
    expect(reqs[1].headers).toMatchObject({ authorization: `OAuth ${TOKEN}`, offset: "0", file_size: "1000" });
    expect(reqs[1].body).toBe("<bytes 1000>");
    const fin = new URLSearchParams(reqs[2].body);
    expect(Object.fromEntries(fin)).toMatchObject({ video_id: "9001", upload_phase: "finish", video_state: "PUBLISHED", description: "Hello Page", access_token: TOKEN });
    expect(ledger()[0]).toMatchObject({ kind: "video", postId: "9001", url: "https://www.facebook.com/reel/9001" });
  });

  it("a 4xx at Reel start re-queues with the Graph message, uploads and finishes nothing; the next run posts", () => {
    writeKeys("acme", TOKEN);
    const mp4 = path.join(tmp, "clip.mp4");
    fs.writeFileSync(mp4, Buffer.alloc(10, 2));
    writeItem("v2", { asset: mp4 }, "acme");
    const r = run(["--job", "v2", "--brand", "acme"], { [START]: { status: 400, body: { error: { message: "Invalid parameter", code: 100 } } } });
    expect(r.status).toBe(1);
    expect(requests().map((q) => q.key)).toEqual([START]);
    expect(readItem("v2", "acme")).toMatchObject({ status: "queued" });
    expect(readItem("v2", "acme").error).toMatch(/Invalid parameter/);
    expect(ledger()).toHaveLength(0);
    const ok = run(["--job", "v2", "--brand", "acme"], {
      [START]: { body: { video_id: "9002" } },
      [UPLOAD]: { body: { success: true } },
      [FINISH]: { body: { success: true } },
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(requests().find((q) => q.key === UPLOAD)?.url).toBe("https://rupload.facebook.com/video-upload/9002");
    expect(readItem("v2", "acme").status).toBe("posted");
  });

  it.each([
    ["a 503", { status: 503, body: { error: { message: "Service temporarily unavailable" } } }],
    ["a thrown request", "throw"],
  ])("%s on /feed marks the item failed with the hint, sent once, no ledger line", (_name, answer) => {
    writeKeys("acme", TOKEN);
    writeItem("f1", {}, "acme");
    const r = run(["--job", "f1", "--brand", "acme"], { [FEED]: answer });
    expect(r.status).toBe(1);
    expect(requests().filter((q) => q.key === FEED)).toHaveLength(1);
    const item = readItem("f1", "acme");
    expect(item.status).toBe("failed");
    expect(item.error).toContain("check the Page before retrying");
    expect(ledger()).toHaveLength(0);
    expect(r.stdout + r.stderr + everythingWritten()).not.toContain(TOKEN);
  });

  it("a project with no keys file of its own exits non-zero, sends nothing, leaves the item queued", () => {
    writeKeys("main", MAIN_TOKEN);
    writeItem("k1", {}, "acme");
    const r = run(["--job", "k1", "--brand", "acme"], { [FEED]: { body: { id: "x" } } });
    expect(r.status).not.toBe(0);
    expect(requests()).toHaveLength(0);
    expect(readItem("k1", "acme").status).toBe("queued");
  });

  it("a ledger that cannot be written never fails the post", () => {
    writeKeys("acme", TOKEN);
    writeItem("l1", {}, "acme");
    fs.mkdirSync(path.join(drafts, "ledger.jsonl"), { recursive: true });
    const r = run(["--job", "l1", "--brand", "acme"], { [FEED]: { body: { id: `${PAGE}_9` } } });
    expect(r.status, r.stderr).toBe(0);
    expect(readItem("l1", "acme").status).toBe("posted");
  });

  it("--check reads the Page name with ONE GET using that project's token, and never prints the token", () => {
    writeKeys("acme", TOKEN);
    writeKeys("main", MAIN_TOKEN, "200000000000002");
    const r = run(["--check", "--brand", "acme"], { [`GET graph.facebook.com /${PAGE}`]: { body: { name: "Acme Page", id: PAGE } } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Acme Page");
    const reqs = requests();
    expect(reqs).toHaveLength(1);
    expect(new URL(reqs[0].url).searchParams.get("access_token")).toBe(TOKEN);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });
});
