import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// SP-IGCAR: an Instagram carousel of local images goes online at approval (each local entry through
// app/scripts/ig-image.mjs hostImage, as `<item id>-<n>.jpg`), and an option's slide PNGs
// (`npm run carousel`) become the item's carousel through POST /api/queue {action: "carousel"}.
// Nothing real is sent: `fetch` is a mock answering as Google's token endpoint and Cloud Storage would,
// `sips` is a stub on PATH, and HOME, the config and the drafts are temp folders.

const DRAFT = "2026-12-10_120000";
const BUCKET = "acme-images";
const ADC = { type: "authorized_user", client_id: "acme-client-id", client_secret: "acme-client-secret-1", refresh_token: "acme-refresh-token-1" };
const ACME = "acme";
const cookie = { cookie: `shippost-brand=${ACME}` };
const PUB1 = "https://cdn.acme.test/a/first.jpg";
const PUB4 = "https://cdn.acme.test/b/Fourth.JPEG";
const objectOf = (url: string) => decodeURIComponent(/\/o\/([^?]+)\?alt=media&token=[0-9a-f-]{36}$/.exec(url)?.[1] ?? "");

let tmp: string;
let home: string;
let cfgFile: string;
let sipsLog: string;
let stubBin: string;
const saved = { HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG, PATH: process.env.PATH };

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let storageAnswer: (n: number) => Response;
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
const itemFile = (id: string, brand?: string) => path.join(queueDir(brand), `${id}.json`);
const rawIg = (id: string, brand?: string) => fs.readFileSync(itemFile(id, brand), "utf8");
const readIg = (id: string, brand?: string) => JSON.parse(rawIg(id, brand));
function writeIg(id: string, extra: Record<string, unknown> = {}, brand?: string) {
  fs.mkdirSync(queueDir(brand), { recursive: true });
  fs.writeFileSync(
    itemFile(id, brand),
    JSON.stringify({ id, channel: "instagram", draft: DRAFT, option: 1, topic: "t", mode: "personal", text: "A post.", repost: "", status: "queued", createdAt: "2026-12-10T12:00:00Z", ...extra })
  );
}
function own(name: string) {
  const dir = path.join(tmp, "own");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, "image bytes");
  return f;
}
// The main project's slides are in <draftsDir>/.visuals, another project's in its own Instagram folder's .visuals.
const slideDir = (brand?: string) => (brand ? path.join(tmp, "brands", brand, "instagram", ".visuals") : path.join(tmp, ".visuals"));
function slides(draft: string, option: number, count: number, brand?: string) {
  fs.mkdirSync(slideDir(brand), { recursive: true });
  return Array.from({ length: count }, (_, i) => {
    const f = path.join(slideDir(brand), `${draft}-o${option}-${i + 1}.png`);
    fs.writeFileSync(f, "png");
    return f;
  });
}
const post = async (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
  const { POST } = await import("@/app/api/queue/route");
  return POST(
    new Request("http://localhost/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
      body: JSON.stringify({ channel: "instagram", ...body }),
    })
  );
};
const approve = (id: string, headers: Record<string, string> = {}) => post({ action: "approve", id }, headers);
const listed = async (id: string, headers: Record<string, string> = {}): Promise<{ media?: boolean; slides?: number } | undefined> => {
  const { GET } = await import("@/app/api/queue/route");
  const j = await (await GET(new Request("http://localhost/api/queue?channel=instagram", { headers }))).json();
  return j.items.find((i: { id: string }) => i.id === id);
};
const sipsRuns = () => (fs.existsSync(sipsLog) ? fs.readFileSync(sipsLog, "utf8").trim().split("\n").filter(Boolean) : []);
const uploads = () => calls.filter((c) => new URL(c.url).hostname === "storage.googleapis.com");
const uploadedName = (c: Call) => /"name":"([^"]+)"/.exec(Buffer.from(c.init.body as Uint8Array).toString("latin1"))?.[1];

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igcar-"));
  home = path.join(tmp, "home");
  cfgFile = path.join(tmp, "config.json");
  sipsLog = path.join(tmp, "sips.log");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "brands.json"), JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] }));
  stubBin = path.join(tmp, "bin");
  fs.mkdirSync(stubBin);
  // The sips stub: logs its arguments, fails like sips on a file named in SIPS_FAIL, else writes a JPEG to --out.
  fs.writeFileSync(
    path.join(stubBin, "sips"),
    `#!/bin/sh
echo "$*" >> "${sipsLog}"
case "$*" in *"$SIPS_FAIL"*) if [ -n "$SIPS_FAIL" ]; then echo "Error: Cannot extract image from file." >&2; exit 13; fi ;; esac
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
  for (const d of ["instagram", "brands", "own", ".visuals"]) fs.rmSync(path.join(tmp, d), { recursive: true, force: true });
  fs.rmSync(sipsLog, { force: true });
  delete process.env.SIPS_FAIL;
  fs.mkdirSync(path.join(home, ".config", "gcloud"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "gcloud", "application_default_credentials.json"), JSON.stringify(ADC));
  calls = [];
  storageAnswer = () => json(200, { name: "x", bucket: BUCKET });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const u = new URL(String(input));
      calls.push({ url: u.href, init });
      if (u.hostname === "oauth2.googleapis.com") return json(200, { access_token: "acme-access-token-1", expires_in: 3599, token_type: "Bearer" });
      if (u.hostname === "storage.googleapis.com") return storageAnswer(uploads().length);
      throw new Error(`unexpected host ${u.hostname}`);
    })
  );
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Instagram approval of a list mixing local images and public JPEGs", () => {
  it("hosts each local entry as <item id>-<position>.jpg, keeps the public ones untouched, in order", async () => {
    const { instagramCanPost } = await import("@/lib/channelRules");
    for (const brand of [undefined, ACME]) {
      const h = brand ? cookie : {};
      const project = brand ?? "main";
      const locals = [own("Slide Two.png"), own("three.HEIC"), own("five.webp"), own("SIX.jpg")];
      const list = [PUB1, locals[0], locals[1], PUB4, locals[2], locals[3]];
      writeIg("car-1", { asset: list }, brand);
      expect((await listed("car-1", h))?.media).toBe(true);
      fs.rmSync(sipsLog, { force: true });
      calls = [];
      const res = await approve("car-1", h);
      const answer = await res.json();
      expect(res.status, answer.error).toBe(200);
      // One conversion per local entry, in order; a public entry is never given to sips nor fetched.
      const runs = sipsRuns();
      expect(runs).toHaveLength(4);
      locals.forEach((f, k) => expect(runs[k]).toContain(` ${f} `));
      expect(runs.some((r) => r.includes("cdn.acme.test"))).toBe(false);
      expect(calls.some((c) => new URL(c.url).hostname === "cdn.acme.test")).toBe(false);
      expect(uploads().map(uploadedName)).toEqual([2, 3, 5, 6].map((n) => `shippost/${project}/car-1-${n}.jpg`));
      const item = readIg("car-1", brand);
      expect(item.status).toBe("queued");
      expect(item.approved).toBe(true);
      expect(item.asset).toHaveLength(6);
      expect(item.asset[0]).toBe(PUB1);
      expect(item.asset[3]).toBe(PUB4);
      expect([1, 2, 4, 5].map((k) => objectOf(item.asset[k]))).toEqual([2, 3, 5, 6].map((n) => `shippost/${project}/car-1-${n}.jpg`));
      expect(instagramCanPost(item)).toBe(true);
    }
  });

  it("a missing, unreadable or refused entry refuses the whole approval naming it, item file unchanged", async () => {
    const a = own("ok one.png");
    const missing = path.join(tmp, "own", "Not There.png");
    writeIg("car-2", { asset: [a, missing, PUB1] });
    const before = rawIg("car-2");
    let res = await approve("car-2");
    let error = String((await res.json()).error);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(error).toContain("Not There.png");
    expect(rawIg("car-2")).toBe(before);
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);
    // Once the file exists, the same approval goes through.
    fs.writeFileSync(missing, "image bytes");
    res = await approve("car-2");
    expect(res.status).toBe(200);

    const unreadable = own("broken slide.webp");
    writeIg("car-3", { asset: [own("fine.png"), unreadable] });
    const before3 = rawIg("car-3");
    process.env.SIPS_FAIL = "broken slide";
    res = await approve("car-3");
    error = String((await res.json()).error);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(error).toContain("broken slide.webp");
    expect(rawIg("car-3")).toBe(before3);
    delete process.env.SIPS_FAIL;

    const refused = own("third.jpg");
    writeIg("car-4", { asset: [own("first.png"), PUB1, refused] });
    const before4 = rawIg("car-4");
    calls = [];
    storageAnswer = (n) => (n >= 2 ? json(403, { error: { message: "acme-bot does not have storage.objects.create access" } }) : json(200, { name: "x" }));
    res = await approve("car-4");
    error = String((await res.json()).error);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(error).toContain("third.jpg");
    expect(error).toContain("403");
    expect(rawIg("car-4")).toBe(before4);
  });

  it("with no bucket a list holding a local entry is not media and gets today's refusal; 21 entries are refused", async () => {
    const { mediaProblem } = await import("@/lib/channelRules");
    writeConfig();
    writeIg("car-5", { asset: [PUB1, own("local.png")] });
    expect((await listed("car-5"))?.media).toBe(false);
    let res = await approve("car-5");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(mediaProblem("instagram", false));
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);

    writeConfig(BUCKET);
    writeIg("car-6", { asset: Array.from({ length: 21 }, (_, k) => own(`s${k}.png`)) });
    const before = rawIg("car-6");
    expect((await listed("car-6"))?.media).toBe(false);
    res = await approve("car-6");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(rawIg("car-6")).toBe(before);
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

describe("POST /api/queue {action: carousel}", () => {
  it("sets the asset to the option's slide PNGs in numeric order, built from the item, never from the body", async () => {
    const twelve = slides(DRAFT, 2, 12);
    // Another draft's slides and another option's: a client naming them is ignored.
    const other = slides("2026-12-11_090000", 1, 3);
    slides(DRAFT, 1, 4);
    writeIg("car-7", { option: 2, asset: PUB1, approved: true });
    expect((await listed("car-7"))?.slides).toBe(12);
    const res = await post({ action: "carousel", id: "car-7", asset: other, paths: other, files: other, draft: "2026-12-11_090000", date: "2026-12-11_090000", option: 1 });
    const answer = await res.json();
    expect(res.status, answer.error).toBe(200);
    const item = readIg("car-7");
    expect(item.asset).toEqual(twelve);
    // Its file changed: it needs a new OK, so it never reaches posting with local files.
    expect(item.approved).toBe(false);
    expect(sipsRuns()).toHaveLength(0);
    expect(calls).toHaveLength(0);

    // Approving it then puts slide n online as <id>-n.jpg, at position n.
    expect((await approve("car-7")).status).toBe(200);
    expect(uploads().map(uploadedName)).toEqual(twelve.map((_, k) => `shippost/main/car-7-${k + 1}.jpg`));
    expect(readIg("car-7").asset.map(objectOf)).toEqual(twelve.map((_, k) => `shippost/main/car-7-${k + 1}.jpg`));
  });

  it("is refused, item file unchanged: cross-site, no slide, one slide, another project's id, not a queue id, another channel", async () => {
    writeIg("car-8", { option: 3 });
    const before = rawIg("car-8");
    slides(DRAFT, 3, 2);
    expect((await post({ action: "carousel", id: "car-8" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(rawIg("car-8")).toBe(before);

    writeIg("car-9", { option: 4 });
    const before9 = rawIg("car-9");
    expect((await listed("car-9"))?.slides).toBe(0);
    expect((await post({ action: "carousel", id: "car-9" })).status).toBeGreaterThanOrEqual(400);
    slides(DRAFT, 4, 1);
    expect((await listed("car-9"))?.slides).toBe(0);
    expect((await post({ action: "carousel", id: "car-9" })).status).toBeGreaterThanOrEqual(400);
    expect(rawIg("car-9")).toBe(before9);

    writeIg("car-10", { option: 3 }, ACME);
    const before10 = rawIg("car-10", ACME);
    expect((await post({ action: "carousel", id: "car-10" })).status).toBe(404);
    expect(rawIg("car-10", ACME)).toBe(before10);
    // The main project's slides of the same draft and option are not this project's (SP-IGSLIDES).
    expect((await listed("car-10", cookie))?.slides).toBe(0);
    expect((await post({ action: "carousel", id: "car-10" }, cookie)).status).toBe(409);
    expect(rawIg("car-10", ACME)).toBe(before10);
    const own10 = slides(DRAFT, 3, 2, ACME);
    expect((await post({ action: "carousel", id: "car-10" }, cookie)).status).toBe(200);
    expect(JSON.parse(rawIg("car-10", ACME)).asset).toEqual(own10);

    expect((await post({ action: "carousel", id: "../car-8" })).status).toBe(400);
    expect((await post({ action: "carousel", id: "car-8", channel: "facebook" })).status).toBe(400);
    expect(rawIg("car-8")).toBe(before);
  });
});
