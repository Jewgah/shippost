import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-DASH): the Projects page (/projects, server-rendered like /accounts)
// shows one card per project of the registry, main first, a managedBy project last and marked "run by
// <name>" with no action control; each card has one line per social with three read-only checks
// (created, keys connected, post sent) DERIVED from the registry, never from a hand-typed flag; a
// line with no account says so and links to the project's account form in Settings; an Ads line
// with the ceiling and the campaigns typed through PATCH /api/brands; a "next step" sentence
// computed from the gaps in order; "n of m plugged" per card and in total. And the top bar links
// "Projects" before the channel tabs. HOME is a temp dir: the real ~/.shippost is never read.
//
// Markup contract (named in the intents): a card carries data-project="<id>", a social line
// data-social="<channel>", the next-step sentence data-next-step; a check is an <input
// type="checkbox"> (disabled or readonly) or a role="checkbox" element with aria-checked.

(globalThis as { React?: typeof React }).React = React;
let pathname = "/projects";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push() {}, refresh() {}, replace() {}, back() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
  notFound: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }),
  headers: async () => new Headers(),
}));

type Handler = (req: Request) => Promise<Response>;
const SOCIALS = ["linkedin", "x", "facebook", "instagram", "reddit"] as const;

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const sp = () => path.join(home, ".shippost");
const regFile = () => path.join(sp(), "brands.json");

const PAGE_SPEC = "@/app/projects/page";
const ROUTE_SPEC = "@/app/api/brands/route";

function writeJson(file: string, o: unknown, mtime?: Date) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

async function renderPage(): Promise<string> {
  let mod: { default?: unknown } | null = null;
  try {
    mod = (await import(/* @vite-ignore */ PAGE_SPEC)) as { default?: unknown };
  } catch (e) {
    throw new Error(`SPDASH-PAGE: the Projects page must be served at /projects (${String(e).slice(0, 200)})`);
  }
  const Page = mod.default as React.ComponentType<Record<string, unknown>>;
  const el = createElement(Page, { params: Promise.resolve({}), searchParams: Promise.resolve({}) });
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

const text = (html: string) => html.replace(/<!--.*?-->/gs, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");

const VOID = /^(input|img|br|hr|meta|link|source|area|col|embed|wbr)$/;
/** The whole element whose opening tag holds the attribute found at `at`. */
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
/** Cards in document order, keyed by data-project. */
function cards(html: string): { id: string; html: string }[] {
  return [...html.matchAll(/data-project="([^"]+)"/g)].map((m) => ({ id: m[1], html: elementAt(html, m.index!) }));
}
function line(card: string, social: string): string {
  const i = card.indexOf(`data-social="${social}"`);
  return i < 0 ? "" : elementAt(card, i);
}
/** The checks of a line, in order: true = checked. Each must be read-only. */
function checks(lineHtml: string): boolean[] {
  const out: boolean[] = [];
  for (const m of lineHtml.matchAll(/<[a-z]+\b[^>]*>/g)) {
    const tag = m[0];
    if (/^<input\b/.test(tag) && /\btype="checkbox"/.test(tag)) {
      expect(/\s(disabled|readonly)(=""|\s|>|\/)/i.test(tag), `a check must be read-only: ${tag}`).toBe(true);
      out.push(/\schecked(=""|\s|>|\/)/.test(tag));
    } else if (/\brole="checkbox"/.test(tag)) {
      expect(/aria-(readonly|disabled)="true"/.test(tag), `a check must be read-only: ${tag}`).toBe(true);
      out.push(/aria-checked="true"/.test(tag));
    }
  }
  return out;
}
const nextStep = (card: string) => {
  const i = card.indexOf("data-next-step");
  return i < 0 ? "" : text(elementAt(card, i));
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-dash-page-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main Co", siteUrl: "https://example.com" },
      output: { draftsDir: path.join(tmp, "drafts"), recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});

beforeEach(() => {
  fs.rmSync(sp(), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "drafts"), { recursive: true, force: true });
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Keys file plus a passing check made after it: the registry view says "connected". */
function connect(brand: string, ch: string, at: number, checksOut: Record<string, unknown>) {
  const past = new Date(at - 3600_000);
  const file = brand === "main" && ch === "x" ? path.join(sp(), "x-keys.json") : path.join(sp(), "keys", brand, `${ch}.json`);
  writeJson(file, { unused: true }, past);
  checksOut[`${brand}/${ch}`] = { ok: true, at };
}

function seed() {
  const all = { created: true };
  writeJson(regFile(), {
    default: "main",
    // Registry order on purpose: main is not first in the file and the managed project is not last.
    brands: [
      {
        id: "acme",
        name: "Acme",
        kind: "product",
        siteUrl: "https://acme.example.com",
        repos: [],
        ads: { metaAdAccountId: "act_0000000000", ceiling: { amount: 150, currency: "EUR" } },
        accounts: {
          linkedin: { created: true },
          x: { handle: "acme", created: true },
          // Hand-typed flags on an account that does not exist: never a checked box.
          facebook: { connected: true, posted: true, status: "connected", keys: true },
          instagram: { instagramId: "17841400000000001", created: true },
        },
      },
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "main_x", created: true }, reddit: { username: "acme_author", created: true } } },
      { id: "dadco", name: "Dad Co", kind: "product", siteUrl: "https://dadco.example.com", repos: [], managedBy: "father", accounts: { facebook: { url: "https://www.facebook.com/dadco", created: true } } },
      { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: { linkedin: all, x: all, facebook: all, instagram: all, reddit: all, tiktok: all } },
      { id: "gamma", name: "Gamma", kind: "product", siteUrl: "https://gamma.example.com", repos: [], accounts: { linkedin: all, x: all, facebook: all, instagram: all, reddit: all, tiktok: all } },
    ],
  });
  const at = Date.now();
  const ck: Record<string, unknown> = {};
  connect("main", "x", at, ck);
  connect("acme", "x", at, ck);
  connect("acme", "instagram", at, ck);
  for (const ch of ["linkedin", "x", "reddit"]) connect("beta", ch, at, ck);
  for (const ch of SOCIALS) connect("gamma", ch, at, ck);
  writeJson(path.join(sp(), "account-checks.json"), ck);
}

async function patchCampaign(id: string, campaign: unknown) {
  const { PATCH } = (await import(/* @vite-ignore */ ROUTE_SPEC)) as { PATCH: Handler };
  return PATCH(
    new Request("http://localhost:3030/api/brands", {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ id, campaign }),
    })
  );
}

describe("SP-DASH Projects page", () => {
  it("the top bar links Projects first, before the channel tabs", async () => {
    pathname = "/projects";
    const { default: TopBar } = await import("@/components/TopBar");
    const html = renderToStaticMarkup(createElement(TopBar, { brandName: "Acme", brands: [{ id: "main", name: "Main Co" }, { id: "acme", name: "Acme" }], brand: "main" }));
    const m = /<a\b[^>]*href="\/projects"[^>]*>(.*?)<\/a>/s.exec(html);
    expect(m, "SPDASH-TOPBAR: Projects must be linked first in the top bar").toBeTruthy();
    expect(text(m![0]), "the link reads Projects").toMatch(/Projects/);
    expect(m!.index, "SPDASH-TOPBAR: Projects must be linked first in the top bar, before the channel tabs").toBeLessThan(html.indexOf('href="/x"'));
  });

  it("one card per project, derived checks, ads and campaigns, next step and counts", async () => {
    seed();
    for (const c of [
      { name: "Winter launch", status: "paused", budget: 40, currency: "EUR", endsOn: "2026-12-24", url: "https://ads.example.com/campaigns/1" },
      { name: "Retarget", status: "running", budget: 12.5, currency: "EUR", endsOn: "2027-01-15" },
    ]) {
      const res = await patchCampaign("acme", c);
      expect(res.status, `SPDASH-PAGE-CAMP: a campaign typed through PATCH /api/brands must be accepted (${await res.clone().text()})`).toBe(200);
    }
    const html = await renderPage();
    const cs = cards(html);
    const ids = cs.map((c) => c.id);
    expect([...ids].sort(), "SPDASH-CARDS: one card per project of the registry").toEqual(["acme", "beta", "dadco", "gamma", "main"]);
    expect(ids[0], "the main project first").toBe("main");
    expect(ids[ids.length - 1], "a managedBy project last").toBe("dadco");
    const card = (id: string) => cs.find((c) => c.id === id)!.html;

    for (const c of cs) for (const s of SOCIALS) expect(checks(line(c.html, s)), `SPDASH-LINES: ${c.id}/${s} must be a line with three checks`).toHaveLength(3);

    // created, keys connected, post sent: all derived.
    const acme = card("acme");
    expect(checks(line(acme, "linkedin")), "acme/linkedin created, no keys").toEqual([true, false, false]);
    expect(checks(line(acme, "x")), "acme/x created and connected").toEqual([true, true, false]);
    expect(checks(line(acme, "facebook")), "SPDASH-DERIVED: hand-typed flags must never check a box").toEqual([false, false, false]);
    expect(checks(line(acme, "instagram"))).toEqual([true, true, false]);
    expect(checks(line(acme, "reddit"))).toEqual([false, false, false]);
    expect(checks(line(card("main"), "x")), "main/x connected").toEqual([true, true, false]);
    expect(checks(line(card("main"), "reddit")), "main/reddit created, no keys").toEqual([true, false, false]);
    expect(checks(line(card("main"), "linkedin")), "main/linkedin no account").toEqual([false, false, false]);
    expect(text(line(acme, "x")), "no ledger yet: a sent post reads 'no post yet'").toMatch(/no post yet/i);

    // A line with no account says so and links to that project's account form in Settings.
    const fb = line(acme, "facebook");
    expect(text(fb), "SPDASH-NOACC: a line with no account reads 'no account yet'").toMatch(/no account yet/i);
    const hrefs = [...fb.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    expect(hrefs.some((h) => h.startsWith("/settings") && h.includes("acme")), `SPDASH-NOACC: it links to acme's account form in Settings, got ${JSON.stringify(hrefs)}`).toBe(true);
    expect(text(line(acme, "x")), "a line with an account does not read 'no account yet'").not.toMatch(/no account yet/i);

    // Ads line.
    const acmeText = text(acme);
    expect(acmeText, "SPDASH-ADS: the ceiling and its currency").toMatch(/150/);
    expect(acmeText).toMatch(/EUR|€/);
    for (const s of ["Winter launch", "Retarget", "paused", "running"]) expect(acmeText, `SPDASH-ADS: campaign detail "${s}"`).toContain(s);
    expect(acmeText, "SPDASH-ADS: the budget").toMatch(/\b40\b/);
    expect(acmeText, "SPDASH-ADS: the budget").toMatch(/12[.,]5/);
    expect(acmeText, "SPDASH-ADS: the end date").toMatch(/2026-12-24|24 Dec|Dec(ember)? 24|24\/12\/2026/);
    expect(text(card("main")), "SPDASH-ADS: a project without an ad account says so").toMatch(/no ad account/i);
    expect(text(card("main"))).not.toContain("Winter launch");

    // Next step, in order: create the first missing account, connect the first unconnected one, send a first post.
    const nAcme = nextStep(acme);
    expect(nAcme, "SPDASH-NEXT: acme creates its first missing account (Facebook) before connecting LinkedIn").toMatch(/creat/i);
    expect(nAcme).toMatch(/Facebook/);
    expect(nAcme).not.toMatch(/Reddit|LinkedIn/);
    const nBeta = nextStep(card("beta"));
    expect(nBeta, "SPDASH-NEXT: beta connects its first unconnected account (Facebook)").toMatch(/connect/i);
    expect(nBeta).toMatch(/Facebook/);
    expect(nBeta).not.toMatch(/Instagram/);
    const nGamma = nextStep(card("gamma"));
    expect(nGamma, "SPDASH-NEXT: everything connected, no post yet: send a first post").toMatch(/post/i);
    expect(nGamma).not.toMatch(/creat|connect/i);

    // Counts: plugged = keys connected.
    expect(text(card("acme")), "SPDASH-COUNT: acme header").toMatch(/\b2 of 6 plugged/i);
    expect(text(card("beta"))).toMatch(/\b4 of 6 plugged/i);
    expect(text(card("gamma"))).toMatch(/\b6 of 6 plugged/i);
    expect(text(card("dadco"))).toMatch(/\b0 of 6 plugged/i);
    const head = text(html.slice(0, html.indexOf('data-project="')));
    expect(head, "SPDASH-COUNT: the page header totals every project").toMatch(/\b13 of 30\b/);

    // A managed project: marked, no action control. The editable cards do have one (positive control).
    const dad = card("dadco");
    expect(text(dad), "SPDASH-MANAGED: marked run by its manager").toMatch(/run by father/i);
    expect(/<(button|form|select|textarea)\b/.test(dad), "SPDASH-MANAGED: a managed project's card has no action button").toBe(false);
    expect([...dad.matchAll(/<input\b[^>]*>/g)].every((m) => /type="checkbox"/.test(m[0])), "no input other than the read-only checks").toBe(true);
    expect(/<(button|form)\b/.test(acme), "SPDASH-MANAGED: the campaign form is on an editable card").toBe(true);
  });

  it("a fresh install with no registry shows the main project's card and writes nothing", async () => {
    fs.mkdirSync(sp(), { recursive: true });
    const html = await renderPage();
    const cs = cards(html);
    expect(cs.length, "SPDASH-EMPTY: the one project built from config gets a card").toBe(1);
    for (const s of SOCIALS) {
      expect(checks(line(cs[0].html, s)), `SPDASH-EMPTY: ${s}`).toEqual([false, false, false]);
      expect(text(line(cs[0].html, s))).toMatch(/no account yet/i);
    }
    expect(text(cs[0].html)).toMatch(/\b0 of 6 plugged/i);
    expect(text(cs[0].html)).toMatch(/no ad account/i);
    const n = nextStep(cs[0].html);
    expect(n, "SPDASH-EMPTY: the first missing account is LinkedIn").toMatch(/creat/i);
    expect(n).toMatch(/LinkedIn/);
    expect(fs.existsSync(regFile()), "SPDASH-EMPTY: rendering the page never creates brands.json").toBe(false);
  });
});
