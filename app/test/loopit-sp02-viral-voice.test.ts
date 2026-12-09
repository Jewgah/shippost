import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-02): the viral idea prompt carries the author's top NATIVE post (by
// impressions, from .linkedin/stats.json) as the voice example. The AI call is stubbed: it records
// the prompt and answers an empty list, so no model is ever called.

const state = vi.hoisted(() => ({ prompts: [] as string[] }));
vi.mock("@/lib/claude", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    askClaude: async (prompt: string) => {
      state.prompts.push(prompt);
      return "[]";
    },
  };
});

let tmp: string;
const statsFile = () => path.join(tmp, ".linkedin", "stats.json");

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp02-viral-"));
  fs.mkdirSync(path.join(tmp, ".linkedin"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T", bio: "Bio." }, brand: { name: "B" }, scrub: {}, output: { draftsDir: tmp }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  state.prompts.length = 0;
});

describe("viralIdeas voice example", () => {
  it("puts the top native post's full text in the prompt, never a share that beat it", async () => {
    const posts = [
      { urn: "a", date: "2026-10-01T10:00:00.000Z", text: "SHARE-NOT-VOICE caption.", sharedText: "page text", kind: "share", impressions: 9000, reactions: 1, comments: 0, reposts: 0 },
      { urn: "b", date: "2026-10-02T10:00:00.000Z", text: "TOP-NATIVE-VOICE first line, raw.\n\nTOP-NATIVE-VOICE closing question, anyone else?", kind: "native", impressions: 3100, reactions: 30, comments: 9, reposts: 1 },
      { urn: "c", date: "2026-10-03T10:00:00.000Z", text: "LOW-NATIVE-OTHER small post.", kind: "native", impressions: 120, reactions: 1, comments: 0, reposts: 0 },
    ];
    fs.writeFileSync(statsFile(), JSON.stringify({ fetchedAt: "2026-11-01T00:00:00.000Z", posts, analysis: {} }));
    const { viralIdeas } = await import("@/lib/ideas");
    await viralIdeas("my note about agents", []);
    expect(state.prompts.length, "the stubbed AI call was not reached").toBe(1);
    const p = state.prompts[0];
    expect(p).toContain("my note about agents");
    expect(p, "the viral prompt does not carry the top native post as the voice example").toContain("TOP-NATIVE-VOICE first line, raw.");
    expect(p).toContain("TOP-NATIVE-VOICE closing question, anyone else?");
    expect(p, "a share is not the author's native voice").not.toContain("SHARE-NOT-VOICE");
  });

  it("still builds the prompt when there is no stats.json", async () => {
    fs.rmSync(statsFile(), { force: true });
    const { viralIdeas } = await import("@/lib/ideas");
    const ideas = await viralIdeas("second note", []);
    expect(ideas).toEqual([]);
    expect(state.prompts.length).toBe(1);
    expect(state.prompts[0]).toContain("second note");
    expect(state.prompts[0]).not.toContain("TOP-NATIVE-VOICE");
  });
});
