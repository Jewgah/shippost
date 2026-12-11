import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-LEDGER, 3 of 3): the Activity page (/activity, server-rendered,
// linked by an icon in the top bar) reads ONLY `<draftsDir>/ledger.jsonl` for posts. For the project
// selected in the top bar (the `shippost-brand` cookie), or for every project with ?project=all: one
// row per account (posts in the last 7 and 30 days, the last post's link), the posts newest first,
// ?channel=<c> keeps one channel; a Spend block per project with posting costs for this month and in
// total, per currency, never added across currencies; ad spend reads "no ad account connected"
// unless the registry holds one; the ceiling when set. No network call while it renders.
//
// Markup contract (named in the intents): an account row carries data-account="<projectId>/<channel>",
// its 7-day and 30-day counts sit in elements carrying data-last7 / data-last30 (the number as their
// text), its last post is an <a href> to that post's url; a post row carries data-post="<postId>"
// (empty value when the line has none); a project's Spend block carries data-spend="<projectId>".

(globalThis as { React?: typeof React }).React = React;
let pathname = "/activity";
let cookieBrand: string | undefined;
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push() {}, refresh() {}, replace() {}, back() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
  notFound: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (n === "shippost-brand" && cookieBrand ? { name: n, value: cookieBrand } : undefined),
    getAll: () => (cookieBrand ? [{ name: "shippost-brand", value: cookieBrand }] : []),
    has: (n: string) => n === "shippost-brand" && Boolean(cookieBrand),
  }),
  headers: async () => new Headers(),
}));

const PAGE_SPEC = "@/app/activity/page";
let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const drafts = () => path.join(tmp, "drafts");
const sp = () => path.join(home, ".shippost");
const MIN = 60_000;
const DAY = 24 * 3600_000;

function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
}

async function renderPage(searchParams: Record<string, string> = {}): Promise<string> {
  let mod: { default?: unknown } | null = null;
  try {
    mod = (await import(/* @vite-ignore */ PAGE_SPEC)) as { default?: unknown };
  } catch (e) {
    throw new Error(`LEDGER-PAGE: the Activity page must be served at /activity (${String(e).slice(0, 200)})`);
  }
  const Page = mod.default as React.ComponentType<Record<string, unknown>>;
  const el = createElement(Page, { params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) });
  const { prelude } = await prerender(el);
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

const text = (html: string) =>
  html
    .replace(/<!--.*?-->/gs, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ");

const VOID = /^(input|img|br|hr|meta|link|source|area|col|embed|wbr)$/;
function elementAt(html: string, at: number): string {
  const open = html.lastIndexOf("<", at);
  const tag = /^<([a-zA-Z0-9]+)/.exec(html.slice(open))?.[1] ?? "";
  if (!tag || VOID.test(tag)) return html.slice(open, html.indexOf(">", at) + 1);
  const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "g");
  re.lastIndex = open;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[1]) depth--;
    else if (!m[2]) depth++;
    if (depth === 0) return html.slice(open, m.index + m[0].length);
  }
  return html.slice(open);
}
const byAttr = (html: string, attr: string, value: string): string => {
  const i = html.indexOf(`${attr}="${value}"`);
  return i < 0 ? "" : elementAt(html, i);
};
const attrValues = (html: string, attr: string): string[] => [...html.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, "g"))].map((m) => m[1]);
const count = (row: string, attr: string): number | null => {
  const i = row.indexOf(attr);
  if (i < 0) return null;
  const n = /-?\d+/.exec(text(elementAt(row, i)));
  return n ? Number(n[0]) : null;
};
const hrefs = (html: string) => [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-ledger-page-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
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
});

beforeEach(() => {
  cookieBrand = undefined;
  fs.rmSync(sp(), { recursive: true, force: true });
  fs.rmSync(drafts(), { recursive: true, force: true });
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function seed() {
  writeJson(path.join(sp(), "brands.json"), {
    default: "main",
    brands: [
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "main_x", created: true }, reddit: { username: "main_r", created: true } } },
      {
        id: "acme",
        name: "Acme",
        kind: "product",
        siteUrl: "https://acme.example.com",
        repos: [],
        ads: { metaAdAccountId: "act_0000000000", ceiling: { amount: 150, currency: "EUR" } },
        accounts: { linkedin: { created: true }, x: { handle: "acme_social", created: true }, facebook: { pageId: "100000000000001", created: true } },
      },
    ],
  });
  const now = Date.now();
  const iso = (ago: number) => new Date(now - ago).toISOString();
  const L = (o: Record<string, unknown>) => ({ draft: "2031-01-01_090000", option: 1, kind: "text", cost: null, ...o });
  // Written in no particular order on purpose: the page sorts newest first.
  const lines = [
    L({ at: iso(20 * DAY), brand: "acme", channel: "x", account: "acme_social", postId: "a3", url: "https://x.com/i/status/9003" }),
    L({ at: iso(1 * MIN), brand: "acme", channel: "x", account: "acme_social", postId: "a1", url: "https://x.com/i/status/9001", cost: { amount: 0.25, currency: "USD", why: "X post" } }),
    L({ at: iso(5 * MIN), brand: "main", channel: "x", account: "main_x", postId: "m1", url: "https://x.com/i/status/8001", cost: { amount: 0.5, currency: "USD", why: "X post" } }),
    L({ at: iso(45 * DAY), brand: "acme", channel: "x", account: "acme_social", postId: "a4", url: "https://x.com/i/status/9004", kind: "thread", cost: { amount: 1.25, currency: "USD", why: "X thread" } }),
    L({ at: iso(2 * DAY), brand: "acme", channel: "x", account: "acme_social", postId: "a2", url: "https://x.com/i/status/9002" }),
    L({ at: iso(3 * MIN), brand: "acme", channel: "facebook", account: "acme_page", postId: "a5", url: "https://www.facebook.com/100000000000001/posts/5", kind: "image", cost: { amount: 3.4, currency: "EUR", why: "boosted" } }),
    L({ at: iso(10 * DAY), brand: "acme", channel: "linkedin", account: "acme_li", postId: "a6", url: "https://www.linkedin.com/feed/update/urn:li:share:6" }),
    L({ at: iso(1 * DAY), brand: "main", channel: "reddit", account: "main_r", postId: null, url: null }),
  ];
  fs.mkdirSync(drafts(), { recursive: true });
  fs.writeFileSync(path.join(drafts(), "ledger.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

describe("SP-LEDGER Activity page", () => {
  it("the top bar links /activity", async () => {
    const { default: TopBar } = await import("@/components/TopBar");
    const html = renderToStaticMarkup(createElement(TopBar, { brandName: "Acme", brands: [{ id: "main", name: "Main Co" }, { id: "acme", name: "Acme" }], brand: "main" }));
    expect(hrefs(html), "LEDGER-TOPBAR: the top bar links the Activity page").toContain("/activity");
  });

  it("the selected project: account rows, posts newest first, a channel filter, and its Spend per currency", async () => {
    seed();
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input));
      throw new Error("the test blocks the network");
    }) as typeof fetch;
    let html = "";
    try {
      cookieBrand = "acme";
      html = await renderPage();
      // Positive control: the recorder is the fetch in place.
      await globalThis.fetch("http://control.invalid/").catch(() => {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(calls, "LEDGER-NO-NET: rendering the page makes no network call").toEqual(["http://control.invalid/"]);

    // One row per account of the selected project, none of another project's.
    const rows = attrValues(html, "data-account").sort();
    expect(rows, "LEDGER-ROWS: one row per account of the selected project").toEqual(["acme/facebook", "acme/linkedin", "acme/x"]);
    const x = byAttr(html, "data-account", "acme/x");
    expect(text(x), "the row names its handle").toContain("acme_social");
    expect(count(x, "data-last7"), "LEDGER-ROWS: acme/x posts in the last 7 days").toBe(2);
    expect(count(x, "data-last30"), "LEDGER-ROWS: acme/x posts in the last 30 days").toBe(3);
    expect(hrefs(x), "LEDGER-ROWS: the last post's link").toContain("https://x.com/i/status/9001");
    const li = byAttr(html, "data-account", "acme/linkedin");
    expect(count(li, "data-last7")).toBe(0);
    expect(count(li, "data-last30")).toBe(1);

    // Posts newest first, only this project's.
    expect(attrValues(html, "data-post"), "LEDGER-POSTS: the selected project's posts, newest first").toEqual(["a1", "a5", "a2", "a6", "a3", "a4"]);

    // Spend: per currency, this month and in total, never added across currencies.
    const spend = text(byAttr(html, "data-spend", "acme"));
    expect(spend, "LEDGER-SPEND: acme has a Spend block").not.toBe("");
    expect(spend, "LEDGER-SPEND: USD this month").toMatch(/0[.,]25/);
    expect(spend, "LEDGER-SPEND: USD in total").toMatch(/\b1[.,]50?\b/);
    expect(spend, "LEDGER-SPEND: EUR").toMatch(/3[.,]40?\b/);
    expect(spend).toMatch(/USD|\$/);
    expect(spend).toMatch(/EUR|€/);
    expect(spend, "LEDGER-SPEND: never added across currencies").not.toMatch(/3[.,]65\b|4[.,]90?\b/);
    expect(spend, "LEDGER-SPEND: the ceiling").toMatch(/\b150\b/);
    expect(spend, "acme has an ad account in the registry").not.toMatch(/no ad account connected/i);
    expect(text(html), "LEDGER-CEILING-NOTE: the page says only posts sent through shippost or marked by hand are counted").toMatch(/by hand/i);

    // The channel filter keeps one channel.
    const onlyX = await renderPage({ channel: "x" });
    expect(attrValues(onlyX, "data-post"), "LEDGER-FILTER: ?channel=x keeps the X posts only").toEqual(["a1", "a2", "a3", "a4"]);
  });

  it("All projects: every project's accounts and posts, and a Spend block each; a project without an ad account says so", async () => {
    seed();
    cookieBrand = "acme";
    const html = await renderPage({ project: "all" });
    expect(attrValues(html, "data-account").sort(), "LEDGER-ALL: every project's accounts").toEqual(["acme/facebook", "acme/linkedin", "acme/x", "main/reddit", "main/x"]);
    expect(attrValues(html, "data-post"), "LEDGER-ALL: every post, newest first").toEqual(["a1", "a5", "m1", "", "a2", "a6", "a3", "a4"]);
    const main = text(byAttr(html, "data-spend", "main"));
    expect(main, "LEDGER-ALL: main has its own Spend block").not.toBe("");
    expect(main, "LEDGER-SPEND: main's posting cost").toMatch(/0[.,]50?\b/);
    expect(main, "LEDGER-SPEND: main's ad spend").toMatch(/no ad account connected/i);
    expect(main, "main's block is not acme's").not.toMatch(/\b150\b/);
    expect(byAttr(html, "data-spend", "acme"), "LEDGER-ALL: acme has its own Spend block").not.toBe("");
  });

  it("a fresh install with no ledger renders empty and creates no registry", async () => {
    const html = await renderPage();
    expect(attrValues(html, "data-post"), "LEDGER-EMPTY: no post").toEqual([]);
    expect(text(html), "LEDGER-EMPTY: no ad account").toMatch(/no ad account connected/i);
    expect(fs.existsSync(path.join(sp(), "brands.json")), "LEDGER-EMPTY: rendering never creates brands.json").toBe(false);
  });
});
