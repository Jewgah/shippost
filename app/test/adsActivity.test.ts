import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// /activity shows a project's ad spend from its ads.json (written by ads.mjs --sync), only its own
// sp:<id>: campaigns, what is left under the ceiling, the last sync, and one line per boosted post.
// No network call while it renders (fetch is a spy that fails the test).

(globalThis as { React?: typeof React }).React = React;
let cookie: string | undefined;
vi.mock("next/navigation", () => ({ usePathname: () => "/activity", useRouter: () => ({ push() {}, refresh() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "shippost-brand" && cookie ? { value: cookie } : undefined), getAll: () => [], has: () => false }),
  headers: async () => new Headers(),
}));

let tmp: string, home: string, drafts: string;
const saved = { HOME: process.env.HOME, CFG: process.env.SHIPPOST_CONFIG, fetch: globalThis.fetch };
const writeJson = (f: string, o: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o));
};
const FB = "100000000000001_200000000000002";
const IG = "17900000000000003";

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ads-activity-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Main" }, output: { draftsDir: drafts } }));
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  globalThis.fetch = vi.fn(async () => {
    throw new Error("no network while rendering");
  }) as unknown as typeof fetch;
  writeJson(path.join(home, ".shippost", "brands.json"), {
    default: "main",
    brands: [
      { id: "main", name: "Main", accounts: {} },
      { id: "acme", name: "Acme", accounts: {}, ads: { metaAdAccountId: "act_0000000001", knownSpendCap: 200, maxCpc: 2, ceiling: { amount: 100, currency: "ILS" } } },
      { id: "nocap", name: "No cap", accounts: {}, ads: { metaAdAccountId: "act_0000000002", knownSpendCap: 200 } },
    ],
  });
  const L = (brand: string, channel: string, postId: string) => JSON.stringify({ at: "2031-03-01T12:00:00Z", brand, channel, account: "a", postId, url: "", draft: "d", option: 1, kind: "text", cost: null });
  fs.mkdirSync(drafts, { recursive: true });
  fs.writeFileSync(path.join(drafts, "ledger.jsonl"), [L("acme", "facebook", FB), L("acme", "linkedin", "urn:li:share:9"), L("nocap", "facebook", "100000000000001_5")].join("\n") + "\n");
  writeJson(path.join(drafts, "brands", "acme", "ads.json"), {
    syncedAt: "2031-03-04T10:20:00.000Z",
    accountId: "act_0000000001",
    currency: "ILS",
    unit: 100,
    accountSpent: 900,
    campaigns: [
      { campaignId: "11", name: `sp:acme:${FB}`, spend: 20, impressions: 1500, clicks: 8, days: [], adStatus: "ACTIVE" },
      { campaignId: "12", name: `sp:acme:${IG}`, spend: 0, impressions: 0, clicks: 0, days: [], adStatus: "DISAPPROVED" },
      { campaignId: "13", name: "sp:other:1_2", spend: 30, impressions: 1, clicks: 1, days: [], adStatus: "ACTIVE" },
      { campaignId: "14", name: "Summer sale", spend: 40, impressions: 1, clicks: 1, days: [], adStatus: "ACTIVE" },
    ],
    boosts: [],
  });
  cookie = "acme";
});
afterEach(() => {
  process.env.HOME = saved.HOME;
  process.env.SHIPPOST_CONFIG = saved.CFG;
  globalThis.fetch = saved.fetch;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function render(searchParams: Record<string, string> = {}): Promise<string> {
  const { default: Page } = await import("@/app/activity/page");
  const { prelude } = await prerender(createElement(Page as React.ComponentType<Record<string, unknown>>, { searchParams: Promise.resolve(searchParams) }));
  return new Response(prelude).text();
}
const text = (h: string) => h.replace(/<!--.*?-->/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const block = (h: string, attr: string) => {
  const i = h.indexOf(attr);
  if (i < 0) return "";
  const open = h.lastIndexOf("<", i);
  const tag = /^<(\w+)/.exec(h.slice(open))![1];
  const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "g");
  re.lastIndex = open;
  let d = 0;
  for (let m = re.exec(h); m; m = re.exec(h)) {
    if (m[1]) d--;
    else if (!m[2]) d++;
    if (d === 0) return h.slice(open, m.index + m[0].length);
  }
  return h.slice(open);
};

describe("/activity ad spend", () => {
  it("sums only the project's sp:acme: campaigns, shows what is left, the last sync and a Sync button", async () => {
    const html = await render();
    const spend = text(block(html, 'data-spend="acme"'));
    expect(spend).toContain("20 ILS");
    expect(spend).not.toMatch(/(^|\s)(50|90|900) ILS/);
    expect(spend).toContain("left: 80 ILS");
    expect(spend).toMatch(/last sync 2031-03-04/);
    expect(spend).toContain("Sync");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("gives each boosted post its numbers, review state and advice; another project's campaign gets no line", async () => {
    const html = await render();
    const fb = text(block(html, `data-boost="${FB}"`));
    expect(fb).toContain("20 ILS spent");
    expect(fb).toContain("1500 impressions");
    expect(fb).toContain("8 clicks");
    expect(fb).toContain("2.50 ILS per click");
    expect(fb).toContain("active");
    expect(fb).toContain("Recommendation: Pause it");
    expect(fb).toContain("Pause");
    expect(text(block(html, `data-boost="${IG}"`))).toContain("rejected");
    expect(html).not.toContain('data-boost="1_2"');
  });

  it("offers Boost on the project's Facebook post only, and none for a project with no ceiling", async () => {
    let html = await render();
    expect(text(block(html, `data-post="${FB}"`))).toContain("Boost");
    expect(text(block(html, 'data-post="urn:li:share:9"'))).not.toContain("Boost");
    cookie = "nocap";
    html = await render();
    expect(text(block(html, 'data-post="100000000000001_5"'))).toContain("Boost (no ceiling set)");
    expect(text(block(html, 'data-spend="nocap"'))).toContain("none set: Boost is off");
  });

  it("with all projects shown, only the selected project's block has ad buttons (the route acts on the selected one)", async () => {
    cookie = "nocap";
    const html = await render({ project: "all" });
    const acmeHtml = block(html, 'data-spend="acme"');
    expect(text(acmeHtml)).toContain("20 ILS");
    expect(acmeHtml).not.toContain("<button");
    expect(text(block(html, 'data-spend="nocap"'))).toContain("Sync ad spend");
  });
});
