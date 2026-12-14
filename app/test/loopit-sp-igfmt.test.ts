import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// SP-IGFMT: Instagram approval puts a local .webp, .heic or .heif image online exactly like a .png
// (app/scripts/ig-image.mjs through POST /api/queue approve). Nothing real is sent: `fetch` is a mock
// answering as Google's token endpoint and Cloud Storage would; HOME, the config and the drafts are temp.
// The first two blocks run a stub `sips` on PATH; the last one runs the real macOS sips on real files.

const DRAFT = "2026-12-10_120000";
const BUCKET = "acme-images";
const ADC = { type: "authorized_user", client_id: "acme-client-id", client_secret: "acme-client-secret-1", refresh_token: "acme-refresh-token-1" };
const ACCESS = "acme-access-token-1";
const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x41, 0x43, 0x4d, 0x45]);
const ACME = "acme";
const cookie = { cookie: `shippost-brand=${ACME}` };
// A 1x1 PNG, and two real WebP files made by cwebp from a 64x64 image (one lossy with alpha, one lossless).
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const WEBP_LOSSY = "UklGRmQAAABXRUJQVlA4WAoAAAAQAAAAPwAAPwAAQUxQSA8AAAABBxAREQASwv/3WkT/Uz8AVlA4IC4AAACQAwCdASpAAEAAPm02mEkkIyKhIggAgA2JaQAAEDdTUAV4hbkAAP77nMAAAAAA";
const WEBP_LOSSLESS = "UklGRiAAAABXRUJQVlA4TBMAAAAvP8APEAcQEREAEsL/91pE/1M/AA==";
const PUBLIC_RE = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/acme-images\/o\/shippost%2F([a-z0-9_-]+)%2F([A-Za-z0-9_-]+)\.jpg\?alt=media&token=([0-9a-f-]{36})$/;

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
/** A file of the post's own, outside the drafts dir (the stub sips never reads it). */
function own(name: string, content: string | Buffer = "image bytes") {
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
const listed = async (id: string, headers: Record<string, string> = {}): Promise<{ media?: boolean } | undefined> => {
  const { GET } = await import("@/app/api/queue/route");
  const j = await (await GET(new Request("http://localhost/api/queue?channel=instagram", { headers }))).json();
  return j.items.find((i: { id: string }) => i.id === id);
};
const sipsRuns = () => (fs.existsSync(sipsLog) ? fs.readFileSync(sipsLog, "utf8").trim().split("\n").filter(Boolean) : []);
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

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igfmt-"));
  home = path.join(tmp, "home");
  cfgFile = path.join(tmp, "config.json");
  sipsLog = path.join(tmp, "sips.log");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "brands.json"), JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] }));
  // The sips stub: logs its arguments, then writes a JPEG to --out, or fails like sips on an image it cannot read.
  stubBin = path.join(tmp, "bin");
  fs.mkdirSync(stubBin);
  fs.writeFileSync(
    path.join(stubBin, "sips"),
    `#!/bin/sh
echo "$*" >> "${sipsLog}"
if [ -n "$SIPS_FAIL" ]; then echo "Error: Cannot extract image from file." >&2; exit 13; fi
out=""; prev=""
for a in "$@"; do [ "$prev" = "--out" ] && out="$a"; prev="$a"; done
printf '\\377\\330\\377\\340ACME' > "$out"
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
  delete process.env.SIPS_FAIL;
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

describe("IGFMT stubbed formats", () => {
  it(
    "a post's own local .webp, .heic or .heif image, in any letter case, is listed as media and approval converts it through sips and hosts it like a .png",
    async () => {
      const { instagramCanPost, mediaProblem } = await import("@/lib/channelRules");
      const cases: { id: string; name: string; brand?: string }[] = [
        { id: "fmt-1", name: "photo.webp" },
        { id: "fmt-2", name: "IMG_0042.HEIC", brand: ACME },
        { id: "fmt-3", name: "scan.heif" },
        { id: "fmt-4", name: "Holiday Shot.WebP", brand: ACME },
        { id: "fmt-5", name: "burst.HeIf" },
      ];
      for (const c of cases) {
        const file = own(c.name);
        // A .png candidate exists too: the post's own file goes first, as it does for a .png today.
        candidate(c.id, 1, c.brand);
        writeIg(c.id, { asset: file }, c.brand);
        const h = c.brand ? cookie : {};
        expect((await listed(c.id, h))?.media, `IGFMT-LISTED ${c.name} counts as media with an image bucket set`).toBe(true);
        fs.rmSync(sipsLog, { force: true });
        calls = [];
        const res = await approve(c.id, h);
        const answer = await res.json();
        expect(res.status, `IGFMT-APPROVE ${c.name}: ${answer.error ?? ""}`).toBe(200);
        // One conversion to JPEG through sips, of the post's own file.
        const runs = sipsRuns();
        expect(runs, `IGFMT-SIPS ${c.name}`).toHaveLength(1);
        expect(runs[0]).toContain("-s format jpeg");
        expect(runs[0]).toContain(` ${file} `);
        expect(runs[0]).toContain("--out");
        // Hosted exactly like a .png: Google sign-in, then one upload of sips' JPEG as shippost/<project>/<id>.jpg.
        expect(hosts(), `IGFMT-HOSTED ${c.name}`).toEqual(["oauth2.googleapis.com", "storage.googleapis.com"]);
        const up = uploaded(calls[1]);
        const project = c.brand ?? "main";
        expect(up.meta.name).toBe(`shippost/${project}/${c.id}.jpg`);
        expect(up.meta.contentType).toBe("image/jpeg");
        expect(up.image.equals(FAKE_JPEG), `IGFMT-UPLOADED ${c.name} is the JPEG sips wrote`).toBe(true);
        const item = readIg(c.id, c.brand);
        expect(item.approved).toBe(true);
        expect(item.status).toBe("queued");
        const m = PUBLIC_RE.exec(String(item.asset));
        expect(m, `IGFMT-ASSET ${c.name}: ${String(item.asset)}`).not.toBeNull();
        expect([m![1], m![2]]).toEqual([project, c.id]);
        expect(instagramCanPost(item)).toBe(true);
        expect((await listed(c.id, h))?.media).toBe(true);
      }

      // With no image bucket, a local .webp is refused like a local .png: not listed as media, no conversion, no request.
      writeConfig();
      writeIg("fmt-6", { asset: own("later.webp") });
      writeIg("fmt-7", { asset: own("later.png") });
      expect((await listed("fmt-7"))?.media).toBe(false);
      expect((await listed("fmt-6"))?.media, "IGFMT-NOBUCKET a local .webp is not media with no bucket").toBe(false);
      fs.rmSync(sipsLog, { force: true });
      calls = [];
      const r = await approve("fmt-6");
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe(mediaProblem("instagram", false));
      expect(readIg("fmt-6").approved).toBeUndefined();
      expect(sipsRuns()).toHaveLength(0);
      expect(calls).toHaveLength(0);
    },
    60_000
  );
});

describe("IGFMT stubbed refusals", () => {
  it(
    "a .webp or .heic that sips cannot read refuses the approval with the file's name and what failed, item queued and unapproved; a path that does not exist is never counted",
    async () => {
      const broken = own("broken.WebP");
      writeIg("bad-1", { asset: broken });
      process.env.SIPS_FAIL = "1";
      const res = await approve("bad-1");
      const { error } = await res.json();
      expect(res.status, `IGFMT-UNREADABLE refused (${error})`).toBeGreaterThanOrEqual(400);
      expect(String(error), "IGFMT-UNREADABLE the refusal names the file").toContain("broken.WebP");
      expect(String(error), "IGFMT-UNREADABLE the refusal says what failed").toContain("Cannot extract image from file");
      // Positive control: the stub saw the conversion, so "nothing sent" below is meaningful.
      expect(sipsRuns()).toHaveLength(1);
      expect(sipsRuns()[0]).toContain(` ${broken} `);
      expect(calls).toHaveLength(0);
      let item = readIg("bad-1");
      expect(item.status).toBe("queued");
      expect(item.approved).not.toBe(true);
      expect(item.asset).toBe(broken);

      // Same rule for a .heic, and the item can still be approved once sips reads it.
      const heic = own("IMG_7781.heic");
      writeIg("bad-2", { asset: heic }, ACME);
      const r2 = await approve("bad-2", cookie);
      const e2 = (await r2.json()).error;
      expect(r2.status).toBeGreaterThanOrEqual(400);
      expect(String(e2), "IGFMT-UNREADABLE the .heic refusal names the file").toContain("IMG_7781.heic");
      expect(readIg("bad-2", ACME).approved).not.toBe(true);
      delete process.env.SIPS_FAIL;
      calls = [];
      const r3 = await approve("bad-1");
      expect(r3.status, "IGFMT-RETRY approval goes through once sips reads the file").toBe(200);
      expect(hosts()).toEqual(["oauth2.googleapis.com", "storage.googleapis.com"]);
      item = readIg("bad-1");
      expect(item.approved).toBe(true);
      expect(PUBLIC_RE.test(String(item.asset))).toBe(true);

      // A path that does not exist, whatever the case of its extension, is never counted nor converted.
      let n = 0;
      for (const name of ["gone.heic", "GONE.WEBP", "Gone.Heif", "gone.webp"]) {
        const id = `gone-${++n}`;
        writeIg(id, { asset: path.join(tmp, "nowhere", name) });
        expect((await listed(id))?.media, `IGFMT-MISSING ${name} is not media`).toBe(false);
        fs.rmSync(sipsLog, { force: true });
        calls = [];
        const r = await approve(id);
        expect(r.status, `IGFMT-MISSING ${name} is refused`).toBeGreaterThanOrEqual(400);
        expect(readIg(id).approved).toBeUndefined();
        expect(sipsRuns()).toHaveLength(0);
        expect(calls).toHaveLength(0);
      }
    },
    60_000
  );
});

describe.skipIf(process.platform !== "darwin")("IGFMT real sips", () => {
  beforeEach(() => {
    // The real macOS sips, no stub on PATH.
    process.env.PATH = saved.PATH;
  });
  const sipsGet = (f: string) => execFileSync("sips", ["-g", "format", "-g", "pixelWidth", "-g", "pixelHeight", f], { encoding: "utf8" });

  it(
    "real .HEIC and .webp files are converted to a real JPEG by macOS sips and that JPEG is what is uploaded",
    async () => {
      // A real HEIC, written by macOS itself from a 64x48 image.
      const png = own("src.png", Buffer.from(PNG_1X1, "base64"));
      const big = path.join(tmp, "own", "big.png");
      execFileSync("sips", ["-z", "48", "64", png, "--out", big], { stdio: "ignore" });
      const heic = path.join(tmp, "own", "IMG_0001.HEIC");
      execFileSync("sips", ["-s", "format", "heic", big, "--out", heic], { stdio: "ignore" });
      const lossy = own("pic.webp", Buffer.from(WEBP_LOSSY, "base64"));
      const lossless = own("Art.WEBP", Buffer.from(WEBP_LOSSLESS, "base64"));
      const cases = [
        { id: "real-1", file: heic, format: "heic", w: 64, h: 48 },
        { id: "real-2", file: lossy, format: "webp", w: 64, h: 64 },
        { id: "real-3", file: lossless, format: "webp", w: 64, h: 64 },
      ];
      for (const c of cases) {
        // The fixture really is that format.
        expect(sipsGet(c.file)).toContain(`format: ${c.format}`);
        writeIg(c.id, { asset: c.file });
        calls = [];
        const res = await approve(c.id);
        const answer = await res.json();
        expect(res.status, `IGFMT-REAL ${path.basename(c.file)}: ${answer.error ?? ""}`).toBe(200);
        expect(hosts()).toEqual(["oauth2.googleapis.com", "storage.googleapis.com"]);
        const { image } = uploaded(calls[1]);
        const out = path.join(tmp, `${c.id}-uploaded.jpg`);
        fs.writeFileSync(out, image);
        const got = sipsGet(out);
        expect(got, `IGFMT-REAL ${path.basename(c.file)} uploaded a real JPEG`).toContain("format: jpeg");
        expect(got).toContain(`pixelWidth: ${c.w}`);
        expect(got).toContain(`pixelHeight: ${c.h}`);
        const item = readIg(c.id);
        expect(item.approved).toBe(true);
        expect(PUBLIC_RE.exec(String(item.asset))?.slice(1, 3)).toEqual(["main", c.id]);
      }
    },
    60_000
  );
});
