import { describe, expect, it } from "vitest";
import { commentKey, markAnswered } from "../scripts/linkedin-comments.mjs";
import { firstJson } from "../lib/claude";

const c = (o: Record<string, unknown>) => ({ profile: "p", author: "Pavel Gorohovsky", text: "Human adapter :)", mine: false, ...o });

describe("comment replies", () => {
  it("a comment is answered when one of mine opens with its author's name (the mention)", () => {
    const out = markAnswered([c({}), c({ author: "Jordan Perez", mine: true, text: "Pavel Gorohovsky more convenient than meat I'd say" }), c({ author: "Ashish Rawat", text: "this is real" })]);
    expect(out.map((x: { answered: boolean }) => x.answered)).toEqual([true, false, false]); // measured on the live post 2026-12-09
  });

  it("the comment key survives whitespace changes and stays short", () => {
    expect(commentKey("omer", "A walk  through\nthe commits")).toBe(commentKey("omer", "A walk through the commits"));
    expect(commentKey("x", "y".repeat(500)).length).toBe("x:".length + 60);
  });

  it("finds the JSON in a model answer wrapped in prose or a fence", () => {
    expect(firstJson<Record<string, string>>('Sure!\n```json\n{"0": "a", "1": "b {x}"}\n```\nDone.')).toEqual({ "0": "a", "1": "b {x}" });
    expect(firstJson<unknown[]>('[{"topic":"t"}] trailing ] bracket')).toEqual([{ topic: "t" }]);
    expect(() => firstJson("no json here")).toThrow(/without JSON/);
  });
});
