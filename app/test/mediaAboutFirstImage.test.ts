import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// POST /api/media-about {instruction} on a post with NO media yet: the author's words shape the
// first image (the board's Edit box, "Make the media"). The AI call is stubbed, nothing renders.

const state = vi.hoisted(() => ({ reply: "", prompts: [] as string[] }));
vi.mock("@/lib/claude", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  askClaude: async (prompt: string) => {
    state.prompts.push(prompt);
    return state.reply;
  },
}));

const DATE = "2026-12-02_090000";
const D = "\u2014";
const DRAFT = `# LinkedIn drafts ${D} 2026-12-02

## Option 1 ${D} build-in-public ${D} shipping with three kids   (9.0/10)
**A. Company post**
SENTINEL-POST-BODY about shipping.

_Why it works:_ honest.
_Suggested visuals:_
1. a desk at night ${D} AI prompt: "SENTINEL-BASE-PROMPT desk at night, 35mm"

---
`;

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-first-image-"));
  fs.writeFileSync(path.join(tmp, `${DATE}.md`), DRAFT);
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ author: { name: "T", bio: "Bio." }, brand: { name: "B" }, scrub: {}, output: { draftsDir: tmp }, app: {} }));
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ask = async (body: Record<string, unknown>) => {
  const { POST } = await import("@/app/api/media-about/route");
  return POST(
    new Request("http://localhost:3030/api/media-about", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ date: DATE, ...body }),
    }),
  );
};

describe("media-about: an instruction on a post with no media", () => {
  it("answers an image prompt built from the post's own base prompt and the author's words", async () => {
    state.reply = "a messy desk at night with toys on the floor, 35mm";
    const r = await ask({ option: 1, instruction: "add kids toys on the floor" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ kind: "image", prompt: "a messy desk at night with toys on the floor, 35mm" });
    expect(state.prompts[0]).toContain("SENTINEL-BASE-PROMPT");
    expect(state.prompts[0]).toContain("add kids toys on the floor");
    expect(fs.existsSync(path.join(tmp, ".visuals"))).toBe(false); // nothing rendered or written here
  });
  it("still refuses an option that does not exist, and an empty instruction", async () => {
    expect((await ask({ option: 7, instruction: "anything" })).status).toBe(404);
    expect((await ask({ option: 1, instruction: "  " })).status).toBe(400);
  });
});
