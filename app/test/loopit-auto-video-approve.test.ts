import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit shimmying-wishing-lampson): approving a post from the board
// (`autoVideo: true`) starts the option's video when it has none, or queues it behind a running
// video job; an option that already has a `_Video:_` line, an un-approve, and "Post now" (approve
// without autoVideo) never start one. Child processes are stubbed: no claude, no render, no browser.

const spawned: string[] = [];
const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() { return true; }, pid: 0, stdout: null, stderr: null, stdin: null });
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const stub = (name: string) => (...args: unknown[]) => {
    spawned.push(`${name} ${JSON.stringify(args).slice(0, 400)}`);
    return fakeChild();
  };
  const over = { spawn: stub("spawn"), fork: stub("fork"), exec: stub("exec"), execFile: stub("execFile") };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const DRAFT = "2026-10-01_120000";
let tmp: string;
let qdir: string;
let videos: string;
let mp4: string;

const option = (n: number, topic: string, extra = "") => `## Option ${n} - build-in-public - ${topic}   (8.0/10)
**A. Company post**
Body of ${topic}.
${extra}
_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

type Handler = (req: Request) => Promise<Response>;
let POST: Handler;
const req = (body: unknown) =>
  new Request("http://localhost:3030/api/linkedin", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });
const seed = (id: string, opt: number, extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(
    path.join(qdir, `${id}.json`),
    JSON.stringify({ id, draft: DRAFT, option: opt, topic: `t${opt}`, mode: "personal", text: `Body ${opt}`, repost: "", status: "queued", createdAt: "2026-10-01T10:00:00.000Z", ...extra })
  );
const videoSpawns = () => spawned.filter((s) => s.includes("make-video"));
const spawnedFor = (opt: number) => videoSpawns().filter((s) => s.includes(DRAFT) && new RegExp(`"--option","${opt}"`).test(s));
const jobState = (opt: number): string | undefined => {
  try {
    return JSON.parse(fs.readFileSync(path.join(videos, `${DRAFT}-o${opt}.job.json`), "utf8")).state;
  } catch {
    return undefined;
  }
};

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-auto-video-"));
  qdir = path.join(tmp, ".linkedin");
  videos = path.join(tmp, ".videos");
  const studio = path.join(tmp, "studio");
  fs.mkdirSync(studio, { recursive: true });
  fs.writeFileSync(path.join(studio, "CLAUDE.md"), "# studio\n");
  const fakeClaude = path.join(tmp, "fake-claude");
  fs.writeFileSync(fakeClaude, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  mp4 = path.join(tmp, "own.mp4");
  fs.writeFileSync(mp4, Buffer.alloc(2048, 1));
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B" },
      scrub: {},
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
      video: { studioDir: studio },
      engine: { claudeBin: fakeClaude, model: "test-model" },
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.SHIPPOST_COMFY_URL = "http://comfy.invalid:8188";
  process.env.SHIPPOST_COMFY_DIR = path.join(tmp, "no-comfy-here");
  fs.writeFileSync(
    path.join(tmp, `${DRAFT}.md`),
    `# LinkedIn drafts - 2026-10-01 · 6 options\n\n` +
      option(1, "no media yet") +
      option(2, "already has a video", `\n_Video:_ ${mp4}\n`) +
      option(3, "queued behind another") +
      option(4, "added and approved") +
      option(5, "posted now") +
      option(6, "unapproved")
  );
  POST = ((await import("@/app/api/linkedin/route")) as { POST: Handler }).POST;
});

beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(qdir, { recursive: true, force: true });
  fs.mkdirSync(qdir, { recursive: true });
  fs.rmSync(videos, { recursive: true, force: true });
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("auto video on approve", () => {
  it("approving an option with no video starts its video; one with a _Video:_ line, an un-approve and an approve without autoVideo do not", async () => {
    seed("item-o2", 2);
    let r = await POST(req({ action: "approve", id: "item-o2", approved: true, autoVideo: true }));
    expect(r.status, "approve of an option with a video was refused").toBe(200);
    expect(videoSpawns(), "an option that already has a _Video:_ line got a video job").toEqual([]);

    seed("item-o6", 6, { approved: true });
    r = await POST(req({ action: "approve", id: "item-o6", approved: false, autoVideo: true }));
    expect(r.status).toBe(200);
    expect(videoSpawns(), "un-approving started a video").toEqual([]);

    seed("item-o5", 5);
    r = await POST(req({ action: "approve", id: "item-o5" }));
    expect(r.status).toBe(200);
    expect(videoSpawns(), "an approve without autoVideo (the Post now path) started a video").toEqual([]);

    // Positive control on the same path: the board's Approve on an option with no media.
    seed("item-o1", 1);
    r = await POST(req({ action: "approve", id: "item-o1", approved: true, autoVideo: true }));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(spawnedFor(1).length, `approve with autoVideo did not start make-video for option 1: ${JSON.stringify(spawned)}`).toBe(1);
    expect(j.video, "the approve response does not say the video started").toBe("started");
  });

  it("while another video job holds the lock, approving queues the video instead of spawning it", async () => {
    fs.mkdirSync(videos, { recursive: true });
    fs.writeFileSync(path.join(videos, ".lock"), "424242");
    seed("item-o3", 3);
    const r = await POST(req({ action: "approve", id: "item-o3", approved: true, autoVideo: true }));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(videoSpawns(), "a second video was spawned while one holds the lock").toEqual([]);
    expect(j.video, "the approve response does not say the video was queued").toBe("queued");
    expect(jobState(3), "the option's job file is not marked queued").toBe("queued");
  });

  it("adding with approved + autoVideo starts the video; adding with approved only (Post now) does not", async () => {
    const add = (opt: number, extra: Record<string, unknown>) =>
      POST(req({ date: DRAFT, option: opt, mode: "personal", text: `Body ${opt}`, approved: true, ...extra }));
    let r = await add(5, {});
    expect(r.status, "adding a post was refused").toBe(200);
    expect(spawned.length, "the stub saw nothing: adding should start the image renders").toBeGreaterThan(0);
    expect(videoSpawns(), "Post now (approved without autoVideo) started a video").toEqual([]);

    r = await add(4, { autoVideo: true });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(spawnedFor(4).length, `add with autoVideo did not start make-video for option 4: ${JSON.stringify(spawned)}`).toBe(1);
    expect(j.video, "the add response does not say the video started").toBe("started");
  });
});
