import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// /api/queue (Facebook, Instagram, Reddit), the channel paths and the engine env of /api/generate.
// Every spawn is recorded and nothing runs. HOME and the drafts dir are temp folders.
const spawned: { args: string[]; env: Record<string, string> }[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as typeof import("node:child_process");
  const spawn = vi.fn((_cmd: string, args: string[], opts?: { env?: Record<string, string> }) => {
    spawned.push({ args, env: opts?.env ?? {} });
    return { unref() {}, on() { return this; } };
  });
  return { ...actual, spawn, default: { ...(actual as unknown as { default: object }).default, spawn } };
});

const DRAFT = "2026-12-10_120000";
const md = (topic: string, video = "") => `# drafts

## Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
A post about ${topic}.
${video ? `\n_Video:_ ${video}\n` : ""}
_Why it works:_ test.
`;

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const ACME = "acme";
const cookie = { cookie: `shippost-brand=${ACME}` };

const post = (body: unknown, headers: Record<string, string> = {}, qs = "") =>
  new Request(`http://localhost/api/queue${qs}`, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body),
  });
const get = (qs: string, headers: Record<string, string> = {}) => new Request(`http://localhost/api/queue${qs}`, { headers });
const queueDir = (c: string, brand?: string) => (brand ? path.join(tmp, "brands", brand, c, ".queue") : path.join(tmp, c, ".queue"));
const files = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const route = () => import("@/app/api/queue/route");
const add = async (c: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  (await route()).POST(post({ channel: c, date: DRAFT, option: 1, text: "A post.", ...extra }, headers));

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-chq-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.HOME = home;
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] })
  );
  for (const c of ["facebook", "instagram", "reddit", "x"]) {
    fs.mkdirSync(path.join(tmp, c), { recursive: true });
    fs.writeFileSync(path.join(tmp, c, `${DRAFT}.md`), md(`${c} topic`));
  }
  // Acme's own facebook draft under another id, so a main-project id is absent for it.
  fs.mkdirSync(path.join(tmp, "brands", ACME, "facebook"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "brands", ACME, "facebook", "2026-12-11_090000.md"), md("acme topic"));
});
afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  spawned.length = 0;
  for (const c of ["facebook", "instagram", "reddit", "x"]) {
    fs.rmSync(queueDir(c), { recursive: true, force: true });
    fs.rmSync(path.join(tmp, c, ".visuals"), { recursive: true, force: true });
  }
  for (const d of ["facebook/.queue", "facebook/.visuals"]) fs.rmSync(path.join(tmp, "brands", ACME, d), { recursive: true, force: true });
  fs.rmSync(path.join(home, ".shippost", "keys"), { recursive: true, force: true });
});

describe("channel paths", () => {
  it("the main project keeps each new channel in its own folder, x stays in x/, linkedin in the root", async () => {
    const { channelPaths } = await import("@/lib/channel");
    expect(channelPaths("facebook").dir).toBe(path.join(tmp, "facebook"));
    expect(channelPaths("reddit").picks).toBe(path.join(tmp, "reddit", ".picks.jsonl"));
    expect(channelPaths("x").dir).toBe(path.join(tmp, "x"));
    expect(channelPaths("linkedin").dir).toBe(tmp);
    expect(channelPaths("instagram", ACME).dir).toBe(path.join(tmp, "brands", ACME, "instagram"));
  });
});

describe("/api/queue add and list", () => {
  it("adds a queued item from the channel's own draft and lists it, with hasKeys false and nothing spawned", async () => {
    const res = await add("facebook");
    expect(res.status).toBe(200);
    expect(files(queueDir("facebook"))).toHaveLength(1);
    const list = await (await (await route()).GET(get("?channel=facebook"))).json();
    expect(list.hasKeys).toBe(false);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ channel: "facebook", status: "queued", draft: DRAFT, option: 1, media: false });
    expect(spawned).toHaveLength(0);
  });

  it("takes the channel from the query string too, and refuses a mismatch and an unknown channel", async () => {
    const { POST } = await route();
    expect((await POST(post({ date: DRAFT, option: 1, text: "A post." }, {}, "?channel=reddit"))).status).toBe(200);
    expect(files(queueDir("reddit"))).toHaveLength(1);
    expect((await POST(post({ channel: "facebook", date: DRAFT, option: 1, text: "A post." }, {}, "?channel=reddit"))).status).toBe(400);
    for (const c of ["x", "linkedin", "snapchat"]) expect((await add(c)).status, c).toBe(400);
    expect((await (await route()).GET(get("?channel=snapchat"))).status).toBe(400);
  });

  it("stores the option's topic as the Reddit title", async () => {
    const j = await (await add("reddit")).json();
    expect(j.item.title).toBe("reddit topic");
  });

  it("refuses a text over the table's max and an Instagram post with 31 hashtags, writing nothing", async () => {
    expect((await add("facebook", { text: "a".repeat(63207) })).status).toBe(400);
    expect((await add("instagram", { text: "b".repeat(2201) })).status).toBe(400);
    expect((await add("reddit", { text: "c".repeat(40001) })).status).toBe(400);
    const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ");
    expect((await add("instagram", { text: tags })).status).toBe(400);
    for (const c of ["facebook", "instagram", "reddit"]) expect(files(queueDir(c)), c).toHaveLength(0);
  });

  it("refuses a missing option and a draft of another channel, and a cross-site call, writing nothing", async () => {
    expect((await add("facebook", { option: 2 })).status).toBe(404);
    fs.writeFileSync(path.join(tmp, "x", "2026-12-09_100000.md"), md("x only"));
    expect((await add("facebook", { date: "2026-12-09_100000" })).status).toBe(404);
    expect((await add("facebook", {}, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(files(queueDir("facebook"))).toHaveLength(0);
  });

  it("keeps each channel's items to its own queue", async () => {
    await add("facebook");
    await add("instagram");
    const { GET } = await route();
    const fb = await (await GET(get("?channel=facebook"))).json();
    const ig = await (await GET(get("?channel=instagram"))).json();
    const rd = await (await GET(get("?channel=reddit"))).json();
    expect(fb.items.map((i: { channel: string }) => i.channel)).toEqual(["facebook"]);
    expect(ig.items.map((i: { channel: string }) => i.channel)).toEqual(["instagram"]);
    expect(rd.items).toEqual([]);
  });
});

describe("/api/queue approve and trigger", () => {
  const approve = async (c: string, id: string, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
    (await route()).POST(post({ channel: c, action: "approve", id, ...extra }, headers));
  const readItem = (c: string, id: string, brand?: string) => JSON.parse(fs.readFileSync(path.join(queueDir(c, brand), `${id}.json`), "utf8"));

  it("approves a text-only Facebook item without keys; trigger is a 409 that leaves it queued and starts nothing", async () => {
    const { item } = await (await add("facebook")).json();
    expect((await approve("facebook", item.id)).status).toBe(200);
    expect(readItem("facebook", item.id)).toMatchObject({ approved: true, status: "queued" });
    const t = await (await route()).POST(post({ channel: "facebook", action: "trigger", id: item.id }));
    expect(t.status).toBe(409);
    expect((await t.json()).error).toMatch(/not connected/);
    expect(readItem("facebook", item.id)).toMatchObject({ approved: true, status: "queued" });
    expect(spawned).toHaveLength(0);
  });

  it("with a keys file: hasKeys is true, and trigger on an item not approved is a 409, nothing spawned", async () => {
    const { item } = await (await add("facebook")).json();
    fs.mkdirSync(path.join(home, ".shippost", "keys", "main"), { recursive: true });
    fs.writeFileSync(path.join(home, ".shippost", "keys", "main", "facebook.json"), "{}");
    expect((await (await (await route()).GET(get("?channel=facebook"))).json()).hasKeys).toBe(true);
    const t = await (await route()).POST(post({ channel: "facebook", action: "trigger", id: item.id }));
    expect(t.status).toBe(409);
    expect((await t.json()).error).toMatch(/approve this post/);
    expect(readItem("facebook", item.id).status).toBe("queued");
    expect(spawned).toHaveLength(0);
  });

  describe("Facebook trigger starts the poster", () => {
    const TOKEN = "EAA-fake-page-token-main";
    const keysFile = (brand: string) => path.join(home, ".shippost", "keys", brand, "facebook.json");
    const writeKeys = (brand: string, token: string) => {
      fs.mkdirSync(path.dirname(keysFile(brand)), { recursive: true });
      fs.writeFileSync(keysFile(brand), JSON.stringify({ pageId: "100000000000001", pageToken: token }));
    };
    afterEach(() => {
      for (const b of ["main", ACME]) fs.rmSync(keysFile(b), { force: true });
      fs.rmSync(queueDir("facebook", ACME), { recursive: true, force: true });
    });
    const poster = () => spawned.filter((s) => s.args.some((a) => a.endsWith("fb-post.mjs")));

    it("main project, approved, own keys: spawns fb-post.mjs --job <id> with no --brand; the answers never hold the token", async () => {
      writeKeys("main", TOKEN);
      const { item } = await (await add("facebook")).json();
      await approve("facebook", item.id);
      const t = await (await route()).POST(post({ channel: "facebook", action: "trigger", id: item.id, image: null }));
      const body = await t.text();
      expect(t.status).toBe(200);
      expect(poster()).toHaveLength(1);
      const args = poster()[0].args;
      expect(args.slice(args.findIndex((a) => a.endsWith("fb-post.mjs")) + 1)).toEqual(["--job", item.id]);
      const list = await (await (await route()).GET(get("?channel=facebook"))).text();
      expect(body + list).not.toContain(TOKEN);
    });

    it("another project gets --brand <id>; the main project's keys never stand in for it", async () => {
      writeKeys("main", TOKEN);
      const { item } = await (await add("facebook", { date: "2026-12-11_090000" }, cookie)).json();
      await approve("facebook", item.id, cookie);
      const refused = await (await route()).POST(post({ channel: "facebook", action: "trigger", id: item.id }, cookie));
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toMatch(/not connected/);
      expect(poster()).toHaveLength(0);
      writeKeys(ACME, "EAA-fake-page-token-acme");
      const ok = await (await route()).POST(post({ channel: "facebook", action: "trigger", id: item.id }, cookie));
      expect(ok.status).toBe(200);
      const args = poster()[0].args;
      expect(args.slice(args.findIndex((a) => a.endsWith("fb-post.mjs")) + 1)).toEqual(["--job", item.id, "--brand", ACME]);
    });

    it("a failed item is refused by trigger, and requeue puts it back queued and approved", async () => {
      writeKeys("main", TOKEN);
      const { item } = await (await add("facebook")).json();
      await approve("facebook", item.id);
      const file = path.join(queueDir("facebook"), `${item.id}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...readItem("facebook", item.id), status: "failed", error: "x: check the Page before retrying" }));
      expect((await (await route()).POST(post({ channel: "facebook", action: "trigger", id: item.id }))).status).toBe(409);
      expect(poster()).toHaveLength(0);
      expect((await (await route()).POST(post({ channel: "facebook", action: "requeue", id: item.id }))).status).toBe(200);
      expect(readItem("facebook", item.id)).toMatchObject({ status: "queued", approved: true });
      expect(readItem("facebook", item.id).error).toBeUndefined();
    });

    it("a 'posting' item whose run died is listed failed with the hint; with a fresh lock it stays posting and trigger is a 409", async () => {
      writeKeys("main", TOKEN);
      const { item } = await (await add("facebook")).json();
      await approve("facebook", item.id);
      const { item: other } = await (await add("facebook")).json();
      await approve("facebook", other.id);
      const file = path.join(queueDir("facebook"), `${item.id}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...readItem("facebook", item.id), status: "posting" }));
      const lock = path.join(queueDir("facebook"), ".lock");
      fs.writeFileSync(lock, "1");
      const live = (await (await (await route()).GET(get("?channel=facebook"))).json()).items.find((i: { id: string }) => i.id === item.id);
      expect(live.status).toBe("posting");
      expect((await (await route()).POST(post({ channel: "facebook", action: "trigger", id: other.id }))).status).toBe(409);
      expect(poster()).toHaveLength(0);
      fs.rmSync(lock);
      const dead = (await (await (await route()).GET(get("?channel=facebook"))).json()).items.find((i: { id: string }) => i.id === item.id);
      expect(dead.status).toBe("failed");
      expect(dead.error).toContain("check the Page before retrying");
      expect(readItem("facebook", item.id).status).toBe("failed");
    });

    it("an Instagram item that is not approved is refused with keys present, and no poster starts", async () => {
      writeKeys("main", TOKEN);
      fs.writeFileSync(path.join(home, ".shippost", "keys", "main", "instagram.json"), "{}");
      const { item } = await (await add("instagram")).json();
      const t = await (await route()).POST(post({ channel: "instagram", action: "trigger", id: item.id }));
      expect(t.status).toBe(409);
      expect(spawned).toHaveLength(0);
      fs.rmSync(path.join(home, ".shippost", "keys", "main", "instagram.json"));
    });
  });

  describe("Instagram trigger starts ig-post.mjs", () => {
    const IG_TOKEN = "IGQ-fake-token-main";
    const keysFile = (brand: string, c = "instagram") => path.join(home, ".shippost", "keys", brand, `${c}.json`);
    const writeIgKeys = (brand: string, c = "instagram") => {
      fs.mkdirSync(path.dirname(keysFile(brand)), { recursive: true });
      fs.writeFileSync(keysFile(brand, c), JSON.stringify(c === "instagram" ? { igUserId: "17840000000000001", accessToken: IG_TOKEN } : { pageId: "1", pageToken: IG_TOKEN }));
    };
    afterEach(() => {
      for (const b of ["main", ACME]) for (const c of ["instagram", "facebook"]) fs.rmSync(keysFile(b, c), { force: true });
      fs.rmSync(queueDir("instagram", ACME), { recursive: true, force: true });
    });
    const igRuns = () => spawned.filter((s) => s.args.some((a) => a.endsWith("ig-post.mjs")));
    const putItem = (id: string, extra: Record<string, unknown>, brand?: string) => {
      fs.mkdirSync(queueDir("instagram", brand), { recursive: true });
      fs.writeFileSync(
        path.join(queueDir("instagram", brand), `${id}.json`),
        JSON.stringify({ id, channel: "instagram", draft: DRAFT, option: 1, topic: "t", mode: "personal", text: "A post.", repost: "", status: "queued", createdAt: "2026-12-10T12:00:00Z", ...extra })
      );
    };
    const readIg = (id: string, brand?: string) => JSON.parse(fs.readFileSync(path.join(queueDir("instagram", brand), `${id}.json`), "utf8"));
    const JPEGS = ["https://cdn.example.com/a.jpg", "https://cdn.example.com/b.jpeg"];

    it("main project, approved, own instagram.json: spawns ig-post.mjs --job <id>, the carousel list kept; no answer holds the token", async () => {
      writeIgKeys("main");
      putItem("ig-1", { approved: true, asset: JPEGS });
      const t = await (await route()).POST(post({ channel: "instagram", action: "trigger", id: "ig-1" }));
      const body = await t.text();
      expect(t.status, body).toBe(200);
      expect(igRuns()).toHaveLength(1);
      const args = igRuns()[0].args;
      expect(args.slice(args.findIndex((a) => a.endsWith("ig-post.mjs")) + 1)).toEqual(["--job", "ig-1"]);
      expect(spawned.filter((s) => s.args.some((a) => a.endsWith("fb-post.mjs")))).toHaveLength(0);
      expect(readIg("ig-1").asset).toEqual(JPEGS);
      const list = await (await (await route()).GET(get("?channel=instagram"))).text();
      expect(body + list).not.toContain(IG_TOKEN);
    });

    it("another project gets --brand <id>; its facebook.json alone, or the main project's instagram.json, never counts", async () => {
      writeIgKeys(ACME, "facebook");
      writeIgKeys("main");
      putItem("ig-2", { approved: true, asset: JPEGS[0] }, ACME);
      const refused = await (await route()).POST(post({ channel: "instagram", action: "trigger", id: "ig-2" }, cookie));
      expect(refused.status).toBe(409);
      expect(igRuns()).toHaveLength(0);
      expect(readIg("ig-2", ACME)).toMatchObject({ status: "queued", approved: true });
      writeIgKeys(ACME);
      const ok = await (await route()).POST(post({ channel: "instagram", action: "trigger", id: "ig-2" }, cookie));
      expect(ok.status).toBe(200);
      const args = igRuns()[0].args;
      expect(args.slice(args.findIndex((a) => a.endsWith("ig-post.mjs")) + 1)).toEqual(["--job", "ig-2", "--brand", ACME]);
    });

    it("the main project with only another project's instagram.json is refused", async () => {
      writeIgKeys(ACME);
      putItem("ig-3", { approved: true, asset: JPEGS[0] });
      expect((await (await route()).POST(post({ channel: "instagram", action: "trigger", id: "ig-3" }))).status).toBe(409);
      expect(igRuns()).toHaveLength(0);
      expect(readIg("ig-3").status).toBe("queued");
    });

    it("requeue puts a failed Instagram item back queued and approved, error cleared, nothing started", async () => {
      writeIgKeys("main");
      putItem("ig-4", { approved: true, status: "failed", error: "x: check the account before retrying" });
      const r = await (await route()).POST(post({ channel: "instagram", action: "requeue", id: "ig-4" }));
      expect(r.status).toBe(200);
      expect(readIg("ig-4")).toMatchObject({ status: "queued", approved: true });
      expect(readIg("ig-4").error).toBeUndefined();
      expect(spawned).toHaveLength(0);
    });

    it("a 'posting' Instagram item with no live run is listed failed, on disk too, with the account hint; a fresh lock keeps it posting", async () => {
      putItem("ig-5", { approved: true, status: "posting" });
      const lock = path.join(queueDir("instagram"), ".lock");
      fs.writeFileSync(lock, "1");
      const live = (await (await (await route()).GET(get("?channel=instagram"))).json()).items.find((i: { id: string }) => i.id === "ig-5");
      expect(live.status).toBe("posting");
      fs.rmSync(lock);
      const dead = (await (await (await route()).GET(get("?channel=instagram"))).json()).items.find((i: { id: string }) => i.id === "ig-5");
      expect(dead.status).toBe("failed");
      expect(dead.error).toContain("check the account before retrying");
      expect(readIg("ig-5").status).toBe("failed");
    });
  });

  it("refuses to approve an Instagram item with no image or video, and the item stays queued and unapproved", async () => {
    const { item } = await (await add("instagram")).json();
    const res = await approve("instagram", item.id);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/image or a video/);
    expect(readItem("instagram", item.id)).toMatchObject({ status: "queued" });
    expect(readItem("instagram", item.id).approved).toBeUndefined();
  });

  it("refuses an Instagram item whose only image is a local candidate (Instagram is never sent one), and approves it once its asset is a public JPEG address", async () => {
    const { item } = await (await add("instagram")).json();
    fs.mkdirSync(path.join(tmp, "instagram", ".visuals"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "instagram", ".visuals", `${item.id}-v1.png`), "png");
    const res = await approve("instagram", item.id);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/public https \.jpg address/);
    expect(readItem("instagram", item.id).approved).toBeUndefined();
    const file = path.join(queueDir("instagram"), `${item.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...readItem("instagram", item.id), asset: "https://cdn.acme.example/launch.jpg" }));
    expect((await approve("instagram", item.id)).status).toBe(200);
    expect(readItem("instagram", item.id).approved).toBe(true);
  });

  it("approves an Instagram item whose option declares the author's own video, and refuses again once that file is gone", async () => {
    const video = path.join(tmp, "clip.mp4");
    fs.writeFileSync(video, "mp4");
    fs.writeFileSync(path.join(tmp, "instagram", "2026-12-08_100000.md"), md("with video", video));
    const { item } = await (await add("instagram", { date: "2026-12-08_100000" })).json();
    expect(item.attachVideo).toBe(video);
    expect((await approve("instagram", item.id)).status).toBe(200);
    expect((await approve("instagram", item.id, {}, { approved: false })).status).toBe(200);
    fs.rmSync(video);
    expect((await approve("instagram", item.id)).status).toBe(400);
  });

  it("approves once a _Video:_ line is added to the option after queueing", async () => {
    fs.writeFileSync(path.join(tmp, "instagram", "2026-12-07_100000.md"), md("late video"));
    const { item } = await (await add("instagram", { date: "2026-12-07_100000" })).json();
    expect((await approve("instagram", item.id)).status).toBe(400);
    const video = path.join(tmp, "late.mp4");
    fs.writeFileSync(video, "mp4");
    fs.writeFileSync(path.join(tmp, "instagram", "2026-12-07_100000.md"), md("late video", video));
    expect((await approve("instagram", item.id)).status).toBe(200);
    expect(readItem("instagram", item.id)).toMatchObject({ approved: true, attachVideo: video });
  });

  it("never lets a new-channel item reach the LinkedIn or X queues, for the main project or another one", async () => {
    const { listQueue } = await import("@/lib/linkedinQueue");
    for (const c of ["facebook", "instagram", "reddit"]) {
      fs.mkdirSync(path.join(tmp, "brands", ACME, c), { recursive: true });
      fs.writeFileSync(path.join(tmp, "brands", ACME, c, "2026-12-11_090000.md"), md(`acme ${c}`));
      for (const [headers, date, brand] of [[{}, DRAFT, undefined], [cookie, "2026-12-11_090000", ACME]] as const) {
        const { item } = await (await add(c, { date }, headers)).json();
        if (c === "instagram") {
          // Instagram media: a public JPEG address (a local candidate image is never sent to Instagram).
          const f = path.join(queueDir(c, brand), `${item.id}.json`);
          fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), asset: "https://cdn.acme.example/a.jpg" }));
        }
        expect((await approve(c, item.id, headers)).status, `${c} ${brand ?? "main"}`).toBe(200);
      }
    }
    expect(listQueue("linkedin")).toEqual([]);
    expect(listQueue("x")).toEqual([]);
    expect(listQueue("linkedin", ACME)).toEqual([]);
    expect(listQueue("x", ACME)).toEqual([]);
    expect(fs.existsSync(path.join(tmp, ".linkedin"))).toBe(false);
    expect(files(path.join(tmp, "x", ".queue"))).toHaveLength(0);
    for (const c of ["facebook", "instagram", "reddit"]) {
      expect(files(queueDir(c)), c).toHaveLength(1);
      expect(files(queueDir(c, ACME)), `${c} acme`).toHaveLength(1);
    }
    for (const c of ["instagram", "reddit"]) fs.rmSync(path.join(tmp, "brands", ACME, c), { recursive: true, force: true });
  });

  it("another project adds, lists and approves its own items; the main project neither lists nor approves them", async () => {
    expect((await add("facebook", {}, cookie)).status).toBe(404); // a main-project draft id
    const res = await add("facebook", { date: "2026-12-11_090000" }, cookie);
    expect(res.status).toBe(200);
    const { item } = await res.json();
    expect(files(queueDir("facebook", ACME))).toHaveLength(1);
    expect(files(queueDir("facebook"))).toHaveLength(0);
    const { GET } = await route();
    expect((await (await GET(get("?channel=facebook", cookie))).json()).items).toHaveLength(1);
    expect((await (await GET(get("?channel=facebook"))).json()).items).toHaveLength(0);
    expect((await approve("facebook", item.id)).status).toBe(404);
    expect((await approve("facebook", item.id, cookie)).status).toBe(200);
    expect(readItem("facebook", item.id, ACME).approved).toBe(true);
  });

  it("removes a queued item, only in its own channel", async () => {
    const { item } = await (await add("reddit")).json();
    const { DELETE } = await route();
    const del = (c: string) => new Request(`http://localhost/api/queue?channel=${c}&id=${item.id}`, { method: "DELETE" });
    expect((await DELETE(del("facebook"))).status).toBe(404);
    expect((await DELETE(del("reddit"))).status).toBe(200);
    expect(files(queueDir("reddit"))).toHaveLength(0);
  });
});

describe("/api/generate on a new channel", () => {
  it("starts generate.sh once with SHIPPOST_CHANNEL and the channel's rules, no brand dir for the main project", async () => {
    fs.rmSync(path.join(tmp, ".generating"), { force: true });
    const { POST } = await import("@/app/api/generate/route");
    const res = await POST(new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ channel: "instagram" }) }));
    expect((await res.json()).started).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args[0]).toMatch(/engine\/generate\.sh$/);
    expect(spawned[0].env.SHIPPOST_CHANNEL).toBe("instagram");
    expect(spawned[0].env.SHIPPOST_CHANNEL_RULES).toMatch(/2200/);
    expect(spawned[0].env.SHIPPOST_BRAND_DIR).toBeUndefined();
    fs.rmSync(path.join(tmp, ".generating"), { force: true });
  });
});
