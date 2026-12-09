import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Acceptance checks (loopit SP-10): once old batches sit in <draftsDir>/archive/, the readers that open
// a draft by a queue item's id keep working (the /stats Score check finds an archived batch's score),
// and the dashboard's "Older drafts" count leaves archived files out and shows a small "N archived" note,
// while a board option whose _Source:_ names an archived batch still renders.
// Temp config + an fs.mkdtemp drafts folder only, invented text only. The archive is laid out by hand:
// the archive script itself is never run here.

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect to ${to}`);
  },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
// The test transform compiles JSX to React.createElement (tsconfig jsx: preserve), which needs React in scope.
(globalThis as unknown as { React: typeof React }).React = React;

const EM = "\u2014";
const DAY = 86_400_000;
const d = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

interface Opt {
  n: number;
  topic: string;
  score: number;
  source?: string;
}
const draftMd = (opts: Opt[]) =>
  `# LinkedIn drafts test batch\n\n` +
  opts
    .map(
      (o) =>
        `## Option ${o.n} ${EM} build-in-public ${EM} ${o.topic}   (${o.score}/10)\n**A. Company post**\nInvented post text about ${o.topic}, long enough to look real.\n\n_Why it works:_ concrete.\n${o.source ? `_Source:_ ${o.source}\n` : ""}\n---\n`
    )
    .join("\n");

let tmp: string;
beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp10-readers-")));
});
afterAll(() => {
  delete process.env.SHIPPOST_CONFIG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function world(name: string) {
  const root = path.join(tmp, name);
  const draftsDir = path.join(root, "drafts");
  fs.mkdirSync(path.join(draftsDir, ".linkedin"), { recursive: true });
  const cfg = path.join(root, "config.json");
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      author: { name: "Test Author", bio: "bio" },
      brand: { name: "TestBrand" },
      scrub: { clientNames: [] },
      output: { draftsDir, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      engine: { claudeBin: "/usr/bin/false" },
      app: {},
    })
  );
  fs.writeFileSync(path.join(draftsDir, "recent-posts.md"), "# recent posts\n");
  expect(fs.realpathSync(draftsDir).startsWith(tmp + path.sep), "GUARD: drafts dir must sit under the temp folder").toBe(true);
  const w = (f: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(draftsDir, f)), { recursive: true });
    fs.writeFileSync(path.join(draftsDir, f), body);
  };
  return { draftsDir, cfg, w };
}

const posted = (id: string, draft: string, option: number, topic: string) => ({
  id,
  draft,
  option,
  topic,
  pillar: "build-in-public",
  mode: "personal",
  text: `Invented post text about ${topic}, long enough to look real.`,
  repost: "",
  status: "posted",
  createdAt: new Date(Date.now() - 50 * DAY).toISOString(),
  postedAt: new Date(Date.now() - 50 * DAY).toISOString(),
  urn: `urn:li:ugcPost:${id}`,
});

describe("archived drafts stay readable", () => {
  it("score check reads a posted item's score from an archived batch", async () => {
    const { draftsDir, cfg, w } = world("score");
    process.env.SHIPPOST_CONFIG = cfg;
    const archived = `${d(60)}_090000`;
    const live = `${d(10)}_090000`;
    w(`archive/${archived}.md`, draftMd([{ n: 1, topic: "first archived", score: 7.5 }, { n: 3, topic: "third archived", score: 9.1 }]));
    w(`${live}.md`, draftMd([{ n: 2, topic: "live batch", score: 6.4 }]));
    w(".linkedin/q1.json", JSON.stringify(posted("q1", archived, 3, "third archived")));
    w(".linkedin/q2.json", JSON.stringify(posted("q2", live, 2, "live batch")));
    w(".linkedin/q3.json", JSON.stringify(posted("q3", `${d(61)}_090000`, 1, "a batch that is gone")));
    vi.resetModules();
    const { readPublished } = await import("../scripts/score-check.mjs");
    const rows = readPublished(draftsDir) as Array<{ topic: string; score: number | null }>;
    const by = (t: string) => rows.find((r) => r.topic === t);
    expect(by("live batch")?.score, "a batch still in the drafts folder keeps its score").toBe(6.4);
    expect(by("third archived")?.score, "ARCHIVED-SCORE: a posted item whose batch sits in archive/ must get its predicted score from the archived file").toBe(9.1);
    expect(by("a batch that is gone")?.score ?? null, "a batch in neither place has no score").toBeNull();
  });

  async function renderHome(cfg: string): Promise<string> {
    process.env.SHIPPOST_CONFIG = cfg;
    vi.resetModules();
    const mod = await import("@/app/page");
    const el = await (mod.default as unknown as (p: unknown) => Promise<unknown>)({ searchParams: Promise.resolve({}) });
    return renderToStaticMarkup(el as Parameters<typeof renderToStaticMarkup>[0]);
  }
  const plain = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

  it("dashboard: Older drafts leaves archived files out, shows the archived note, and the board still renders", async () => {
    const { cfg, w } = world("home");
    const board = `${d(70)}_top`;
    const oldArchived = `${d(60)}_090000`;
    const merged = `${d(5)}_090000`;
    w(`${board}.md`, draftMd([
      { n: 1, topic: "option from an archived batch", score: 9.4, source: `${oldArchived}.md option 2` },
      { n: 2, topic: "option from a recent batch", score: 8.1, source: `${merged}.md option 1` },
    ]));
    w(".board", `${board}\n`);
    w(`${d(75)}_090000.md`, draftMd([{ n: 1, topic: "kept old batch", score: 7 }])); // older than the board, not archived
    w(`${merged}.md`, draftMd([{ n: 1, topic: "option from a recent batch", score: 8.1 }])); // merged into the board: older
    w(`${d(3)}_090000.md`, draftMd([{ n: 1, topic: "fresh unmerged batch", score: 8 }])); // recent
    w(`archive/${oldArchived}.md`, draftMd([{ n: 2, topic: "option from an archived batch", score: 9.4 }]));
    w(`archive/${d(45)}_090000.md`, draftMd([{ n: 1, topic: "another archived batch", score: 6 }]));
    w(`archive/${d(90)}.md`, draftMd([{ n: 1, topic: "a third archived batch", score: 6 }]));

    const text = plain(await renderHome(cfg));
    expect(text, "the board option whose _Source:_ names an archived batch must still render").toContain("option from an archived batch");
    expect(text).toContain("option from a recent batch");
    const m = text.match(/Older drafts \((\d+)\)/);
    expect(m, "the dashboard shows the Older drafts count").toBeTruthy();
    expect(Number(m?.[1]), "Older drafts counts only the files still in the drafts folder").toBe(2);
    expect(text, "ARCHIVED-NOTE: the dashboard must show a small \"3 archived\" note").toMatch(/\b3 archived\b/i);
  });

  it("dashboard: no archived note when nothing is archived", async () => {
    const { cfg, w } = world("none");
    const board = `${d(70)}_top`;
    w(`${board}.md`, draftMd([{ n: 1, topic: "only board option", score: 9 }]));
    w(".board", `${board}\n`);
    w(`${d(75)}_090000.md`, draftMd([{ n: 1, topic: "kept old batch", score: 7 }]));
    const text = plain(await renderHome(cfg));
    expect(text).toMatch(/Older drafts \(1\)/);
    expect(text, "with nothing archived the note is absent (no \"0 archived\")").not.toMatch(/\b\d+ archived\b/i);
  });
});
