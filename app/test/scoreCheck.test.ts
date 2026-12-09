import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchRows, optionScore, readPublished, scoreCheck, scoreCheckLines } from "../scripts/score-check.mjs";

const post = (urn: string, text: string, impressions: number, extra = {}) => ({ urn, date: "2026-12-01T00:00:00Z", text, kind: "native", impressions, reactions: 0, comments: 0, reposts: 0, ...extra });
const item = (n: number, pillar: string, score: number) => ({ topic: `topic ${n}`, pillar, score, text: `Item ${n} opening line that is long enough to match well\n\nsecond paragraph` });
const stat = (n: number, imp: number) => post(`u${n}`, `Item ${n} opening line that is long enough to match well\nsecond paragraph`, imp);

describe("score check", () => {
  it("matches across whitespace, a cut-short scrape and a share's sharedText; ignores unpublished posts", () => {
    const posts = [stat(1, 100), post("u2", "Item 2 opening line that is long enough", 5), post("u4", "Item 4 opening line that is long e", 5), post("u3", "page words", 50, { kind: "share", sharedText: item(3, "a", 9).text }), post("u9", "never published here", 70)];
    const { rows } = matchRows([item(1, "a", 9), item(2, "a", 9), item(3, "a", 9), item(4, "a", 9)], posts);
    expect(rows.map((r: { topic: string }) => r.topic)).toEqual(["topic 1", "topic 2", "topic 3", "topic 4"]);
  });
  it("does not rely on urn identity and rejects a tiny shared prefix", () => {
    const posts = [stat(1, 100), stat(2, 50), stat(3, 70)].map((p) => ({ ...p, urn: undefined }));
    expect(matchRows([item(1, "a", 9), item(2, "a", 9), item(3, "a", 9)], posts).rows).toHaveLength(3);
    const same = [stat(1, 100), stat(2, 50)].map((p) => ({ ...p, urn: "same" }));
    expect(matchRows([item(1, "a", 9), item(2, "a", 9)], same).rows).toHaveLength(2);
    expect(matchRows([item(1, "a", 9)], [post("t", "Item 1 o", 5)]).rows).toHaveLength(0);
  });
  it("flags only a low-reach pillar with an average of 9 or more, and says not enough data under 3 matches", () => {
    const items = [item(1, "lesson", 9), item(2, "lesson", 9), item(3, "ok", 9.5), item(4, "lowavg", 8), item(5, "lowavg", 8), item(6, "solo", 9)];
    const posts = [stat(1, 10), stat(2, 20), stat(3, 1000), stat(4, 10), stat(5, 10), stat(6, 10), post("x", "other", 900), post("y", "other two", 1000), post("z1", "filler one", 1000), post("z2", "filler two", 1000), post("z3", "filler three", 1000)];
    const c = scoreCheck(items, posts);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const by: Record<string, any> = Object.fromEntries(c.pillars.map((p: any) => [p.pillar, p]));
    expect(by.lesson.overRated).toBe(true);
    expect(by.lowavg.overRated).toBe(false);
    expect(by.solo).toBeUndefined();
    expect(scoreCheckLines(c)).toHaveLength(1);
    expect(scoreCheckLines(c)[0]).toMatch(/Score check.*lesson.*lower/);
    expect(scoreCheck(items.slice(0, 2), posts).enough).toBe(false);
  });
  it("reads option scores and published items from a drafts folder", () => {
    expect(optionScore("## Option 3 \u2014 a-b \u2014 some - topic (9/10)", 3)).toBe(9);
    expect(optionScore("## \u2B50 Option 2 \u2014 lesson \u2014 a topic   (9.3/10)\nbody", 2)).toBe(9.3);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-"));
    fs.mkdirSync(path.join(dir, ".linkedin"));
    fs.writeFileSync(path.join(dir, "d1.md"), "## Option 1 \u2014 lesson \u2014 t   (9.0/10)\n");
    fs.writeFileSync(path.join(dir, ".linkedin", "a.json"), JSON.stringify({ draft: "d1", option: "1", topic: "t", pillar: "lesson", text: "hello there world", status: "posted" }));
    fs.writeFileSync(path.join(dir, ".linkedin", "b.json"), JSON.stringify({ draft: "d1", option: "1", text: "queued one", status: "queued" }));
    expect(readPublished(dir)).toEqual([{ topic: "t", pillar: "lesson", score: 9, text: "hello there world" }]);
  });
});
