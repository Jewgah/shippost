import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ig-post.mjs publishes one queued Instagram item to its project's professional account. The Graph API
// is a fake (global fetch replaced by a preload that records every request, node:http(s) blocked), HOME
// and the config are temp: nothing real is read or sent. No Graph version is pinned here: the fake
// drops a leading /vNN.N from the path. A plan entry may be a list: one answer per call, the last repeats.

const script = path.resolve(__dirname, "..", "scripts", "ig-post.mjs");
const FAKE = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
for (const m of [http, https]) { m.request = () => { throw new Error('blocked'); }; m.get = m.request; }
syncBuiltinESMExports();
const rec = process.env.FAKE_LOG;
const plan = JSON.parse(process.env.FAKE_PLAN || '{}');
const seen = {};
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(String(input));
  const p = u.pathname.replace(/^\/v\d+(\.\d+)?(?=\/)/, '').replace(/^\/ig-api-upload\/.*/, '/ig-api-upload');
  const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const body = init.body instanceof Uint8Array ? '<bytes ' + init.body.length + '>' : typeof init.body === 'string' ? init.body : '';
  const params = Object.fromEntries(new URLSearchParams(typeof init.body === 'string' ? init.body : u.search));
  const key = (init.method || 'GET') + ' ' + u.hostname + ' ' + p;
  fs.appendFileSync(rec, JSON.stringify({ key, url: u.href, headers, body, params }) + '\n');
  if (u.hostname !== 'graph.facebook.com' && u.hostname !== 'rupload.facebook.com') throw new TypeError('blocked ' + u.hostname);
  let r = plan[key];
  if (Array.isArray(r)) { const n = seen[key] = (seen[key] ?? -1) + 1; r = r[Math.min(n, r.length - 1)]; }
  if (r === 'throw') throw new TypeError('fetch failed');
  if (r) return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  return new Response(JSON.stringify({ error: { message: 'unplanned ' + key } }), { status: 404 });
};
`;

const IG = "17841400000000001";
const TOKEN = "IGQ-fake-token-acme-0001";
const MAIN_TOKEN = "IGQ-fake-token-main-0002";
let tmp: string, home: string, drafts: string, preload: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igpost-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main", accounts: { instagram: { handle: "@mainig" } } },
        { id: "acme", name: "Acme", accounts: { instagram: { handle: "@acme.co", instagramId: IG } } },
      ],
    })
  );
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Main" }, output: { draftsDir: drafts } }));
  preload = path.join(tmp, "fake.mjs");
  fs.writeFileSync(preload, FAKE);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const writeKeys = (project: string, token: string, igUserId = IG, file = "instagram.json") => {
  const dir = path.join(home, ".shippost", "keys", project);
  fs.mkdirSync(dir, { recursive: true });
  // A facebook.json here also carries the Instagram fields, so reading it by mistake would work: it must never be read.
  const body = file === "instagram.json" ? { igUserId, accessToken: token } : { pageId: "100000000000001", pageToken: token, igUserId, accessToken: token };
  fs.writeFileSync(path.join(dir, file), JSON.stringify(body), { mode: 0o600 });
};
const qdir = (project?: string) => (project ? path.join(drafts, "brands", project, "instagram", ".queue") : path.join(drafts, "instagram", ".queue"));
const writeItem = (id: string, extra: Record<string, unknown> = {}, project?: string) => {
  fs.mkdirSync(qdir(project), { recursive: true });
  fs.writeFileSync(
    path.join(qdir(project), `${id}.json`),
    JSON.stringify({ id, channel: "instagram", draft: "2031-03-01_120000", option: 2, topic: "t", mode: "personal", text: "Hello Instagram #acme", repost: "", status: "queued", approved: true, createdAt: "2031-03-01T12:00:00Z", ...extra })
  );
};
const readItem = (id: string, project?: string) => JSON.parse(fs.readFileSync(path.join(qdir(project), `${id}.json`), "utf8"));
const ledger = () => {
  const f = path.join(drafts, "ledger.jsonl");
  return fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
type Req = { key: string; url: string; headers: Record<string, string>; body: string; params: Record<string, string> };
const requests = (): Req[] => {
  const f = path.join(tmp, "requests.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const run = (args: string[], plan: Record<string, unknown> = {}, pollMs = "5") =>
  spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args], {
    env: { ...process.env, HOME: home, SHIPPOST_CONFIG: path.join(tmp, "config.json"), FAKE_LOG: path.join(tmp, "requests.jsonl"), FAKE_PLAN: JSON.stringify(plan), SHIPPOST_IG_POLL_MS: pollMs },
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

const LIMIT = `GET graph.facebook.com /${IG}/content_publishing_limit`;
const MEDIA = `POST graph.facebook.com /${IG}/media`;
const PUBLISH = `POST graph.facebook.com /${IG}/media_publish`;
const status = (c: string) => `GET graph.facebook.com /${c}`;
const UPLOAD = "POST rupload.facebook.com /ig-api-upload";
const JPG = "https://cdn.example.com/acme/pic.jpg";
const okLimit = { body: { data: [{ quota_usage: 3, config: { quota_total: 50, quota_duration: 86400 } }] } };
const happy = (container = "c-1", media = "m-1") => ({
  [LIMIT]: okLimit,
  [MEDIA]: { body: { id: container } },
  [status(container)]: { body: { status_code: "FINISHED" } },
  [PUBLISH]: { body: { id: media } },
  [status(media)]: { body: { permalink: `https://www.instagram.com/p/ABC${media}/` } },
});

describe("ig-post.mjs", () => {
  it("an image of another project: limit, one container with image_url and caption, FINISHED, one media_publish, its own token; one ledger line", () => {
    writeKeys("acme", TOKEN);
    writeKeys("main", MAIN_TOKEN, "17841400000000002");
    writeItem("i1", { asset: JPG }, "acme");
    const r = run(["--job", "i1", "--brand", "acme"], happy());
    expect(r.status, r.stderr).toBe(0);
    const reqs = requests();
    expect(reqs.map((q) => q.key)).toEqual([LIMIT, MEDIA, status("c-1"), PUBLISH, status("m-1")]);
    expect(reqs[0].params).toMatchObject({ access_token: TOKEN });
    expect(reqs[0].params.fields).toContain("config");
    expect(reqs[1].params).toEqual({ image_url: JPG, caption: "Hello Instagram #acme", access_token: TOKEN });
    expect(reqs[2].params.fields).toBe("status_code");
    expect(reqs[3].params).toEqual({ creation_id: "c-1", access_token: TOKEN });
    expect(reqs.every((q) => !q.url.includes("cdn.example.com") || q.key === MEDIA)).toBe(true);
    const item = readItem("i1", "acme");
    expect(item).toMatchObject({ status: "posted", igId: "m-1", url: "https://www.instagram.com/p/ABCm-1/" });
    expect(ledger()).toEqual([
      { at: item.postedAt, brand: "acme", channel: "instagram", account: "acme.co", postId: "m-1", url: item.url, draft: "2031-03-01_120000", option: 2, kind: "image", cost: null },
    ]);
    expect(r.stdout + r.stderr + everythingWritten()).not.toContain(TOKEN);
    expect(JSON.stringify(reqs)).not.toContain(MAIN_TOKEN);
  });

  it("the main project: no --brand reads instagram/.queue and keys/main; a second run sends nothing and adds no line", () => {
    writeKeys("main", MAIN_TOKEN);
    writeItem("m1", { asset: JPG });
    expect(run(["--job", "m1"], happy()).status).toBe(0);
    expect(ledger()).toHaveLength(1);
    expect(ledger()[0]).toMatchObject({ brand: "main", account: "mainig" });
    const n = requests().length;
    const again = run(["--job", "m1"], happy());
    expect(again.status).not.toBe(0);
    expect(requests()).toHaveLength(n);
    expect(ledger()).toHaveLength(1);
  });

  it("a carousel: one is_carousel_item container per image in order, then CAROUSEL with the children and the caption", () => {
    writeKeys("acme", TOKEN);
    const urls = ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.JPEG", "https://cdn.example.com/3.jpg?sig=x"];
    writeItem("c1", { asset: urls }, "acme");
    const plan = { ...happy("car-9"), [MEDIA]: [{ body: { id: "k1" } }, { body: { id: "k2" } }, { body: { id: "k3" } }, { body: { id: "car-9" } }] };
    const r = run(["--job", "c1", "--brand", "acme"], plan);
    expect(r.status, r.stderr).toBe(0);
    const media = requests().filter((q) => q.key === MEDIA);
    expect(media.slice(0, 3).map((q) => q.params)).toEqual(urls.map((u) => ({ image_url: u, is_carousel_item: "true", access_token: TOKEN })));
    expect(media[3].params).toEqual({ media_type: "CAROUSEL", children: "k1,k2,k3", caption: "Hello Instagram #acme", access_token: TOKEN });
    expect(requests().filter((q) => q.key === PUBLISH)[0].params.creation_id).toBe("car-9");
    expect(ledger()[0]).toMatchObject({ kind: "carousel", postId: "m-1" });
  });

  it("a local .mp4 is a Reel: REELS resumable container, the bytes to rupload at the container id with the OAuth header, then publish", () => {
    writeKeys("acme", TOKEN);
    const mp4 = path.join(tmp, "clip.mp4");
    fs.writeFileSync(mp4, Buffer.alloc(1000, 2));
    writeItem("v1", { asset: mp4 }, "acme");
    const r = run(["--job", "v1", "--brand", "acme"], { ...happy("reel-7"), [UPLOAD]: { body: { success: true, message: "Upload successful." } } });
    expect(r.status, r.stderr).toBe(0);
    const reqs = requests();
    expect(reqs.map((q) => q.key)).toEqual([LIMIT, MEDIA, UPLOAD, status("reel-7"), PUBLISH, status("m-1")]);
    expect(reqs[1].params).toEqual({ media_type: "REELS", upload_type: "resumable", caption: "Hello Instagram #acme", access_token: TOKEN });
    expect(reqs[2].url.endsWith("/reel-7")).toBe(true);
    expect(reqs[2].headers).toMatchObject({ authorization: `OAuth ${TOKEN}`, offset: "0", file_size: "1000" });
    expect(reqs[2].body).toBe("<bytes 1000>");
    expect(ledger()[0]).toMatchObject({ kind: "video" });
    expect(r.stdout + r.stderr + everythingWritten()).not.toContain(TOKEN);
  });

  it.each([
    ["a lone local image", () => path.join(tmp, "pic.jpg")],
    ["a .png address", () => "https://cdn.example.com/pic.png"],
    ["a local file inside a list", () => [JPG, path.join(tmp, "pic.jpg")]],
    ["no file at all", () => null],
  ])("%s is refused before any request; the item stays queued with the JPEG message", (_n, asset) => {
    writeKeys("acme", TOKEN);
    fs.writeFileSync(path.join(tmp, "pic.jpg"), "jpg");
    writeItem("r1", { asset: asset() }, "acme");
    const r = run(["--job", "r1", "--brand", "acme"], happy());
    expect(r.status).not.toBe(0);
    expect(requests()).toHaveLength(0);
    const item = readItem("r1", "acme");
    expect(item.status).toBe("queued");
    expect(item.error).toMatch(/public JPEG address/);
    expect(ledger()).toHaveLength(0);
  });

  it("a used-up quota creates nothing and leaves the item queued with a limit error", () => {
    writeKeys("acme", TOKEN);
    writeItem("q1", { asset: JPG }, "acme");
    const r = run(["--job", "q1", "--brand", "acme"], { ...happy(), [LIMIT]: { body: { data: [{ quota_usage: 50, config: { quota_total: 50, quota_duration: 86400 } }] } } });
    expect(r.status).not.toBe(0);
    expect(requests().map((q) => q.key)).toEqual([LIMIT]);
    expect(readItem("q1", "acme")).toMatchObject({ status: "queued" });
    expect(readItem("q1", "acme").error).toMatch(/limit/);
    expect(ledger()).toHaveLength(0);
  });

  it("a 4xx on a Reel container re-queues with the Graph message and uploads nothing; the next run posts", () => {
    writeKeys("acme", TOKEN);
    const mp4 = path.join(tmp, "clip.mp4");
    fs.writeFileSync(mp4, Buffer.alloc(10, 2));
    writeItem("v2", { asset: mp4 }, "acme");
    const r = run(["--job", "v2", "--brand", "acme"], { ...happy(), [MEDIA]: { status: 400, body: { error: { message: "Invalid parameter", code: 100 } } } });
    expect(r.status).toBe(1);
    expect(requests().map((q) => q.key)).toEqual([LIMIT, MEDIA]);
    expect(readItem("v2", "acme")).toMatchObject({ status: "queued" });
    expect(readItem("v2", "acme").error).toMatch(/Invalid parameter/);
    expect(ledger()).toHaveLength(0);
    const ok = run(["--job", "v2", "--brand", "acme"], { ...happy("reel-2"), [UPLOAD]: { body: { success: true } } });
    expect(ok.status, ok.stderr).toBe(0);
    expect(readItem("v2", "acme").status).toBe("posted");
  });

  it.each([
    ["a 503", { status: 503, body: { error: { message: "Service temporarily unavailable" } } }],
    ["a thrown request", "throw"],
  ])("%s on media_publish marks the item failed with the hint, sent once, no ledger line", (_n, answer) => {
    writeKeys("acme", TOKEN);
    writeItem("f1", { asset: JPG }, "acme");
    const r = run(["--job", "f1", "--brand", "acme"], { ...happy(), [PUBLISH]: answer });
    expect(r.status).toBe(1);
    expect(requests().filter((q) => q.key === PUBLISH)).toHaveLength(1);
    const item = readItem("f1", "acme");
    expect(item.status).toBe("failed");
    expect(item.error).toContain("check the account before retrying");
    expect(ledger()).toHaveLength(0);
    expect(r.stdout + r.stderr + everythingWritten()).not.toContain(TOKEN);
  });

  it.each(["ERROR", "EXPIRED"])("a container in %s is failed with the hint and media_publish is never sent", (code) => {
    writeKeys("acme", TOKEN);
    writeItem("e1", { asset: JPG }, "acme");
    const r = run(["--job", "e1", "--brand", "acme"], { ...happy(), [status("c-1")]: { body: { status_code: code } } });
    expect(r.status).toBe(1);
    expect(requests().filter((q) => q.key === PUBLISH)).toHaveLength(0);
    expect(readItem("e1", "acme")).toMatchObject({ status: "failed" });
    expect(readItem("e1", "acme").error).toContain("check the account before retrying");
    expect(ledger()).toHaveLength(0);
  });

  it("a container stuck IN_PROGRESS is read a bounded number of times, publishes nothing, and is not left posting", () => {
    writeKeys("acme", TOKEN);
    writeItem("s1", { asset: JPG }, "acme");
    const t0 = Date.now();
    const r = run(["--job", "s1", "--brand", "acme"], { ...happy(), [status("c-1")]: { body: { status_code: "IN_PROGRESS" } } }, "1");
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(r.status).not.toBe(0);
    const reads = requests().filter((q) => q.key === status("c-1")).length;
    expect(reads).toBeGreaterThan(1);
    expect(reads).toBeLessThanOrEqual(10);
    expect(requests().filter((q) => q.key === PUBLISH)).toHaveLength(0);
    expect(["posted", "posting"]).not.toContain(readItem("s1", "acme").status);
    expect(ledger()).toHaveLength(0);
  });

  it("a project with only a facebook.json exits non-zero with no request and leaves the item queued", () => {
    writeKeys("acme", TOKEN, IG, "facebook.json");
    writeKeys("main", MAIN_TOKEN);
    writeItem("k1", { asset: JPG }, "acme");
    const r = run(["--job", "k1", "--brand", "acme"], happy());
    expect(r.status).not.toBe(0);
    expect(requests()).toHaveLength(0);
    expect(readItem("k1", "acme").status).toBe("queued");
  });

  it("a ledger that cannot be written never fails the post", () => {
    writeKeys("acme", TOKEN);
    writeItem("l1", { asset: JPG }, "acme");
    fs.mkdirSync(path.join(drafts, "ledger.jsonl"), { recursive: true });
    const r = run(["--job", "l1", "--brand", "acme"], happy());
    expect(r.status, r.stderr).toBe(0);
    expect(readItem("l1", "acme").status).toBe("posted");
  });

  it("no permalink in the answer: the url falls back to the registry account's profile on instagram.com", () => {
    writeKeys("acme", TOKEN);
    writeItem("p1", { asset: JPG }, "acme");
    const plan: Record<string, unknown> = happy();
    delete plan[status("m-1")];
    const r = run(["--job", "p1", "--brand", "acme"], plan);
    expect(r.status, r.stderr).toBe(0);
    expect(readItem("p1", "acme")).toMatchObject({ status: "posted", url: "https://www.instagram.com/acme.co/" });
  });

  it("a caption over 2,200 characters is cut to 2,200 keeping its start, with the closing hashtags still at the end", () => {
    writeKeys("acme", TOKEN);
    const text = "Start of the story. " + "word ".repeat(600) + "\n\n#acme #launch #buildinpublic";
    writeItem("t1", { asset: JPG, text }, "acme");
    const r = run(["--job", "t1", "--brand", "acme"], happy());
    expect(r.status, r.stderr).toBe(0);
    const caption = requests().find((q) => q.key === MEDIA)!.params.caption;
    expect([...caption].length).toBeLessThanOrEqual(2200);
    expect(caption.startsWith("Start of the story. word")).toBe(true);
    expect(caption.endsWith("\n\n#acme #launch #buildinpublic")).toBe(true);
  });
});

describe("fitCaption", () => {
  it("leaves a caption that fits unchanged, and cuts a tag-less one to the limit", async () => {
    const { fitCaption } = await import(pathToFileURL(script).href);
    expect(fitCaption("Short #a")).toBe("Short #a");
    const exact = "x".repeat(2200);
    expect(fitCaption(exact)).toBe(exact);
    const cut = fitCaption("é".repeat(3000));
    expect([...cut].length).toBe(2200);
    expect(cut.startsWith("ééé")).toBe(true);
  });
});
