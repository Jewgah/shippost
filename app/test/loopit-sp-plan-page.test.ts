import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-PLAN): on the Projects page, a social marked not planned (through
// PATCH /api/brands {id, channel, planned: false}) is one line that reads "not planned", with no
// check at all and no "add it" link, and a "plan it" button on that line, except on a card run by
// someone else (managedBy), which keeps no button at all. It is left out of the card's
// "n of m plugged" (m shrinks), of the page total, and of the next-step sentence. A project with
// nothing marked is exactly as before: five lines, three read-only checks each. HOME is a temp dir.
//
// Markup contract (from SP-DASH): a card carries data-project="<id>", a social line
// data-social="<channel>", the next-step sentence data-next-step; a check is an <input
// type="checkbox"> or a role="checkbox" element.

(globalThis as { React?: typeof React }).React = React;
vi.mock("next/navigation", () => ({
  usePathname: () => "/projects",
  useRouter: () => ({ push() {}, refresh() {}, replace() {}, back() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
  notFound: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }),
  headers: async () => new Headers(),
}));
const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const stub = () => () => fakeChild();
  const over = { spawn: stub(), fork: stub(), exec: stub(), execFile: stub(), execSync: stub(), spawnSync: stub(), execFileSync: stub() };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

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

async function patch(body: unknown): Promise<Response> {
  const { PATCH } = (await import(/* @vite-ignore */ ROUTE_SPEC)) as { PATCH: Handler };
  return PATCH(
    new Request("http://localhost:3030/api/brands", {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    })
  );
}

async function renderPage(): Promise<string> {
  const mod = (await import(/* @vite-ignore */ PAGE_SPEC)) as { default: React.ComponentType<Record<string, unknown>> };
  const { prelude } = await prerender(createElement(mod.default, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
  const reader = prelude.getReader();
  const dec = new TextDecoder();
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += dec.decode(value, { stream: true });
  }
  return html + dec.decode();
}

const text = (html: string) => html.replace(/<!--.*?-->/gs, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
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
function cards(html: string): { id: string; html: string }[] {
  return [...html.matchAll(/data-project="([^"]+)"/g)].map((m) => ({ id: m[1], html: elementAt(html, m.index!) }));
}
function line(card: string, social: string): string {
  const i = card.indexOf(`data-social="${social}"`);
  return i < 0 ? "" : elementAt(card, i);
}
/** The checks of a line, in order: true = checked. */
function checks(lineHtml: string): boolean[] {
  const out: boolean[] = [];
  for (const m of lineHtml.matchAll(/<[a-z]+\b[^>]*>/g)) {
    const tag = m[0];
    if (/^<input\b/.test(tag) && /\btype="checkbox"/.test(tag)) out.push(/\schecked(=""|\s|>|\/)/.test(tag));
    else if (/\brole="checkbox"/.test(tag)) out.push(/aria-checked="true"/.test(tag));
  }
  return out;
}
/** Buttons (a <button> or a role="button" element) of a fragment, by their text. */
function buttons(fragment: string): string[] {
  return [...fragment.matchAll(/<(button)\b[^>]*>|<[a-z]+\b[^>]*\brole="button"[^>]*>/g)].map((m) => text(elementAt(fragment, m.index! + 1)));
}
const links = (fragment: string) => [...fragment.matchAll(/<a\b[^>]*>/g)].map((m) => elementAt(fragment, m.index!));
const nextStep = (card: string) => {
  const i = card.indexOf("data-next-step");
  return i < 0 ? "" : text(elementAt(card, i));
};
const plugged = (card: string) => {
  const i = card.indexOf("data-plugged");
  return i < 0 ? text(card) : text(elementAt(card, i));
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-plan-page-"));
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
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function connect(brand: string, ch: string, at: number, out: Record<string, unknown>) {
  const file = brand === "main" && ch === "x" ? path.join(sp(), "x-keys.json") : path.join(sp(), "keys", brand, `${ch}.json`);
  writeJson(file, { unused: true }, new Date(at - 3600_000));
  out[`${brand}/${ch}`] = { ok: true, at };
}

async function seed() {
  const c = { created: true };
  writeJson(regFile(), {
    default: "main",
    brands: [
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "main_x", created: true } } },
      { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { x: c, facebook: c, instagram: c, reddit: c, tiktok: c } },
      { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: { linkedin: c, x: c, facebook: c, tiktok: c } },
      { id: "dadco", name: "Dad Co", kind: "product", siteUrl: "https://dadco.example.com", repos: [], accounts: { facebook: c } },
    ],
  });
  const at = Date.now();
  const ck: Record<string, unknown> = {};
  connect("main", "x", at, ck);
  connect("acme", "x", at, ck);
  for (const ch of ["linkedin", "x", "facebook"]) connect("beta", ch, at, ck);
  writeJson(path.join(sp(), "account-checks.json"), ck);
  for (const [id, channel] of [
    ["acme", "linkedin"],
    ["beta", "instagram"],
    ["beta", "reddit"],
    ["dadco", "linkedin"],
  ]) {
    const r = await patch({ id, channel, planned: false });
    expect(r.status, `SPPLAN-SEED: marking ${id}/${channel} not planned through PATCH /api/brands must answer 200 (${await r.clone().text()})`).toBe(200);
  }
  // Run by someone else, set after its LinkedIn was marked.
  const m = await patch({ id: "dadco", managedBy: "father" });
  expect(m.status, "managedBy set").toBe(200);
}

describe("SP-PLAN Projects page", () => {
  it("a not-planned social is one muted line with a plan-it button, and leaves the counts and the next step", async () => {
    await seed();
    const html = await renderPage();
    const cs = cards(html);
    expect(cs.map((c) => c.id).sort(), "one card per project").toEqual(["acme", "beta", "dadco", "main"]);
    const card = (id: string) => cs.find((c) => c.id === id)!.html;

    // Nothing marked: exactly as before.
    for (const s of SOCIALS) {
      expect(checks(line(card("main"), s)), `SPPLAN-UNMARKED: main/${s} keeps its three checks`).toHaveLength(3);
      expect(text(line(card("main"), s)), `main/${s}`).not.toMatch(/not planned/i);
    }
    expect(plugged(card("main")), "SPPLAN-UNMARKED: main counts five socials").toMatch(/\b1 of 6 plugged/i);

    // The not-planned lines.
    for (const [id, s] of [["acme", "linkedin"], ["beta", "instagram"], ["beta", "reddit"], ["dadco", "linkedin"]] as const) {
      const l = line(card(id), s);
      expect(l, `SPPLAN-LINE: ${id}/${s} is still a line on its card`).not.toBe("");
      expect(text(l), `SPPLAN-LINE: ${id}/${s} reads "not planned"`).toMatch(/not planned/i);
      expect(checks(l), `SPPLAN-LINE: ${id}/${s} has no check`).toEqual([]);
      expect(text(l), `SPPLAN-LINE: ${id}/${s} has no "add it" link`).not.toMatch(/add it|no account yet/i);
      expect(links(l).filter((a) => /href="\/settings/.test(a)), `SPPLAN-LINE: ${id}/${s} links nowhere into the account form`).toEqual([]);
    }
    for (const [id, s] of [["acme", "linkedin"], ["beta", "instagram"], ["beta", "reddit"]] as const)
      expect(buttons(line(card(id), s)).some((b) => /plan it/i.test(b)), `SPPLAN-PLANIT: ${id}/${s} has a "plan it" button, got ${JSON.stringify(buttons(line(card(id), s)))}`).toBe(true);
    // A planned line has no such button.
    expect(buttons(line(card("acme"), "facebook")).some((b) => /plan it/i.test(b)), "a planned line has no plan-it button").toBe(false);
    expect(checks(line(card("acme"), "facebook")), "a planned line keeps its three checks").toEqual([true, false, false]);

    // Never on a card run by someone else.
    const dad = card("dadco");
    expect(text(dad), "SPPLAN-MANAGED: no plan-it control on a managedBy card").not.toMatch(/plan it/i);
    expect(/<(button|form|select|textarea)\b/.test(dad) || /role="button"/.test(dad), "SPPLAN-MANAGED: a managed card has no button").toBe(false);

    // Counts: m shrinks, and the page total.
    expect(plugged(card("acme")), "SPPLAN-COUNT: acme counts its four planned socials").toMatch(/\b2 of 5 plugged/i);
    expect(plugged(card("beta")), "SPPLAN-COUNT: beta counts its three planned socials").toMatch(/\b4 of 4 plugged/i);
    expect(plugged(card("dadco")), "SPPLAN-COUNT: dadco").toMatch(/\b0 of 5 plugged/i);
    const head = text(html.slice(0, html.indexOf('data-project="')));
    expect(head, "SPPLAN-COUNT: the page total leaves the not-planned socials out").toMatch(/\b7 of 20\b/);

    // Next step: never a not-planned social.
    const nAcme = nextStep(card("acme"));
    expect(nAcme, "SPPLAN-NEXT: acme is not told to create a LinkedIn account").not.toMatch(/LinkedIn/);
    expect(nAcme, "SPPLAN-NEXT: acme connects its first unconnected planned social").toMatch(/connect/i);
    expect(nAcme).toMatch(/Facebook/);
    const nBeta = nextStep(card("beta"));
    expect(nBeta, "SPPLAN-NEXT: beta has every planned social connected: a first post").toMatch(/post/i);
    expect(nBeta).not.toMatch(/Instagram|Reddit|creat|connect/i);
    const nDad = nextStep(dad);
    expect(nDad, "SPPLAN-NEXT: dadco creates X, not LinkedIn").toMatch(/creat/i);
    expect(nDad).toMatch(/\bX\b/);
    expect(nDad).not.toMatch(/LinkedIn/);
  });
});
