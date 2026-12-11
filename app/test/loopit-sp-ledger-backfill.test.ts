import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-LEDGER, 2 of 3): a one time, idempotent backfill copies the posted
// queue items that predate the ledger (`<draftsDir>/.linkedin/*.json` and `x/.queue/*.json` with
// status "posted") into `<draftsDir>/ledger.jsonl`, by the time the Activity page (/activity) renders.
// Only "posted" items; a post already in the ledger (same channel and post id) is never added twice;
// rendering again adds nothing; files next to the items (render state) are ignored. The page then
// lists the backfilled posts (a post row carries data-post="<postId>").

(globalThis as { React?: typeof React }).React = React;
vi.mock("next/navigation", () => ({
  usePathname: () => "/activity",
  useRouter: () => ({ push() {}, refresh() {}, replace() {}, back() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
  notFound: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }),
  headers: async () => new Headers(),
}));

const PAGE_SPEC = "@/app/activity/page";
type Line = Record<string, unknown>;
let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const drafts = () => path.join(tmp, "drafts");
const ledgerFile = () => path.join(drafts(), "ledger.jsonl");
const DAY = 24 * 3600_000;

function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
}
const ledger = (): Line[] =>
  fs.existsSync(ledgerFile())
    ? fs
        .readFileSync(ledgerFile(), "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as Line)
    : [];

async function renderPage(): Promise<string> {
  let mod: { default?: unknown } | null = null;
  try {
    mod = (await import(/* @vite-ignore */ PAGE_SPEC)) as { default?: unknown };
  } catch (e) {
    throw new Error(`LEDGER-PAGE: the Activity page must be served at /activity (${String(e).slice(0, 200)})`);
  }
  const Page = mod.default as React.ComponentType<Record<string, unknown>>;
  const { prelude } = await prerender(createElement(Page, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
  const reader = prelude.getReader();
  let html = "";
  const dec = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += dec.decode(value, { stream: true });
  }
  return html + dec.decode();
}
const attrValues = (html: string, attr: string): string[] => [...html.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, "g"))].map((m) => m[1].replace(/&amp;/g, "&"));

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-ledger-backfill-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main Co", siteUrl: "https://example.com" },
      output: { draftsDir: drafts(), recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  writeJson(path.join(home, ".shippost", "brands.json"), {
    default: "main",
    brands: [{ id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "main_x", created: true } } }],
  });
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-LEDGER backfill", () => {
  it("copies every posted LinkedIn and X queue item once, skips the rest, and the page lists them", async () => {
    const now = Date.now();
    const iso = (ago: number) => new Date(now - ago).toISOString();
    const li = path.join(drafts(), ".linkedin");
    const xq = path.join(drafts(), "x", ".queue");
    const base = { topic: "t", mode: "personal", text: "A post.", repost: "", createdAt: iso(9 * DAY) };
    const liPostedAt = iso(3 * DAY);
    writeJson(path.join(li, "li-posted.json"), { ...base, id: "li-posted", draft: "2031-01-03_090000", option: 2, status: "posted", postedAt: liPostedAt, urn: "urn:li:share:7001" });
    writeJson(path.join(li, "li-posted.render.json"), { state: "done", done: 3, total: 3 });
    writeJson(path.join(li, "li-queued.json"), { ...base, id: "li-queued", draft: "2031-01-04_090000", option: 1, status: "queued" });
    writeJson(path.join(li, "li-failed.json"), { ...base, id: "li-failed", draft: "2031-01-05_090000", option: 1, status: "failed", error: "boom" });
    const xPostedAt = iso(2 * DAY);
    writeJson(path.join(xq, "x-chain.json"), {
      ...base,
      id: "x-chain",
      channel: "x",
      draft: "2031-01-06_120000",
      option: 3,
      thread: ["Two."],
      comment: "",
      status: "posted",
      postedAt: xPostedAt,
      xIds: ["7101", "7102"],
      url: "https://x.com/i/status/7101",
    });
    writeJson(path.join(xq, "x-known.json"), {
      ...base,
      id: "x-known",
      channel: "x",
      draft: "2031-01-07_120000",
      option: 1,
      thread: [],
      comment: "",
      status: "posted",
      postedAt: iso(1 * DAY),
      xIds: ["7201"],
      url: "https://x.com/i/status/7201",
    });
    writeJson(path.join(xq, "x-half.json"), { ...base, id: "x-half", channel: "x", draft: "2031-01-08_120000", option: 1, status: "failed", xIds: ["7301"] });
    // x-known already went through a poster that wrote its line.
    const known = { at: iso(1 * DAY), brand: "main", channel: "x", account: "main_x", postId: "7201", url: "https://x.com/i/status/7201", draft: "2031-01-07_120000", option: 1, kind: "text", cost: null };
    fs.writeFileSync(ledgerFile(), JSON.stringify(known) + "\n");

    const html = await renderPage();
    const lines = ledger();
    const ids = lines.map((l) => `${l.channel}:${String(l.postId)}`).sort();
    expect(ids, "LEDGER-BACKFILL: every posted queue item once, the known one not doubled, queued and failed items absent").toEqual([
      "linkedin:urn:li:share:7001",
      "x:7101",
      "x:7201",
    ]);
    const liLine = lines.find((l) => l.channel === "linkedin")!;
    expect({ brand: liLine.brand, draft: liLine.draft, option: liLine.option }, "LEDGER-BACKFILL: the LinkedIn line keeps its project, draft and option").toEqual({
      brand: "main",
      draft: "2031-01-03_090000",
      option: 2,
    });
    expect(Date.parse(String(liLine.at)), "LEDGER-BACKFILL: the line is dated when the item was posted").toBe(Date.parse(liPostedAt));
    const xLine = lines.find((l) => String(l.postId) === "7101")!;
    expect({ brand: xLine.brand, draft: xLine.draft, option: xLine.option, url: xLine.url }).toEqual({
      brand: "main",
      draft: "2031-01-06_120000",
      option: 3,
      url: "https://x.com/i/status/7101",
    });
    expect(Date.parse(String(xLine.at))).toBe(Date.parse(xPostedAt));
    expect(lines.find((l) => String(l.postId) === "7201"), "the line that was there is kept as it was").toEqual(known);

    const shown = attrValues(html, "data-post");
    for (const id of ["urn:li:share:7001", "7101", "7201"]) expect(shown, `LEDGER-BACKFILL: the page lists the backfilled post ${id}`).toContain(id);

    // Again: idempotent.
    await renderPage();
    await renderPage();
    expect(ledger().length, "LEDGER-BACKFILL-IDEMPOTENT: rendering again adds nothing").toBe(3);
  });
});
