import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// SP-IGCAR: an Instagram item whose asset is a list (2 to 20) mixing local images and public JPEG addresses
// is approvable with an image bucket set: each local entry is put online through the same conversion and
// upload as a single image, as shippost/<project>/<item id>-<n>.jpg (n = its position from 1), the public
// entries are kept, the list is written back in order. A queued item's "carousel" action sets its asset to
// that option's slide PNGs (written by `npm run carousel` beside the PDF), paths built on the server only.
// Nothing real is sent: `fetch` is a mock answering as Google's token endpoint and Cloud Storage would; HOME,
// the config and the drafts are temp; the first two blocks run a stub `sips` on PATH. The last block runs
// `npm run carousel`'s script with the real Playwright chromium, from a throwaway copy of app/ (skipped where
// that chromium is not installed).

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const D2 = "2026-12-11_090000";
const OTHER = "2026-12-09_080000";
const BUCKET = "acme-images";
const ADC = { type: "authorized_user", client_id: "acme-client-id", client_secret: "acme-client-secret-1", refresh_token: "acme-refresh-token-1" };
const ACCESS = "acme-access-token-1";
const ACME = "acme";
const cookie = { cookie: `shippost-brand=${ACME}` };
const PUBLIC_RE = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/acme-images\/o\/shippost%2F([a-z0-9_-]+)%2F([A-Za-z0-9_-]+)\.jpg\?alt=media&token=([0-9a-f-]{36})$/;
// lib/channelRules.ts mediaProblem("instagram", false) as of 619f56b: a list with a local entry and no bucket keeps it.
const TODAY_NO_MEDIA =
  "Instagram needs an image or a video it can post: this post has none, so it cannot be approved yet (add a _Video:_ line with an .mp4 path to the option in its draft, or write the image's public https .jpg address as the post's asset in its queue file (a local image, the queue's candidates included, is not sent), then approve again)";
const PUB_A = "https://cdn.acme.example/a/first.jpg";
const PUB_B = "https://cdn.acme.example/b/fourth.JPEG";

const CHROMIUM = (() => {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();
/** The folder holding Playwright's browsers, read with the real HOME (the tests switch HOME to a temp one). */
const BROWSERS = (() => {
  try {
    const parts = chromium.executablePath().split(path.sep);
    const i = parts.findIndex((s) => /^chromium-\d+$/.test(s));
    return i > 0 ? parts.slice(0, i).join(path.sep) : "";
  } catch {
    return "";
  }
})();

let tmp: string;
let home: string;
let cfgFile: string;
let sipsLog: string;
let stubBin: string;
const saved = { HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG, PATH: process.env.PATH };

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
type Answer = (url: URL, init: RequestInit) => Response | Promise<Response>;
let answers: Record<string, Answer> = {};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let mtimeStep = 0;
function writeConfig(bucket?: string) {
  fs.writeFileSync(
    cfgFile,
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp }, app: {}, ...(bucket !== undefined ? { instagram: { imageBucket: bucket } } : {}) })
  );
  const t = new Date(Date.now() + ++mtimeStep * 2000);
  fs.utimesSync(cfgFile, t, t);
}

// A real PNG (RGB, one colour), so any reader of its header or its pixels sees a w x h image.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function pngBytes(w: number, h: number, rgb: [number, number, number] = [200, 30, 30]): Buffer {
  const row = Buffer.alloc(1 + w * 3);
  for (let i = 0; i < w; i++) row.set(rgb, 1 + i * 3);
  const raw = Buffer.alloc(row.length * h);
  for (let y = 0; y < h; y++) row.copy(raw, y * row.length);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}
/** A PNG file's [width, height] from its IHDR, or null when it is not a PNG. */
function pngDims(file: string): number[] | null {
  const b = fs.readFileSync(file);
  return b.length >= 24 && b[0] === 0x89 && b.toString("latin1", 12, 16) === "IHDR" ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
}
/** The stub's JPEG: SOI, a baseline SOF0 header holding the size, EOI. */
function stubJpeg(w: number, h: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
}
const stubDims = (b: Buffer): number[] | null => (b.length >= 11 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[3] === 0xc0 ? [b.readUInt16BE(9), b.readUInt16BE(7)] : null);

const queueDir = (brand?: string) => (brand ? path.join(tmp, "brands", brand, "instagram", ".queue") : path.join(tmp, "instagram", ".queue"));
const itemFile = (id: string, brand?: string) => path.join(queueDir(brand), `${id}.json`);
const readIg = (id: string, brand?: string) => JSON.parse(fs.readFileSync(itemFile(id, brand), "utf8"));
function writeIg(id: string, extra: Record<string, unknown> = {}, brand?: string) {
  fs.mkdirSync(queueDir(brand), { recursive: true });
  fs.writeFileSync(
    itemFile(id, brand),
    JSON.stringify({ id, channel: "instagram", draft: D2, option: 1, topic: "t", mode: "personal", text: "A post.", repost: "", status: "queued", createdAt: "2026-12-10T12:00:00Z", ...extra })
  );
}
/** A file of the post's own, outside the drafts' folders. */
function own(name: string, content: Buffer) {
  const dir = path.join(tmp, "own");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, content);
  return f;
}
const draftMd = (topic: string, options: number[]) =>
  "# drafts\n\n" +
  options.map((n) => `## Option ${n} - build-in-public - ${topic} ${n}   (9.0/10)\n**A. Company post**\nA post about ${topic} ${n}.\n\nIts second point.\n\nIts third point.\n\n_Why it works:_ test.\n`).join("\n");
/** The drafts (Instagram's, LinkedIn's, the other project's) behind the items, written an hour ago so every slide PNG is newer. */
function writeDrafts() {
  const past = new Date(Date.now() - 3600_000);
  for (const [dir, id] of [
    [tmp, D2],
    [tmp, OTHER],
    [path.join(tmp, "instagram"), D2],
    [path.join(tmp, "instagram"), OTHER],
    [path.join(tmp, "brands", ACME, "instagram"), D2],
  ] as const) {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `${id}.md`);
    fs.writeFileSync(f, draftMd("slides", [1, 2, 3]));
    fs.utimesSync(f, past, past);
  }
}
/**
 * `count` 1080x1350 slide PNGs of draft + option where `npm run carousel` writes them
 * (<draftsDir>/.visuals/<draft>-o<N>-<k>.png), beside a stand-in for its PDF.
 */
function slidePngs(draft: string, option: number, count: number): string[] {
  const dir = path.join(tmp, ".visuals");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${draft}-o${option}.pdf`), "%PDF-1.4\n%%EOF\n");
  return Array.from({ length: count }, (_, i) => {
    const f = path.join(dir, `${draft}-o${option}-${i + 1}.png`);
    fs.writeFileSync(f, pngBytes(1080, 1350, [20 + i * 10, 30, 30]));
    return f;
  });
}
const real = (xs: unknown): unknown => (Array.isArray(xs) ? xs.map((x) => (typeof x === "string" && fs.existsSync(x) ? fs.realpathSync(x) : x)) : xs);

const route = () => import("@/app/api/queue/route");
const post = async (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  (await route()).POST(
    new Request("http://localhost/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
      body: JSON.stringify(body),
    })
  );
const approve = (id: string, headers: Record<string, string> = {}) => post({ channel: "instagram", action: "approve", id }, headers);
const carousel = (id: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => post({ channel: "instagram", action: "carousel", id, ...extra }, headers);
async function listed(id: string, headers: Record<string, string> = {}) {
  const res = await (await route()).GET(new Request("http://localhost/api/queue?channel=instagram", { headers }));
  const items = (await res.json()).items as { id: string; media: boolean }[];
  return items.find((i) => i.id === id);
}
type Run = string[];
const sipsRuns = (): Run[] =>
  fs.existsSync(sipsLog)
    ? fs
        .readFileSync(sipsLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Run)
    : [];
const hosts = () => calls.map((c) => new URL(c.url).hostname);

/** The upload's metadata part and its image part. */
function uploaded(call: Call): { meta: { name?: string; contentType?: string }; image: Buffer } {
  const body = Buffer.from(call.init.body as Uint8Array);
  const boundary = /boundary=(\S+)$/.exec(new Headers(call.init.headers).get("content-type") ?? "")?.[1] ?? "";
  expect(boundary, "the upload is multipart with a boundary").not.toBe("");
  const metaHead = "application/json; charset=UTF-8\r\n\r\n";
  const text = body.toString("latin1");
  const m0 = text.indexOf(metaHead);
  expect(m0, "the upload has a JSON metadata part").toBeGreaterThanOrEqual(0);
  const meta = JSON.parse(text.slice(m0 + metaHead.length, text.indexOf(`\r\n--${boundary}`, m0)));
  const imgHead = Buffer.from("Content-Type: image/jpeg\r\n\r\n");
  const i0 = body.indexOf(imgHead);
  expect(i0, "the upload has an image/jpeg part").toBeGreaterThanOrEqual(0);
  const i1 = body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`));
  return { meta, image: body.subarray(i0 + imgHead.length, i1) };
}
/** Every Cloud Storage upload of this step: object name -> "<source file name>@<width>x<height>" of the JPEG sent. */
function uploads(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of calls.filter((x) => new URL(x.url).hostname === "storage.googleapis.com")) {
    const up = uploaded(c);
    expect(up.meta.contentType).toBe("image/jpeg");
    const d = stubDims(up.image);
    const src = /SRC:([^;]+);/.exec(up.image.toString("utf8"))?.[1] ?? "(no source tag)";
    out[String(up.meta.name)] = `${src}@${d ? `${d[0]}x${d[1]}` : "(not the stub's JPEG)"}`;
  }
  return out;
}
/** `asset`'s entry n (from 1) is the public address of shippost/<project>/<id>-<n>.jpg. */
function expectHosted(asset: unknown, n: number, project: string, id: string, label: string) {
  const a = Array.isArray(asset) ? asset[n - 1] : undefined;
  expect(PUBLIC_RE.exec(String(a))?.slice(1, 3), `${label}: entry ${n} is the public address of shippost/${project}/${id}-${n}.jpg (got ${String(a)})`).toEqual([project, `${id}-${n}`]);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igcar-"));
  home = path.join(tmp, "home");
  cfgFile = path.join(tmp, "config.json");
  sipsLog = path.join(tmp, "sips.log");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "brands.json"), JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] }));
  // The sips stub (node, so it runs on Linux CI too): logs its arguments as one JSON line; reads the size of a
  // PNG (IHDR) or of its own JPEG (SOF0), whatever the file's extension; answers -g like sips; otherwise writes
  // to --out (or in place) a JPEG of the resulting size: resample, then crop, then pad. Anything else, or a
  // missing file, fails like sips does on a file it cannot read.
  stubBin = path.join(tmp, "bin");
  fs.mkdirSync(stubBin);
  fs.writeFileSync(
    path.join(stubBin, "sips"),
    `#!${process.execPath}
"use strict";
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(sipsLog)}, JSON.stringify(a) + "\\n");
function dims(f) {
  const b = fs.readFileSync(f);
  if (b.length >= 24 && b[0] === 0x89 && b.toString("latin1", 12, 16) === "IHDR") return [b.readUInt32BE(16), b.readUInt32BE(20), "png"];
  if (b.length >= 11 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[3] === 0xc0) return [b.readUInt16BE(9), b.readUInt16BE(7), "jpeg"];
  return null;
}
let out = null, input = null, get = false, pad = null, crop = null, rz = null, rw = 0, rh = 0, rmax = 0;
for (let i = 0; i < a.length; i++) {
  const x = a[i];
  if (x === "--out" || x === "-o") out = a[++i];
  else if (x === "-g" || x === "--getProperty") { get = true; i++; }
  else if (x === "-s" || x === "--setProperty" || x === "--cropOffset") i += 2;
  else if (x === "--padColor" || x === "-r" || x === "--rotate") i++;
  else if (x === "-p" || x === "--padToHeightWidth") { pad = [Number(a[i + 1]), Number(a[i + 2])]; i += 2; }
  else if (x === "-c" || x === "--cropToHeightWidth") { crop = [Number(a[i + 1]), Number(a[i + 2])]; i += 2; }
  else if (x === "-z" || x === "--resampleHeightWidth") { rz = [Number(a[i + 1]), Number(a[i + 2])]; i += 2; }
  else if (x === "--resampleWidth") rw = Number(a[++i]);
  else if (x === "--resampleHeight") rh = Number(a[++i]);
  else if (x === "-Z" || x === "--resampleHeightWidthMax") rmax = Number(a[++i]);
  else if (!x.startsWith("-")) input = x;
}
function main() {
  const d = input && fs.existsSync(input) ? dims(input) : null;
  if (!d) {
    process.stderr.write("Error: Cannot extract image from file.\\n");
    process.exitCode = 13;
    return;
  }
  if (get) {
    process.stdout.write(input + "\\n  pixelWidth: " + d[0] + "\\n  pixelHeight: " + d[1] + "\\n  format: " + d[2] + "\\n");
    return;
  }
  let w = d[0], h = d[1];
  if (rz) { h = rz[0]; w = rz[1]; }
  else if (rw) { h = Math.round((h * rw) / w); w = rw; }
  else if (rh) { w = Math.round((w * rh) / h); h = rh; }
  else if (rmax) { const s = rmax / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
  if (crop) { h = crop[0]; w = crop[1]; }
  if (pad) { h = pad[0]; w = pad[1]; }
  const target = out || input;
  // A COM segment after the frame header names the source file, so an upload can be traced to its entry.
  const tag = Buffer.from("SRC:" + require("path").basename(input) + ";", "utf8");
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, (tag.length + 2) >> 8, (tag.length + 2) & 255]), tag]);
  const sof = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  fs.writeFileSync(target, Buffer.concat([sof, com, Buffer.from([0xff, 0xd9])]));
  process.stdout.write(input + "\\n  " + target + "\\n");
}
main();
`,
    { mode: 0o755 }
  );
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = cfgFile;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.PATH = `${stubBin}:${saved.PATH}`;
  writeConfig(BUCKET);
  for (const d of ["instagram", "brands", "own", ".visuals"]) fs.rmSync(path.join(tmp, d), { recursive: true, force: true });
  fs.rmSync(sipsLog, { force: true });
  fs.mkdirSync(path.join(home, ".config", "gcloud"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "gcloud", "application_default_credentials.json"), JSON.stringify(ADC));
  calls = [];
  answers = {
    "oauth2.googleapis.com": () => json(200, { access_token: ACCESS, expires_in: 3599, token_type: "Bearer" }),
    "storage.googleapis.com": () => json(200, { name: "x", bucket: BUCKET }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const u = new URL(String(input));
      calls.push({ url: u.href, init });
      const a = answers[u.hostname];
      if (!a) throw new Error(`unexpected host ${u.hostname}`);
      return a(u, init);
    })
  );
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const reset = () => {
  fs.rmSync(sipsLog, { force: true });
  calls = [];
};

describe("IGCAR-HOST approving a list of local images and public JPEGs", () => {
  it(
    "every local entry goes online as <id>-<position>.jpg through the single-image conversion, public entries are kept, the list keeps its order; any failing entry refuses the whole approval naming it; no bucket keeps today's refusal",
    async () => {
      // Main project: public, local .png (a space in its name), local .HEIC, public, local .jpg, local .webp.
      const two = own("Slide Two.png", pngBytes(1080, 1350));
      const three = own("IMG_0003.HEIC", pngBytes(1000, 1250));
      const five = own("shot.jpg", stubJpeg(1200, 1000));
      const six = own("pic.webp", pngBytes(900, 1100));
      writeIg("car-1", { asset: [PUB_A, two, three, PUB_B, five, six] });
      reset();
      let res = await approve("car-1");
      let answer = await res.json();
      expect(res.status, `IGCAR-HOST car-1: a list mixing local files and public JPEGs is approved (answered ${res.status}: ${answer.error ?? ""})`).toBe(200);
      let item = readIg("car-1");
      expect(item.approved, "IGCAR-HOST car-1 approved").toBe(true);
      expect(item.status).toBe("queued");
      expect(Array.isArray(item.asset) && item.asset.length, "IGCAR-HOST car-1 keeps 6 entries").toBe(6);
      expect(item.asset[0], "IGCAR-HOST a public entry is kept as it is").toBe(PUB_A);
      expect(item.asset[3], "IGCAR-HOST a public entry is kept as it is").toBe(PUB_B);
      for (const n of [2, 3, 5, 6]) expectHosted(item.asset, n, "main", "car-1", "IGCAR-HOST car-1");
      expect(uploads(), "IGCAR-HOST car-1: one upload per local entry, named by its position, each the JPEG of that entry").toEqual({
        "shippost/main/car-1-2.jpg": "Slide Two.png@1080x1350",
        "shippost/main/car-1-3.jpg": "IMG_0003.HEIC@1000x1250",
        "shippost/main/car-1-5.jpg": "shot.jpg@1200x1000",
        "shippost/main/car-1-6.jpg": "pic.webp@900x1100",
      });
      expect(
        hosts().filter((h) => h !== "oauth2.googleapis.com" && h !== "storage.googleapis.com"),
        "IGCAR-HOST a public entry is never fetched"
      ).toEqual([]);
      expect(sipsRuns().some((r) => r.some((x) => x.includes("cdn.acme.example"))), "IGCAR-HOST a public entry is never converted").toBe(false);
      const { instagramCanPost } = await import("@/lib/channelRules");
      expect(instagramCanPost(item), "IGCAR-HOST the written list is what ig-post.mjs posts as a carousel").toBe(true);

      // Another project, two local entries, the first taller than 4:5: padded like a single image (961x1201).
      const tall = own("tall.png", pngBytes(600, 1201));
      const wide = own("Wide Shot.JPEG", stubJpeg(1000, 800));
      writeIg("car-2", { asset: [tall, wide] }, ACME);
      reset();
      res = await approve("car-2", cookie);
      answer = await res.json();
      expect(res.status, `IGCAR-HOST car-2 (project acme) approved (answered ${res.status}: ${answer.error ?? ""})`).toBe(200);
      item = readIg("car-2", ACME);
      expect(item.approved).toBe(true);
      expectHosted(item.asset, 1, ACME, "car-2", "IGCAR-HOST car-2");
      expectHosted(item.asset, 2, ACME, "car-2", "IGCAR-HOST car-2");
      expect(uploads(), "IGCAR-HOST car-2: the same conversion as a single image (padded to 4:5), under the project's folder").toEqual({
        "shippost/acme/car-2-1.jpg": "tall.png@961x1201",
        "shippost/acme/car-2-2.jpg": "Wide Shot.JPEG@1000x800",
      });

      // Listed as having media (the card's hint), like a single local image with a bucket set.
      writeIg("car-3", { asset: [PUB_A, own("listed.png", pngBytes(1080, 1080))] });
      expect((await listed("car-3"))?.media, "IGCAR-LISTED a list with an existing local entry counts as media with a bucket set").toBe(true);

      // 21 entries: over Instagram's 20, refused, nothing goes online.
      const over = [...Array.from({ length: 20 }, (_, i) => `https://cdn.acme.example/m/${i + 1}.jpg`), own("extra.png", pngBytes(1080, 1080))];
      writeIg("car-21", { asset: over });
      let before = readIg("car-21");
      reset();
      res = await approve("car-21");
      expect(res.status, "IGCAR-OVER a list of 21 is refused").toBeGreaterThanOrEqual(400);
      expect(readIg("car-21"), "IGCAR-OVER nothing written").toEqual(before);
      expect(hosts(), "IGCAR-OVER nothing uploaded").not.toContain("storage.googleapis.com");

      // A missing local entry refuses the whole approval, naming it; once it exists the same approval goes through.
      const ok1 = own("ok1.png", pngBytes(1080, 1350));
      const gone = path.join(tmp, "own", "gone.png");
      writeIg("car-miss", { asset: [ok1, gone, PUB_A] });
      before = readIg("car-miss");
      reset();
      res = await approve("car-miss");
      answer = await res.json();
      expect(res.status, "IGCAR-FAIL a missing entry refuses the approval").toBeGreaterThanOrEqual(400);
      expect(String(answer.error), "IGCAR-FAIL the refusal names the missing entry").toContain("gone.png");
      expect(readIg("car-miss"), "IGCAR-FAIL nothing written, still queued and unapproved").toEqual(before);
      fs.writeFileSync(gone, pngBytes(1080, 1350));
      reset();
      res = await approve("car-miss");
      answer = await res.json();
      expect(res.status, `IGCAR-FAIL once the file exists the approval goes through (${answer.error ?? ""})`).toBe(200);
      item = readIg("car-miss");
      expect(item.approved).toBe(true);
      expectHosted(item.asset, 1, "main", "car-miss", "IGCAR-FAIL retry");
      expectHosted(item.asset, 2, "main", "car-miss", "IGCAR-FAIL retry");
      expect(item.asset[2]).toBe(PUB_A);

      // An entry sips cannot read refuses the approval, naming it.
      writeIg("car-bad", { asset: [PUB_A, own("broken.webp", Buffer.from("not an image at all"))] });
      before = readIg("car-bad");
      reset();
      res = await approve("car-bad");
      answer = await res.json();
      expect(res.status, "IGCAR-FAIL an unreadable entry refuses the approval").toBeGreaterThanOrEqual(400);
      expect(String(answer.error), "IGCAR-FAIL the refusal names the unreadable entry").toContain("broken.webp");
      expect(readIg("car-bad"), "IGCAR-FAIL nothing written").toEqual(before);

      // An upload refused for the second entry refuses the approval, naming that entry.
      const u = [own("u1.png", pngBytes(1080, 1350)), own("u2.png", pngBytes(1080, 1350)), own("u3.png", pngBytes(1080, 1350))];
      writeIg("car-up", { asset: u });
      before = readIg("car-up");
      answers["storage.googleapis.com"] = (_u, init) =>
        Buffer.from(init.body as Uint8Array).toString("latin1").includes("car-up-2.jpg") ? json(403, { error: { message: "acme denied" } }) : json(200, { name: "x", bucket: BUCKET });
      reset();
      res = await approve("car-up");
      answer = await res.json();
      expect(res.status, "IGCAR-FAIL a failed upload refuses the approval").toBeGreaterThanOrEqual(400);
      expect(String(answer.error), "IGCAR-FAIL the refusal names the entry whose upload failed").toContain("u2.png");
      expect(readIg("car-up"), "IGCAR-FAIL nothing written").toEqual(before);
      answers["storage.googleapis.com"] = () => json(200, { name: "x", bucket: BUCKET });

      // No bucket: a list with a local entry is not media and is refused at approval with today's wording, nothing run or sent.
      writeConfig();
      writeIg("car-nob", { asset: [PUB_A, own("nb.png", pngBytes(1080, 1350))] });
      before = readIg("car-nob");
      expect((await listed("car-nob"))?.media, "IGCAR-NOBUCKET not media without a bucket").toBe(false);
      reset();
      res = await approve("car-nob");
      answer = await res.json();
      expect(res.status, "IGCAR-NOBUCKET refused at approval").toBe(400);
      expect(answer.error, "IGCAR-NOBUCKET today's wording").toBe(TODAY_NO_MEDIA);
      expect(sipsRuns(), "IGCAR-NOBUCKET no sips run").toHaveLength(0);
      expect(calls, "IGCAR-NOBUCKET no request").toHaveLength(0);
      expect(readIg("car-nob")).toEqual(before);
    },
    60_000
  );
});

describe("IGCAR-SLIDES the option's slides become the item's carousel", () => {
  it(
    "the carousel action sets the asset to the item's own option's slide PNGs in slide order, built on the server, never from the client; approval then puts each slide online by position; refusals change nothing",
    async () => {
      writeDrafts();
      const own12 = slidePngs(D2, 2, 12);
      slidePngs(OTHER, 3, 4);
      const evil = [own("evil-1.png", pngBytes(700, 800)), own("evil-2.png", pngBytes(700, 800))];
      writeIg("slides-1", { draft: D2, option: 2, asset: "https://cdn.acme.example/old.jpg" });
      reset();
      // Everything a client could send to point the server elsewhere: paths, another draft, another option.
      let res = await carousel("slides-1", { asset: evil, assets: evil, paths: evil, slides: evil, files: evil, file: evil[0], path: evil[0], draft: OTHER, date: OTHER, option: 3 });
      let answer = await res.json();
      expect(res.status, `IGCAR-SLIDES-SET the carousel action answered ${res.status}: ${answer.error ?? ""}`).toBe(200);
      let item = readIg("slides-1");
      expect(real(item.asset), "IGCAR-SLIDES-SET the asset is the item's own option's 12 slide PNGs in slide order (1..12), never a path or a draft the client sent").toEqual(real(own12));
      expect(item.status).toBe("queued");
      expect(sipsRuns(), "IGCAR-SLIDES-SET nothing converted yet").toHaveLength(0);
      expect(calls, "IGCAR-SLIDES-SET nothing sent yet").toHaveLength(0);

      // Approval puts each slide online as slides-1-<position> (positive control for the two lines above).
      reset();
      res = await approve("slides-1");
      answer = await res.json();
      expect(res.status, `IGCAR-SLIDES-HOST approval of the slides answered ${res.status}: ${answer.error ?? ""}`).toBe(200);
      item = readIg("slides-1");
      expect(item.approved).toBe(true);
      expect(Array.isArray(item.asset) && item.asset.length).toBe(12);
      for (let n = 1; n <= 12; n++) expectHosted(item.asset, n, "main", "slides-1", "IGCAR-SLIDES-HOST");
      const expected: Record<string, string> = {};
      for (let n = 1; n <= 12; n++) expected[`shippost/main/slides-1-${n}.jpg`] = `${D2}-o2-${n}.png@1080x1350`;
      expect(uploads(), "IGCAR-SLIDES-HOST slide n goes online as slides-1-n").toEqual(expected);

      // A cross-site call changes nothing; the same call from the page does.
      writeIg("slides-2", { draft: D2, option: 2 });
      let before = readIg("slides-2");
      res = await carousel("slides-2", {}, { "sec-fetch-site": "cross-site" });
      expect(res.status, "IGCAR-SLIDES-REFUSE a cross-site call is refused").toBeGreaterThanOrEqual(400);
      expect(readIg("slides-2"), "IGCAR-SLIDES-REFUSE cross-site wrote nothing").toEqual(before);
      res = await carousel("slides-2");
      expect(res.status).toBe(200);
      expect(real(readIg("slides-2").asset)).toEqual(real(own12));

      // No slide PNG, or only one: not a carousel, refused, nothing written.
      writeIg("slides-0", { draft: D2, option: 1, asset: "https://cdn.acme.example/keep.jpg" });
      before = readIg("slides-0");
      res = await carousel("slides-0");
      expect(res.status, "IGCAR-SLIDES-REFUSE an option with no slide PNG is refused").toBeGreaterThanOrEqual(400);
      expect(readIg("slides-0")).toEqual(before);
      slidePngs(D2, 3, 1);
      writeIg("slides-one", { draft: D2, option: 3 });
      before = readIg("slides-one");
      res = await carousel("slides-one");
      expect(res.status, "IGCAR-SLIDES-REFUSE an option with a single slide PNG is refused").toBeGreaterThanOrEqual(400);
      expect(readIg("slides-one")).toEqual(before);

      // An item of another project, asked for without that project selected: refused, untouched.
      writeIg("slides-acme", { draft: D2, option: 2 }, ACME);
      before = readIg("slides-acme", ACME);
      res = await carousel("slides-acme");
      expect(res.status, "IGCAR-SLIDES-REFUSE another project's item is not found from the main project").toBeGreaterThanOrEqual(400);
      expect(readIg("slides-acme", ACME)).toEqual(before);

      // An id that is not a queue id.
      res = await carousel("../slides-1");
      expect(res.status, "IGCAR-SLIDES-REFUSE an invalid id").toBe(400);
    },
    60_000
  );
});

describe.skipIf(!CHROMIUM)("IGCAR-PNG npm run carousel writes each slide as a PNG", () => {
  it(
    "each slide is a 1080x1350 PNG <draft>-o<N>-<k>.png beside the PDF, one per PDF page; a rebuild with fewer slides leaves only its own; another option's PNGs are untouched",
    () => {
      // A throwaway copy of app/ (its node_modules linked), so nothing runs inside the live app/ folder.
      const work = path.join(tmp, "carousel-copy");
      fs.mkdirSync(path.join(work, "app"), { recursive: true });
      for (const e of fs.readdirSync(APP)) {
        if (["node_modules", ".next", "test", "tsconfig.tsbuildinfo"].includes(e) || e.endsWith(".log")) continue;
        fs.cpSync(path.join(APP, e), path.join(work, "app", e), { recursive: true });
      }
      fs.symlinkSync(path.join(APP, "node_modules"), path.join(work, "app", "node_modules"));
      const drafts = path.join(work, "drafts");
      const visuals = path.join(drafts, ".visuals");
      fs.mkdirSync(drafts, { recursive: true });
      const cfg = path.join(work, "config.json");
      fs.writeFileSync(cfg, JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: drafts }, app: {} }));
      const D = "2026-12-12_101500";
      const para = (n: number, k: number) => `Option ${n} paragraph ${k} says one plain thing about step ${k} and nothing else.`;
      const md = (counts: Record<number, number>) =>
        "# drafts\n\n" +
        Object.entries(counts)
          .map(
            ([n, c]) =>
              `## Option ${n} - build-in-public - Slides ${n}   (9.0/10)\n**A. Company post**\n${Array.from({ length: c }, (_, k) => para(Number(n), k + 1)).join("\n\n")}\n\n**C. First comment**\nMore of this lives here: https://example.test\n\n_Why it works:_ test.\n`
          )
          .join("\n");
      const draftFile = path.join(drafts, `${D}.md`);
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, SHIPPOST_CONFIG: cfg, PATH: saved.PATH, PLAYWRIGHT_BROWSERS_PATH: BROWSERS || undefined };
      delete env.SHIPPOST_VISUALS_DIR;
      const build = (option: number) => {
        const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(work, "app", "scripts", "build-carousel.mjs"), D, String(option)], {
          cwd: work,
          env: env as NodeJS.ProcessEnv,
          encoding: "utf8",
          timeout: 90_000,
        });
        expect(r.status, `IGCAR-PNG the carousel build of option ${option} exits 0: ${r.stderr}${r.stdout}`).toBe(0);
      };
      const pngsOf = (option: number) =>
        fs
          .readdirSync(visuals)
          .map((f) => new RegExp(`^${D}-o${option}-(\\d+)\\.png$`).exec(f)?.[1])
          .filter((k): k is string => k !== undefined)
          .map(Number)
          .sort((a, b) => a - b);
      const pdfPages = (option: number) => (fs.readFileSync(path.join(visuals, `${D}-o${option}.pdf`)).toString("latin1").match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
      const expectSlides = (option: number, label: string) => {
        const pages = pdfPages(option);
        expect(pages, `${label}: the PDF has slides`).toBeGreaterThanOrEqual(3);
        expect(pngsOf(option), `IGCAR-PNG ${label}: one PNG per PDF page beside the PDF, numbered 1..${pages}`).toEqual(Array.from({ length: pages }, (_, i) => i + 1));
        for (let k = 1; k <= pages; k++) expect(pngDims(path.join(visuals, `${D}-o${option}-${k}.png`)), `IGCAR-PNG ${label}: slide ${k} is a 1080x1350 PNG`).toEqual([1080, 1350]);
        expect(
          fs.readFileSync(path.join(visuals, `${D}-o${option}-1.png`)).equals(fs.readFileSync(path.join(visuals, `${D}-o${option}-2.png`))),
          `IGCAR-PNG ${label}: slide 1 and slide 2 are different pictures`
        ).toBe(false);
        return pages;
      };

      fs.writeFileSync(draftFile, md({ 1: 5, 2: 3 }));
      build(2);
      expect(expectSlides(2, "o2"), "IGCAR-PNG o2 has 4 slides (hook, 2 points, ask)").toBe(4);
      build(1);
      expect(expectSlides(1, "o1"), "IGCAR-PNG o1 has 6 slides (hook, 4 points, ask)").toBe(6);
      expect(pngsOf(2), "IGCAR-PNG building o1 leaves o2's PNGs alone").toEqual([1, 2, 3, 4]);

      // The option is edited down to 2 paragraphs and rebuilt: only its 3 new slides are left beside the PDF.
      fs.writeFileSync(draftFile, md({ 1: 2, 2: 3 }));
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(draftFile, later, later);
      build(1);
      expect(expectSlides(1, "o1 rebuilt"), "IGCAR-PNG o1 rebuilt has 3 slides").toBe(3);
      expect(pngsOf(1), "IGCAR-PNG-STALE a rebuild with fewer slides leaves no PNG of the earlier, longer build").toEqual([1, 2, 3]);
      expect(pngsOf(2), "IGCAR-PNG rebuilding o1 leaves o2's PNGs alone").toEqual([1, 2, 3, 4]);
    },
    120_000
  );
});
