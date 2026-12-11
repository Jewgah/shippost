import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-IG): the Post click on the Instagram queue. POST /api/queue
// {channel: "instagram", action: "trigger", id} on an APPROVED, queued item of the selected project
// (the `shippost-brand` cookie) whose own Instagram keys file exists (`~/.shippost/keys/<id>/instagram.json`,
// lib/brands.ts keysFileFor) starts app/scripts/ig-post.mjs with `--job <id>` and that project
// (`--brand <id>`; the main project may go without --brand). An item not approved, a project whose only
// keys file is facebook.json, or a project leaning on another project's instagram.json is refused and
// nothing starts. A failed Instagram item goes back to the queue with `requeue`; an item left "posting"
// by a run that died is shown failed with "check the account before retrying". No route answer ever
// carries the token. Child processes are stubbed and nothing runs; HOME, the config and the drafts
// dir are temp folders. As a second safety net, any real child would inherit a preload that blocks
// every network call.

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

const MAIN_IG = "17800000000000002";
const ACME_IG = "17800000000000001";
const MAIN_TOKEN = "fake-main-ig-token-SHOULD-NEVER-PRINT";
const ACME_TOKEN = "fake-acme-ig-token-SHOULD-NEVER-PRINT";
const ACME_FB_TOKEN = "fake-acme-page-token-SHOULD-NEVER-PRINT";
const DRAFT = "2031-03-01_120000";
const JPG = "https://cdn.acme.example/shippost/launch-1.jpg";

let tmp: string;
let home: string;
let drafts: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["HOME", "SHIPPOST_CONFIG", "NODE_OPTIONS", "NODE_USE_ENV_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

const queueDirOf = (brand?: string) => (brand ? path.join(drafts, "brands", brand, "instagram", ".queue") : path.join(drafts, "instagram", ".queue"));
const keysOf = (brand: string, file: string) => path.join(home, ".shippost", "keys", brand, file);
const writeKeys = (brand: string, file: string, o: Record<string, string>) => {
  fs.mkdirSync(path.dirname(keysOf(brand, file)), { recursive: true });
  fs.writeFileSync(keysOf(brand, file), JSON.stringify(o), { mode: 0o600 });
};
const writeItem = (id: string, brand: string | undefined, extra: Record<string, unknown> = {}) => {
  fs.mkdirSync(queueDirOf(brand), { recursive: true });
  const o = {
    id,
    channel: "instagram",
    draft: DRAFT,
    option: 1,
    topic: "the instagram queue",
    mode: "personal",
    text: `Post ${id} for the account.`,
    repost: "",
    asset: JPG,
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
  new Request("http://localhost:3030/api/queue?channel=instagram", { method: "POST", headers: headers(brand), body: JSON.stringify(body) });
const list = async (GET: Handler, brand?: string) =>
  (await GET(new Request("http://localhost:3030/api/queue?channel=instagram", { headers: headers(brand) }))).text();
const igRuns = () => spawned.filter((a) => a.some((x) => /(^|[\\/])ig-post\.mjs$/.test(x)));
const argOf = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const noToken = (s: string) => ![MAIN_TOKEN, ACME_TOKEN, ACME_FB_TOKEN].some((t) => s.includes(t));

async function route(): Promise<Mod> {
  return (await import("@/app/api/queue/route")) as Mod;
}

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ig-trig-"));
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
        { id: "main", name: "Main", kind: "personal", siteUrl: "", repos: [], accounts: { instagram: { handle: "main_ig", instagramId: MAIN_IG, created: true } } },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { instagram: { handle: "acme_ig", instagramId: ACME_IG, created: true } } },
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
  fs.rmSync(path.join(drafts, "instagram"), { recursive: true, force: true });
  fs.rmSync(path.join(drafts, "brands"), { recursive: true, force: true });
});

describe("POST /api/queue trigger on Instagram", () => {
  it("IG-TRIGGER: an approved Acme item with Acme's instagram.json starts ig-post.mjs for that job and project; not approved, or a facebook.json only, starts nothing", async () => {
    const { POST, GET } = await route();
    // Acme has only its Facebook keys at first: Instagram is not connected for it.
    writeKeys("acme", "facebook.json", { pageId: "100000000000001", pageToken: ACME_FB_TOKEN });
    writeItem("a1", "acme", { approved: true });
    writeItem("a2", "acme");

    const fbOnly = await POST!(post({ channel: "instagram", action: "trigger", id: "a1" }, "acme"));
    expect(fbOnly.status, "IG-TRIGGER-KEYS: a project whose only keys file is facebook.json is refused for Instagram").toBeGreaterThanOrEqual(400);
    expect(igRuns(), "IG-TRIGGER-KEYS: facebook.json never starts an Instagram post").toEqual([]);
    expect(readItem("a1", "acme").status, "the refused item stays queued").toBe("queued");

    writeKeys("acme", "instagram.json", { igUserId: ACME_IG, accessToken: ACME_TOKEN });

    // Not approved: refused, nothing starts, the item is left as it was.
    const unapproved = await POST!(post({ channel: "instagram", action: "trigger", id: "a2" }, "acme"));
    expect(unapproved.status, "IG-TRIGGER-APPROVED: a post that is not approved is refused").toBeGreaterThanOrEqual(400);
    expect(igRuns(), "IG-TRIGGER-APPROVED: nothing starts for a post that is not approved").toEqual([]);
    expect(readItem("a2", "acme").status).toBe("queued");

    // Approved, Acme's own instagram.json: ig-post.mjs starts for this job, for Acme.
    const ok = await POST!(post({ channel: "instagram", action: "trigger", id: "a1" }, "acme"));
    const okText = await ok.text();
    expect(ok.status, `IG-TRIGGER: an approved Acme Instagram post with Acme's instagram.json is started (${okText.slice(0, 300)})`).toBeLessThan(300);
    const runs = igRuns();
    expect(runs.length, "IG-TRIGGER: ig-post.mjs is started once").toBe(1);
    expect({ job: argOf(runs[0], "--job"), brand: argOf(runs[0], "--brand") }, "IG-TRIGGER: started with --job <id> --brand acme").toEqual({ job: "a1", brand: "acme" });
    expect(spawned.some((a) => a.some((x) => /fb-post\.mjs$/.test(x))), "IG-TRIGGER: an Instagram post never starts the Facebook poster").toBe(false);
    expect(noToken(okText), "IG-TOKEN: the trigger answer never carries a token").toBe(true);
    expect(noToken(await list(GET!, "acme")), "IG-TOKEN: the queue listing never carries a token").toBe(true);
  });

  it("IG-TRIGGER-PROJECT: the main project needs its own instagram.json (Acme's does not count), then starts for the main project, never Acme", async () => {
    const { POST } = await route();
    writeKeys("acme", "instagram.json", { igUserId: ACME_IG, accessToken: ACME_TOKEN });
    writeItem("m1", undefined, { approved: true, asset: [JPG, "https://cdn.acme.example/shippost/launch-2.jpg"] });

    const none = await POST!(post({ channel: "instagram", action: "trigger", id: "m1" }));
    expect(none.status, "IG-TRIGGER-PROJECT: the main project with no instagram.json of its own is refused").toBeGreaterThanOrEqual(400);
    expect(igRuns(), "IG-TRIGGER-PROJECT: another project's keys never start a post of this one").toEqual([]);
    expect(readItem("m1").status, "the refused item stays queued").toBe("queued");

    writeKeys("main", "instagram.json", { igUserId: MAIN_IG, accessToken: MAIN_TOKEN });
    const ok = await POST!(post({ channel: "instagram", action: "trigger", id: "m1" }));
    const okText = await ok.text();
    expect(ok.status, `IG-TRIGGER-PROJECT: with its own instagram.json the main project's approved carousel starts (${okText.slice(0, 300)})`).toBeLessThan(300);
    const runs = igRuns();
    expect(runs.length, "IG-TRIGGER-PROJECT: ig-post.mjs is started once").toBe(1);
    expect(argOf(runs[0], "--job"), "started for this job").toBe("m1");
    expect([undefined, "main"], "IG-TRIGGER-PROJECT: started for the main project (no --brand, or --brand main), never Acme").toContain(argOf(runs[0], "--brand"));
    expect(noToken(okText), "IG-TOKEN: the trigger answer never carries a token").toBe(true);
  });

  it("IG-REQUEUE: a failed Instagram item goes back to the queue, and one left posting by a dead run is shown failed with check the account before retrying", async () => {
    const { POST, GET } = await route();
    writeKeys("acme", "instagram.json", { igUserId: ACME_IG, accessToken: ACME_TOKEN });
    writeItem("r1", "acme", { approved: true, status: "failed", error: "Instagram answered HTTP 500: check the account before retrying" });

    const back = await POST!(post({ channel: "instagram", action: "requeue", id: "r1" }, "acme"));
    expect(back.status, `IG-REQUEUE: a failed Instagram item goes back to the queue (${(await back.clone().text()).slice(0, 300)})`).toBeLessThan(300);
    const r1 = readItem("r1", "acme");
    expect({ status: r1.status, approved: r1.approved, error: r1.error }, "IG-REQUEUE: queued again, still approved, the error cleared").toEqual({ status: "queued", approved: true, error: undefined });
    expect(igRuns(), "IG-REQUEUE: a requeue posts nothing by itself").toEqual([]);

    // A run that died while posting (no live lock): listing the queue shows it failed, with the fixed phrase.
    writeItem("d1", "acme", { approved: true, status: "posting", startedAt: "2031-03-01T12:01:00.000Z" });
    const listed = JSON.parse(await list(GET!, "acme")) as { items: Array<Record<string, unknown>> };
    const d1 = listed.items.find((i) => i.id === "d1");
    expect(
      { status: d1?.status, says: /check the account before retrying/i.test(String(d1?.error ?? "")), onDisk: readItem("d1", "acme").status },
      "IG-SETTLE: an Instagram item left posting by a dead run is marked failed with \"check the account before retrying\""
    ).toEqual({ status: "failed", says: true, onDisk: "failed" });
  });
});
