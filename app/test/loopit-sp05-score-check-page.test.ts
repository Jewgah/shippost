import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseDraft } from "@/lib/draftParser";
import { analyze } from "../scripts/stats-insights.mjs";

// Acceptance check (loopit SP-05): the /stats page shows a "Score check" section that matches
// posts published through shippost (posted queue items) to their stats rows by text, then shows one
// row per matched post and one line per pillar with 2+ matched posts, flagging over-rated pillars.
// Temp config and temp drafts folder only, invented text only.

// The refresh button is a client component that needs the Next app router: not under test here.
vi.mock("@/components/RefreshStats", () => ({ default: () => null }));
// The test transform compiles JSX to React.createElement (tsconfig jsx: preserve), which needs React in scope.
(globalThis as unknown as { React: typeof React }).React = React;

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp05-page-"));
});
afterAll(() => {
  delete process.env.SHIPPOST_CONFIG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function renderStats(cfg: string): Promise<string> {
  process.env.SHIPPOST_CONFIG = cfg;
  vi.resetModules();
  const mod = await import("@/app/stats/page");
  const el = await (mod.default as unknown as () => unknown)();
  return renderToStaticMarkup(el as Parameters<typeof renderToStaticMarkup>[0]);
}

/** The Score check section: from its heading to the next <section>, as rows of plain text. */
function scoreSection(html: string): { text: string; chunks: string[] } {
  const at = html.search(/score check/i);
  expect(at, "the /stats page has no \"Score check\" section").toBeGreaterThanOrEqual(0);
  const next = html.indexOf("<section", at);
  const part = html.slice(at, next === -1 ? undefined : next);
  const plain = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
  return { text: plain(part), chunks: part.split(/<\/(?:tr|li|p)>/).map(plain).filter(Boolean) };
}

describe("stats page score check", () => {
  it("shows one row per matched post and flags the over-rated pillar", async () => {
    const all = fixtures([6, 7]);
    // Fixture sanity: the drafts parse with the scores the check relies on.
    const d = parseDraft(draftMd(all.filter((f) => f.draft === "2026-11-15_090000_top")));
    expect(d.options.find((o) => o.n === 12)?.score).toBe(9);
    const { cfg } = buildWorld(path.join(tmp, "full"), all, all, UNMATCHED.slice(0, 2), analyze as never);
    const html = await renderStats(cfg);
    const { text, chunks } = scoreSection(html);
    expect(text).not.toMatch(/not enough data/i);

    const topics = all.map((f) => f.topic);
    const row = (f: Fx) => {
      const c = chunks.find((x) => x.includes(f.topic));
      expect(c, `no Score check row for the matched post "${f.topic}"`).toBeTruthy();
      return c as string;
    };
    // Every matched post has a row with its pillar, predicted score and impressions; the repost (C1) is matched on its shared text.
    for (const f of all) {
      const r = row(f);
      expect(r).toContain(f.pillar);
      expect(r).toContain(String(f.impressions));
      expect(r).toContain(String(f.score));
    }
    // Ratio to the author's median impressions (600): 900 is 1.5x, 600 is 1x.
    expect(row(all[6])).toMatch(/1\.5|150\s?%/);
    expect(row(all[4])).toMatch(/\b1(\.0+)?\s?x|100\s?%|\b1\.0+\b/);
    // Posts written outside shippost get no row.
    for (const u of UNMATCHED) expect(text).not.toContain(u.text.slice(0, 30));

    // Pillar lines: chunks naming a pillar but no single post's topic.
    const pillarLine = (p: string) => chunks.filter((c) => c.includes(p) && !topics.some((t) => c.includes(t)));
    const bip = pillarLine("build-in-public");
    expect(bip.length, "no pillar line for build-in-public (2 matched posts)").toBe(1);
    expect(bip[0]).toMatch(/over-?rated/i);
    expect(bip[0]).toContain("125"); // median of 100 and 150
    expect(bip[0]).toMatch(/9\.2|9\.3/); // average of 9 and 9.5
    const smart = pillarLine("smart-ai-workflow");
    expect(smart.length, "no pillar line for smart-ai-workflow (3 matched posts)").toBe(1);
    expect(smart[0]).toContain("850");
    expect(smart[0]).not.toMatch(/over-?rated/i);
    // Low reach but an average score under 9: not over-rated.
    const dev = pillarLine("dev-tooling");
    expect(dev.length).toBe(1);
    expect(dev[0]).not.toMatch(/over-?rated/i);
    // A pillar with a single matched post gets no line.
    expect(pillarLine("cool-repo")).toEqual([]);
    expect(pillarLine("career-notes")).toEqual([]);
  });

  it("says there is not enough data yet with fewer than 3 matched posts", async () => {
    const all = fixtures([6, 7]);
    const posted = [all[0], all[4]];
    const { cfg } = buildWorld(path.join(tmp, "few"), posted, all, UNMATCHED, analyze as never);
    const html = await renderStats(cfg);
    const { text } = scoreSection(html);
    expect(text, "the Score check section should say there is not enough data yet").toMatch(/not enough data/i);
    for (const f of posted) expect(text).not.toContain(f.topic);
  });
});
