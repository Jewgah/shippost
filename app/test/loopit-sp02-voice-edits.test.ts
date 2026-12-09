import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-02): every change the author makes to a post's text before publishing
// is appended to <draftsDir>/.linkedin/voice-edits.jsonl as {at, draft, option, before, after},
// and only when before and after differ.
// - a hand edit: the text sent with "add to queue" differs from the option's draft text;
// - an AI edit: the edit route rewrites the option through engine/edit.sh (driven here by a stub
//   "claude" that only swaps one sentence in the draft file: no AI is ever called).
// Child processes are stubbed except during the AI edit, where the real edit.sh must run.

const state = vi.hoisted(() => ({ spawned: [] as string[], real: false }));
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, (...a: unknown[]) => unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
  const wrap = (name: string) => (...args: unknown[]) => {
    if (state.real) return actual[name](...args);
    state.spawned.push(`${name} ${JSON.stringify(args).slice(0, 200)}`);
    return fakeChild();
  };
  const over = { spawn: wrap("spawn"), fork: wrap("fork"), exec: wrap("exec"), execFile: wrap("execFile") };
  return { ...actual, ...over, default: { ...((actual as unknown as { default: object }).default), ...over } };
});

const DRAFT = "2026-11-02_090000";
const DRAFT_MD = `# LinkedIn drafts - 2026-11-02 · 3 options

## Option 1 - build-in-public - hand edited post   (9.0/10)
**A. Company post**
First post body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
## Option 2 - build-in-public - untouched post   (8.0/10)
**A. Company post**
Second post body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
## Option 3 - smart-ai-workflow - ai edited post   (7.0/10)
**A. Company post**
Third post body before the AI.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

let tmp: string;
const editsFile = () => path.join(tmp, ".linkedin", "voice-edits.jsonl");
const edits = (): Record<string, unknown>[] => {
  if (!fs.existsSync(editsFile())) return [];
  return fs
    .readFileSync(editsFile(), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
};

type Handler = (req: Request) => Promise<Response>;
const post = (url: string, body: unknown) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify(body),
  });

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp02-edits-"));
  fs.mkdirSync(path.join(tmp, ".linkedin"), { recursive: true });
  const stub = path.join(tmp, "claude-stub.sh");
  fs.writeFileSync(
    stub,
    `#!/bin/bash\nperl -0pi -e 's/Third post body before the AI\\./Third post body, rewritten by the AI and kept./' "$SHIPPOST_EDIT_FILE"\n`
  );
  fs.chmodSync(stub, 0o755);
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B" },
      scrub: {},
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      engine: { claudeBin: stub },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.SHIPPOST_NO_NOTIFY = "1";
  process.env.SHIPPOST_COMFY_URL = "http://comfy.invalid:8188";
  process.env.SHIPPOST_COMFY_DIR = path.join(tmp, "no-comfy-here");
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("voice edits log", () => {
  it("a hand edit sent with add-to-queue appends one {at, draft, option, before, after} line; an unchanged text appends nothing", async () => {
    const { POST } = (await import("@/app/api/linkedin/route")) as { POST: Handler };
    const handText = "Shipped it at 2am, honestly.\n\nFirst post body, said my way.";
    const r1 = await POST(post("http://localhost:3030/api/linkedin", { date: DRAFT, option: 1, mode: "personal", text: handText, repost: "", comment: "", pageComment: "" }));
    expect(r1.status, "the add-to-queue request itself must still succeed").toBe(200);
    const after1 = edits();
    expect(after1.length, "a hand edit was not logged to voice-edits.jsonl").toBe(1);
    const e = after1[0];
    expect(e.draft).toBe(DRAFT);
    expect(String(e.option)).toBe("1");
    expect(typeof e.at === "string" || typeof e.at === "number", "line has no at timestamp").toBe(true);
    expect(String(e.before)).toContain("First post body.");
    expect(String(e.before)).not.toContain("said my way");
    expect(String(e.after)).toContain("Shipped it at 2am, honestly.");
    expect(String(e.after)).toContain("said my way.");

    // Neighbour state: the author queues another option without touching its text.
    const r2 = await POST(post("http://localhost:3030/api/linkedin", { date: DRAFT, option: 2, mode: "personal", text: "Second post body.", repost: "", comment: "", pageComment: "" }));
    expect(r2.status).toBe(200);
    expect(edits().length, "an unchanged text must not be logged").toBe(1);
  }, 30_000);

  it("an AI edit that changes the option's text appends one line with the text before and after the edit", async () => {
    const before = edits().length;
    const { POST } = (await import("@/app/api/edit/route")) as { POST: Handler };
    const result = path.join(tmp, ".last_generate.json");
    fs.rmSync(result, { force: true });
    state.real = true;
    try {
      const r = await POST(post("http://localhost:3030/api/edit", { date: DRAFT, option: 3, prompt: "make it punchier" }));
      expect(r.status).toBe(200);
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(result) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 100));
      await new Promise((res) => setTimeout(res, 300));
    } finally {
      state.real = false;
    }
    // Positive control: the stubbed edit really ran and changed the draft.
    expect(JSON.parse(fs.readFileSync(result, "utf8")).ok, "the stub edit run did not succeed").toBe(true);
    expect(fs.readFileSync(path.join(tmp, `${DRAFT}.md`), "utf8")).toContain("rewritten by the AI and kept");
    const added = edits().slice(before);
    expect(added.length, "a kept AI edit was not logged to voice-edits.jsonl").toBe(1);
    expect(added[0].draft).toBe(DRAFT);
    expect(String(added[0].option)).toBe("3");
    expect(String(added[0].before)).toContain("Third post body before the AI.");
    expect(String(added[0].after)).toContain("Third post body, rewritten by the AI and kept.");
  }, 40_000);
});
