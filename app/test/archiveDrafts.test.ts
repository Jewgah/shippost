import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { selectArchivable } from "../scripts/archive-drafts.mjs";
import { readPublished } from "../scripts/score-check.mjs";

const SCRIPT = path.resolve(__dirname, "../scripts/archive-drafts.mjs");
const NOW = new Date(2026, 11, 10); // 10 Dec 2026, local
const q = (draft: string, status: string) => ({ draft, status });

describe("selectArchivable", () => {
  it("moves only batch names older than 30 days, by the date in the name", () => {
    const files = ["2026-11-09.md", "2026-11-10.md", "2026-10-01_120000.md", "2026-09-01_stemsplit.md", "2026-12-01.md"];
    expect(selectArchivable(files, [], null, NOW)).toEqual(["2026-11-09.md", "2026-10-01_120000.md", "2026-09-01_stemsplit.md"]);
  });
  it("never picks the board, other top lists, recent-posts, voice-sample or non-batch names", () => {
    const files = ["2026-01-01_top.md", "2026-01-02_top5.md", "recent-posts.md", "voice-sample.md", "hn-2026-01-01.md", "2026-01-03.txt", "notes.md"];
    expect(selectArchivable(files, [], "2026-01-01_top", NOW)).toEqual([]);
  });
  it("keeps a batch held by a queued, posting or failed item, but not by a posted one", () => {
    const files = ["2026-01-01.md", "2026-01-02.md", "2026-01-03.md", "2026-01-04.md"];
    const items = [q("2026-01-01", "queued"), q("2026-01-02", "posting"), q("2026-01-03", "failed"), q("2026-01-04", "posted")];
    expect(selectArchivable(files, items, null, NOW)).toEqual(["2026-01-04.md"]);
  });
  it("keeps the batch of a board option that is still being queued, whatever the draft field spelling", () => {
    expect(selectArchivable(["2026-01-01.md"], [q("2026-01-01.md", "queued")], null, NOW)).toEqual([]);
  });
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-archive-"));
  const drafts = path.join(dir, "drafts");
  fs.mkdirSync(path.join(drafts, ".linkedin"), { recursive: true });
  fs.mkdirSync(path.join(drafts, "x"));
  const cfg = path.join(dir, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ output: { draftsDir: drafts } }));
  return { drafts, cfg };
}
const run = (cfg: string, ...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, SHIPPOST_CONFIG: cfg }, encoding: "utf8" });
const tree = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [e.name + "/", ...tree(path.join(d, e.name)).map((c) => `${e.name}/${c}`)] : [e.name + ":" + fs.readFileSync(path.join(d, e.name), "utf8")])).sort();

describe("archive-drafts CLI (temp folder only)", () => {
  it("moves old batches byte for byte, leaves the rest, and a second run does nothing", () => {
    const { drafts, cfg } = setup();
    fs.writeFileSync(path.join(drafts, "2026-01-01.md"), "old \u2014 batch\n"); // fresh mtime, old name
    fs.writeFileSync(path.join(drafts, "2026-01-02_top.md"), "board");
    fs.writeFileSync(path.join(drafts, "recent-posts.md"), "recent");
    fs.writeFileSync(path.join(drafts, "x", "2026-01-01.md"), "x channel");
    const recent = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(path.join(drafts, `${recent}.md`), "new");
    fs.utimesSync(path.join(drafts, `${recent}.md`), new Date(2020, 0, 1), new Date(2020, 0, 1)); // old mtime, recent name
    const before = tree(drafts);

    const dry = run(cfg, "--dry-run");
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("2026-01-01.md");
    expect(tree(drafts)).toEqual(before);

    const real = run(cfg);
    expect(real.status).toBe(0);
    expect(fs.readFileSync(path.join(drafts, "archive", "2026-01-01.md"), "utf8")).toBe("old \u2014 batch\n");
    expect(fs.existsSync(path.join(drafts, "2026-01-01.md"))).toBe(false);
    expect(fs.existsSync(path.join(drafts, `${recent}.md`))).toBe(true);
    expect(fs.existsSync(path.join(drafts, "x", "2026-01-01.md"))).toBe(true);
    expect(fs.existsSync(path.join(drafts, "2026-01-02_top.md"))).toBe(true);
    expect(fs.existsSync(path.join(drafts, ".board"))).toBe(false); // read-only pointer resolution

    const after = tree(drafts);
    expect(run(cfg).status).toBe(0);
    expect(tree(drafts)).toEqual(after);
  });

  it("never overwrites an existing archive file and still moves the others", () => {
    const { drafts, cfg } = setup();
    fs.mkdirSync(path.join(drafts, "archive"));
    fs.writeFileSync(path.join(drafts, "archive", "2026-01-01.md"), "already archived");
    fs.writeFileSync(path.join(drafts, "2026-01-01.md"), "same name again");
    fs.writeFileSync(path.join(drafts, "2026-01-02.md"), "other");
    const r = run(cfg);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("left in place");
    expect(fs.readFileSync(path.join(drafts, "archive", "2026-01-01.md"), "utf8")).toBe("already archived");
    expect(fs.readFileSync(path.join(drafts, "2026-01-01.md"), "utf8")).toBe("same name again");
    expect(fs.existsSync(path.join(drafts, "archive", "2026-01-02.md"))).toBe(true);
  });

  it("protects a queued item's batch and moves a posted one's", () => {
    const { drafts, cfg } = setup();
    fs.writeFileSync(path.join(drafts, "2026-01-01.md"), "a");
    fs.writeFileSync(path.join(drafts, "2026-01-02.md"), "b");
    fs.writeFileSync(path.join(drafts, ".linkedin", "a.json"), JSON.stringify(q("2026-01-01", "queued")));
    fs.writeFileSync(path.join(drafts, ".linkedin", "b.json"), JSON.stringify(q("2026-01-02", "posted")));
    run(cfg);
    expect(fs.existsSync(path.join(drafts, "2026-01-01.md"))).toBe(true);
    expect(fs.existsSync(path.join(drafts, "archive", "2026-01-02.md"))).toBe(true);
  });

  it("moves nothing when a queue item is unreadable", () => {
    const { drafts, cfg } = setup();
    fs.writeFileSync(path.join(drafts, "2026-01-01.md"), "a");
    fs.writeFileSync(path.join(drafts, ".linkedin", "bad.json"), "{");
    expect(run(cfg).status).not.toBe(0);
    expect(fs.existsSync(path.join(drafts, "2026-01-01.md"))).toBe(true);
  });

  it("an unknown flag prints usage and moves nothing", () => {
    const { drafts, cfg } = setup();
    fs.writeFileSync(path.join(drafts, "2026-01-01.md"), "a");
    const r = run(cfg, "--dryrun");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("usage");
    expect(fs.existsSync(path.join(drafts, "2026-01-01.md"))).toBe(true);
  });

  it("refuses a relative or missing drafts folder", () => {
    const { drafts, cfg } = setup();
    fs.writeFileSync(cfg, JSON.stringify({ output: { draftsDir: "drafts" } }));
    expect(run(cfg).status).not.toBe(0);
    fs.writeFileSync(cfg, JSON.stringify({ output: { draftsDir: path.join(drafts, "nope") } }));
    expect(run(cfg).status).not.toBe(0);
  });
});

describe("readPublished with archived batches", () => {
  it("reads the predicted score from archive/ when the batch moved, null when it is nowhere", () => {
    const { drafts } = setup();
    fs.mkdirSync(path.join(drafts, "archive"));
    const md = "## Option 1 \u2014 pillar \u2014 topic   (8.5/10)\n\nbody\n";
    fs.writeFileSync(path.join(drafts, "archive", "2026-01-01.md"), md);
    const item = (id: string, draft: string) => fs.writeFileSync(path.join(drafts, ".linkedin", `${id}.json`), JSON.stringify({ status: "posted", text: "t", draft, option: 1, topic: "x", pillar: "p" }));
    item("a", "2026-01-01");
    item("b", "2026-01-09");
    const scores = readPublished(drafts).map((r: { score: number | null }) => r.score).sort();
    expect(scores).toEqual([8.5, null]);
  });
});
