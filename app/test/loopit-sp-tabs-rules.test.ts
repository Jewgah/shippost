import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-TABS): each new channel's text rules, and another project's queue.
//  - Instagram: a post with no image or video may wait in the queue, but approving it is refused
//    (at approval time, not at posting time); the same text-only post is approved on Facebook.
//  - A text far beyond any platform's limit is refused when added, on every new channel.
//  - Another project (the Project picker's cookie) has its own queue for the new channels: its
//    items are listed for it only, and the main project cannot approve them by id.
// Child processes are stubbed; HOME is a temp dir (no keys anywhere).

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler };
type Item = { id: string; status?: string; approved?: boolean; text?: string };

vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const over = { spawn: fakeChild, fork: fakeChild, exec: fakeChild, execFile: fakeChild };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const ID = "2031-06-01_100000";
const ACME_ID = "2031-06-02_100000";
const md = (label: string, topic: string) => `# ${label} drafts - 2031-06-01 · 1 option

## ⭐ Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
The ${topic} body.

_Why it works:_ test.

---
`;
// Far past any of the three platforms' post length limits: no specific limit is assumed here.
const HUGE = "word ".repeat(200_000);

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;

const QUEUE_SPEC = "@/app/api/queue/route";
async function load(): Promise<Mod> {
  try {
    return (await import(/* @vite-ignore */ QUEUE_SPEC)) as Mod;
  } catch {
    return {};
  }
}
const missing = () => new Response(JSON.stringify({ error: "no such route" }), { status: 404 });
async function q(method: "GET" | "POST", channel: string, body?: Record<string, unknown>, brand?: string): Promise<Response> {
  const h = (await load())[method];
  if (!h) return missing();
  return h(
    new Request(`http://localhost:3030/api/queue?channel=${channel}`, {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...(brand ? { cookie: `shippost-brand=${brand}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify({ channel, ...body }) }),
    })
  );
}
async function items(channel: string, brand?: string): Promise<Item[]> {
  const res = await q("GET", channel, undefined, brand);
  expect(res.status, `GET /api/queue?channel=${channel} must answer 200`).toBe(200);
  return ((await res.json()) as { items?: Item[] }).items ?? [];
}
async function addAndFind(channel: string, text: string, brand?: string, date = ID): Promise<Item> {
  const res = await q("POST", channel, { date, option: 1, text }, brand);
  expect(res.status, `adding a text-only ${channel} post must succeed`).toBe(200);
  const it = (await items(channel, brand)).find((i) => i.text === text);
  expect(it, `the ${channel} item is listed`).toBeTruthy();
  return it as Item;
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-tabs-rules-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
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
  for (const ch of ["facebook", "instagram", "reddit"]) {
    fs.mkdirSync(path.join(drafts, ch), { recursive: true });
    fs.writeFileSync(path.join(drafts, ch, `${ID}.md`), md(ch, `the ${ch} one`));
  }
  for (const ch of ["facebook", "instagram"]) {
    fs.mkdirSync(path.join(drafts, "brands", "acme", ch), { recursive: true });
    fs.writeFileSync(path.join(drafts, "brands", "acme", ch, `${ACME_ID}.md`), md(ch, `the acme ${ch} one`));
  }
});

afterAll(() => {
  process.env.HOME = savedHome;
  if (savedCfg === undefined) delete process.env.SHIPPOST_CONFIG;
  else process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("per-channel rules", () => {
  it("Instagram refuses to approve a post with no image or video; Facebook approves the same text-only post", async () => {
    const fb = await addAndFind("facebook", "Text only, fine on Facebook.");
    const fbOk = await q("POST", "facebook", { action: "approve", id: fb.id });
    expect(fbOk.status, "TABS-RULES: a text-only Facebook post is approved").toBe(200);
    expect((await items("facebook")).find((i) => i.id === fb.id)?.approved).toBe(true);

    const ig = await addAndFind("instagram", "Text only, Instagram needs a picture.");
    const igNo = await q("POST", "instagram", { action: "approve", id: ig.id });
    const msg = JSON.stringify(await igNo.json().catch(() => ({})));
    expect(igNo.status, "TABS-RULES: approving an Instagram post with no image or video is refused").toBeGreaterThanOrEqual(400);
    expect(igNo.status).toBeLessThan(500);
    expect(msg, "the refusal says an image or video is needed").toMatch(/image|video|photo|media/i);
    const igAfter = (await items("instagram")).find((i) => i.id === ig.id);
    expect({ approved: igAfter?.approved === true, status: igAfter?.status }, "TABS-RULES: still waiting, not approved, not dropped").toEqual({
      approved: false,
      status: "queued",
    });
  });

  it("a text far over the platform's limit is refused when added, on every new channel, and writes nothing", async () => {
    const counts = async () => [(await items("facebook")).length, (await items("instagram")).length, (await items("reddit")).length];
    const before = await counts();
    const st = [];
    for (const ch of ["facebook", "instagram", "reddit"]) st.push((await q("POST", ch, { date: ID, option: 1, text: HUGE })).status);
    expect(st, "TABS-RULES: an over-long text is a 400 on facebook, instagram, reddit").toEqual([400, 400, 400]);
    expect(await counts(), "a refusal writes nothing").toEqual(before);
  });
});

describe("another project's queue", () => {
  it("acme's Facebook post is listed and approved for acme only; the main project neither lists nor approves it", async () => {
    const a = await addAndFind("facebook", "An acme post.", "acme", ACME_ID);
    expect((await items("facebook")).some((i) => i.id === a.id), "TABS-PROJECT: the main project does not list acme's item").toBe(false);

    const asMain = await q("POST", "facebook", { action: "approve", id: a.id });
    expect(asMain.status, "TABS-PROJECT: the main project cannot approve acme's item by id").toBeGreaterThanOrEqual(400);
    expect((await items("facebook", "acme")).find((i) => i.id === a.id)?.approved === true, "still not approved").toBe(false);

    const asAcme = await q("POST", "facebook", { action: "approve", id: a.id }, "acme");
    expect(asAcme.status, "TABS-PROJECT: acme approves its own item without keys").toBe(200);
    expect((await items("facebook", "acme")).find((i) => i.id === a.id)?.approved).toBe(true);

    const wrongDraft = await q("POST", "instagram", { date: ID, option: 1, text: "main's draft id under acme" }, "acme");
    expect(wrongDraft.status, "a main-project draft id is not an acme draft").toBeGreaterThanOrEqual(400);
  });
});
