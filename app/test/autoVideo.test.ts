import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The board's Approve makes the post's video (POST /api/linkedin with autoVideo), queued behind a
// running job; the video chat recovers from a lost --resume session. Child processes are stubbed:
// spawn records its argv, execFile answers from `claudeAnswers` (nothing real runs).

const spawned: string[][] = [];
type Answer = { ok: true; result: string } | { ok: false };
const claudeAnswers: Answer[] = [];
const claudeCalls: string[][] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const child = { unref() {}, on() { return this; }, once() { return this; }, kill() { return true; }, pid: 0 };
  const spawn = (_cmd: string, args: string[]) => {
    spawned.push(args);
    return child;
  };
  const execFile = (_bin: string, argv: string[], _opts: unknown, cb: (e: Error | null, out?: string) => void) => {
    claudeCalls.push(argv);
    const a = claudeAnswers.shift() ?? { ok: false };
    setImmediate(() => (a.ok ? cb(null, JSON.stringify({ result: a.result })) : cb(new Error("No conversation found with session ID"))));
    return child;
  };
  const over = { spawn, execFile };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const DRAFT = "2026-12-01_120000";
let tmp: string;
let mp4: string;
const md = () => `# LinkedIn drafts - 2026-12-01 · 3 options

## Option 1 - build-in-public - first post   (9.0/10)
**A. Company post**
First post body.

_Why it works:_ test.

---
## Option 2 - build-in-public - has a video   (8.5/10)
_Video:_ ${mp4}
**A. Company post**
Second post body.

_Why it works:_ test.

---
## Option 3 - build-in-public - third post   (8.0/10)
**A. Company post**
Third post body.

_Why it works:_ test.

---
`;

type Route = { GET: (r: Request) => Promise<Response>; POST: (r: Request) => Promise<Response> };
let linkedin: Route;
let video: Route;
const post = (url: string, body: unknown) =>
  new Request(`http://localhost:3030${url}`, { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
const videosDir = () => path.join(tmp, ".videos");
const jobFile = (n: number) => path.join(videosDir(), `${DRAFT}-o${n}.job.json`);
const videoSpawns = () => spawned.filter((a) => a.some((x) => x.endsWith("make-video.mjs")));

async function addItem(option: number, extra: Record<string, unknown> = {}) {
  const r = await linkedin.POST(post("/api/linkedin", { date: DRAFT, option, mode: "personal", text: "Post text", ...extra }));
  expect(r.status).toBe(200);
  return (await r.json()) as { item: { id: string }; video: string | null };
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-autovideo-"));
  mp4 = path.join(tmp, "own.mp4");
  fs.writeFileSync(mp4, "not really a video");
  const studio = path.join(tmp, "studio");
  fs.mkdirSync(studio);
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B" },
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
      video: { studioDir: studio },
      engine: { claudeBin: path.join(tmp, "no-claude"), model: "test-model" },
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.SHIPPOST_COMFY_URL = "http://comfy.invalid:8188";
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), md());
  linkedin = (await import("@/app/api/linkedin/route")) as unknown as Route;
  video = (await import("@/app/api/video/route")) as unknown as Route;
});

beforeEach(() => {
  spawned.length = 0;
  claudeAnswers.length = 0;
  claudeCalls.length = 0;
  fs.rmSync(videosDir(), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, ".linkedin"), { recursive: true, force: true });
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("auto video on approve", () => {
  it("approve with autoVideo starts make-video for an option with no _Video:_ line", async () => {
    const { item } = await addItem(1);
    expect(videoSpawns()).toEqual([]); // adding without approval starts no video
    const r = await linkedin.POST(post("/api/linkedin", { action: "approve", id: item.id, approved: true, autoVideo: true }));
    expect(r.status).toBe(200);
    expect((await r.json()).video).toBe("started");
    const s = videoSpawns();
    expect(s).toHaveLength(1);
    expect(s[0].slice(-4)).toEqual(["--draft", DRAFT, "--option", "1"]);
    expect(JSON.parse(fs.readFileSync(jobFile(1), "utf8")).state).toBe("running");
  });

  it("queues instead of spawning while another job holds a fresh lock", async () => {
    const { item } = await addItem(3);
    fs.mkdirSync(videosDir(), { recursive: true });
    fs.writeFileSync(path.join(videosDir(), ".lock"), "12345");
    const r = await linkedin.POST(post("/api/linkedin", { action: "approve", id: item.id, approved: true, autoVideo: true }));
    expect((await r.json()).video).toBe("queued");
    expect(videoSpawns()).toEqual([]);
    expect(JSON.parse(fs.readFileSync(jobFile(3), "utf8"))).toMatchObject({ state: "queued", draft: DRAFT, option: 3 });
    // A second approve on the same option does not queue it twice.
    await linkedin.POST(post("/api/linkedin", { action: "approve", id: item.id, approved: false }));
    const again = await linkedin.POST(post("/api/linkedin", { action: "approve", id: item.id, approved: true, autoVideo: true }));
    expect((await again.json()).video).toBeNull();
  });

  it("starts nothing for an option with a _Video:_ line, for an un-approve, or without autoVideo (Post now)", async () => {
    const withVideo = await addItem(2);
    const plain = await addItem(1);
    for (const body of [
      { action: "approve", id: withVideo.item.id, approved: true, autoVideo: true },
      { action: "approve", id: plain.item.id, approved: false, autoVideo: true },
      { action: "approve", id: plain.item.id, approved: true },
    ]) {
      const r = await linkedin.POST(post("/api/linkedin", body));
      expect(r.status).toBe(200);
      expect((await r.json()).video, JSON.stringify(body)).toBeNull();
    }
    expect(videoSpawns()).toEqual([]);
    expect(fs.existsSync(jobFile(1))).toBe(false);
  });

  it("adding an approved item starts the video only with autoVideo; the image renders start either way", async () => {
    const postNow = await addItem(1, { approved: true });
    expect(postNow.video).toBeNull();
    expect(videoSpawns()).toEqual([]);
    expect(spawned.some((a) => a.some((x) => x.endsWith("render-variants.mjs")))).toBe(true);
    const approved = await addItem(3, { approved: true, autoVideo: true });
    expect(approved.video).toBe("started");
    expect(videoSpawns()[0].slice(-4)).toEqual(["--draft", DRAFT, "--option", "3"]);
  });

  it("a queued job stranded with no live lock shows failed and does not block a new start", async () => {
    const { item } = await addItem(1);
    fs.mkdirSync(videosDir(), { recursive: true });
    fs.writeFileSync(jobFile(1), JSON.stringify({ draft: DRAFT, option: 1, state: "queued", queuedAt: Date.now() - 10 * 60_000 }));
    const g = await video.GET(new Request(`http://localhost:3030/api/video?draft=${DRAFT}&option=1`));
    expect((await g.json()).job.state).toBe("failed");
    const r = await linkedin.POST(post("/api/linkedin", { action: "approve", id: item.id, approved: true, autoVideo: true }));
    expect((await r.json()).video).toBe("started");
    expect(videoSpawns()).toHaveLength(1);
  });

  it("GET /api/video without an option lists the draft's job states", async () => {
    fs.mkdirSync(videosDir(), { recursive: true });
    fs.writeFileSync(jobFile(3), JSON.stringify({ draft: DRAFT, option: 3, state: "queued", queuedAt: Date.now() }));
    fs.writeFileSync(path.join(videosDir(), "2026-11-30-o1.job.json"), JSON.stringify({ state: "done" }));
    const r = await video.GET(new Request(`http://localhost:3030/api/video?draft=${DRAFT}`));
    expect(await r.json()).toEqual({ jobs: { 3: "queued" } });
  });
});

describe("video chat recovers from a lost session", () => {
  const chatFile = () => path.join(videosDir(), `${DRAFT}-o1.chat.json`);
  const seed = () => {
    fs.mkdirSync(videosDir(), { recursive: true });
    fs.writeFileSync(
      chatFile(),
      JSON.stringify({ sessionId: "old-session", messages: [{ role: "user", text: "earlier question" }, { role: "assistant", text: "earlier answer" }] })
    );
  };
  const send = () => video.POST(post("/api/video", { action: "chat", draft: DRAFT, option: 1, message: "new question" }));

  it("retries a failed --resume once as a fresh session that carries the history", async () => {
    seed();
    claudeAnswers.push({ ok: false }, { ok: true, result: "fresh reply" });
    const r = await send();
    expect(r.status).toBe(200);
    expect(claudeCalls).toHaveLength(2);
    expect(claudeCalls[0]).toContain("--resume");
    const retry = claudeCalls[1];
    expect(retry).not.toContain("--resume");
    expect(retry).toContain("--append-system-prompt");
    const sid = retry[retry.indexOf("--session-id") + 1];
    const prompt = retry[retry.indexOf("-p") + 1];
    expect(prompt).toContain("earlier question");
    expect(prompt).toContain("earlier answer");
    expect(prompt).toContain("new question");
    const saved = JSON.parse(fs.readFileSync(chatFile(), "utf8"));
    expect(saved.sessionId).toBe(sid);
    expect(sid).not.toBe("old-session");
    expect(saved.messages.slice(-2).map((m: { text: string }) => m.text)).toEqual(["new question", "fresh reply"]);
  });

  it("answers 502 and leaves the history untouched when the fresh retry fails too", async () => {
    seed();
    const before = fs.readFileSync(chatFile(), "utf8");
    claudeAnswers.push({ ok: false }, { ok: false });
    const r = await send();
    expect(r.status).toBe(502);
    expect(claudeCalls).toHaveLength(2);
    expect(fs.readFileSync(chatFile(), "utf8")).toBe(before);
  });
});
