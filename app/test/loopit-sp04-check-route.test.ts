import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-04): POST /api/media-about {action:"check"} is the art-director check
// on a post's generated image. Claude reads the post and looks at the image file (Read on the
// visuals folder) and the route answers a verdict {ok, change}. An unusable answer is ok. The AI
// call is stubbed: it records its prompt and options and answers what the test sets, so no
// `claude -p` ever runs. Drafts live in a temp folder named by SHIPPOST_CONFIG.

const state = vi.hoisted(() => ({
  reply: "" as string,
  calls: [] as { prompt: string; opts: { readDirs?: string[] } }[],
}));
vi.mock("@/lib/claude", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    askClaude: async (prompt: string, opts: { readDirs?: string[] } = {}) => {
      state.calls.push({ prompt, opts });
      return state.reply;
    },
  };
});

const DATE = "2026-12-01_090000";
const D = "\u2014";
const DRAFT = `# LinkedIn drafts ${D} 2026-12-01

## Option 1 ${D} build-in-public ${D} the night the agent fixed my build   (9.0/10)
**A. Company post**
SENTINEL-POST-BODY: my agent fixed the build at 3am while I slept.

**B. Repost caption (your profile)**
Caption.

_Why it works:_ relatable.
_Suggested visuals:_
1. a desk at night ${D} AI prompt: "candid desk at night, laptop glow, 35mm"

---
`;

let tmp: string;
let png: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp04-route-"));
  fs.mkdirSync(path.join(tmp, ".visuals"), { recursive: true });
  fs.writeFileSync(path.join(tmp, `${DATE}.md`), DRAFT);
  png = path.join(tmp, ".visuals", `${DATE}-o1.png`);
  fs.writeFileSync(png, Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
  fs.writeFileSync(path.join(tmp, ".visuals", `${DATE}-o1.about.json`), JSON.stringify({ prompt: "SENTINEL-RENDER-PROMPT candid desk at night" }));
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T", bio: "Bio." }, brand: { name: "B" }, scrub: {}, output: { draftsDir: tmp }, app: {} }),
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  state.calls.length = 0;
  state.reply = "";
});

const check = async (headers: Record<string, string> = {}) => {
  const { POST } = await import("@/app/api/media-about/route");
  const res = await POST(
    new Request("http://localhost:3030/api/media-about", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
      body: JSON.stringify({ date: DATE, option: 1, action: "check" }),
    }),
  );
  return { status: res.status, body: (await res.json().catch(() => ({}))) as { ok?: unknown; change?: unknown; error?: unknown } };
};

describe("SP-04 POST /api/media-about action check", () => {
  it("asks Claude to look at the image file with the post, and returns a not-ok verdict with its change", async () => {
    state.reply = 'Looking at it now.\n{"ok": false, "change": "Make the coffee cup steam and the screen readable"}\nThat is all.';
    const r = await check();
    expect(r.status, `the check action did not return a verdict: ${JSON.stringify(r.body)}`).toBe(200);
    expect(r.body.ok).toBe(false);
    expect(r.body.change).toBe("Make the coffee cup steam and the screen readable");
    expect(state.calls.length, "the check did not ask Claude exactly once").toBe(1);
    const { prompt, opts } = state.calls[0];
    expect(prompt, "the check prompt does not carry the post").toContain("SENTINEL-POST-BODY");
    expect(prompt, "the check prompt does not point Claude at the image file").toContain(png);
    expect(opts.readDirs ?? [], "Claude was not allowed to Read the image's folder").toContain(path.dirname(png));
  });

  it("returns ok for an ok verdict and for an answer it cannot use", async () => {
    state.reply = '{"ok": true}';
    let r = await check();
    expect(r.status, `the check action did not return a verdict: ${JSON.stringify(r.body)}`).toBe(200);
    expect(r.body.ok).toBe(true);

    state.reply = "The image looks fine to me, honestly, nothing to add.";
    r = await check();
    expect(r.status, `an unparsable answer did not come back as an ok verdict: ${JSON.stringify(r.body)}`).toBe(200);
    expect(r.body.ok, "an unparsable answer must count as ok").toBe(true);
    expect(state.calls.length).toBe(2);
  });

  it("refuses a cross-site request without asking Claude", async () => {
    state.reply = '{"ok": false, "change": "Make it red"}';
    const r = await check({ "sec-fetch-site": "cross-site" });
    expect(r.status).toBe(403);
    expect(state.calls.length).toBe(0);
    const control = await check();
    expect(control.status, `the check action did not return a verdict: ${JSON.stringify(control.body)}`).toBe(200);
    expect(state.calls.length, "the same-origin control call did not reach the stubbed AI").toBe(1);
  });
});
