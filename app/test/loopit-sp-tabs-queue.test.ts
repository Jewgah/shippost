import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-TABS): one generic queue route, /api/queue, serves Facebook,
// Instagram and Reddit (the channel comes as ?channel= and as `channel` in a POST body; this test
// sends both). Adding a post needs a draft of that same channel; each channel lists only its own
// items, never the X or LinkedIn queue's (and /api/x-queue keeps working). With no account
// connected, a post can still be added and approved: it waits in the queue, approved, and
// nothing is posted or dropped. Child processes are stubbed; HOME is an empty temp dir (no keys).

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler; DELETE?: Handler };
type Item = { id: string; status?: string; approved?: boolean; text?: string };

const spawned: string[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const stub = (cmd: unknown, args?: unknown) => {
    spawned.push(`${String(cmd)} ${JSON.stringify(Array.isArray(args) ? args : [])}`);
    return fakeChild();
  };
  const over = { spawn: stub, fork: stub, exec: stub, execFile: stub };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const FB = "2031-05-01_100000";
const RD = "2031-05-02_100000";
const XD = "2031-05-03_100000";
const md = (label: string, topic: string) => `# ${label} drafts - 2031-05-01 · 1 option

## ⭐ Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
The ${topic} body.

_Why it works:_ test.

---
`;
const POSTER = /-post\.mjs|post-next/;

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;

const QUEUE_SPEC = "@/app/api/queue/route";
const XQ_SPEC = "@/app/api/x-queue/route";
const LI_SPEC = "@/app/api/linkedin/route";
async function load(spec: string): Promise<Mod> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Mod;
  } catch {
    return {};
  }
}
const missing = () => new Response(JSON.stringify({ error: "no such route" }), { status: 404 });
const hdrs = (site = "same-origin") => ({ "content-type": "application/json", "sec-fetch-site": site });

async function q(method: "GET" | "POST" | "DELETE", channel: string, body?: Record<string, unknown>, site = "same-origin"): Promise<Response> {
  const h = (await load(QUEUE_SPEC))[method];
  if (!h) return missing();
  return h(
    new Request(`http://localhost:3030/api/queue?channel=${channel}`, {
      method,
      headers: hdrs(site),
      ...(body === undefined ? {} : { body: JSON.stringify({ channel, ...body }) }),
    })
  );
}
async function list(channel: string): Promise<{ status: number; items: Item[]; hasKeys?: unknown }> {
  const res = await q("GET", channel);
  const b = res.status === 200 ? ((await res.json()) as { items?: Item[]; hasKeys?: unknown }) : {};
  return { status: res.status, items: b.items ?? [], hasKeys: b.hasKeys };
}
async function xq(method: "GET" | "POST", body?: Record<string, unknown>): Promise<Response> {
  const h = (await load(XQ_SPEC))[method];
  if (!h) return missing();
  return h(new Request("http://localhost:3030/api/x-queue", { method, headers: hdrs(), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-tabs-q-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  process.env.HOME = home; // no ~/.shippost at all: no account is connected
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
  for (const [ch, id] of [["facebook", FB], ["reddit", RD], ["x", XD]] as const) {
    fs.mkdirSync(path.join(drafts, ch), { recursive: true });
    fs.writeFileSync(path.join(drafts, ch, `${id}.md`), md(ch, `the ${ch} one`));
  }
});

beforeEach(() => {
  spawned.length = 0;
});

afterAll(() => {
  process.env.HOME = savedHome;
  if (savedCfg === undefined) delete process.env.SHIPPOST_CONFIG;
  else process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("/api/queue for the new channels", () => {
  it("adds a Facebook post from a Facebook draft, lists it under Facebook only, and refuses a draft of another channel or a cross-site call", async () => {
    const before = await list("facebook");
    expect({ status: before.status, n: before.items.length, hasKeys: before.hasKeys }, "TABS-QUEUE: GET ?channel=facebook answers an empty queue, not connected").toEqual({
      status: 200,
      n: 0,
      hasKeys: false,
    });

    const add = await q("POST", "facebook", { date: FB, option: 1, text: "A Facebook post for the queue." });
    expect(add.status, "TABS-QUEUE: adding a Facebook post must succeed").toBe(200);
    const fb = await list("facebook");
    expect(fb.items.map((i) => [i.text, i.status]), "TABS-QUEUE: the Facebook queue holds the post, queued").toEqual([["A Facebook post for the queue.", "queued"]]);

    expect((await list("reddit")).items, "TABS-QUEUE: the Reddit queue does not list the Facebook item").toEqual([]);
    const xBody = (await (await xq("GET")).json()) as { items: Item[] };
    expect(xBody.items, "the X queue does not list the Facebook item").toEqual([]);
    const liGet = (await load(LI_SPEC)).GET;
    const li = (await (await liGet!(new Request("http://localhost:3030/api/linkedin"))).json()) as { items: Item[] };
    expect(li.items, "the LinkedIn queue does not list the Facebook item").toEqual([]);

    const wrong = await q("POST", "reddit", { date: FB, option: 1, text: "Only a Facebook draft has this id." });
    expect(wrong.status, "TABS-QUEUE: a draft that is not a Reddit draft is refused for Reddit").toBeGreaterThanOrEqual(400);
    const cross = await q("POST", "facebook", { date: FB, option: 1, text: "cross-site" }, "cross-site");
    expect(cross.status, "a cross-site add is refused").toBe(403);
    const unknown = await q("POST", "snapchat", { date: FB, option: 1, text: "no such channel" });
    expect(unknown.status, "an unknown channel is a 400").toBe(400);
    expect((await list("facebook")).items.length, "a refusal writes nothing").toBe(1);
    expect((await list("reddit")).items.length).toBe(0);
  });

  it("with no account connected, approving keeps the post waiting in the queue, approved; nothing is posted and nothing dropped (while /api/x-queue still posts X)", async () => {
    const add = await q("POST", "facebook", { date: FB, option: 1, text: "Approved while not connected." });
    expect(add.status, "TABS-QUEUE: adding must succeed").toBe(200);
    const item = (await list("facebook")).items.find((i) => i.text === "Approved while not connected.");
    expect(item, "the added item is listed").toBeTruthy();

    const ok = await q("POST", "facebook", { action: "approve", id: item!.id });
    expect(ok.status, "TABS-NOKEYS: approve must succeed without keys").toBe(200);
    const after = (await list("facebook")).items.find((i) => i.id === item!.id);
    expect({ approved: after?.approved, status: after?.status }, "TABS-NOKEYS: approved and still waiting").toEqual({ approved: true, status: "queued" });

    const trig = await q("POST", "facebook", { action: "trigger", id: item!.id });
    expect(trig.status, "TABS-NOKEYS: posting without keys is refused").toBeGreaterThanOrEqual(400);
    const still = (await list("facebook")).items.find((i) => i.id === item!.id);
    expect(still?.status, "TABS-NOKEYS: the refused post is not dropped and not marked posting").toBe("queued");
    expect(spawned.filter((s) => POSTER.test(s)), "TABS-NOKEYS: no poster was started for the new channel").toEqual([]);

    // Positive control on the same stub: the X queue still adds and still starts the X poster.
    const xAdd = await xq("POST", { date: XD, option: 1, text: "An X post still goes through its own queue.", thread: [], reply: "" });
    expect(xAdd.status, "/api/x-queue still adds").toBe(200);
    const xId = ((await (await xq("GET")).json()) as { items: Item[] }).items[0]?.id;
    const xTrig = await xq("POST", { action: "trigger", id: xId, image: null });
    expect(xTrig.status, "/api/x-queue still triggers").toBe(200);
    expect(spawned.filter((s) => POSTER.test(s)).length, "the stub sees the X poster start").toBe(1);
  });
});
