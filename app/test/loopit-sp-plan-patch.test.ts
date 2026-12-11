import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-PLAN): PATCH /api/brands {id, channel, planned: false} marks one
// social of one project "not planned", and {planned: true} brings it back. It is stored in
// brands.json itself (every other file of ~/.shippost can go and it is still there) and survives
// every other registry write: a rename, an account PATCH, a campaign, managedBy set then cleared,
// another project added, edited and removed. A social that already has an account (created) or a
// keys file (a product's keys/<id>/<channel>.json, or the main project's X keys) cannot be marked:
// 409 with brands.json byte-identical, and so does a cross-site PATCH (403). It is one flag per
// project AND social: another project's same social is untouched. Observed through the All accounts
// page, which reads "not planned" for it instead of "no account yet". HOME is a temp dir.

(globalThis as { React?: typeof React }).React = React;
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => createElement("a", { href, ...rest }, children),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/accounts",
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
type Mod = { GET?: Handler; POST?: Handler; PATCH?: Handler; DELETE?: Handler };

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const sp = () => path.join(home, ".shippost");
const regFile = () => path.join(sp(), "brands.json");
const reg = () => fs.readFileSync(regFile(), "utf8");

const ROUTE_SPEC = "@/app/api/brands/route";
const PAGE_SPEC = "@/app/accounts/page";
const route = async () => (await import(/* @vite-ignore */ ROUTE_SPEC)) as Mod;

function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
}

async function call(method: "PATCH" | "POST", body: unknown, site = "same-origin"): Promise<Response> {
  const m = await route();
  return m[method]!(
    new Request("http://localhost:3030/api/brands", {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": site },
      body: JSON.stringify(body),
    })
  );
}
async function del(id: string): Promise<Response> {
  const { DELETE } = await route();
  return DELETE!(new Request(`http://localhost:3030/api/brands?id=${id}`, { method: "DELETE", headers: { "sec-fetch-site": "same-origin" } }));
}
const plan = (id: string, channel: string, planned: boolean, site?: string) => call("PATCH", { id, channel, planned }, site);

async function renderAccounts(): Promise<string> {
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
/** One project's social line in the All accounts table (its section is labelled acc-<id>). */
function accLine(html: string, project: string, social: string): string {
  const i = html.indexOf(`aria-labelledby="acc-${project}"`);
  expect(i, `the All accounts table has a section for ${project}`).toBeGreaterThanOrEqual(0);
  const section = elementAt(html, i);
  const j = section.indexOf(`data-social="${social}"`);
  expect(j, `${project} has a ${social} line`).toBeGreaterThanOrEqual(0);
  return text(elementAt(section, j));
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-plan-patch-"));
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
  writeJson(regFile(), {
    default: "main",
    brands: [
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: {} },
      { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { x: { handle: "acme", created: true } } },
      { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: {} },
    ],
  });
  // A keys file with no registry entry, and the main project's X keys at their own path.
  writeJson(path.join(sp(), "keys", "acme", "facebook.json"), { unused: true });
  writeJson(path.join(sp(), "x-keys.json"), { unused: true });
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-PLAN PATCH /api/brands {id, channel, planned}", () => {
  it("marks a social not planned in brands.json, refuses it on an account or keys, keeps it through every write, and plans it back", async () => {
    const start = reg();
    const cross = await plan("acme", "reddit", false, "cross-site");
    expect(cross.status, "a cross-site PATCH is refused").toBe(403);
    expect(reg(), "a refused PATCH leaves brands.json byte-identical").toBe(start);

    const ok = await plan("acme", "reddit", false);
    expect(ok.status, `SPPLAN-PATCH: PATCH {id, channel, planned: false} must answer 200 (${await ok.clone().text()})`).toBe(200);
    expect(reg(), "SPPLAN-PATCH: the flag is stored in brands.json").not.toBe(start);

    for (const [id, ch, why] of [
      ["acme", "x", "an account that exists (created)"],
      ["acme", "facebook", "a keys file in keys/<id>/"],
      ["main", "x", "the main project's X keys file"],
    ] as const) {
      const before = reg();
      const r = await plan(id, ch, false);
      expect(r.status, `SPPLAN-409: ${id}/${ch} has ${why}: it cannot be marked not planned (${await r.clone().text()})`).toBe(409);
      expect(reg(), `SPPLAN-409: ${id}/${ch} refused, brands.json byte-identical`).toBe(before);
    }

    expect((await plan("acme", "instagram", false)).status, "a second social of the same project").toBe(200);

    // Every other registry write keeps the flags.
    const run = async (what: string, p: Promise<Response>) => {
      const r = await p;
      expect(r.status, `${what} must succeed (${await r.clone().text()})`).toBe(200);
    };
    await run("rename", call("PATCH", { id: "acme", name: "Acme Two" }));
    await run("account PATCH on another social", call("PATCH", { id: "acme", channel: "linkedin", account: { handle: "acme_li", created: true } }));
    await run("campaign", call("PATCH", { id: "acme", campaign: { name: "Launch", status: "paused", budget: 20, currency: "EUR" } }));
    await run("managedBy set", call("PATCH", { id: "acme", managedBy: "partner" }));
    await run("managedBy cleared", call("PATCH", { id: "acme", managedBy: "" }));
    await run("another project added", call("POST", { id: "gamma", name: "Gamma", kind: "product" }));
    await run("another project's account", call("PATCH", { id: "beta", channel: "x", account: { handle: "beta" } }));
    await run("another project removed", del("gamma"));

    // Stored in brands.json itself: every other file of ~/.shippost can go.
    for (const f of fs.readdirSync(sp())) if (f !== "brands.json") fs.rmSync(path.join(sp(), f), { recursive: true, force: true });

    let html = await renderAccounts();
    for (const ch of ["reddit", "instagram"]) {
      const l = accLine(html, "acme", ch);
      expect(l, `SPPLAN-KEEP: acme/${ch} still reads "not planned" after every other write`).toMatch(/not planned/i);
      expect(l, `SPPLAN-TABLE: acme/${ch} reads "not planned" instead of "no account yet"`).not.toMatch(/no account yet/i);
    }
    expect(accLine(html, "acme", "facebook"), "a planned social with no account still reads no account yet").toMatch(/no account yet/i);
    expect(accLine(html, "beta", "reddit"), "SPPLAN-SCOPE: one flag per project: beta's Reddit is untouched").toMatch(/no account yet/i);
    expect(accLine(html, "beta", "reddit")).not.toMatch(/not planned/i);

    // planned: true brings it back; the other one stays.
    const back = await plan("acme", "reddit", true);
    expect(back.status, `SPPLAN-BACK: PATCH {planned: true} must answer 200 (${await back.clone().text()})`).toBe(200);
    html = await renderAccounts();
    expect(accLine(html, "acme", "reddit"), "SPPLAN-BACK: a social planned again reads no account yet").toMatch(/no account yet/i);
    expect(accLine(html, "acme", "reddit")).not.toMatch(/not planned/i);
    expect(accLine(html, "acme", "instagram"), "SPPLAN-BACK: the other not-planned social stays").toMatch(/not planned/i);
  });
});
