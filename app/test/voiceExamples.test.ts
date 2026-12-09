import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendVoiceEdit, formatVoiceSection, lastEdits, readTopNative, topNative } from "../scripts/voice-examples.mjs";

const repoRoot = path.resolve(__dirname, "..", "..");
const post = (kind: string, impressions: number, text: string) => ({ urn: text, date: "2026-01-01", text, kind, impressions });

describe("voice examples (pure)", () => {
  it("picks the top native posts by impressions and never a share", () => {
    const top = topNative([post("native", 10, "a"), post("share", 9999, "s"), post("native", 500, "b"), post("native", 200, "c")]);
    expect(top.map((p: { text: string }) => p.text)).toEqual(["b", "c"]);
  });

  it("keeps the last 5 valid edits in order and skips corrupt lines", () => {
    const lines = Array.from({ length: 7 }, (_, i) => JSON.stringify({ before: `b${i}`, after: `a${i}` }));
    lines.splice(3, 0, "{not json");
    expect(lastEdits(lines.join("\n")).map((e: { before: string }) => e.before)).toEqual(["b2", "b3", "b4", "b5", "b6"]);
  });

  it("cuts each text at 1500 characters and prints nothing without examples", () => {
    const s = formatVoiceSection([post("native", 1, "x".repeat(2000)) as never], []);
    expect(s).toContain("YOUR VOICE - REAL EXAMPLES");
    expect(s).not.toContain("x".repeat(1501));
    expect(formatVoiceSection([], [])).toBe("");
  });

  it("appends an edit only when the text changed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-voice-"));
    expect(appendVoiceEdit(dir, { draft: "d", option: 1, before: "same", after: "same" })).toBe(false);
    expect(appendVoiceEdit(dir, { draft: "d", option: 1, before: "one", after: "two" })).toBe(true);
    const lines = fs.readFileSync(path.join(dir, ".linkedin", "voice-edits.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ draft: "d", option: 1, before: "one", after: "two" });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads the top native post from stats.json, tolerating a corrupt file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-voice-"));
    fs.mkdirSync(path.join(dir, ".linkedin"));
    fs.writeFileSync(path.join(dir, ".linkedin", "stats.json"), JSON.stringify({ posts: [post("share", 9, "s"), post("native", 1, "mine")] }));
    expect(readTopNative(dir, 1)[0].text).toBe("mine");
    fs.writeFileSync(path.join(dir, ".linkedin", "stats.json"), "{broken");
    expect(readTopNative(dir)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("harvest.sh YOUR VOICE section", () => {
  let tmp: string;
  let drafts: string;
  let cfg: string;
  const harvest = () => execFileSync("bash", [path.join(repoRoot, "engine", "harvest.sh")], { env: { ...process.env, SHIPPOST_CONFIG: cfg, SHIPPOST_NO_NOTIFY: "1" }, encoding: "utf8" });

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-voiceh-"));
    drafts = path.join(tmp, "drafts");
    const allow = path.join(tmp, "allow.txt");
    fs.writeFileSync(allow, "");
    cfg = path.join(tmp, "config.json");
    fs.writeFileSync(cfg, JSON.stringify({
      author: { name: "T", bio: "b" },
      brand: { name: "B", siteUrl: "https://example.test" },
      harvest: { repoAllowlistFile: path.relative(repoRoot, allow), windowDays: 4, skillsRoot: path.join(tmp, "skills") },
      output: { draftsDir: drafts },
    }));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("prints nothing for the section with no files, then the examples, surviving a corrupt line", () => {
    expect(harvest()).not.toContain("REAL EXAMPLES");
    const dir = path.join(drafts, ".linkedin");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "stats.json"), JSON.stringify({ posts: [post("native", 5, "line one\n\nline two"), post("share", 99999, "SHARED")] }));
    fs.writeFileSync(path.join(dir, "voice-edits.jsonl"), `garbage\n${JSON.stringify({ before: "old words", after: "new words" })}\n`);
    const out = harvest();
    expect(out).toContain("YOUR VOICE - REAL EXAMPLES");
    expect(out).toContain("line one\n\nline two");
    expect(out).not.toContain("SHARED");
    expect(out).toMatch(/BEFORE:\nold words\nAFTER:\nnew words/);
    fs.writeFileSync(path.join(dir, "stats.json"), "{corrupt");
    expect(harvest()).toContain("new words");
  }, 30_000);
});
