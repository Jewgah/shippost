import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-ASSIST): on the Projects page, a "Do it with Claude" button (a <button>
// or role="button") sits on every card the author runs (outside its social lines) and on every
// social line that has no account yet; never on a line marked not planned, never anywhere on a card
// run by someone else (managedBy). Rendering the page starts nothing and writes nothing.
//
// Markup contract (from SP-DASH): a card carries data-project="<id>", a social line data-social="<channel>".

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
const spawned = vi.hoisted(() => ({ n: 0 }));
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fake = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdin: null, stdout: null, stderr: null });
  const stub = () => () => {
    spawned.n++;
    return fake();
  };
  const over = { spawn: stub(), fork: stub(), exec: stub(), execFile: stub(), execSync: stub(), spawnSync: stub(), execFileSync: stub() };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const PAGE_SPEC = "@/app/projects/page";
let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const sp = () => path.join(home, ".shippost");
const regFile = () => path.join(sp(), "brands.json");

function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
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
/** Buttons (a <button> or a role="button" element) of a fragment, by their text and aria-label. */
function buttons(fragment: string): string[] {
  return [...fragment.matchAll(/<button\b[^>]*>|<[a-z]+\b[^>]*\brole="button"[^>]*>/g)].map((m) => {
    const el = elementAt(fragment, m.index! + 1);
    const label = /aria-label="([^"]*)"/.exec(m[0])?.[1] ?? "";
    return `${text(el)} ${label}`.trim();
  });
}
const CLAUDE = /do it with claude/i;
const hasClaude = (fragment: string) => buttons(fragment).some((b) => CLAUDE.test(b));
/** The card with every social line cut out. */
function outsideLines(card: string): string {
  let out = card;
  for (const m of [...card.matchAll(/data-social="([^"]+)"/g)]) out = out.replace(elementAt(card, m.index!), "");
  return out;
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-assist-page-"));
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
  spawned.n = 0;
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-ASSIST Projects page button", () => {
  it("a Do it with Claude button on each card the author runs and each line with no account, never on not planned nor managedBy", async () => {
    const c = { created: true };
    writeJson(regFile(), {
      default: "main",
      brands: [
        { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "main_x", created: true } } },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], notPlanned: ["linkedin"], accounts: { x: c, instagram: c } },
        { id: "dadco", name: "Dad Co", kind: "product", siteUrl: "https://dadco.example.com", repos: [], managedBy: "father", notPlanned: ["reddit"], accounts: { facebook: c } },
      ],
    });
    const before = fs.readFileSync(regFile(), "utf8");
    const html = await renderPage();
    const cs = cards(html);
    expect(cs.map((x) => x.id).sort(), "one card per project").toEqual(["acme", "dadco", "main"]);
    const card = (id: string) => cs.find((x) => x.id === id)!.html;

    // Lines with no account, on cards the author runs.
    for (const [id, s] of [["acme", "facebook"], ["acme", "reddit"], ["main", "linkedin"], ["main", "instagram"]] as const) {
      const l = line(card(id), s);
      expect(text(l), `${id}/${s} has no account`).toMatch(/no account yet/i);
      expect(hasClaude(l), `SPASSIST-BUTTON: ${id}/${s} (no account) must carry a "Do it with Claude" button, got ${JSON.stringify(buttons(l))}`).toBe(true);
    }
    // The card itself, outside its lines.
    for (const id of ["acme", "main"])
      expect(hasClaude(outsideLines(card(id))), `SPASSIST-BUTTON: the ${id} card must carry its own "Do it with Claude" button outside the social lines, got ${JSON.stringify(buttons(outsideLines(card(id))))}`).toBe(true);

    // Never on a not-planned line, which keeps its plan-it button.
    const np = line(card("acme"), "linkedin");
    expect(text(np), "acme/linkedin is not planned").toMatch(/not planned/i);
    expect(hasClaude(np), "SPASSIST-NOTPLANNED: no Do it with Claude on a not-planned line").toBe(false);
    expect(buttons(np).some((b) => /plan it/i.test(b)), "the not-planned line keeps its plan-it button").toBe(true);

    // Never on a card run by someone else, which has no button at all.
    const dad = card("dadco");
    expect(text(dad), "SPASSIST-MANAGED: no Do it with Claude anywhere on a managedBy card").not.toMatch(CLAUDE);
    expect(/<(button|form|select|textarea)\b/.test(dad) || /role="button"/.test(dad), "SPASSIST-MANAGED: a managed card has no button").toBe(false);

    expect(spawned.n, "SPASSIST-RENDER: rendering the page starts nothing").toBe(0);
    expect(fs.readFileSync(regFile(), "utf8"), "SPASSIST-RENDER: rendering the page writes nothing").toBe(before);
  });
});
