import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit shimmying-wishing-lampson): a video chat whose `--resume` turn fails is
// not stuck: the same message is retried once as a fresh session that carries the earlier
// messages, and the chat keeps the new session. A fresh session that fails still answers 502.
// node:child_process is stubbed: the fake execFile plays claude, nothing real runs.

type Call = { file: string; argv: string[] };
const calls: Call[] = [];
let failFresh = false;
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const execFile = (file: string, argv: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
    calls.push({ file, argv: [...argv] });
    setImmediate(() => {
      if (argv.includes("--resume")) cb(new Error("Command failed: No conversation found with session ID"), "", "No conversation found");
      else if (failFresh) cb(new Error("Command failed: fresh session broke"), "", "fresh session broke");
      else cb(null, JSON.stringify({ type: "result", is_error: false, result: "FRESH-REPLY here is a new concept. Which one?" }), "");
    });
    return { unref() {}, on() { return this; }, once() { return this; }, kill() { return true; }, pid: 0, stdout: null, stderr: null, stdin: null };
  };
  const stub = (name: string) => (...args: unknown[]) => {
    calls.push({ file: name, argv: [JSON.stringify(args).slice(0, 200)] });
    return { unref() {}, on() { return this; }, once() { return this; }, kill() { return true; }, pid: 0, stdout: null, stderr: null, stdin: null };
  };
  const over = { execFile, spawn: stub("spawn"), fork: stub("fork"), exec: stub("exec") };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const DRAFT = "2026-10-01_120000";
const DRAFT_MD = `# LinkedIn drafts - 2026-10-01 · 1 option

## ⭐ Option 1 - build-in-public - a post about retries   (9.0/10)
**A. Company post**
Retries are not a strategy.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;
const OLD_SESSION = "11111111-2222-4333-8444-555555555555";

let tmp: string;
let chatFile: string;
type Handler = (req: Request) => Promise<Response>;
let POST: Handler;
const chatReq = (message: string) =>
  new Request("http://localhost/api/video", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ action: "chat", draft: DRAFT, option: 1, message }),
  });
const claudeCalls = () => calls.filter((c) => c.argv.includes("-p"));

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-video-chat-"));
  const studio = path.join(tmp, "studio");
  fs.mkdirSync(studio, { recursive: true });
  fs.writeFileSync(path.join(studio, "CLAUDE.md"), "# studio\n");
  fs.writeFileSync(path.join(tmp, "fake-claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B" },
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
      video: { studioDir: studio },
      engine: { claudeBin: path.join(tmp, "fake-claude"), model: "test-model" },
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
  chatFile = path.join(tmp, ".videos", `${DRAFT}-o1.chat.json`);
  POST = ((await import("@/app/api/video/route")) as { POST: Handler }).POST;
});

beforeEach(() => {
  calls.length = 0;
  failFresh = false;
  fs.rmSync(path.join(tmp, ".videos"), { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, ".videos"), { recursive: true });
  fs.writeFileSync(
    chatFile,
    JSON.stringify({
      sessionId: OLD_SESSION,
      messages: [
        { role: "user", text: "EARLIER-USER-ASK make it punchy", at: 1 },
        { role: "assistant", text: "EARLIER-ASSISTANT-IDEA a split-screen hook", at: 2 },
      ],
    })
  );
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("video chat recovers from a dead session", () => {
  it("a failing --resume turn is retried once as a fresh session with the history, and the new session is saved", async () => {
    const r = await POST(chatReq("NEW-QUESTION shorter please"));
    const body = await r.json();
    expect(r.status, `the chat stayed stuck: ${JSON.stringify(body)}`).toBe(200);
    const cc = claudeCalls();
    expect(cc.length, "claude was not called twice (resume, then fresh)").toBe(2);
    expect(cc[0].argv, "the first try did not resume the saved session").toContain("--resume");
    const fresh = cc[1].argv;
    expect(fresh, "the retry is not a fresh session").not.toContain("--resume");
    const sid = fresh[fresh.indexOf("--session-id") + 1];
    expect(fresh.indexOf("--session-id"), "the retry has no --session-id").toBeGreaterThanOrEqual(0);
    expect(sid, "the retry reused the dead session id").not.toBe(OLD_SESSION);
    expect(fresh, "the retry has no system prompt").toContain("--append-system-prompt");
    const prompt = fresh[fresh.indexOf("-p") + 1];
    expect(prompt, "the retry lost the user's message").toContain("NEW-QUESTION");
    expect(prompt, "the retry does not carry the earlier messages").toContain("EARLIER-USER-ASK");
    expect(prompt, "the retry does not carry the earlier replies").toContain("EARLIER-ASSISTANT-IDEA");
    expect(String(body.reply), "the fresh reply was not returned").toContain("FRESH-REPLY");

    const saved = JSON.parse(fs.readFileSync(chatFile, "utf8"));
    expect(saved.sessionId, "chat.json still points at the dead session").toBe(sid);
    const texts = saved.messages.map((m: { text: string }) => m.text).join("\n");
    expect(texts).toContain("EARLIER-USER-ASK");
    expect(texts).toContain("NEW-QUESTION");
    expect(texts).toContain("FRESH-REPLY");
  });

  it("when the fresh retry fails too, the chat answers 502 and keeps its history", async () => {
    failFresh = true;
    const r = await POST(chatReq("ANOTHER-QUESTION"));
    expect(r.status).toBe(502);
    const cc = claudeCalls();
    expect(cc.length, "a failing resume was not retried as a fresh session").toBe(2);
    expect(cc[1].argv).not.toContain("--resume");
    const saved = JSON.parse(fs.readFileSync(chatFile, "utf8"));
    expect(saved.messages.length, "a failed turn changed the saved history").toBe(2);
  });
});
