import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-02): engine/harvest.sh prints a "YOUR VOICE - REAL EXAMPLES" section
// with the full text of the author's top 2 NATIVE posts by impressions (from .linkedin/stats.json,
// each cut at 1500 characters) and the 5 most recent edits from .linkedin/voice-edits.jsonl as
// BEFORE/AFTER pairs. Nothing for the section when neither exists; a corrupt input never aborts.
// Runs only against temp configs and temp drafts folders, with an empty repo allowlist.

const repoRoot = path.resolve(__dirname, "..", "..");
const HEADER = "YOUR VOICE - REAL EXAMPLES";
let tmp: string;

const makeConfig = (name: string) => {
  const draftsDir = path.join(tmp, name);
  fs.mkdirSync(path.join(draftsDir, ".linkedin"), { recursive: true });
  const cfg = path.join(tmp, `${name}.config.json`);
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      author: { name: "Test Author", bio: "Tester bio." },
      brand: { name: "TestBrand" },
      scrub: { clientNames: [] },
      harvest: { repoAllowlistFile: path.relative(repoRoot, path.join(tmp, "allow.txt")), windowDays: 4, skillsRoot: path.join(tmp, "skills") },
      output: { draftsDir },
      engine: { claudeBin: "/usr/bin/false", minGapHours: 46 },
    })
  );
  return { cfg, draftsDir };
};

const harvest = (cfg: string) =>
  execFileSync("bash", [path.join(repoRoot, "engine", "harvest.sh")], {
    env: { ...process.env, SHIPPOST_CONFIG: cfg, SHIPPOST_NO_NOTIFY: "1" },
    encoding: "utf8",
  });

const edit = (k: number) =>
  JSON.stringify({
    at: new Date(Date.UTC(2026, 10, k, 12)).toISOString(),
    draft: `2026-11-0${k}_120000`,
    option: 1,
    before: `before-text-k${k}-end, the draft said it like this.`,
    after: `after-text-k${k}-end, I said it like this.`,
  });

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp02-harvest-"));
  fs.writeFileSync(path.join(tmp, "allow.txt"), "");
  fs.mkdirSync(path.join(tmp, "skills"), { recursive: true });
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("harvest.sh voice examples", () => {
  it("prints the top 2 native posts (capped at 1500 chars) and the 5 most recent edits as BEFORE/AFTER pairs", () => {
    const { cfg, draftsDir } = makeConfig("full");
    const filler = Array.from({ length: 120 }, (_, i) => `word${i} of the long viral story.`).join(" ");
    const longViral = `VIRAL-ALPHA opener line.\n\nVIRAL-ALPHA second line, still the same post.\n\n${filler}\n\nALPHA-TAIL-MARKER past the cap.`;
    expect(longViral.length).toBeGreaterThan(1600);
    expect(longViral.indexOf("ALPHA-TAIL-MARKER")).toBeGreaterThan(1500);
    const posts = [
      { urn: "u1", date: "2026-10-01T10:00:00.000Z", text: "THIRD-GAMMA native but low.", kind: "native", impressions: 150, reactions: 1, comments: 0, reposts: 0 },
      { urn: "u2", date: "2026-10-02T10:00:00.000Z", text: "SHARE-TOP caption of a share.", sharedText: "SHARE-INNER page text.", kind: "share", impressions: 20000, reactions: 9, comments: 1, reposts: 0 },
      { urn: "u3", date: "2026-10-03T10:00:00.000Z", text: longViral, kind: "native", impressions: 14659, reactions: 200, comments: 40, reposts: 5 },
      { urn: "u4", date: "2026-10-04T10:00:00.000Z", text: "SECOND-BETA native runner up.\n\nBETA second paragraph.", kind: "native", impressions: 900, reactions: 10, comments: 2, reposts: 0 },
    ];
    fs.writeFileSync(path.join(draftsDir, ".linkedin", "stats.json"), JSON.stringify({ fetchedAt: "2026-11-01T00:00:00.000Z", posts, analysis: {} }));
    const lines = [edit(1), edit(2), edit(3), "{this line is corrupt", edit(4), edit(5), edit(6), edit(7)];
    fs.writeFileSync(path.join(draftsDir, ".linkedin", "voice-edits.jsonl"), lines.join("\n") + "\n");

    const out = harvest(cfg);
    expect(out, "harvest.sh printed no voice examples section").toContain(HEADER);
    expect(out).toContain("VIRAL-ALPHA opener line.");
    expect(out).toContain("VIRAL-ALPHA second line, still the same post.");
    expect(out, "a post text must be cut at 1500 characters").not.toContain("ALPHA-TAIL-MARKER");
    expect(out).toContain("SECOND-BETA native runner up.");
    expect(out).toContain("BETA second paragraph.");
    expect(out, "only the top 2 native posts").not.toContain("THIRD-GAMMA");
    expect(out, "a share is not a native post").not.toContain("SHARE-TOP");
    expect(out).toContain("BEFORE");
    expect(out).toContain("AFTER");
    for (const k of [3, 4, 5, 6, 7]) {
      expect(out).toContain(`before-text-k${k}-end`);
      expect(out).toContain(`after-text-k${k}-end`);
    }
    for (const k of [1, 2]) {
      expect(out, "only the 5 most recent edits").not.toContain(`before-text-k${k}-end`);
      expect(out, "only the 5 most recent edits").not.toContain(`after-text-k${k}-end`);
    }
  }, 30_000);

  it("prints edits alone when stats.json is corrupt, and nothing for the section when neither file exists", () => {
    const { cfg, draftsDir } = makeConfig("editsonly");
    fs.writeFileSync(path.join(draftsDir, ".linkedin", "stats.json"), "{not json at all");
    fs.writeFileSync(path.join(draftsDir, ".linkedin", "voice-edits.jsonl"), [edit(8), edit(9)].join("\n") + "\n");
    const out = harvest(cfg);
    expect(out, "harvest.sh printed no voice examples section for edits alone").toContain(HEADER);
    expect(out).toContain("before-text-k8-end");
    expect(out).toContain("after-text-k9-end");
    expect(out).toContain("SHIPPOST HARVEST");

    const empty = makeConfig("empty");
    const out2 = harvest(empty.cfg);
    expect(out2).toContain("SHIPPOST HARVEST");
    expect(out2).not.toContain(HEADER);
  }, 30_000);
});
