import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-FB): the Post click on the Facebook queue. POST /api/queue
// {channel: "facebook", action: "trigger", id} on an APPROVED, queued item of the selected project
// (the `shippost-brand` cookie) whose keys file exists starts app/scripts/fb-post.mjs with
// `--job <id>` and that project (`--brand <id>`; the main project may go without --brand). An item
// not approved, or a project without its own keys file, is refused and nothing starts. No route
// answer ever carries the Page token. Child processes are stubbed and nothing runs; HOME, the config
// and the drafts dir are temp folders. As a second safety net, any real child would inherit a
// preload that blocks every network call.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler };

const spawned: string[][] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const stub = (cmd: unknown, args?: unknown) => {
    spawned.push([String(cmd), ...(Array.isArray(args) ? args.map(String) : [])]);
    return fakeChild();
  };
  const over = { spawn: stub, fork: stub, exec: stub, execFile: stub };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const MAIN_PAGE = "100000000000002";
const ACME_PAGE = "100000000000001";
const MAIN_TOKEN = "fake-main-page-token-SHOULD-NEVER-PRINT";
const ACME_TOKEN = "fake-acme-page-token-SHOULD-NEVER-PRINT";
const DRAFT = "2031-03-01_120000";

let tmp: string;
let home: string;
let drafts: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["HOME", "SHIPPOST_CONFIG", "NODE_OPTIONS", "NODE_USE_ENV_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

const queueDirOf = (brand?: string) => (brand ? path.join(drafts, "brands", brand, "facebook", ".queue") : path.join(drafts, "facebook", ".queue"));
const keysOf = (brand: string) => path.join(home, ".shippost", "keys", brand, "facebook.json");
const writeKeys = (brand: string, pageId: string, pageToken: string) => {
  fs.mkdirSync(path.dirname(keysOf(brand)), { recursive: true });
  fs.writeFileSync(keysOf(brand), JSON.stringify({ pageId, pageToken }), { mode: 0o600 });
};
const writeItem = (id: string, brand: string | undefined, extra: Record<string, unknown> = {}) => {
  fs.mkdirSync(queueDirOf(brand), { recursive: true });
  const o = {
    id,
    channel: "facebook",
    draft: DRAFT,
    option: 1,
    topic: "the facebook queue",
    mode: "personal",
    text: `Post ${id} for the Page.`,
    repost: "",
    status: "queued",
    createdAt: "2031-03-01T12:00:00.000Z",
    ...extra,
  };
  fs.writeFileSync(path.join(queueDirOf(brand), `${id}.json`), JSON.stringify(o, null, 2));
};
const readItem = (id: string, brand?: string) => JSON.parse(fs.readFileSync(path.join(queueDirOf(brand), `${id}.json`), "utf8")) as Record<string, unknown>;
const headers = (brand?: string): Record<string, string> => ({
  "content-type": "application/json",
  "sec-fetch-site": "same-origin",
  ...(brand ? { cookie: `shippost-brand=${brand}` } : {}),
});
const post = (body: unknown, brand?: string) =>
  new Request("http://localhost:3030/api/queue?channel=facebook", { method: "POST", headers: headers(brand), body: JSON.stringify(body) });
const fbRuns = () => spawned.filter((a) => a.some((x) => /(^|[\\/])fb-post\.mjs$/.test(x)));
const brandArgOf = (args: string[]) => {
  const i = args.indexOf("--brand");
  return i >= 0 ? args[i + 1] : undefined;
};
const jobArgOf = (args: string[]) => {
  const i = args.indexOf("--job");
  return i >= 0 ? args[i + 1] : undefined;
};

async function route(): Promise<Mod> {
  return (await import("@/app/api/queue/route")) as Mod;
}

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-fb-trig-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: drafts, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main", kind: "personal", siteUrl: "", repos: [], accounts: { facebook: { handle: "main_page", pageId: MAIN_PAGE, created: true } } },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { facebook: { handle: "acme_page", pageId: ACME_PAGE, created: true } } },
      ],
    })
  );
  const blocker = path.join(tmp, "no-network.mjs");
  fs.writeFileSync(
    blocker,
    "import http from 'node:http'; import https from 'node:https'; import { syncBuiltinESMExports } from 'node:module';\n" +
      "globalThis.fetch = async () => { throw new TypeError('fetch failed: the test blocks the network'); };\n" +
      "for (const m of [http, https]) { m.request = () => { throw new Error('blocked'); }; m.get = m.request; }\nsyncBuiltinESMExports();\n"
  );
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.NODE_OPTIONS = `--import=${pathToFileURL(blocker).href}`;
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.HTTPS_PROXY = "http://127.0.0.1:9";
  process.env.HTTP_PROXY = "http://127.0.0.1:9";
  process.env.NO_PROXY = "";
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(path.join(home, ".shippost", "keys"), { recursive: true, force: true });
  fs.rmSync(path.join(drafts, "facebook"), { recursive: true, force: true });
  fs.rmSync(path.join(drafts, "brands"), { recursive: true, force: true });
});

describe("POST /api/queue trigger on Facebook", () => {
  it("FB-TRIGGER: an approved Acme item with Acme's keys starts fb-post.mjs for that job and project; not approved or no keys of its own starts nothing", async () => {
    const { POST, GET } = await route();
    writeKeys("acme", ACME_PAGE, ACME_TOKEN);
    writeItem("a1", "acme", { approved: true });
    writeItem("a2", "acme");

    // Not approved: refused, nothing starts, the item is left as it was.
    const unapproved = await POST!(post({ channel: "facebook", action: "trigger", id: "a2" }, "acme"));
    expect(unapproved.status, "FB-TRIGGER-APPROVED: a post that is not approved is refused").toBeGreaterThanOrEqual(400);
    expect(fbRuns(), "FB-TRIGGER-APPROVED: nothing starts for a post that is not approved").toEqual([]);
    expect(readItem("a2", "acme").status).toBe("queued");

    // Approved, keys present: fb-post.mjs starts for this job, for Acme.
    const ok = await POST!(post({ channel: "facebook", action: "trigger", id: "a1", image: null }, "acme"));
    const okText = await ok.text();
    expect(ok.status, `FB-TRIGGER: an approved Acme post with Acme's keys file is started (${okText.slice(0, 300)})`).toBeLessThan(300);
    const runs = fbRuns();
    expect(runs.length, "FB-TRIGGER: fb-post.mjs is started once").toBe(1);
    expect({ job: jobArgOf(runs[0]), brand: brandArgOf(runs[0]) }, "FB-TRIGGER: started with --job <id> --brand acme").toEqual({ job: "a1", brand: "acme" });
    expect(okText.includes(ACME_TOKEN), "FB-TOKEN: the trigger answer never carries the Page token").toBe(false);
    const list = await (await GET!(new Request("http://localhost:3030/api/queue?channel=facebook", { headers: headers("acme") }))).text();
    expect(list.includes(ACME_TOKEN) || list.includes(MAIN_TOKEN), "FB-TOKEN: the queue listing never carries a Page token").toBe(false);
  });

  it("FB-TRIGGER-PROJECT: the main project needs its own keys file (Acme's does not count), then starts for the main project, never Acme", async () => {
    const { POST } = await route();
    writeKeys("acme", ACME_PAGE, ACME_TOKEN);
    writeItem("m1", undefined, { approved: true });

    const none = await POST!(post({ channel: "facebook", action: "trigger", id: "m1" }));
    expect(none.status, "FB-TRIGGER-PROJECT: the main project with no keys file of its own is refused").toBeGreaterThanOrEqual(400);
    expect(fbRuns(), "FB-TRIGGER-PROJECT: another project's keys never start a post of this one").toEqual([]);
    expect(readItem("m1").status, "the refused item stays queued").toBe("queued");

    writeKeys("main", MAIN_PAGE, MAIN_TOKEN);
    const ok = await POST!(post({ channel: "facebook", action: "trigger", id: "m1" }));
    const okText = await ok.text();
    expect(ok.status, `FB-TRIGGER-PROJECT: with its own keys file the main project's approved post starts (${okText.slice(0, 300)})`).toBeLessThan(300);
    const runs = fbRuns();
    expect(runs.length, "FB-TRIGGER-PROJECT: fb-post.mjs is started once").toBe(1);
    expect(jobArgOf(runs[0]), "started for this job").toBe("m1");
    expect([undefined, "main"], "FB-TRIGGER-PROJECT: started for the main project (no --brand, or --brand main), never Acme").toContain(brandArgOf(runs[0]));
    expect(okText.includes(MAIN_TOKEN), "FB-TOKEN: the trigger answer never carries the Page token").toBe(false);
  });
});
