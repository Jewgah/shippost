import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

// SP-IGRATIO: an Instagram image outside Meta's 4:5 to 1.91:1 range is padded (white, no crop) into range
// when approval puts a local image online (app/scripts/ig-image.mjs through POST /api/queue approve), and the
// JPEG that goes online is never wider than Meta's 1440 px maximum. Nothing real is sent: `fetch` is a mock
// answering as Google's token endpoint and Cloud Storage would; HOME, the config and the drafts are temp.
// The first two blocks run a stub `sips` on PATH; the last one runs the real macOS sips on real PNGs.
// Bounds (Meta, IG User Media reference, read 2026-12-14): "Aspect ratio: Must be within a 4:5 to 1.91:1
// range", "Maximum width: 1440", "File size: 8 MB maximum."

const DRAFT = "2026-12-10_120000";
const BUCKET = "acme-images";
const ADC = { type: "authorized_user", client_id: "acme-client-id", client_secret: "acme-client-secret-1", refresh_token: "acme-refresh-token-1" };
const ACCESS = "acme-access-token-1";
const ACME = "acme";
const cookie = { cookie: `shippost-brand=${ACME}` };
const PUBLIC_RE = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/acme-images\/o\/shippost%2F([a-z0-9_-]+)%2F([A-Za-z0-9_-]+)\.jpg\?alt=media&token=([0-9a-f-]{36})$/;
const PAD = ["-p", "--padToHeightWidth"];
const CROP = ["-c", "--cropToHeightWidth", "--cropOffset"];
const RESAMPLE = ["-z", "-Z", "--resampleHeightWidth", "--resampleWidth", "--resampleHeight", "--resampleHeightWidthMax"];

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
/** The stub's JPEG: SOI, a baseline SOF0 header holding the size, EOI. */
function stubJpeg(w: number, h: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
}
const stubDims = (b: Buffer): number[] | null => (b.length >= 11 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[3] === 0xc0 ? [b.readUInt16BE(9), b.readUInt16BE(7)] : null);

const queueDir = (brand?: string) => (brand ? path.join(tmp, "brands", brand, "instagram", ".queue") : path.join(tmp, "instagram", ".queue"));
const visualsDir = (brand?: string) => (brand ? path.join(tmp, "brands", brand, "instagram", ".visuals") : path.join(tmp, "instagram", ".visuals"));
const itemFile = (id: string, brand?: string) => path.join(queueDir(brand), `${id}.json`);
const readIg = (id: string, brand?: string) => JSON.parse(fs.readFileSync(itemFile(id, brand), "utf8"));
function writeIg(id: string, extra: Record<string, unknown> = {}, brand?: string) {
  fs.mkdirSync(queueDir(brand), { recursive: true });
  fs.writeFileSync(
    itemFile(id, brand),
    JSON.stringify({ id, channel: "instagram", draft: DRAFT, option: 1, topic: "t", mode: "personal", text: "A post.", repost: "", status: "queued", createdAt: "2026-12-10T12:00:00Z", ...extra })
  );
}
/** The post's first candidate image (no asset of its own), a real w x h PNG. */
function candidate(id: string, w: number, h: number, brand?: string) {
  fs.mkdirSync(visualsDir(brand), { recursive: true });
  const f = path.join(visualsDir(brand), `${id}-v1.png`);
  fs.writeFileSync(f, pngBytes(w, h));
  return f;
}
/** A file of the post's own, outside the drafts' folders. */
function own(name: string, content: Buffer) {
  const dir = path.join(tmp, "own");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, content);
  return f;
}
const approve = async (id: string, headers: Record<string, string> = {}) => {
  const { POST } = await import("@/app/api/queue/route");
  return POST(
    new Request("http://localhost/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
      body: JSON.stringify({ channel: "instagram", action: "approve", id }),
    })
  );
};
type Run = string[];
const sipsRuns = (): Run[] =>
  fs.existsSync(sipsLog)
    ? fs
        .readFileSync(sipsLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Run)
    : [];
const uses = (runs: Run[], flags: string[]) => runs.some((r) => r.some((x) => flags.includes(x)));
/** [height, width] of the first sips run that pads, else null. */
function padOf(runs: Run[]): number[] | null {
  for (const r of runs) {
    const i = r.findIndex((x) => PAD.includes(x));
    if (i >= 0) return [Number(r[i + 1]), Number(r[i + 2])];
  }
  return null;
}
const padColorOf = (runs: Run[]) => {
  const r = runs.find((x) => x.some((y) => PAD.includes(y)));
  const i = r ? r.indexOf("--padColor") : -1;
  return r && i >= 0 ? String(r[i + 1]) : "(no --padColor)";
};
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
/** Approves `id` and returns the uploaded JPEG, after the checks every hosted approval passes. */
async function approvedUpload(id: string, label: string, brand?: string): Promise<Buffer> {
  const res = await approve(id, brand ? cookie : {});
  const answer = await res.json();
  expect(res.status, `${label}: approval answered ${res.status} (${answer.error ?? ""})`).toBe(200);
  expect(hosts(), `${label}: signed in, then one upload`).toEqual(["oauth2.googleapis.com", "storage.googleapis.com"]);
  const up = uploaded(calls[1]);
  expect(up.meta.name).toBe(`shippost/${brand ?? "main"}/${id}.jpg`);
  expect(up.meta.contentType).toBe("image/jpeg");
  const item = readIg(id, brand);
  expect(item.approved).toBe(true);
  expect(item.status).toBe("queued");
  expect(PUBLIC_RE.exec(String(item.asset))?.slice(1, 3), `${label}: asset ${String(item.asset)}`).toEqual([brand ?? "main", id]);
  return up.image;
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igratio-"));
  home = path.join(tmp, "home");
  cfgFile = path.join(tmp, "config.json");
  sipsLog = path.join(tmp, "sips.log");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "brands.json"), JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] }));
  // The sips stub (node, so it runs on Linux CI too): logs its arguments as one JSON line; reads the size of a
  // PNG (IHDR) or of its own JPEG (SOF0); answers -g pixelWidth/pixelHeight like sips; otherwise writes to --out
  // (or in place) a JPEG of the resulting size: resample first, then crop, then pad, as macOS sips orders them.
  // With SIPS_BIG_AREA set, a JPEG of more pixels than that is padded past 8,000,000 bytes.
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
  else if (x === "--padColor") i++;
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
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
  const area = Number(process.env.SIPS_BIG_AREA || 0);
  const target = out || input;
  fs.writeFileSync(target, area && w * h > area ? Buffer.concat([jpeg, Buffer.alloc(8000000)]) : jpeg);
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
  for (const d of ["instagram", "brands", "own"]) fs.rmSync(path.join(tmp, d), { recursive: true, force: true });
  fs.rmSync(sipsLog, { force: true });
  delete process.env.SIPS_BIG_AREA;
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
  delete process.env.SIPS_BIG_AREA;
});
const reset = () => {
  fs.rmSync(sipsLog, { force: true });
  calls = [];
};

describe("IGRATIO-PAD stubbed sips", () => {
  it(
    "an image taller than 4:5 is padded left and right, one wider than 1.91:1 top and bottom, to exactly the bound with a white pad and no crop; an image inside the range, bounds included, is untouched; a hand-written public JPEG is never fetched",
    async () => {
      // [id, w, h, padded height, padded width (null: inside the range), how the image is attached, project]
      const cases: { id: string; w: number; h: number; ph: number | null; pw: number | null; kind: "candidate" | "png" | "jpg"; name: string; brand?: string }[] = [
        { id: "tall-1", w: 600, h: 1201, ph: 1201, pw: 961, kind: "candidate", name: "tall-1-v1.png" },
        { id: "wide-1", w: 1200, h: 400, ph: 629, pw: 1200, kind: "png", name: "wide.png" },
        { id: "tall-2", w: 500, h: 1000, ph: 1000, pw: 800, kind: "png", name: "Tall.PNG", brand: ACME },
        { id: "wide-2", w: 1000, h: 300, ph: 524, pw: 1000, kind: "jpg", name: "shot.jpg", brand: ACME },
        { id: "in-45", w: 1080, h: 1350, ph: null, pw: null, kind: "png", name: "edge45.png" },
        { id: "in-191", w: 955, h: 500, ph: null, pw: null, kind: "png", name: "edge191.png" },
        { id: "in-sq", w: 1000, h: 1000, ph: null, pw: null, kind: "candidate", name: "in-sq-v1.png", brand: ACME },
      ];
      for (const c of cases) {
        const label = `${c.name} ${c.w}x${c.h}`;
        let file: string;
        if (c.kind === "candidate") {
          file = candidate(c.id, c.w, c.h, c.brand);
          writeIg(c.id, {}, c.brand);
        } else {
          file = own(c.name, c.kind === "png" ? pngBytes(c.w, c.h) : stubJpeg(c.w, c.h));
          writeIg(c.id, { asset: file }, c.brand);
        }
        reset();
        const image = await approvedUpload(c.id, label, c.brand);
        const runs = sipsRuns();
        expect(
          runs.some((r) => r.includes(file)),
          `IGRATIO-SIPS ${label}: sips reads the post's image`
        ).toBe(true);
        expect(uses(runs, CROP), `IGRATIO-NOCROP ${label}: ${JSON.stringify(runs)}`).toBe(false);
        expect(uses(runs, RESAMPLE), `IGRATIO-NOSCALE ${label} is not wider than 1440: ${JSON.stringify(runs)}`).toBe(false);
        if (c.ph !== null && c.pw !== null) {
          expect(padOf(runs), `IGRATIO-PAD ${label} is padded to height ${c.ph} width ${c.pw}: ${JSON.stringify(runs)}`).toEqual([c.ph, c.pw]);
          expect(padColorOf(runs), `IGRATIO-WHITE ${label} is padded in white`).toMatch(/^#?ffffff$/i);
          expect(stubDims(image), `IGRATIO-UPLOADED ${label} uploads the padded JPEG`).toEqual([c.pw, c.ph]);
        } else {
          expect(uses(runs, PAD), `IGRATIO-UNTOUCHED ${label} is inside the range: ${JSON.stringify(runs)}`).toBe(false);
          expect(stubDims(image), `IGRATIO-UNTOUCHED ${label} uploads its own size`).toEqual([c.w, c.h]);
        }
      }

      // A public JPEG address the author wrote by hand: approved as it is, never fetched, converted nor uploaded.
      const hand = "https://cdn.acme.example/media/photo.jpg";
      writeIg("hand-1", { asset: hand });
      reset();
      const res = await approve("hand-1");
      expect(res.status, `IGRATIO-HAND ${(await res.json()).error ?? ""}`).toBe(200);
      const item = readIg("hand-1");
      expect(item.approved).toBe(true);
      expect(item.asset, "IGRATIO-HAND the hand-written address is unchanged").toBe(hand);
      expect(sipsRuns(), "IGRATIO-HAND no sips run").toHaveLength(0);
      expect(calls, "IGRATIO-HAND no request").toHaveLength(0);
    },
    60_000
  );
});

describe("IGRATIO-SIZE stubbed sips", () => {
  it(
    "the 8 MB refusal applies to the padded JPEG; a photo wider than 1440 is scaled down to 1440 in the conversion before that check, so it is not refused for its size",
    async () => {
      process.env.SIPS_BIG_AREA = "1500000";
      // 700x1400 (980,000 px) pads to 1120x1400 (1,568,000 px): that JPEG is over 8 MB.
      const big = own("big-tall.png", pngBytes(700, 1400));
      writeIg("size-1", { asset: big });
      reset();
      const res = await approve("size-1");
      const err = String((await res.json()).error ?? "(approved)");
      expect(res.status, `IGRATIO-SIZE-REFUSED a 700x1400 image whose padded JPEG is over 8 MB is refused: ${err}`).toBeGreaterThanOrEqual(400);
      expect(err, "IGRATIO-SIZE-REFUSED the refusal names the post's file").toContain("big-tall.png");
      expect(err, "IGRATIO-SIZE-REFUSED the refusal says Instagram's 8 MB").toContain("8 MB");
      // Positive control: the padded JPEG is the one that was measured.
      expect(padOf(sipsRuns()), "IGRATIO-SIZE-REFUSED the image was padded before the size check").toEqual([1400, 1120]);
      expect(hosts(), "IGRATIO-SIZE-REFUSED nothing uploaded").not.toContain("storage.googleapis.com");
      let item = readIg("size-1");
      expect(item.approved).not.toBe(true);
      expect(item.status).toBe("queued");
      expect(item.asset).toBe(big);

      // A 3000x2000 photo (inside the range) is scaled to 1440x960 in the conversion: under 8 MB, approved, no pad.
      const photo = own("IMG_2001.png", pngBytes(3000, 2000));
      writeIg("size-2", { asset: photo });
      reset();
      let image = await approvedUpload("size-2", "IGRATIO-SIZE-SCALED IMG_2001.png 3000x2000");
      expect(stubDims(image), "IGRATIO-SIZE-SCALED a 3000x2000 photo goes online 1440x960").toEqual([1440, 960]);
      expect(uses(sipsRuns(), PAD), "IGRATIO-SIZE-SCALED inside the range: no pad").toBe(false);
      expect(uses(sipsRuns(), CROP)).toBe(false);

      // 3000x1000 is too wide AND wider than 1440: online 1440 wide, padded top and bottom to 1.91:1 (754 high).
      const pano = own("pano.png", pngBytes(3000, 1000));
      writeIg("size-3", { asset: pano }, ACME);
      reset();
      image = await approvedUpload("size-3", "IGRATIO-SIZE-SCALED pano.png 3000x1000", ACME);
      expect(stubDims(image), "IGRATIO-SIZE-SCALED a 3000x1000 image goes online 1440x754").toEqual([1440, 754]);
      expect(uses(sipsRuns(), CROP)).toBe(false);

      // An image inside the range and the size limits is untouched, whatever the limit.
      const sq = own("square.png", pngBytes(800, 800));
      writeIg("size-4", { asset: sq });
      reset();
      image = await approvedUpload("size-4", "IGRATIO-SIZE-SMALL square.png 800x800");
      expect(stubDims(image)).toEqual([800, 800]);
      expect(uses(sipsRuns(), [...PAD, ...CROP, ...RESAMPLE])).toBe(false);

      // Once its padded JPEG fits, the refused post goes through, padded.
      delete process.env.SIPS_BIG_AREA;
      reset();
      image = await approvedUpload("size-1", "IGRATIO-SIZE-RETRY big-tall.png");
      expect(stubDims(image)).toEqual([1120, 1400]);
      item = readIg("size-1");
      expect(item.approved).toBe(true);
    },
    60_000
  );
});

describe.skipIf(process.platform !== "darwin")("IGRATIO-REAL macOS sips", () => {
  beforeEach(() => {
    // The real macOS sips, no stub on PATH.
    process.env.PATH = saved.PATH;
  });

  /** The uploaded JPEG's pixels, read back through a BMP written by the real sips. */
  function pixels(jpeg: Buffer, tag: string) {
    const jpg = path.join(tmp, `${tag}-up.jpg`);
    const bmp = path.join(tmp, `${tag}-up.bmp`);
    fs.writeFileSync(jpg, jpeg);
    expect(execFileSync("sips", ["-g", "format", jpg], { encoding: "utf8" }), `${tag}: the upload is a real JPEG`).toContain("format: jpeg");
    execFileSync("sips", ["-s", "format", "bmp", jpg, "--out", bmp], { stdio: "ignore" });
    const b = fs.readFileSync(bmp);
    const off = b.readUInt32LE(10);
    const w = b.readInt32LE(18);
    const hh = b.readInt32LE(22);
    const bpp = b.readUInt16LE(28) / 8;
    const h = Math.abs(hh);
    const stride = Math.ceil((w * bpp) / 4) * 4;
    const px = (x: number, y: number): [number, number, number] => {
      const i = off + (hh > 0 ? h - 1 - y : y) * stride + x * bpp;
      return [b[i + 2], b[i + 1], b[i]];
    };
    const white = (x: number, y: number) => px(x, y).every((v) => v >= 235);
    const red = (x: number, y: number) => {
      const [r, g, bl] = px(x, y);
      return r > 150 && g < 90 && bl < 90;
    };
    /** [first red index, red count] along a row (y fixed) or a column (x fixed). */
    const run = (axis: "row" | "col", at: number): [number, number] => {
      let first = -1;
      let n = 0;
      const len = axis === "row" ? w : h;
      for (let i = 0; i < len; i++) {
        if (axis === "row" ? red(i, at) : red(at, i)) {
          if (first < 0) first = i;
          n++;
        }
      }
      return [first, n];
    };
    return { w, h, white, red, run };
  }

  it(
    "the real sips pads a too-tall and a too-wide PNG in white to the bound, centred, every source pixel kept; an image at 4:5 is untouched; a 3:4 phone photo goes online 1440 wide at 4:5",
    async () => {
      // Too tall: 600x1201 goes online 961x1201, white left and right, the 600 red columns centred.
      const tall = own("tall.png", pngBytes(600, 1201));
      writeIg("real-1", { asset: tall });
      reset();
      let p = pixels(await approvedUpload("real-1", "IGRATIO-REAL tall.png 600x1201"), "real-1");
      expect([p.w, p.h], "IGRATIO-REAL tall.png 600x1201 goes online 961x1201").toEqual([961, 1201]);
      expect(p.white(3, 600) && p.white(957, 600), "IGRATIO-REAL tall.png white on the left and the right").toBe(true);
      let [first, n] = p.run("row", 600);
      expect(n, "IGRATIO-REAL tall.png keeps its 600 columns").toBeGreaterThanOrEqual(596);
      expect(n).toBeLessThanOrEqual(602);
      expect(first, "IGRATIO-REAL tall.png is centred").toBeGreaterThanOrEqual(178);
      expect(first).toBeLessThanOrEqual(183);
      expect(p.red(480, 1) && p.red(480, 1199), "IGRATIO-REAL tall.png keeps its top and bottom rows").toBe(true);

      // Too wide, a candidate of another project: 1200x400 goes online 1200x629, white top and bottom.
      candidate("real-2", 1200, 400, ACME);
      writeIg("real-2", {}, ACME);
      reset();
      p = pixels(await approvedUpload("real-2", "IGRATIO-REAL real-2-v1.png 1200x400", ACME), "real-2");
      expect([p.w, p.h], "IGRATIO-REAL real-2-v1.png 1200x400 goes online 1200x629").toEqual([1200, 629]);
      expect(p.white(600, 3) && p.white(600, 625), "IGRATIO-REAL real-2-v1.png white on the top and the bottom").toBe(true);
      [first, n] = p.run("col", 600);
      expect(n, "IGRATIO-REAL real-2-v1.png keeps its 400 rows").toBeGreaterThanOrEqual(396);
      expect(n).toBeLessThanOrEqual(402);
      expect(first, "IGRATIO-REAL real-2-v1.png is centred").toBeGreaterThanOrEqual(112);
      expect(first).toBeLessThanOrEqual(117);
      expect(p.red(1, 314) && p.red(1198, 314), "IGRATIO-REAL real-2-v1.png keeps its left and right columns").toBe(true);

      // Exactly 4:5 is inside the range: untouched.
      const edge = own("edge45.png", pngBytes(1080, 1350));
      writeIg("real-3", { asset: edge });
      reset();
      p = pixels(await approvedUpload("real-3", "IGRATIO-REAL edge45.png 1080x1350"), "real-3");
      expect([p.w, p.h], "IGRATIO-REAL edge45.png keeps its size").toEqual([1080, 1350]);
      expect(p.red(2, 2) && p.red(1077, 2) && p.red(2, 1347) && p.red(1077, 1347), "IGRATIO-REAL edge45.png has no pad").toBe(true);

      // A 3:4 phone photo: too tall, and wider than 1440 once padded. Online 1440 wide at 4:5, never wider.
      const phone = own("IMG_0420.png", pngBytes(1512, 2016));
      writeIg("real-4", { asset: phone });
      reset();
      p = pixels(await approvedUpload("real-4", "IGRATIO-REAL IMG_0420.png 1512x2016"), "real-4");
      expect(p.w, `IGRATIO-REAL IMG_0420.png 1512x2016 goes online 1440 wide (got ${p.w}x${p.h})`).toBe(1440);
      expect(5 * p.w >= 4 * p.h && p.h >= 1798, `IGRATIO-REAL IMG_0420.png is at the 4:5 bound (got ${p.w}x${p.h})`).toBe(true);
      const mid = Math.floor(p.h / 2);
      expect(p.white(3, mid) && p.white(p.w - 4, mid), "IGRATIO-REAL IMG_0420.png white on the left and the right").toBe(true);
      [first, n] = p.run("row", mid);
      expect(n, "IGRATIO-REAL IMG_0420.png is scaled, not cropped (about 1350 columns)").toBeGreaterThanOrEqual(1342);
      expect(n).toBeLessThanOrEqual(1358);
      expect(p.red(720, 1) && p.red(720, p.h - 2), "IGRATIO-REAL IMG_0420.png keeps its top and bottom rows").toBe(true);
    },
    120_000
  );
});
