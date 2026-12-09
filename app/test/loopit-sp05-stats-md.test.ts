import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyze } from "../scripts/stats-insights.mjs";

// Acceptance check (loopit SP-05): when the stats script writes its files (writeStats(posts, fetchedAt),
// exported by scripts/linkedin-stats.mjs, reading the config named by SHIPPOST_CONFIG), stats.md, the
// harvest section the engine reads, carries one "Score check" line per over-rated pillar so the
// generator scores it lower. Temp config and temp drafts folder only, invented text only; nothing
// here talks to LinkedIn.

// ---- shared fixture (invented text only) ----
const EM = "\u2014";

interface Fx {
  key: string;
  pillar: string;
  topic: string;
  score: number;
  impressions: number;
  share?: boolean;
  draft: string;
  option: number;
}

// Draft text: hook line, blank line, body. The scraped stats text joins with a single newline and is cut,
// so the match only works when whitespace is normalized.
const postText = (f: Fx) => `${f.key} note: ${f.topic} turned out simpler than planned.\n\nThe body goes on about ${f.topic} with a few concrete details and one honest question for the reader?`;
const scrapedText = (f: Fx) => postText(f).replace("\n\n", "\n").slice(0, 110);
const caption = (f: Fx) => `Caption for ${f.key}: proud of this one.`;

function fixtures(devScores: [number, number]): Fx[] {
  return [
    { key: "A1", pillar: "build-in-public", topic: "timer quit button", score: 9, impressions: 100, draft: "2026-11-01_090000", option: 1 },
    { key: "A2", pillar: "build-in-public", topic: "invoice parser weekend", score: 9.5, impressions: 150, draft: "2026-11-01_090000", option: 2 },
    { key: "D1", pillar: "dev-tooling", topic: "shell alias cleanup", score: devScores[0], impressions: 120, draft: "2026-11-01_090000", option: 3 },
    { key: "D2", pillar: "dev-tooling", topic: "faster test runner", score: devScores[1], impressions: 130, draft: "2026-11-01_090000", option: 4 },
    { key: "B1", pillar: "smart-ai-workflow", topic: "review agent pairing", score: 7, impressions: 600, draft: "2026-11-15_090000_top", option: 1 },
    { key: "B2", pillar: "smart-ai-workflow", topic: "plan before code", score: 8, impressions: 850, draft: "2026-11-15_090000_top", option: 7 },
    { key: "B3", pillar: "smart-ai-workflow", topic: "hidden acceptance checks", score: 9, impressions: 900, draft: "2026-11-15_090000_top", option: 12 },
    { key: "C1", pillar: "cool-repo", topic: "tiny audio splitter", score: 9, impressions: 700, share: true, draft: "2026-11-15_090000_top", option: 3 },
    { key: "E1", pillar: "career-notes", topic: "leaving the big agency", score: 8, impressions: 650, draft: "2026-11-15_090000_top", option: 5 },
  ];
}

const UNMATCHED = [
  { key: "U1", text: "A post written straight on LinkedIn, never through the app, about coffee.", impressions: 590 },
  { key: "U2", text: "Another post typed by hand on the site about a conference talk.", impressions: 610 },
  { key: "U3", text: "A third hand-typed post about weekend hiking and resting the brain.", impressions: 400 },
];

function draftMd(opts: Fx[]): string {
  const blocks = opts.map(
    (f) =>
      `## Option ${f.option} ${EM} ${f.pillar} ${EM} ${f.topic}   (${f.score}/10)\n**A. Company post**\n${postText(f)}\n\n**B. Repost caption (your profile)**\n${caption(f)}\n\n_Why it works:_ concrete.\n`
  );
  return `# LinkedIn drafts test batch\n\n${blocks.join("\n")}\npillars used: test\n`;
}

/** Writes config + drafts + queue + stats.json under a fresh temp dir. Returns the config path, drafts dir and stats posts. */
function buildWorld(root: string, posted: Fx[], allOptions: Fx[], unmatched: typeof UNMATCHED, analyze: (p: unknown[], now?: number) => unknown) {
  const draftsDir = path.join(root, "drafts");
  const q = path.join(draftsDir, ".linkedin");
  fs.mkdirSync(q, { recursive: true });
  const cfg = path.join(root, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ author: { name: "Test Author", bio: "bio" }, brand: { name: "TestBrand" }, scrub: { clientNames: [] }, output: { draftsDir }, engine: { claudeBin: "/usr/bin/false" } }));
  const byDraft = new Map<string, Fx[]>();
  for (const f of allOptions) byDraft.set(f.draft, [...(byDraft.get(f.draft) ?? []), f]);
  for (const [d, opts] of byDraft) fs.writeFileSync(path.join(draftsDir, `${d}.md`), draftMd(opts));
  const base = Date.parse("2026-12-01T09:00:00Z");
  posted.forEach((f, i) => {
    const id = `q${i + 1}`;
    fs.writeFileSync(
      path.join(q, `${id}.json`),
      JSON.stringify({
        id,
        draft: f.draft,
        option: f.option,
        topic: f.topic,
        pillar: f.pillar,
        mode: f.share ? "company" : "personal",
        text: postText(f),
        repost: f.share ? caption(f) : "",
        status: "posted",
        createdAt: new Date(base + i * 3_600_000).toISOString(),
        postedAt: new Date(base + i * 3_600_000 + 60_000).toISOString(),
        urn: `urn:li:ugcPost:${7400000000000000000 + i}`,
      })
    );
  });
  const now = Date.parse("2026-12-09T12:00:00Z");
  const posts = [
    ...posted.map((f, i) => ({
      urn: `urn:li:activity:${7300000000000000000 + i}`,
      date: new Date(now - (i + 1) * 86_400_000).toISOString(),
      ...(f.share ? { text: caption(f), sharedText: scrapedText(f), kind: "share" } : { text: scrapedText(f), kind: "native" }),
      impressions: f.impressions,
      reactions: 1,
      comments: 0,
      reposts: 0,
    })),
    ...unmatched.map((u, i) => ({
      urn: `urn:li:activity:${7200000000000000000 + i}`,
      date: new Date(now - (i + 20) * 86_400_000).toISOString(),
      text: u.text,
      kind: "native",
      impressions: u.impressions,
      reactions: 0,
      comments: 0,
      reposts: 0,
    })),
  ];
  const fetchedAt = new Date(now).toISOString();
  fs.writeFileSync(path.join(q, "stats.json"), JSON.stringify({ fetchedAt, posts, analysis: analyze(posts, now) }, null, 2));
  return { cfg, draftsDir, posts, fetchedAt };
}
// ---- end fixture ----

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp05-md-"));
});
afterAll(() => {
  delete process.env.SHIPPOST_CONFIG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("stats.md score check", () => {
  it("writes one Score check line per over-rated pillar, an average of exactly 9 included", async () => {
    // dev-tooling: average exactly 9, median 125 (under half of 600): over-rated too.
    const all = fixtures([9, 9]);
    const { cfg, draftsDir, posts, fetchedAt } = buildWorld(path.join(tmp, "w"), all, all, UNMATCHED.slice(0, 2), analyze as never);
    const md = path.join(draftsDir, ".linkedin", "stats.md");
    process.env.SHIPPOST_CONFIG = cfg;
    vi.resetModules();
    const mod = (await import("../scripts/linkedin-stats.mjs")) as Record<string, unknown>;
    expect(typeof mod.writeStats, "scripts/linkedin-stats.mjs exports no writeStats(posts, fetchedAt)").toBe("function");
    await (mod.writeStats as (p: unknown[], f: string) => unknown)(posts, fetchedAt);

    expect(fs.existsSync(md), "writeStats wrote no stats.md in <draftsDir>/.linkedin").toBe(true);
    const out = fs.readFileSync(md, "utf8");
    expect(out).toMatch(/^### YOUR POST PERFORMANCE/m);
    const pillars = ["build-in-public", "dev-tooling", "smart-ai-workflow", "cool-repo", "career-notes"];
    const lines = out.split("\n").filter((l) => /score check/i.test(l) && pillars.some((p) => l.includes(p)));
    const named = lines.map((l) => pillars.filter((p) => l.includes(p)));
    expect(named, "stats.md should hold exactly one Score check line for each over-rated pillar").toEqual(
      expect.arrayContaining([["build-in-public"], ["dev-tooling"]])
    );
    expect(lines.length).toBe(2);
    for (const l of lines) expect(l).toMatch(/lower|over-?rat/i);
  });
});
