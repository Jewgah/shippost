import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// Acceptance check (loopit SP-TT, 2 of 2): a TikTok queue item, posted by hand. On the generic queue
// (/api/queue, channel "tiktok", project from the `shippost-brand` cookie): a post with no video is
// refused at approval like Instagram without media; with the option's `_Video:_` line it is approved
// the same way. POST {channel: "tiktok", action: "posted", id, url} marks an APPROVED item as posted:
// it needs an http(s) post address, refuses a queued-but-unapproved item, a cross-site call and an id
// of another project, and writes exactly one ledger line (project, channel tiktok, the account's
// handle, the url, draft, option, kind "video"); marking it twice never writes a second line. The
// Activity page then shows the TikTok account row with the post's link. The app never uploads
// anything: no HTTP request leaves the server and no poster script is started during the whole flow.
// HOME is a temp dir; child processes and fetch are stubbed; PATH holds no-op `open` / `osascript`.

(globalThis as { React?: typeof React }).React = React;

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler };
type Item = { id: string; status?: string; approved?: boolean; url?: string };
type Line = Record<string, unknown>;

const spawned: string[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const stub = (cmd: unknown, args?: unknown) => {
    spawned.push(`${String(cmd)} ${JSON.stringify(Array.isArray(args) ? args : [])}`);
    return fakeChild();
  };
  const over = { spawn: stub, fork: stub, exec: stub, execFile: stub, execSync: stub, spawnSync: stub, execFileSync: stub };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

let cookieBrand: string | undefined;
vi.mock("next/navigation", () => ({
  usePathname: () => "/activity",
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

const TT = "2031-07-01_100000";
const POST_URL = "https://www.tiktok.com/@acme/video/7300000000000000001";
const CONTROL_URL = "http://127.0.0.1:9/sptt-control";
const POSTER = /-post\.mjs|post-next/;

let tmp: string;
let home: string;
let drafts: string;
let video: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const savedPath = process.env.PATH;
const draftFile = () => path.join(drafts, "brands", "acme", "tiktok", `${TT}.md`);
const md = (videoLine: string) => `# TikTok drafts - 2031-07-01 · 1 option

## ⭐ Option 1 - build-in-public - the acme clip   (9.0/10)
**A. Company post**
The acme clip caption.
${videoLine}
_Why it works:_ test.

---
`;

async function load(spec: string): Promise<Mod> {
  try {
    return (await import(/* @vite-ignore */ spec)) as Mod;
  } catch {
    return {};
  }
}
const missing = () => new Response(JSON.stringify({ error: "no such route" }), { status: 404 });

async function q(method: "GET" | "POST", body?: Record<string, unknown>, opts: { brand?: string; site?: string } = {}): Promise<Response> {
  const h = (await load("@/app/api/queue/route"))[method];
  if (!h) return missing();
  return h(
    new Request("http://localhost:3030/api/queue?channel=tiktok", {
      method,
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": opts.site ?? "same-origin",
        cookie: `shippost-brand=${opts.brand ?? "acme"}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify({ channel: "tiktok", ...body }) }),
    })
  );
}
async function items(brand = "acme"): Promise<Item[]> {
  const res = await q("GET", undefined, { brand });
  return res.status === 200 ? (((await res.json()) as { items?: Item[] }).items ?? []) : [];
}
const errorOf = async (res: Response) => {
  try {
    return String(((await res.clone().json()) as { error?: unknown }).error ?? "");
  } catch {
    return "";
  }
};
function ledger(): Line[] {
  const file = path.join(drafts, "ledger.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Line);
}
const ttLines = () => ledger().filter((l) => l.channel === "tiktok");

async function renderActivity(searchParams: Record<string, string>): Promise<string> {
  const mod = (await import(/* @vite-ignore */ "@/app/activity/page")) as { default?: unknown };
  const Page = mod.default as React.ComponentType<Record<string, unknown>>;
  const { prelude } = await prerender(createElement(Page, { params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) }));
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
function elementWith(html: string, needle: string): string {
  const at = html.indexOf(needle);
  if (at < 0) return "";
  const open = html.lastIndexOf("<", at);
  const tag = /^<([a-zA-Z0-9]+)/.exec(html.slice(open))?.[1] ?? "";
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

const fetchCalls: string[] = [];

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-tt-hand-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ["open", "osascript"]) {
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  process.env.PATH = `${bin}:${savedPath ?? ""}`;
  process.env.HOME = home;
  video = path.join(tmp, "clips", "acme-clip.mp4");
  fs.mkdirSync(path.dirname(video), { recursive: true });
  fs.writeFileSync(video, Buffer.alloc(2048, 1));
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main Co", siteUrl: "https://main.example" },
      output: { draftsDir: drafts, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: unknown) => {
    fetchCalls.push(typeof input === "string" ? input : input instanceof URL ? input.href : String((input as { url?: string })?.url ?? input));
    throw new Error("SP-TT: no network in this check");
  });
});

beforeEach(() => {
  cookieBrand = undefined;
  spawned.length = 0;
  fetchCalls.length = 0;
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(drafts, { recursive: true, force: true });
  const reg = path.join(home, ".shippost", "brands.json");
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  fs.writeFileSync(
    reg,
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://main.example", repos: [], accounts: {} },
        {
          id: "acme",
          name: "Acme",
          kind: "product",
          siteUrl: "https://acme.example.com",
          repos: [],
          accounts: { tiktok: { handle: "acme", url: "https://www.tiktok.com/@acme", created: true } },
        },
      ],
    })
  );
  fs.mkdirSync(path.dirname(draftFile()), { recursive: true });
  fs.writeFileSync(draftFile(), md(""));
});

afterAll(() => {
  vi.restoreAllMocks();
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  process.env.PATH = savedPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-TT a TikTok post: video required, approved like Instagram, marked as posted by hand", () => {
  it("refuses approval without a video, approves with one, and only an approved item with a post address becomes a ledger line, once", async () => {
    const add = await q("POST", { date: TT, option: 1, text: "The acme clip caption." });
    expect(add.status, `SPTT-ADD: adding a TikTok post from the project's TikTok draft must answer 200 (got ${add.status}: ${await errorOf(add)})`).toBe(200);
    const id = ((await add.json()) as { item: Item }).item.id;

    // No video: refused at approval, the item stays unapproved.
    const noVideo = await q("POST", { action: "approve", id });
    expect(noVideo.status, "SPTT-VIDEO: approving a TikTok post with no video must be refused").toBe(400);
    expect(await errorOf(noVideo), "SPTT-VIDEO: the refusal names TikTok and the missing video").toMatch(/TikTok[\s\S]*video/i);
    expect((await items()).find((i) => i.id === id)?.approved ?? false, "a refused approval approves nothing").toBe(false);

    // Not approved yet: marking it posted is refused and writes nothing.
    const early = await q("POST", { action: "posted", id, url: POST_URL });
    expect(early.status, "SPTT-MARK: an item that is not approved cannot be marked as posted").toBeGreaterThanOrEqual(400);
    expect(ttLines(), "a refused mark writes no ledger line").toEqual([]);

    // The option's own `_Video:_` line, added after queueing: approved the same way as Instagram.
    fs.writeFileSync(draftFile(), md(`_Video:_ ${video}`));
    const ok = await q("POST", { action: "approve", id });
    expect(ok.status, `SPTT-APPROVE: with a video the TikTok post is approved (got ${ok.status}: ${await errorOf(ok)})`).toBe(200);
    expect((await items()).find((i) => i.id === id)?.approved, "the item reads approved").toBe(true);

    // Mark as posted: an http(s) post address is required; cross-site and another project's id are refused.
    for (const url of [undefined, "", "not a url", "javascript:alert(1)"]) {
      const res = await q("POST", { action: "posted", id, ...(url === undefined ? {} : { url }) });
      expect(res.status, `SPTT-URL: marking as posted with url=${JSON.stringify(url)} must be a 400`).toBe(400);
    }
    expect((await q("POST", { action: "posted", id, url: POST_URL }, { site: "cross-site" })).status, "SPTT-MARK: a cross-site mark is refused").toBe(403);
    expect((await q("POST", { action: "posted", id, url: POST_URL }, { brand: "main" })).status, "SPTT-MARK: another project's item id is not found").toBe(404);
    expect(ttLines(), "no refused mark wrote a ledger line").toEqual([]);

    const mark = await q("POST", { action: "posted", id, url: POST_URL });
    expect(mark.status, `SPTT-MARK: marking an approved TikTok post as posted must answer 200 (got ${mark.status}: ${await errorOf(mark)})`).toBe(200);
    const after = (await items()).find((i) => i.id === id);
    expect(after?.status, "SPTT-MARK: the item reads posted").toBe("posted");

    const lines = ttLines();
    expect(lines, "SPTT-LEDGER: exactly one TikTok ledger line").toHaveLength(1);
    expect(lines[0], "SPTT-LEDGER: the line carries the project, the account, the address, the draft and kind video").toMatchObject({
      brand: "acme",
      channel: "tiktok",
      account: "acme",
      url: POST_URL,
      draft: TT,
      option: 1,
      kind: "video",
    });
    expect(Number.isNaN(Date.parse(String(lines[0].at))), "the line has a time").toBe(false);

    const twice = await q("POST", { action: "posted", id, url: POST_URL });
    expect(twice.status === 200 || twice.status === 409, `marking twice is either a no-op 200 or a 409 (got ${twice.status})`).toBe(true);
    expect(ttLines(), "SPTT-LEDGER: marking twice never writes a second line").toHaveLength(1);

    // The Activity page shows the TikTok account row with the post's link.
    cookieBrand = "acme";
    const html = await renderActivity({ channel: "tiktok" });
    const row = elementWith(html, 'data-account="acme/tiktok"');
    expect(row, "SPTT-ACTIVITY: the Activity page has an account row for acme/tiktok").not.toBe("");
    expect(row, "SPTT-ACTIVITY: the row links the TikTok post").toContain(POST_URL);

    // Nothing is uploaded: no HTTP request left the server, no poster was started. Controls first:
    // the fetch stub and the child_process stub both record what goes through them.
    await globalThis.fetch(CONTROL_URL).catch(() => undefined);
    const cp = await import("node:child_process");
    cp.spawn("sptt-control", []);
    expect(fetchCalls, "control: the fetch stub records a request").toContain(CONTROL_URL);
    expect(spawned.some((s) => s.startsWith("sptt-control")), "control: the child_process stub records a spawn").toBe(true);
    expect(fetchCalls.filter((u) => u !== CONTROL_URL), "SPTT-NOUPLOAD: the server made no HTTP request").toEqual([]);
    expect(spawned.filter((s) => POSTER.test(s)), "SPTT-NOUPLOAD: no poster script was started").toEqual([]);
  });
});
