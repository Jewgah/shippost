import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// TikTok on /api/queue: a video is required at approval, and an approved item is marked as posted
// by hand ("posted" action), which writes ONE ledger line. Every spawn is recorded and nothing
// runs; fetch is a spy that fails: no request may leave the server. HOME and the drafts dir are temp.
const spawned: string[][] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as typeof import("node:child_process");
  const spawn = vi.fn((_cmd: string, args: string[]) => {
    spawned.push(args);
    return { unref() {}, on() { return this; } };
  });
  return { ...actual, spawn, default: { ...(actual as unknown as { default: object }).default, spawn } };
});

const DRAFT = "2026-12-10_120000";
const md = (topic: string, video = "") => `# drafts

## Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
A caption about ${topic}.
${video ? `\n_Video:_ ${video}\n` : ""}
_Why it works:_ test.
`;

let tmp: string;
let home: string;
let video: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const ACME = "acme";
const acmeCookie = { cookie: `shippost-brand=${ACME}` };
const fetchSpy = vi.fn(async () => {
  throw new Error("no request may leave the server");
});
const realFetch = globalThis.fetch;

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/queue", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body),
  });
const route = () => import("@/app/api/queue/route");
const acmeDir = () => path.join(tmp, "brands", ACME, "tiktok");
const ledger = () => {
  const f = path.join(tmp, "ledger.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const call = async (body: Record<string, unknown>, headers: Record<string, string> = acmeCookie) =>
  (await route()).POST(post({ channel: "tiktok", ...body }, headers));
const addItem = async (headers: Record<string, string> = acmeCookie) => {
  const r = await call({ date: DRAFT, option: 1, text: "A caption." }, headers);
  expect(r.status).toBe(200);
  return (await r.json()).item.id as string;
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-tt-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main" },
        { id: ACME, name: "Acme", kind: "product", accounts: { tiktok: { handle: "acme.app", created: true } } },
      ],
    })
  );
  video = path.join(tmp, "clip.mp4");
  fs.writeFileSync(video, "not really a video, but not empty");
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  spawned.length = 0;
  fetchSpy.mockClear();
  fs.rmSync(path.join(tmp, "brands"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "tiktok"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "ledger.jsonl"), { force: true });
  fs.mkdirSync(acmeDir(), { recursive: true });
  fs.writeFileSync(path.join(acmeDir(), `${DRAFT}.md`), md("acme topic"));
});
afterEach(() => {
  expect(spawned, "nothing is started").toHaveLength(0);
  expect(fetchSpy, "no request leaves the server").not.toHaveBeenCalled();
});

describe("TikTok approval", () => {
  it("refuses an item with no video, naming TikTok and the video, then approves once a _Video:_ line is added", async () => {
    const id = await addItem();
    const refused = await call({ action: "approve", id });
    expect(refused.status).toBe(400);
    const err = (await refused.json()).error as string;
    expect(err).toMatch(/TikTok/);
    expect(err).toMatch(/video/);
    fs.writeFileSync(path.join(acmeDir(), `${DRAFT}.md`), md("acme topic", video));
    const ok = await call({ action: "approve", id });
    expect(ok.status).toBe(200);
    expect((await ok.json()).item).toMatchObject({ approved: true, attachVideo: video });
  });

  it("does not count an image candidate as TikTok media (video only)", async () => {
    const id = await addItem();
    fs.mkdirSync(path.join(acmeDir(), ".visuals"), { recursive: true });
    fs.writeFileSync(path.join(acmeDir(), ".visuals", `${id}-v1.png`), "png");
    expect((await call({ action: "approve", id })).status).toBe(400);
    fs.writeFileSync(path.join(acmeDir(), ".visuals", `${id}-v4.mp4`), "mp4");
    expect((await call({ action: "approve", id })).status).toBe(200);
  });
});

describe("TikTok posted by hand", () => {
  const approved = async () => {
    fs.writeFileSync(path.join(acmeDir(), `${DRAFT}.md`), md("acme topic", video));
    const id = await addItem();
    expect((await call({ action: "approve", id })).status).toBe(200);
    return id;
  };
  const URL_OK = "https://www.tiktok.com/@acme.app/video/123";

  it("refuses an item that is not approved, and writes no ledger line", async () => {
    const id = await addItem();
    expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(409);
    expect(ledger()).toHaveLength(0);
  });

  it("needs an http(s) address", async () => {
    const id = await approved();
    for (const url of [undefined, "", "not a url", "javascript:alert(1)", "ftp://acme.example/v", "https://user:pw@acme.example/v"])
      expect((await call({ action: "posted", id, url })).status, String(url)).toBe(400);
    expect(ledger()).toHaveLength(0);
  });

  it("is a 403 cross-site and a 404 for another project's item", async () => {
    const id = await approved();
    expect((await call({ action: "posted", id, url: URL_OK }, { ...acmeCookie, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call({ action: "posted", id, url: URL_OK }, {})).status).toBe(404); // the main project
    expect(ledger()).toHaveLength(0);
  });

  it("marks the item posted and writes exactly one ledger line; marking it again adds nothing", async () => {
    const id = await approved();
    const res = await call({ action: "posted", id, url: URL_OK });
    expect(res.status).toBe(200);
    expect((await res.json()).item).toMatchObject({ status: "posted", url: URL_OK });
    const lines = ledger();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ brand: ACME, channel: "tiktok", account: "acme.app", url: URL_OK, draft: DRAFT, option: 1, kind: "video", postId: "123", cost: null });
    expect(typeof lines[0].at).toBe("string");
    expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(409);
    expect(ledger()).toHaveLength(1);
    // And GET lists it as posted.
    const list = await (await route()).GET(new Request("http://localhost/api/queue?channel=tiktok", { headers: acmeCookie }));
    expect((await list.json()).items[0]).toMatchObject({ id, status: "posted" });
  });

  it("after an earlier 'I posted this' of the same option, the line with the address wins in the ledger", async () => {
    fs.writeFileSync(
      path.join(tmp, "ledger.jsonl"),
      JSON.stringify({ at: "2026-12-10T10:00:00.000Z", brand: ACME, channel: "tiktok", account: "acme.app", postId: "", url: "", draft: DRAFT, option: 1, kind: "text", cost: null }) + "\n"
    );
    const id = await approved();
    expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(200);
    const { readLedger } = await import("@/lib/ledger");
    const read = readLedger(tmp);
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ url: URL_OK, kind: "video", postId: "123" });
  });

  it("records the pick, like 'I posted this', so the tab's posted badge follows", async () => {
    const id = await approved();
    expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(200);
    const picks = fs.readFileSync(path.join(acmeDir(), ".picks.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(picks).toEqual([expect.objectContaining({ date: DRAFT, option: 1 })]);
  });

  it("a picks log that cannot be written never fails a mark the ledger already holds", async () => {
    const id = await approved();
    fs.mkdirSync(path.join(acmeDir(), ".picks.jsonl")); // a folder where the file should be
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(ledger()).toHaveLength(1);
  });

  it("a ledger that cannot be written is a 500 and leaves the item approved, so the mark can be retried", async () => {
    const id = await approved();
    fs.mkdirSync(path.join(tmp, "ledger.jsonl")); // a folder where the file should be
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(500);
    } finally {
      spy.mockRestore();
      fs.rmSync(path.join(tmp, "ledger.jsonl"), { recursive: true, force: true });
    }
    const item = JSON.parse(fs.readFileSync(path.join(acmeDir(), ".queue", `${id}.json`), "utf8"));
    expect(item).toMatchObject({ status: "queued", approved: true });
    expect((await call({ action: "posted", id, url: URL_OK })).status).toBe(200);
    expect(ledger()).toHaveLength(1);
  });

  it("is TikTok only: the other queue channels refuse it", async () => {
    expect((await (await route()).POST(post({ channel: "facebook", action: "posted", id: "x-1", url: URL_OK }, acmeCookie))).status).toBe(400);
  });
});
