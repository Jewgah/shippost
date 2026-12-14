import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// SP-IGIMG: Instagram approval puts a local image online (app/scripts/ig-image.mjs). Nothing real runs:
// `sips` is a stub on PATH that writes a fake JPEG (or fails), `fetch` is a mock that answers as Google's
// token endpoint, Cloud Storage and the public address would, HOME, the config and the drafts are temp.

const DRAFT = "2026-12-10_120000";
const BUCKET = "acme-images";
const ADC = { type: "authorized_user", client_id: "acme-client-id", client_secret: "acme-client-secret-1", refresh_token: "acme-refresh-token-1" };
const ACCESS = "acme-access-token-1";
const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x41, 0x43, 0x4d, 0x45]);
const ACME = "acme";
const cookie = { cookie: `shippost-brand=${ACME}` };

let tmp: string;
let home: string;
let cfgFile: string;
let sipsLog: string;
let stubBin: string;
const saved ={ HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG, PATH: process.env.PATH };

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
type Answer = (url: URL, init: RequestInit) => Response | Promise<Response>;
let answers: Record<string, Answer> = {};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const defaultAnswers = (): Record<string, Answer> => ({
  "oauth2.googleapis.com": () => json(200, { access_token: ACCESS, expires_in: 3599, token_type: "Bearer" }),
  "storage.googleapis.com": () => json(200, { name: "x", bucket: BUCKET }),
  "firebasestorage.googleapis.com": () => new Response(FAKE_JPEG, { status: 200, headers: { "content-type": "image/jpeg" } }),
});

let logs: string[] = [];

/** Writes config.json with or without the bucket, its mtime moved so loadConfig re-reads it. */
let mtimeStep = 0;
function writeConfig(bucket?: string) {
  fs.writeFileSync(
    cfgFile,
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp }, app: {}, ...(bucket !== undefined ? { instagram: { imageBucket: bucket } } : {}) })
  );
  const t = new Date(Date.now() + ++mtimeStep * 2000);
  fs.utimesSync(cfgFile, t, t);
}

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
function candidate(id: string, v = 1, brand?: string) {
  fs.mkdirSync(visualsDir(brand), { recursive: true });
  const f = path.join(visualsDir(brand), `${id}-v${v}.png`);
  fs.writeFileSync(f, "png");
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
const listed = async (id: string, headers: Record<string, string> = {}) => {
  const { GET } = await import("@/app/api/queue/route");
  const j = await (await GET(new Request("http://localhost/api/queue?channel=instagram", { headers }))).json();
  return j.items.find((i: { id: string }) => i.id === id);
};
/** The post's own local file, outside the queue's folders. Not an image: the sips stub never reads it. */
function ownFile(name: string) {
  const f = path.join(tmp, "own", name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "img");
  return f;
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sipsRuns = () => (fs.existsSync(sipsLog) ? fs.readFileSync(sipsLog, "utf8").trim().split("\n").filter(Boolean) : []);
const secrets = () => [ADC.client_secret, ADC.refresh_token, ACCESS];
const tokenOf = (url: string) => new URL(url).searchParams.get("token") ?? "";
const PUBLIC_RE = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/acme-images\/o\/shippost%2F([a-z0-9_-]+)%2F([A-Za-z0-9_-]+)\.jpg\?alt=media&token=([0-9a-f-]{36})$/;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igimg-"));
  home = path.join(tmp, "home");
  cfgFile = path.join(tmp, "config.json");
  sipsLog = path.join(tmp, "sips.log");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "brands.json"), JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] }));
  // The sips stub: logs its arguments, then writes a JPEG to --out, or fails like sips on an unreadable image.
  const bin = (stubBin = path.join(tmp, "bin"));
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "sips"),
    `#!/bin/sh
echo "$*" >> "${sipsLog}"
if [ -n "$SIPS_FAIL" ]; then echo "Error: Cannot extract image from file." >&2; exit 13; fi
out=""; prev=""
for a in "$@"; do [ "$prev" = "--out" ] && out="$a"; prev="$a"; done
if [ -n "$SIPS_BIG" ]; then printf '\\377\\330' > "$out"; head -c 8000000 /dev/zero >> "$out"; exit 0; fi
printf '\\377\\330\\377\\340ACME' > "$out"
`,
    { mode: 0o755 }
  );
  process.env.PATH = `${bin}:${saved.PATH}`;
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
  writeConfig(BUCKET);
  fs.rmSync(path.join(tmp, "instagram"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "brands"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "own"), { recursive: true, force: true });
  fs.rmSync(sipsLog, { force: true });
  delete process.env.SIPS_FAIL;
  delete process.env.SIPS_BIG;
  fs.mkdirSync(path.join(home, ".config", "gcloud"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "gcloud", "application_default_credentials.json"), JSON.stringify(ADC));
  calls = [];
  answers = defaultAnswers();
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
  logs = [];
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Instagram approval with an image bucket set", () => {
  it("converts the first candidate with sips, uploads it as shippost/<project>/<id>.jpg with a download token, and writes its public address as the asset", async () => {
    const png = candidate("ig-1", 2);
    candidate("ig-1", 3);
    writeIg("ig-1");
    // The board's listing already counts the local image: approval will put it online.
    expect((await listed("ig-1")).media).toBe(true);
    expect(calls).toHaveLength(0);
    const res = await approve("ig-1");
    expect(res.status).toBe(200);
    const item = readIg("ig-1");
    expect(item.approved).toBe(true);
    expect(item.status).toBe("queued");
    const m = PUBLIC_RE.exec(item.asset);
    expect(m, String(item.asset)).not.toBeNull();
    expect([m![1], m![2]]).toEqual(["main", "ig-1"]);
    const { instagramCanPost } = await import("@/lib/channelRules");
    expect(instagramCanPost(item)).toBe(true);

    // sips: the candidate in, a JPEG out.
    expect(sipsRuns()).toHaveLength(1);
    expect(sipsRuns()[0]).toMatch(new RegExp(`^-s format jpeg ${png.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} --out \\S+\\.jpg$`));

    // The refresh token is exchanged at Google's token endpoint, form-encoded.
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["oauth2.googleapis.com", "storage.googleapis.com"]);
    const tok = calls[0];
    expect(tok.url).toBe("https://oauth2.googleapis.com/token");
    expect(tok.init.method).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(String(tok.init.body)))).toEqual({
      grant_type: "refresh_token",
      client_id: ADC.client_id,
      client_secret: ADC.client_secret,
      refresh_token: ADC.refresh_token,
    });

    // One multipart upload to the bucket, with the access token and the download token in its metadata.
    const up = calls[1];
    expect(up.url).toBe(`https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o?uploadType=multipart`);
    expect(up.init.method).toBe("POST");
    const headers = up.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${ACCESS}`);
    const boundary = /^multipart\/related; boundary=(\S+)$/.exec(headers["content-type"])?.[1];
    expect(boundary).toBeTruthy();
    const body = Buffer.from(up.init.body as Uint8Array);
    const text = body.toString("latin1");
    const meta = JSON.parse(/application\/json; charset=UTF-8\r\n\r\n(.*?)\r\n--/s.exec(text)![1]);
    expect(meta).toEqual({ name: "shippost/main/ig-1.jpg", contentType: "image/jpeg", metadata: { firebaseStorageDownloadTokens: tokenOf(item.asset) } });
    expect(text).toContain(`Content-Type: image/jpeg\r\n\r\n\xff\xd8\xff\xe0ACME\r\n--${boundary}--`);
    expect(text.startsWith(`--${boundary}\r\n`)).toBe(true);

    // No token reaches a log line or the answer (the public address is the item's own, by design).
    const answer = JSON.stringify(await res.json());
    for (const s of [...secrets(), tokenOf(item.asset)]) expect(logs.join("\n")).not.toContain(s);
    for (const s of secrets()) expect(answer).not.toContain(s);
  });

  it("uses the post's own local JPEG file before any candidate, and another project's path for another project", async () => {
    const own = path.join(tmp, "own photo.jpg");
    fs.writeFileSync(own, "jpg");
    candidate("ig-2", 1, ACME);
    writeIg("ig-2", { asset: own }, ACME);
    expect((await approve("ig-2", cookie)).status).toBe(200);
    expect(sipsRuns()[0]).toContain(`jpeg ${own} --out`);
    const item = readIg("ig-2", ACME);
    expect(PUBLIC_RE.exec(item.asset)?.slice(1, 3)).toEqual([ACME, "ig-2"]);
    expect(String(calls[1].init.body ? Buffer.from(calls[1].init.body as Uint8Array) : "")).toContain('"name":"shippost/acme/ig-2.jpg"');
  });

  it("a public JPEG address already there is not uploaded again", async () => {
    candidate("ig-3");
    writeIg("ig-3", { asset: "https://cdn.acme.example/a.jpg" });
    expect((await approve("ig-3")).status).toBe(200);
    expect(readIg("ig-3").asset).toBe("https://cdn.acme.example/a.jpg");
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("a failed conversion refuses the approval, says so, sends nothing and leaves the item queued and unapproved", async () => {
    candidate("ig-4");
    writeIg("ig-4");
    process.env.SIPS_FAIL = "1";
    const res = await approve("ig-4");
    expect(res.status).toBe(502);
    const { error } = await res.json();
    expect(error).toMatch(/not approved/);
    expect(error).toMatch(/could not be converted to JPEG \(ig-4-v1\.png: Error: Cannot extract image from file\.\)/);
    expect(calls).toHaveLength(0);
    const item = readIg("ig-4");
    expect(item.status).toBe("queued");
    expect(item.approved).toBeUndefined();
    expect(item.asset).toBeUndefined();
  });

  it("a JPEG over Instagram's 8 MB is refused before any request", async () => {
    candidate("ig-9");
    writeIg("ig-9");
    process.env.SIPS_BIG = "1";
    const res = await approve("ig-9");
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/the JPEG of ig-9-v1\.png is 8\.0 MB, over Instagram's 8 MB/);
    expect(calls).toHaveLength(0);
    expect(readIg("ig-9").approved).toBeUndefined();
  });

  it("a refused upload refuses the approval with Google's answer, never a token, and leaves the item unapproved", async () => {
    candidate("ig-5");
    writeIg("ig-5", { approved: false });
    answers["storage.googleapis.com"] = (_u, init) =>
      json(403, { error: { code: 403, message: `caller lacks storage.objects.create (sent ${String((init.headers as Record<string, string>).authorization)})` } });
    const res = await approve("ig-5");
    expect(res.status).toBe(502);
    const { error } = await res.json();
    expect(error).toMatch(/Cloud Storage \(bucket acme-images\) answered HTTP 403: caller lacks storage\.objects\.create/);
    for (const s of secrets()) expect(error).not.toContain(s);
    for (const s of secrets()) expect(logs.join("\n")).not.toContain(s);
    expect(readIg("ig-5")).toMatchObject({ status: "queued", approved: false });
    expect(readIg("ig-5").asset).toBeUndefined();
  });

  it("refused credentials, a token endpoint with no answer, and no credentials file each refuse the approval with what failed", async () => {
    candidate("ig-6");
    writeIg("ig-6");
    answers["oauth2.googleapis.com"] = () => json(400, { error: "invalid_grant", error_description: `Token has been expired or revoked: ${ADC.refresh_token}` });
    let r = await approve("ig-6");
    expect(r.status).toBe(502);
    let error = (await r.json()).error;
    expect(error).toMatch(/Google sign-in answered HTTP 400: Token has been expired or revoked/);
    expect(error).not.toContain(ADC.refresh_token);
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["oauth2.googleapis.com"]);

    answers["oauth2.googleapis.com"] = () => {
      throw new TypeError("fetch failed");
    };
    r = await approve("ig-6");
    expect(r.status).toBe(502);
    expect((await r.json()).error).toMatch(/no answer from Google sign-in/);

    fs.rmSync(path.join(home, ".config", "gcloud", "application_default_credentials.json"));
    calls = [];
    r = await approve("ig-6");
    expect(r.status).toBe(502);
    expect((await r.json()).error).toMatch(/no Google credentials on this machine: run `gcloud auth application-default login`/);
    expect(calls).toHaveLength(0);
    expect(readIg("ig-6").approved).toBeUndefined();
  });

  it("an item removed while its image was uploading is not written back", async () => {
    candidate("ig-7");
    writeIg("ig-7");
    answers["storage.googleapis.com"] = () => {
      fs.rmSync(itemFile("ig-7"));
      return json(200, {});
    };
    const r = await approve("ig-7");
    expect(r.status).toBe(409);
    expect(fs.existsSync(itemFile("ig-7"))).toBe(false);
  });
});

// SP-IGFMT: the post's own .webp, .heic or .heif file goes through the same sips path as a .png.
describe("Instagram approval of an own .webp, .heic or .heif file, with an image bucket set", () => {
  it("lists it as media and converts the post's own file with sips once, even with a .png candidate, for the main project and another one", async () => {
    const cases = [
      { name: "IMG_0042.HEIC", id: "igf-1", brand: undefined, project: "main" },
      { name: "Holiday Shot.WebP", id: "igf-2", brand: ACME, project: ACME },
      { name: "burst.HeIf", id: "igf-3", brand: undefined, project: "main" },
      { name: "snap.webp", id: "igf-4", brand: ACME, project: ACME },
      { name: "photo.heic", id: "igf-5", brand: undefined, project: "main" },
    ];
    for (const c of cases) {
      fs.rmSync(sipsLog, { force: true });
      calls = [];
      const own = ownFile(c.name);
      candidate(c.id, 1, c.brand);
      writeIg(c.id, { asset: own }, c.brand);
      const headers = c.brand ? cookie : {};
      expect((await listed(c.id, headers)).media, c.name).toBe(true);
      expect(calls).toHaveLength(0);

      const res = await approve(c.id, headers);
      expect(res.status, c.name).toBe(200);
      expect(sipsRuns(), c.name).toHaveLength(1);
      expect(sipsRuns()[0]).toMatch(new RegExp(`^-s format jpeg ${esc(own)} --out \\S+\\.jpg$`));

      expect(calls.map((x) => new URL(x.url).hostname)).toEqual(["oauth2.googleapis.com", "storage.googleapis.com"]);
      const text = Buffer.from(calls[1].init.body as Uint8Array).toString("latin1");
      const item = readIg(c.id, c.brand);
      const meta = JSON.parse(/application\/json; charset=UTF-8\r\n\r\n(.*?)\r\n--/s.exec(text)![1]);
      expect(meta).toEqual({ name: `shippost/${c.project}/${c.id}.jpg`, contentType: "image/jpeg", metadata: { firebaseStorageDownloadTokens: tokenOf(item.asset) } });
      expect(text).toContain("Content-Type: image/jpeg\r\n\r\n\xff\xd8\xff\xe0ACME\r\n--");

      expect(item).toMatchObject({ status: "queued", approved: true });
      expect(PUBLIC_RE.exec(item.asset)?.slice(1, 3), c.name).toEqual([c.project, c.id]);
    }
  });

  it("a file sips cannot read refuses the approval with its name and sips' error, sends nothing, and goes through once sips reads it", async () => {
    for (const [name, id] of [
      ["Broken Pic.webp", "igf-6"],
      ["IMG_0007.HEIC", "igf-7"],
    ]) {
      calls = [];
      const own = ownFile(name);
      writeIg(id, { asset: own });
      process.env.SIPS_FAIL = "1";
      const res = await approve(id);
      expect(res.status, name).toBe(502);
      const { error } = await res.json();
      expect(error).toContain(`could not be converted to JPEG (${name}: Error: Cannot extract image from file.)`);
      expect(error).toMatch(/not approved/);
      expect(calls).toHaveLength(0);
      const before = readIg(id);
      expect(before.status).toBe("queued");
      expect(before.approved).toBeUndefined();
      expect(before.asset).toBe(own);

      delete process.env.SIPS_FAIL;
      expect((await approve(id)).status, name).toBe(200);
      expect(readIg(id).approved).toBe(true);
      expect(readIg(id).asset).toMatch(PUBLIC_RE);
    }
  });

  it("an own path that does not exist, or an own .gif, is never media, and its approval is refused with no conversion, no request and no fallback to a candidate", async () => {
    const { mediaProblem } = await import("@/lib/channelRules");
    const gif = ownFile("anim.gif");
    const assets = [path.join(tmp, "missing", "IMG_0042.HEIC"), path.join(tmp, "missing", "Holiday Shot.WebP"), path.join(tmp, "missing", "burst.heif"), gif];
    for (const [n, asset] of assets.entries()) {
      const id = `igf-m${n}`;
      candidate(id);
      writeIg(id, { asset });
      expect((await listed(id)).media, asset).toBe(false);
      const res = await approve(id);
      expect(res.status, asset).toBe(400);
      expect((await res.json()).error).toBe(mediaProblem("instagram", false));
      const item = readIg(id);
      expect(item.approved).toBeUndefined();
      expect(item.asset).toBe(asset);
    }
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

// SP-IGRATIO: an image outside Instagram's 4:5 to 1.91:1 is padded with white into range, and one whose
// width would pass 1440 px is scaled first, before the 8 MB check.
/** A PNG header of that size: all the sips stub reads. */
function pngOf(w: number, h: number) {
  const b = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
/** The size in a JPEG's first SOF0 to SOF2 frame header. */
function jpegSizeOf(buf: Buffer) {
  for (let i = 2; i + 9 <= buf.length && buf[i] === 0xff; i += 2 + buf.readUInt16BE(i + 2))
    if (buf[i + 1] >= 0xc0 && buf[i + 1] <= 0xc2) return `${buf.readUInt16BE(i + 7)}x${buf.readUInt16BE(i + 5)}`;
  return "none";
}
/** The JPEG bytes of the one upload. */
const uploaded = () => {
  const body = Buffer.from(calls[1].init.body as Uint8Array);
  const start = body.indexOf("Content-Type: image/jpeg\r\n\r\n") + "Content-Type: image/jpeg\r\n\r\n".length;
  return body.subarray(start, body.lastIndexOf("\r\n--"));
};

describe("Instagram approval of an image outside 4:5 to 1.91:1 or wider than 1440 px, with an image bucket set", () => {
  // A sips stub that knows sizes: it reads a PNG (IHDR) or JPEG (SOF0) size, applies -z then the pad as sips
  // does (a pad smaller than the image crops, like sips), writes a JPEG whose SOF0 holds the result, and
  // refuses any other option. SIPS_BIG_PAD makes a padded JPEG 8 MB, SIPS_BIG_PLAIN an unchanged one.
  let sizeBin: string;
  beforeAll(() => {
    sizeBin = path.join(tmp, "bin-size");
    fs.mkdirSync(sizeBin, { recursive: true });
    fs.writeFileSync(
      path.join(sizeBin, "sips"),
      `#!${process.execPath}
const fs = require("fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(sipsLog)}, a.join(" ") + "\\n");
let out = "", file = "", z = null, pad = null;
for (let i = 0; i < a.length; ) {
  const x = a[i];
  if (x === "-s" && a[i + 1] === "format" && a[i + 2] === "jpeg") i += 3;
  else if (x === "--out") (out = a[i + 1]), (i += 2);
  else if (x === "-z") (z = [+a[i + 1], +a[i + 2]]), (i += 3);
  else if (x === "--padToHeightWidth") (pad = [+a[i + 1], +a[i + 2]]), (i += 3);
  else if (x === "--padColor" && a[i + 1] === "FFFFFF") i += 2;
  else if (x.startsWith("-")) { console.error("stub sips: unexpected " + x); process.exit(1); }
  else (file = x), (i += 1);
}
const src = fs.readFileSync(file);
let w = 0, h = 0;
if (src.readUInt32BE(12) === 0x49484452) (w = src.readUInt32BE(16)), (h = src.readUInt32BE(20));
else for (let i = 2; i + 9 <= src.length; i += 2 + src.readUInt16BE(i + 2)) if (src[i + 1] === 0xc0) { h = src.readUInt16BE(i + 5); w = src.readUInt16BE(i + 7); break; }
if (!w || !h) { console.error("Error: Cannot extract image from file."); process.exit(13); }
if (z) [h, w] = z;
if (pad) [h, w] = pad;
const sof = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
const big = (pad && process.env.SIPS_BIG_PAD) || (!pad && !z && process.env.SIPS_BIG_PLAIN);
fs.writeFileSync(out, Buffer.concat([sof, Buffer.alloc(big ? 8_000_001 : 4), Buffer.from([0xff, 0xd9])]));
`,
      { mode: 0o755 }
    );
    process.env.PATH = `${sizeBin}:${saved.PATH}`;
  });
  afterAll(() => {
    process.env.PATH = `${stubBin}:${saved.PATH}`;
  });
  beforeEach(() => {
    delete process.env.SIPS_BIG_PAD;
    delete process.env.SIPS_BIG_PLAIN;
  });
  afterEach(() => {
    delete process.env.SIPS_BIG_PAD;
    delete process.env.SIPS_BIG_PLAIN;
  });

  /** Approves a post whose own file is a w x h PNG; answers the sips runs after the first and the uploaded JPEG's size. */
  async function approveSized(id: string, w: number, h: number, brand?: string) {
    fs.rmSync(sipsLog, { force: true });
    calls = [];
    const own = path.join(tmp, "own", `${id}.png`);
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, pngOf(w, h));
    writeIg(id, { asset: own }, brand);
    const res = await approve(id, brand ? cookie : {});
    const runs = sipsRuns();
    return { res, own, runs, size: res.status === 200 ? jpegSizeOf(uploaded()) : "-" };
  }

  it("an image taller than 4:5 is padded left and right, one wider than 1.91:1 top and bottom, with white, to exactly that bound", async () => {
    const cases = [
      { w: 600, h: 1201, pad: "1201 961", size: "961x1201", brand: undefined, project: "main" },
      { w: 500, h: 1000, pad: "1000 800", size: "800x1000", brand: ACME, project: ACME },
      { w: 1200, h: 400, pad: "629 1200", size: "1200x629", brand: undefined, project: "main" },
      { w: 1000, h: 300, pad: "524 1000", size: "1000x524", brand: ACME, project: ACME },
    ];
    for (const [n, c] of cases.entries()) {
      const id = `igr-p${n}`;
      const { res, own, runs, size } = await approveSized(id, c.w, c.h, c.brand);
      const label = `${c.w}x${c.h}`;
      expect(res.status, label).toBe(200);
      // Converted at its own size, then again from the original with the pad: no crop, no scale.
      expect(runs, label).toHaveLength(2);
      expect(runs[0]).toMatch(new RegExp(`^-s format jpeg ${esc(own)} --out \\S+\\.jpg$`));
      expect(runs[1]).toMatch(new RegExp(`^-s format jpeg --padToHeightWidth ${c.pad} --padColor FFFFFF ${esc(own)} --out \\S+\\.jpg$`));
      expect(size, label).toBe(c.size);
      const item = readIg(id, c.brand);
      expect(item).toMatchObject({ status: "queued", approved: true });
      expect(PUBLIC_RE.exec(item.asset)?.slice(1, 3), label).toEqual([c.project, id]);
    }
  });

  it("an image inside the range, its exact bounds included, is converted once at its own size, with no pad and no scale", async () => {
    for (const [n, [w, h]] of [
      [1080, 1350],
      [955, 500],
      [800, 800],
      [1440, 754],
    ].entries()) {
      const { res, own, runs, size } = await approveSized(`igr-i${n}`, w, h);
      expect(res.status, `${w}x${h}`).toBe(200);
      expect(runs, `${w}x${h}`).toEqual([expect.stringMatching(new RegExp(`^-s format jpeg ${esc(own)} --out \\S+\\.jpg$`))]);
      expect(size).toBe(`${w}x${h}`);
    }
  });

  it("an image whose width would pass 1440 px is scaled first, keeping its ratio, to 1440 wide or 1800 high, then padded", async () => {
    const cases = [
      { w: 3000, h: 2000, args: "-z 960 1440", size: "1440x960" },
      { w: 3000, h: 1000, args: "-z 480 1440 --padToHeightWidth 754 1440 --padColor FFFFFF", size: "1440x754" },
      { w: 1512, h: 2016, args: "-z 1800 1350 --padToHeightWidth 1800 1440 --padColor FFFFFF", size: "1440x1800" },
      // 1300 wide only: padded to 4:5 it would be 1600 wide.
      { w: 1300, h: 2000, args: "-z 1800 1170 --padToHeightWidth 1800 1440 --padColor FFFFFF", size: "1440x1800" },
    ];
    for (const [n, c] of cases.entries()) {
      const { res, own, runs, size } = await approveSized(`igr-s${n}`, c.w, c.h);
      const label = `${c.w}x${c.h}`;
      expect(res.status, label).toBe(200);
      expect(runs, label).toHaveLength(2);
      expect(runs[1]).toMatch(new RegExp(`^-s format jpeg ${c.args} ${esc(own)} --out \\S+\\.jpg$`));
      expect(size, label).toBe(c.size);
    }
  });

  it("the 8 MB refusal is measured on the final JPEG: a padded JPEG over it is refused and nothing is sent; one that fits once scaled goes through", async () => {
    process.env.SIPS_BIG_PAD = "1";
    const first = await approveSized("igr-b1", 700, 1400);
    expect(first.res.status).toBe(502);
    expect((await first.res.json()).error).toMatch(/not approved.*the JPEG of igr-b1\.png is 8\.0 MB, over Instagram's 8 MB/);
    expect(first.runs[1]).toContain("--padToHeightWidth 1400 1120 --padColor FFFFFF");
    expect(calls).toHaveLength(0);
    expect(readIg("igr-b1")).toMatchObject({ status: "queued", asset: first.own });
    expect(readIg("igr-b1").approved).toBeUndefined();

    // The same post once its padded JPEG fits.
    delete process.env.SIPS_BIG_PAD;
    expect((await approve("igr-b1")).status).toBe(200);
    expect(jpegSizeOf(uploaded())).toBe("1120x1400");

    // Over 8 MB at its own size, under it once scaled to 1440 wide.
    process.env.SIPS_BIG_PLAIN = "1";
    const scaled = await approveSized("igr-b2", 3000, 2000);
    expect(scaled.res.status).toBe(200);
    expect(scaled.size).toBe("1440x960");
  });
});

// The real macOS sips, no stub on PATH: the padded JPEG is white where padded, the source centred and whole.
describe.skipIf(process.platform !== "darwin")("Instagram approval with the real sips", () => {
  beforeAll(() => {
    process.env.PATH = saved.PATH;
  });
  afterAll(() => {
    process.env.PATH = `${stubBin}:${saved.PATH}`;
  });
  /** RGB at (x, y) of a JPEG, through sips' BMP output. */
  function pixel(jpeg: Buffer, x: number, y: number) {
    const dir = fs.mkdtempSync(path.join(tmp, "px-"));
    fs.writeFileSync(path.join(dir, "a.jpg"), jpeg);
    execFileSync("sips", ["-s", "format", "bmp", path.join(dir, "a.jpg"), "--out", path.join(dir, "a.bmp")], { stdio: "ignore" });
    const b = fs.readFileSync(path.join(dir, "a.bmp"));
    const [off, h, bpp] = [b.readUInt32LE(10), b.readInt32LE(22), b.readUInt16LE(28)];
    const row = Math.ceil((b.readInt32LE(18) * bpp) / 32) * 4;
    const o = off + (h > 0 ? h - 1 - y : y) * row + (x * bpp) / 8;
    return [b[o + 2], b[o + 1], b[o]];
  }
  const white = (p: number[]) => p.every((v) => v >= 245);
  const red = (p: number[]) => p[0] >= 200 && p[1] <= 60 && p[2] <= 60;

  it("pads a 600x1201 image to 961x1201 and a 1512x2016 photo to 1440x1800, white left and right, the red source whole in the middle", async () => {
    const dot = path.join(tmp, "own", "dot.png");
    fs.mkdirSync(path.dirname(dot), { recursive: true });
    // A 1x1 red PNG, resampled by sips to each size.
    fs.writeFileSync(dot, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"));
    for (const [id, w, h, size, edge] of [
      ["igr-r1", 600, 1201, "961x1201", 180],
      ["igr-r2", 1512, 2016, "1440x1800", 45],
    ] as const) {
      const own = path.join(tmp, "own", `${id}.png`);
      execFileSync("sips", ["-z", String(h), String(w), dot, "--out", own], { stdio: "ignore" });
      calls = [];
      writeIg(id, { asset: own });
      expect((await approve(id)).status, id).toBe(200);
      const jpeg = Buffer.from(uploaded());
      expect(jpegSizeOf(jpeg), id).toBe(size);
      const [W, H] = size.split("x").map(Number);
      const mid = Math.floor(H / 2);
      expect(white(pixel(jpeg, 0, mid)), `${id} left edge`).toBe(true);
      expect(white(pixel(jpeg, W - 1, mid)), `${id} right edge`).toBe(true);
      expect(red(pixel(jpeg, edge + 3, mid)), `${id} source starts near x=${edge}`).toBe(true);
      expect(red(pixel(jpeg, W - edge - 4, mid)), `${id} source ends near x=${W - edge}`).toBe(true);
      expect(red(pixel(jpeg, Math.floor(W / 2), 0)) && red(pixel(jpeg, Math.floor(W / 2), H - 1)), `${id} not cropped top or bottom`).toBe(true);
    }
  });

  it("a camera JPEG stored landscape with EXIF Orientation 6 is judged as the portrait it shows, turned upright, scaled when needed, padded to 4:5 and tagged 1", async () => {
    const dir = path.join(tmp, "own");
    fs.mkdirSync(dir, { recursive: true });
    /** A JPEG stored w x h, red left half, blue right half, tagged Orientation 6: shown turned 90 degrees clockwise, red on top. */
    const cameraJpeg = (name: string, w: number, h: number) => {
      const row = Math.ceil((w * 3) / 4) * 4;
      const bmp = Buffer.alloc(54 + row * h);
      bmp.write("BM");
      bmp.writeUInt32LE(bmp.length, 2);
      bmp.writeUInt32LE(54, 10);
      bmp.writeUInt32LE(40, 14);
      bmp.writeInt32LE(w, 18);
      bmp.writeInt32LE(h, 22);
      bmp.writeUInt16LE(1, 26);
      bmp.writeUInt16LE(24, 28);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bmp.set(x < w / 2 ? [0, 0, 255] : [255, 0, 0], 54 + y * row + x * 3);
      fs.writeFileSync(path.join(dir, `${name}.bmp`), bmp);
      execFileSync("sips", ["-s", "format", "jpeg", path.join(dir, `${name}.bmp`), "--out", path.join(dir, `${name}-plain.jpg`)], { stdio: "ignore" });
      // The camera's tag: an EXIF APP1 (big-endian, IFD0 with Orientation = 6) right after the JFIF APP0.
      const plain = fs.readFileSync(path.join(dir, `${name}-plain.jpg`));
      const app0End = 4 + plain.readUInt16BE(4);
      const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
      const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 2 + 6 + tiff.length]), Buffer.from("Exif\0\0", "latin1"), tiff]);
      let rest = plain.subarray(app0End);
      if (rest[1] === 0xe1) rest = rest.subarray(2 + rest.readUInt16BE(2));
      const f = path.join(dir, `${name}.JPG`);
      fs.writeFileSync(f, Buffer.concat([plain.subarray(0, app0End), app1, rest]));
      return f;
    };
    const orientationOf = (b: Buffer) => {
      for (let i = 2; i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda; i += 2 + b.readUInt16BE(i + 2)) {
        if (b[i + 1] !== 0xe1 || b.toString("latin1", i + 4, i + 10) !== "Exif\0\0") continue;
        const t = i + 10;
        const le = b.toString("latin1", t, t + 2) === "II";
        const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
        const ifd = t + (le ? b.readUInt32LE(t + 4) : b.readUInt32BE(t + 4));
        for (let k = 0; k < u16(ifd); k++) if (u16(ifd + 2 + k * 12) === 0x0112) return u16(ifd + 10 + k * 12);
      }
      return 1;
    };
    const blue = (p: number[]) => p[2] >= 200 && p[0] <= 60 && p[1] <= 60;
    // Shown 300x400: padded only. Shown 1500x2000: its width once padded would be 1600, so scaled to 1350x1800 first.
    for (const [id, w, h, size] of [
      ["igr-r3", 400, 300, "320x400"],
      ["igr-r4", 2000, 1500, "1440x1800"],
    ] as const) {
      const camera = cameraJpeg(id, w, h);
      expect(orientationOf(fs.readFileSync(camera))).toBe(6);
      calls = [];
      writeIg(id, { asset: camera });
      expect((await approve(id)).status, id).toBe(200);
      const jpeg = Buffer.from(uploaded());
      expect(jpegSizeOf(jpeg), id).toBe(size);
      expect(orientationOf(jpeg), id).toBe(1);
      const [W, H] = size.split("x").map(Number);
      expect(white(pixel(jpeg, 2, H >> 1)) && white(pixel(jpeg, W - 3, H >> 1)), `${id} white left and right`).toBe(true);
      // The red and blue halves fill the width between the bars: a distorted scale would leave them elsewhere.
      for (const fx of [0.1, 0.5, 0.9]) {
        expect(red(pixel(jpeg, Math.floor(W * fx), Math.floor(H * 0.25))), `${id} red on top at ${fx}`).toBe(true);
        expect(blue(pixel(jpeg, Math.floor(W * fx), Math.floor(H * 0.75))), `${id} blue below at ${fx}`).toBe(true);
      }
    }
  });
});

describe("Instagram approval with no image bucket", () => {
  it("an own local .webp, .HEIC or .heif is not media and is refused word for word, with no conversion and no request", async () => {
    const { mediaProblem } = await import("@/lib/channelRules");
    for (const cfg of [undefined, "", "  "]) {
      writeConfig(cfg);
      for (const [n, name] of ["Holiday Shot.webp", "IMG_0042.HEIC", "burst.heif"].entries()) {
        const id = `igf-n${n}`;
        writeIg(id, { asset: ownFile(name) });
        expect((await listed(id)).media, `${name} ${String(cfg)}`).toBe(false);
        const res = await approve(id);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe(mediaProblem("instagram", false));
        expect(readIg(id).approved).toBeUndefined();
      }
    }
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("is today's refusal, word for word, with no conversion and no request", async () => {
    const { mediaProblem } = await import("@/lib/channelRules");
    for (const cfg of [undefined, "", "  "]) {
      writeConfig(cfg);
      candidate("ig-8");
      writeIg("ig-8");
      const res = await approve("ig-8");
      expect(res.status, String(cfg)).toBe(400);
      expect((await res.json()).error).toBe(mediaProblem("instagram", false));
      expect(readIg("ig-8").approved).toBeUndefined();
      expect((await listed("ig-8")).media, String(cfg)).toBe(false);
    }
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

describe("ig-image.mjs --check", () => {
  const main = async (argv: string[]) => (await import("@/scripts/ig-image.mjs")).main(argv);

  it("uploads a test image as shippost/_check/check.jpg and reads it back from its public address with no credentials", async () => {
    expect(await main(["--check"])).toBe(0);
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["oauth2.googleapis.com", "storage.googleapis.com", "firebasestorage.googleapis.com"]);
    expect(Buffer.from(calls[1].init.body as Uint8Array).toString("latin1")).toContain('"name":"shippost/_check/check.jpg"');
    const read = calls[2];
    expect(read.url).toMatch(/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/acme-images\/o\/shippost%2F_check%2Fcheck\.jpg\?alt=media&token=[0-9a-f-]{36}$/);
    expect(new Headers(read.init.headers).get("authorization")).toBeNull();
    expect(logs.join("\n")).toMatch(/^ok: shippost\/_check\/check\.jpg is in bucket acme-images/m);
    for (const s of [...secrets(), tokenOf(read.url)]) expect(logs.join("\n")).not.toContain(s);
  });

  it("fails when the public address does not answer with the JPEG, and says to set the bucket when none is set", async () => {
    answers["firebasestorage.googleapis.com"] = () => json(403, { error: { code: 403, message: "Permission denied." } });
    expect(await main(["--check"])).toBe(1);
    expect(logs.join("\n")).toMatch(/not ok: .*public address answered HTTP 403/);
    writeConfig();
    calls = [];
    expect(await main(["--check"])).toBe(2);
    expect(logs.join("\n")).toMatch(/set instagram\.imageBucket in config\.json/);
    expect(calls).toHaveLength(0);
  });
});
