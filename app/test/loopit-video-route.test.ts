import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit async-churning-shannon): the /api/video route refuses cross-site
// requests and malformed input before anything is spawned, and a valid "make" does start the job.
// Child processes are stubbed: this test must never start claude or a render.

const spawned: string[] = [];
const fakeChild = () => ({
  unref() {},
  on() { return this; },
  once() { return this; },
  kill() { return true; },
  pid: 0,
  stdout: null,
  stderr: null,
  stdin: null,
});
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
const DRAFT_MD = `# LinkedIn drafts - 2026-10-01 · 2 options

## ⭐ Option 1 - build-in-public - first post   (9.0/10)
**A. Company post**
First post body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
## Option 2 - smart-ai-workflow - second post   (8.0/10)
**A. Company post**
Second post body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

let tmp: string;
type Route = { GET: (req: Request) => Promise<Response>; POST: (req: Request) => Promise<Response> };
let route: Route;

const post = (body: unknown, site: string | null = "same-origin") =>
  new Request("http://localhost/api/video", {
    method: "POST",
    headers: { "content-type": "application/json", ...(site ? { "sec-fetch-site": site } : {}) },
    body: JSON.stringify(body),
  });
const get = (qs: string) =>
  new Request(`http://localhost/api/video?${qs}`, { method: "GET", headers: { "sec-fetch-site": "same-origin" } });

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-video-route-"));
  const studio = path.join(tmp, "studio");
  fs.mkdirSync(studio, { recursive: true });
  fs.writeFileSync(path.join(studio, "CLAUDE.md"), "# studio\n");
  const fakeClaude = path.join(tmp, "fake-claude");
  fs.writeFileSync(fakeClaude, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B" },
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
      video: { studioDir: studio },
      engine: { claudeBin: fakeClaude, model: "test-model" },
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
  // Loaded at run time: a missing route answers 404, as Next does for an unknown /api path.
  const spec = "@/app/api/video/route";
  const notFound = async () => new Response(null, { status: 404 });
  try {
    route = (await import(/* @vite-ignore */ spec)) as Route;
  } catch (e) {
    if (!/Cannot find|Failed to (load|resolve)|does not exist/i.test(String(e))) throw e;
    route = { GET: notFound, POST: notFound };
  }
});

beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(path.join(tmp, ".videos"), { recursive: true, force: true });
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("/api/video", () => {
  it("refuses a cross-site POST (chat or make) with 403 and spawns nothing", async () => {
    for (const body of [
      { action: "make", draft: DRAFT, option: 1 },
      { action: "chat", draft: DRAFT, option: 1, message: "hi" },
    ]) {
      const r = await route.POST(post(body, "cross-site"));
      expect(r.status, `cross-site ${body.action} was not refused`).toBe(403);
    }
    expect(spawned, "a cross-site request spawned a process").toEqual([]);
  });

  it("refuses malformed input with 400 and spawns nothing, while a valid make starts the job", async () => {
    const badBodies: unknown[] = [
      { action: "make", draft: "../../etc/passwd", option: 1 },
      { action: "make", draft: "2026-10-01_12", option: 1 },
      { action: "make", draft: DRAFT, option: 0 },
      { action: "make", draft: DRAFT, option: 1.5 },
      { action: "make", draft: DRAFT, option: -2 },
      { action: "chat", draft: "../x", option: 1, message: "hi" },
      { action: "chat", draft: DRAFT, option: "abc", message: "hi" },
      { action: "delete-everything", draft: DRAFT, option: 1 },
      { draft: DRAFT, option: 1 },
    ];
    for (const body of badBodies) {
      const r = await route.POST(post(body));
      expect(r.status, `malformed input accepted: ${JSON.stringify(body)}`).toBe(400);
    }
    for (const qs of ["draft=..%2F..%2Fetc&option=1", `draft=${DRAFT}&option=0`, `draft=${DRAFT}&option=x`]) {
      const r = await route.GET(get(qs));
      expect(r.status, `malformed GET accepted: ${qs}`).toBe(400);
    }
    expect(spawned, "malformed input spawned a process").toEqual([]);

    // Positive control: the same path with valid input does start the video job for that option.
    const ok = await route.POST(post({ action: "make", draft: DRAFT, option: 2 }));
    expect(ok.status, "a valid make was refused").toBeLessThan(300);
    const job = spawned.find((s) => s.includes("make-video"));
    expect(job, `a valid make did not spawn make-video.mjs: ${JSON.stringify(spawned)}`).toBeTruthy();
    expect(job).toContain(DRAFT);
    expect(job).toMatch(/"--option","2"/);
  });
});
