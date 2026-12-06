import { describe, it, expect, beforeAll } from "vitest";
import { parseDraft } from "@/lib/draftParser";

// Acceptance check (loopit async-churning-shannon): the pure parts of lib/videoJob.ts.
// - setVideoLine(md, option, videoPath): the `_Video:_` line of ONE option is inserted or replaced,
//   every other line of the draft stays as it was.
// - extractBrief(reply): the LAST fenced ```brief JSON block of a chat reply, parsed; null if none.

type Lib = {
  setVideoLine: (md: string, option: number, videoPath: string) => string;
  extractBrief: (reply: string) => Record<string, unknown> | null;
};
// Loaded at run time: before the task lands the module is absent, and then nothing writes a video
// line or reads a brief (identity / null), which is exactly what these checks must catch.
const BASELINE: Lib = { setVideoLine: (md) => md, extractBrief: () => null };
let lib: Lib = BASELINE;
beforeAll(async () => {
  const spec = "@/lib/videoJob";
  try {
    const mod = (await import(/* @vite-ignore */ spec)) as Partial<Lib>;
    if (typeof mod.setVideoLine !== "function" || typeof mod.extractBrief !== "function") {
      throw new Error("lib/videoJob exists but does not export setVideoLine and extractBrief");
    }
    lib = mod as Lib;
  } catch (e) {
    if (!/Cannot find|Failed to (load|resolve)|does not exist/i.test(String(e))) throw e;
  }
});

const option = (n: number, star: boolean, extra = "") => `## ${star ? "⭐ " : ""}Option ${n} - build-in-public - topic ${n}   (8.${n}/10)
**A. Company post**
Post ${n} body.
Video: this sentence is part of the post, not a declaration.

**B. Repost caption (your profile)**
Caption ${n}.
${extra}
_Why it works:_ concrete ${n}.
_Suggested visuals:_
1. Hook - AI prompt: "a tailor's dummy ${n}"

---
`;

const md = (...opts: string[]) => `# LinkedIn drafts - 2026-10-21

> Post section A.

${opts.join("\n")}
pillars used: build-in-public
`;

const withoutVideoAndBlank = (s: string) =>
  s
    .split("\n")
    .filter((l) => !/^_Video:_/i.test(l) && l.trim() !== "")
    .join("\n");

describe("setVideoLine", () => {
  it("inserts the line in the named option only, keeping everything else intact", () => {
    const orig = md(option(1, false), option(2, true), option(3, false));
    const out = lib.setVideoLine(orig, 2, "/abs/.videos/2026-10-21_120000-o2.mp4");
    const before = parseDraft(orig);
    const after = parseDraft(out);
    expect(after.options.map((o) => o.video), "setVideoLine: video not set on option 2 only").toEqual([
      "",
      "/abs/.videos/2026-10-21_120000-o2.mp4",
      "",
    ]);
    for (const i of [0, 1, 2]) {
      const b = before.options[i];
      const a = after.options[i];
      expect(a.companyPost).toBe(b.companyPost);
      expect(a.repostCaption).toBe(b.repostCaption);
      expect(a.why).toBe(b.why);
      expect(a.visual).toBe(b.visual);
      expect(a.star).toBe(b.star);
    }
    expect(withoutVideoAndBlank(out), "setVideoLine changed lines other than the _Video:_ line").toBe(withoutVideoAndBlank(orig));
    expect((out.match(/^_Video:_/gim) ?? []).length).toBe(1);
  });

  it("replaces an existing line instead of adding a second one (and leaves other options' lines alone)", () => {
    const orig = md(option(1, false, "_Video:_ /abs/old-one.mp4"), option(2, false), option(3, false, "_Video:_ /abs/old-three.mp4"));
    const out = lib.setVideoLine(orig, 3, "/abs/new-three.mp4");
    const after = parseDraft(out);
    expect(after.options.map((o) => o.video), "setVideoLine did not replace option 3's existing line").toEqual([
      "/abs/old-one.mp4",
      "",
      "/abs/new-three.mp4",
    ]);
    expect((out.match(/^_Video:_/gim) ?? []).length, "setVideoLine left a duplicate _Video:_ line").toBe(2);
    expect(out).not.toContain("old-three.mp4");
    expect(withoutVideoAndBlank(out)).toBe(withoutVideoAndBlank(orig));
    // Idempotent: writing the same path again changes nothing.
    expect(lib.setVideoLine(out, 3, "/abs/new-three.mp4")).toBe(out);
  });
});

describe("extractBrief", () => {
  it("returns the LAST fenced brief block, ignoring other fenced blocks", () => {
    const reply = [
      "Here is a first idea:",
      "```brief",
      JSON.stringify({ recipe: "PostClip", concept: "first" }),
      "```",
      "On second thought, I recommend this one:",
      "```brief",
      JSON.stringify({ recipe: "SocialClip", concept: "second", broll: false }),
      "```",
      "And an unrelated snippet:",
      "```json",
      JSON.stringify({ recipe: "NotABrief" }),
      "```",
      "What do you think?",
    ].join("\n");
    expect(lib.extractBrief(reply), "extractBrief did not pick the last brief block").toEqual({
      recipe: "SocialClip",
      concept: "second",
      broll: false,
    });
  });

  it("returns null when the reply holds no brief block", () => {
    expect(lib.extractBrief("Concept A (recommended), concept B. Which one?\n```json\n{\"a\":1}\n```")).toBeNull();
    expect(lib.extractBrief("")).toBeNull();
  });
});
