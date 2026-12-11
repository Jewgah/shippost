import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// /activity reads posts from the ledger only (after the idempotent backfill of posted queue items),
// and POST /api/pick ("I posted this") writes a hand line. HOME and the config are temp dirs.

(globalThis as { React?: typeof React }).React = React;
let cookie: string | undefined;
vi.mock("next/navigation", () => ({ usePathname: () => "/activity", useRouter: () => ({ push() {}, refresh() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "shippost-brand" && cookie ? { value: cookie } : undefined), getAll: () => [], has: () => false }),
  headers: async () => new Headers(),
}));

let tmp: string, home: string, drafts: string;
const saved = { HOME: process.env.HOME, CFG: process.env.SHIPPOST_CONFIG };
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-activity-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Acme" }, output: { draftsDir: drafts } }));
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  cookie = undefined;
});
afterEach(() => {
  process.env.HOME = saved.HOME;
  process.env.SHIPPOST_CONFIG = saved.CFG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const writeJson = (f: string, o: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o));
};
const registry = () =>
  writeJson(path.join(home, ".shippost", "brands.json"), {
    default: "acme",
    brands: [
      { id: "acme", name: "Acme", accounts: { x: { handle: "@acme" } } },
      { id: "beta", name: "Beta", accounts: { reddit: { username: "beta_r" } }, ads: { metaAdAccountId: "act_1", ceiling: { amount: 300, currency: "EUR" } } },
    ],
  });
const ledgerLines = () => fs.readFileSync(path.join(drafts, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const L = (o: Record<string, unknown>) => ({ at: new Date().toISOString(), brand: "acme", channel: "x", account: "acme", postId: "", url: "", draft: "d", option: 1, kind: "text", cost: null, ...o });

async function render(searchParams: Record<string, string> = {}): Promise<string> {
  const { default: Page } = await import("@/app/activity/page");
  const { prelude } = await prerender(createElement(Page as React.ComponentType<Record<string, unknown>>, { searchParams: Promise.resolve(searchParams) }));
  return new Response(prelude).text();
}

describe("/activity", () => {
  it("with no ledger and no registry: renders, no post rows, no ad account, never creates brands.json", async () => {
    const html = await render();
    expect(html).not.toContain("data-post=");
    expect(html).toContain("no ad account connected");
    expect(html).toMatch(/by hand/);
    expect(fs.existsSync(path.join(home, ".shippost", "brands.json"))).toBe(false);
    expect(fs.existsSync(path.join(drafts, "ledger.jsonl"))).toBe(false);
  });

  it("backfills posted queue items once, then shows accounts, posts newest first and the spend", async () => {
    registry();
    writeJson(path.join(drafts, ".linkedin", "l1.json"), { id: "l1", draft: "d1", option: 1, status: "posted", postedAt: new Date(Date.now() - 100 * 86400000).toISOString(), urn: "urn:li:activity:11", createdAt: "x" });
    writeJson(path.join(drafts, ".linkedin", "l2.json"), { id: "l2", draft: "d1", option: 2, status: "queued", createdAt: "y" });
    writeJson(path.join(drafts, ".linkedin", "l1.render.json"), { state: "done", done: 3 });
    const recent = new Date(Date.now() - 2 * 86400000).toISOString();
    writeJson(path.join(drafts, "x", ".queue", "x1.json"), { id: "x1", channel: "x", draft: "d2", option: 1, status: "posted", postedAt: recent, xIds: ["77", "78"], url: "https://x.com/i/status/77", text: "a", thread: ["b"], createdAt: "z" });
    fs.writeFileSync(path.join(drafts, "ledger.jsonl"), JSON.stringify(L({ channel: "reddit", brand: "beta", account: "beta_r", draft: "d9" })) + "\n");

    const html = await render();
    expect(ledgerLines().map((l) => `${l.channel}:${l.postId}`)).toEqual(["reddit:", "linkedin:urn:li:activity:11", "x:77"]);
    await render();
    expect(ledgerLines()).toHaveLength(3);

    // The selected (default) project only.
    expect(html).toContain('data-account="acme/x"');
    expect(html).toContain('data-account="acme/linkedin"');
    expect(html).not.toContain('data-account="beta/reddit"');
    expect(html).toMatch(/data-account="acme\/x"[\s\S]*?data-last7="">1<[\s\S]*?data-last30="">1</);
    expect(html).toContain('href="https://x.com/i/status/77"');
    const order = [...html.matchAll(/data-post="([^"]*)"/g)].map((m) => m[1]);
    expect(order).toEqual(["77", "urn:li:activity:11"]);
    expect(html).toContain('data-spend="acme"');
    expect(html).not.toContain('data-spend="beta"');
    // Two X posts without a link (the post and its thread post): 2 times 0.015 USD, the source said.
    expect(html).toMatch(/0\.03 USD/);
    expect(html.replace(/<!-- -->/g, "")).toMatch(/X posts are priced at X(&#x27;|')s pay-per-use rates read 2026-12-10: 0\.015 USD a post, 0\.20 USD when its text holds a link/);
    expect(html).not.toMatch(/price per post is not set/);

    const allHtml = await render({ project: "all", channel: "reddit" });
    expect([...allHtml.matchAll(/data-post="([^"]*)"/g)].map((m) => m[1])).toEqual([""]);
    expect(allHtml).toContain('data-account="beta/reddit"');
    const beta = allHtml.slice(allHtml.indexOf('data-spend="beta"'));
    expect(beta).toMatch(/300 EUR/);
    expect(beta.slice(0, 1200)).not.toContain("no ad account connected");
  });

  it("follows the project cookie", async () => {
    registry();
    fs.writeFileSync(path.join(drafts, "ledger.jsonl"), JSON.stringify(L({ channel: "reddit", brand: "beta", account: "beta_r" })) + "\n");
    cookie = "beta";
    const html = await render();
    expect(html).toContain('data-account="beta/reddit"');
    expect(html).toContain("beta_r");
  });
});

describe("POST /api/pick writes a hand line", () => {
  const post = (body: unknown, cookieHeader?: string) =>
    new Request("http://127.0.0.1:3030/api/pick", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3030", ...(cookieHeader ? { cookie: cookieHeader } : {}) },
      body: JSON.stringify(body),
    });

  it("reddit: one line for the cookie's project, cost null; twice is still one; a refused request writes nothing", async () => {
    registry();
    const { POST } = await import("@/app/api/pick/route");
    const body = { channel: "reddit", date: "2031-03-01_120000", option: 2, companyPost: "the post" };
    expect((await POST(post({ ...body, option: "2" }))).status).toBe(400);
    expect(fs.existsSync(path.join(drafts, "ledger.jsonl"))).toBe(false);
    expect((await POST(post(body, "shippost-brand=beta"))).status).toBe(200);
    expect((await POST(post(body, "shippost-brand=beta"))).status).toBe(200);
    const lines = ledgerLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ channel: "reddit", brand: "beta", account: "beta_r", draft: body.date, option: 2, cost: null, postId: "" });
    await POST(post(body));
    expect(ledgerLines().map((l) => l.brand)).toEqual(["beta", "acme"]);
  });
});

describe("the posters' registry reader agrees with lib/brands.ts", () => {
  it("same default project for the same registry", async () => {
    const { defaultBrandId } = await import("@/lib/brands");
    const { readPostingProject } = await import("@/lib/ledger");
    expect(readPostingProject("Acme").id).toBe(defaultBrandId());
    registry();
    expect(readPostingProject("Acme").id).toBe(defaultBrandId());
    writeJson(path.join(home, ".shippost", "brands.json"), { default: "nope", brands: [{ id: "beta" }] });
    expect(readPostingProject("Acme").id).toBe(defaultBrandId());
  });
});
