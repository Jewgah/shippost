import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-TT, 1 of 2): TikTok is a channel and an account channel like the five
// others. Its drafts live in their own `tiktok/` folder (the main project's and another project's
// apart), the generic queue serves it, the registry (PATCH /api/brands {id, channel, account}) takes
// a TikTok account line, the All accounts data (GET /api/brands) reports a TikTok status for every
// project with the same three states as the other socials, and the text rules table has a TikTok row
// that requires media. An unknown social stays refused everywhere. HOME is a temp dir; child
// processes are stubbed and PATH holds no-op `open` / `osascript`: nothing launches.

type Handler = (req: Request, ctx?: unknown) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler; PATCH?: Handler };
type Acc = Record<string, unknown> & { status?: string };
type BrandOut = { id: string; accounts: Record<string, Acc> };
type StoredBrand = { id: string; accounts?: Record<string, Record<string, unknown>> };

const spawned: string[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const stub = (cmd: unknown, args?: unknown) => {
    spawned.push(`${String(cmd)} ${JSON.stringify(Array.isArray(args) ? args : [])}`);
    return fakeChild();
  };
  const over = { spawn: stub, fork: stub, exec: stub, execFile: stub, execSync: stub, spawnSync: stub, execFileSync: stub };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const MAIN_TT = "2031-06-01_100000";
const ACME_TT = "2031-06-02_100000";
const MAIN_IG = "2031-06-03_100000";
const md = (topic: string) => `# drafts - 2031-06-01 · 1 option

## ⭐ Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
The ${topic} caption.

_Why it works:_ test.

---
`;

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const savedPath = process.env.PATH;
const regFile = () => path.join(home, ".shippost", "brands.json");

async function load(spec: string): Promise<Mod> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Mod;
  } catch {
    return {};
  }
}
const missing = () => new Response(JSON.stringify({ error: "no such route" }), { status: 404 });
const headers = (brand?: string) => ({
  "content-type": "application/json",
  "sec-fetch-site": "same-origin",
  ...(brand ? { cookie: `shippost-brand=${brand}` } : {}),
});

async function listDrafts(channel: string, brand?: string): Promise<{ status: number; ids: string[] }> {
  const { GET } = await load("@/app/api/drafts/route");
  if (!GET) return { status: 404, ids: [] };
  const res = await GET(new Request(`http://localhost:3030/api/drafts?channel=${channel}`, { headers: headers(brand) }));
  const body = res.status === 200 ? ((await res.json()) as { drafts: Array<{ date: string }> }) : { drafts: [] };
  return { status: res.status, ids: body.drafts.map((d) => d.date) };
}
async function queueGet(channel: string): Promise<number> {
  const { GET } = await load("@/app/api/queue/route");
  if (!GET) return 404;
  return (await GET(new Request(`http://localhost:3030/api/queue?channel=${channel}`, { headers: headers() }))).status;
}
async function brands(method: "GET" | "PATCH", body?: Record<string, unknown>): Promise<Response> {
  const h = (await load("@/app/api/brands/route"))[method];
  if (!h) return missing();
  return h(new Request("http://localhost:3030/api/brands", { method, headers: headers(), ...(body ? { body: JSON.stringify(body) } : {}) }));
}
function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-tt-ch-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ["open", "osascript"]) {
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  process.env.HOME = home;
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
  const put = (dir: string, id: string, topic: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.md`), md(topic));
  };
  put(path.join(drafts, "tiktok"), MAIN_TT, "main tiktok");
  put(path.join(drafts, "brands", "acme", "tiktok"), ACME_TT, "acme tiktok");
  put(path.join(drafts, "instagram"), MAIN_IG, "main instagram");
});

beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  writeJson(regFile(), {
    default: "main",
    brands: [
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://main.example", repos: [], accounts: {} },
      {
        id: "acme",
        name: "Acme",
        kind: "product",
        siteUrl: "https://acme.example.com",
        repos: [],
        accounts: { facebook: { pageId: "100000000000001", url: "https://www.facebook.com/acme", created: true } },
      },
    ],
  });
  spawned.length = 0;
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  process.env.PATH = savedPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-TT TikTok is a channel and an account channel like the others", () => {
  it("tab, queue, registry, All accounts data and text rules all know TikTok; an unknown social stays refused", async () => {
    // Tab: TikTok drafts are listed from TikTok's own folder, per project, never mixed with Instagram.
    expect(await listDrafts("tiktok"), "SPTT-TAB: the main project's TikTok drafts are listed from its tiktok/ folder").toEqual({ status: 200, ids: [MAIN_TT] });
    expect(await listDrafts("tiktok", "acme"), "SPTT-TAB: another project lists its own TikTok drafts only").toEqual({ status: 200, ids: [ACME_TT] });
    expect(await listDrafts("instagram"), "SPTT-TAB: Instagram still lists only its own drafts").toEqual({ status: 200, ids: [MAIN_IG] });

    // Queue: the generic queue serves TikTok.
    expect(await queueGet("tiktok"), "SPTT-QUEUE: GET /api/queue?channel=tiktok must answer 200").toBe(200);

    // Text rules: a TikTok row that requires media, enforced by length like the others.
    const rules = (await import("@/lib/channelRules")) as unknown as {
      TEXT_RULES: Record<string, { maxLength: number; mediaRequired: boolean } | undefined>;
      textProblem: (c: string, t: string) => string | null;
      rulesPrompt: (c: string) => string;
    };
    const tt = rules.TEXT_RULES.tiktok;
    expect(tt, "SPTT-RULES: the text rules table must have a tiktok row").toBeTruthy();
    expect(tt!.mediaRequired, "SPTT-RULES: a TikTok post needs media").toBe(true);
    expect(rules.textProblem("tiktok", "a".repeat(tt!.maxLength)), "SPTT-RULES: a caption at the limit passes").toBeNull();
    expect(rules.textProblem("tiktok", "a".repeat(tt!.maxLength + 1)) ?? "", "SPTT-RULES: a caption over the limit is refused, naming TikTok").toMatch(/TikTok/);
    expect(rules.rulesPrompt("tiktok"), "SPTT-RULES: the engine prompt line names TikTok").toMatch(/TikTok/);

    // Registry: a TikTok account line is written and survives; keysFile is never writable.
    const patch = await brands("PATCH", {
      id: "acme",
      channel: "tiktok",
      account: { handle: "acme", url: "https://www.tiktok.com/@acme", loginEmail: "acme-social@example.com", created: true },
    });
    expect(patch.status, `SPTT-REGISTRY: PATCH /api/brands with channel tiktok must answer 200 (got ${patch.status})`).toBe(200);
    const stored = (JSON.parse(fs.readFileSync(regFile(), "utf8")) as { brands: StoredBrand[] }).brands.find((b) => b.id === "acme")!;
    expect(stored.accounts?.tiktok, "SPTT-REGISTRY: the TikTok account line is in the registry").toMatchObject({ handle: "acme", url: "https://www.tiktok.com/@acme", created: true });
    expect(stored.accounts?.facebook?.pageId, "the other socials' lines are kept").toBe("100000000000001");

    // All accounts data: every project carries a TikTok status, with the same three-state reading as the others.
    const res = await brands("GET");
    expect(res.status).toBe(200);
    const all = ((await res.json()) as { brands: BrandOut[] }).brands;
    const acme = all.find((b) => b.id === "acme")!;
    const main = all.find((b) => b.id === "main")!;
    expect(main.accounts?.tiktok?.status, "SPTT-ACCOUNTS: a project with no TikTok account reads 'no account yet', like any other social").toBe(main.accounts?.facebook?.status);
    expect(acme.accounts?.tiktok?.status, "SPTT-ACCOUNTS: a TikTok account created without keys reads like a created Facebook page").toBe(acme.accounts?.facebook?.status);
    expect(acme.accounts?.tiktok?.status).not.toBe(main.accounts?.tiktok?.status);
    expect(acme.accounts?.tiktok?.url, "SPTT-ACCOUNTS: the TikTok link is returned").toBe("https://www.tiktok.com/@acme");

    // An unknown social is still refused on every surface.
    expect((await listDrafts("snapchat")).status, "an unknown channel stays a 400 on the drafts route").toBe(400);
    expect(await queueGet("snapchat"), "an unknown channel stays a 400 on the queue").toBe(400);
    expect((await brands("PATCH", { id: "acme", channel: "snapchat", account: { handle: "a" } })).status, "an unknown social stays a 400 on the registry").toBe(400);
  });
});
