import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-TABS): Facebook, Instagram and Reddit are channels of their own.
// Each one keeps its drafts in its own folder (<draftsDir>/<channel>/ for the main project,
// <draftsDir>/brands/<id>/<channel>/ for another project), the drafts routes list and read them by
// channel without ever mixing them with X or with each other, and "Generate" starts the engine for
// that channel. Child processes are stubbed: nothing runs, nothing posts. HOME is a temp dir.

type Handler = (req: Request, ctx?: unknown) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler };

const spawned: Array<{ cmd: string; args: string[]; env: Record<string, string | undefined> }> = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const stub = (cmd: unknown, args?: unknown, opts?: unknown) => {
    const o = (opts ?? {}) as { env?: Record<string, string | undefined> };
    spawned.push({ cmd: String(cmd), args: Array.isArray(args) ? args.map(String) : [], env: o.env ?? {} });
    return fakeChild();
  };
  const over = { spawn: stub, fork: stub, exec: stub, execFile: stub };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const NEW = ["facebook", "instagram", "reddit"] as const;
const IDS: Record<string, string> = {
  facebook: "2031-04-01_100000",
  instagram: "2031-04-02_100000",
  reddit: "2031-04-03_100000",
  x: "2031-04-04_100000",
};
const ACME_REDDIT = "2031-04-05_100000";
const md = (label: string, topic: string) => `# ${label} drafts - 2031-04-01 · 1 option

## ⭐ Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
The ${topic} body.

_Why it works:_ test.

---
`;

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;

const DRAFTS_SPEC = "@/app/api/drafts/route";
const DRAFT_SPEC = "@/app/api/drafts/[date]/route";
const GEN_SPEC = "@/app/api/generate/route";
async function load(spec: string): Promise<Mod> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Mod;
  } catch {
    return {};
  }
}
const headers = (brand?: string) => ({
  "content-type": "application/json",
  "sec-fetch-site": "same-origin",
  ...(brand ? { cookie: `shippost-brand=${brand}` } : {}),
});
async function listIds(channel: string, brand?: string): Promise<{ status: number; ids: string[] }> {
  const { GET } = await load(DRAFTS_SPEC);
  const res = await GET!(new Request(`http://localhost:3030/api/drafts?channel=${channel}`, { headers: headers(brand) }));
  const body = res.status === 200 ? ((await res.json()) as { drafts: Array<{ date: string }> }) : { drafts: [] };
  return { status: res.status, ids: body.drafts.map((d) => d.date) };
}
async function readOne(id: string, channel: string): Promise<number> {
  const { GET } = await load(DRAFT_SPEC);
  const res = await GET!(new Request(`http://localhost:3030/api/drafts/${id}?channel=${channel}`, { headers: headers() }), {
    params: Promise.resolve({ date: id }),
  });
  return res.status;
}
async function generate(channel: string, brand?: string): Promise<Response> {
  const { POST } = await load(GEN_SPEC);
  return POST!(new Request("http://localhost:3030/api/generate", { method: "POST", headers: headers(brand), body: JSON.stringify({ channel }) }));
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-tabs-ch-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  process.env.HOME = home; // the registry is ~/.shippost/brands.json: never the real one here
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main Co", siteUrl: "https://main.example" },
      output: { draftsDir: drafts, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main-co",
      brands: [
        { id: "main-co", name: "Main Co", kind: "portfolio" },
        { id: "acme", name: "Acme", kind: "product" },
      ],
    })
  );
  for (const ch of [...NEW, "x"]) {
    fs.mkdirSync(path.join(drafts, ch), { recursive: true });
    fs.writeFileSync(path.join(drafts, ch, `${IDS[ch]}.md`), md(ch, `the ${ch} one`));
  }
  fs.mkdirSync(path.join(drafts, "brands", "acme", "reddit"), { recursive: true });
  fs.writeFileSync(path.join(drafts, "brands", "acme", "reddit", `${ACME_REDDIT}.md`), md("reddit", "the acme reddit one"));
});

beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(path.join(drafts, ".generating"), { force: true });
});

afterAll(() => {
  process.env.HOME = savedHome;
  if (savedCfg === undefined) delete process.env.SHIPPOST_CONFIG;
  else process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the new channels' drafts", () => {
  it("each new channel lists and reads only the drafts in its own folder; X is unchanged; an unknown channel is still a 400", async () => {
    const got: Record<string, { status: number; ids: string[] }> = {};
    for (const ch of [...NEW, "x"]) got[ch] = await listIds(ch);
    expect(got, "TABS-DRAFTS: each channel lists only its own folder's draft").toEqual({
      facebook: { status: 200, ids: [IDS.facebook] },
      instagram: { status: 200, ids: [IDS.instagram] },
      reddit: { status: 200, ids: [IDS.reddit] },
      x: { status: 200, ids: [IDS.x] },
    });
    const reads = [await readOne(IDS.facebook, "facebook"), await readOne(IDS.instagram, "instagram"), await readOne(IDS.facebook, "reddit")];
    expect(reads, "TABS-DRAFTS: a draft is read through its own channel only").toEqual([200, 200, 404]);
    expect((await listIds("snapchat")).status, "an unknown channel stays a 400").toBe(400);
  });

  it("another project keeps its new-channel drafts in its own folder, apart from the main project's", async () => {
    expect(await listIds("reddit", "acme"), "TABS-PROJECT: acme lists its own reddit draft only").toEqual({ status: 200, ids: [ACME_REDDIT] });
    expect(await listIds("facebook", "acme"), "TABS-PROJECT: acme has no facebook draft").toEqual({ status: 200, ids: [] });
    expect((await listIds("reddit")).ids, "the main project does not list acme's draft").toEqual([IDS.reddit]);
  });
});

describe("Generate on a new channel", () => {
  it("starts the engine once with SHIPPOST_CHANNEL set to that channel, for the main project and for another project", async () => {
    const r1 = await generate("instagram");
    expect(r1.status, "TABS-GENERATE: generate accepts instagram").toBe(200);
    expect(spawned.length, "TABS-GENERATE: exactly one engine run").toBe(1);
    expect(spawned[0].args.join(" ")).toContain("generate.sh");
    expect(spawned[0].env.SHIPPOST_CHANNEL, "TABS-GENERATE: the engine is told the channel").toBe("instagram");

    fs.rmSync(path.join(drafts, ".generating"), { force: true });
    const r2 = await generate("reddit", "acme");
    expect(r2.status, "TABS-GENERATE: generate accepts reddit for another project").toBe(200);
    expect(spawned.length).toBe(2);
    expect(spawned[1].env.SHIPPOST_CHANNEL).toBe("reddit");
    expect(spawned[1].env.SHIPPOST_BRAND_DIR, "another project's run writes into its own reddit folder").toBe(path.join(drafts, "brands", "acme", "reddit"));
  });
});
