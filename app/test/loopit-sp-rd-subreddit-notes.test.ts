import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Acceptance check (loopit SP-RD, 3 of 3): a short note per subreddit, per project, and the
// subreddit's "last posted there" and 7-day warning, served to the Reddit board by the queue route.
//  - POST /api/queue {channel: "reddit", action: "note", subreddit, note} saves the selected project's
//    note for that subreddit (a leading "r/" stripped, names compared case-insensitively). A bad
//    subreddit name or an over-long note is a 400 that changes nothing; cross-site is 403.
//  - GET /api/queue?channel=reddit also answers `subreddits`, an object keyed by the lowercase
//    subreddit name, one entry per subreddit that has a note or is the target of one of the
//    project's queue items: {note, lastPostedAt, recent}. `note` is "" when none was saved;
//    `lastPostedAt` is the `at` of that project's latest Reddit ledger line whose post address is in
//    that subreddit (null when none), `recent` true when that was within the last 7 days. Another
//    project's notes and posts never show. Derived from the ledger, never typed.
//  - No Reddit API, no cookie, no scraping: no request leaves the server, and no file of the app
//    (outside its tests) names Reddit's API or OAuth hosts.
// HOME is a temp dir; child processes and fetch are stubbed.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler };
type Sub = { note?: unknown; lastPostedAt?: unknown; recent?: unknown };
type Listing = { subreddits?: Record<string, Sub> };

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

const RD = "2031-09-01_100000";
const CONTROL_URL = "http://127.0.0.1:9/sprd-notes-control";
const DAY = 24 * 60 * 60 * 1000;
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const md = `# Reddit drafts - 2031-09-01 · 1 option

## ⭐ Option 1 - build-in-public - an acme topic   (9.0/10)
**A. Company post**
An acme post body.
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
    new Request("http://localhost:3030/api/queue?channel=reddit", {
      method,
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": opts.site ?? "same-origin",
        cookie: `shippost-brand=${opts.brand ?? "acme"}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify({ channel: "reddit", ...body }) }),
    })
  );
}
async function subs(brand = "acme"): Promise<Record<string, Sub>> {
  const res = await q("GET", undefined, { brand });
  expect(res.status, "GET /api/queue?channel=reddit answers 200").toBe(200);
  return ((await res.json()) as Listing).subreddits ?? {};
}
const note = (subreddit: string, text: string, opts: { brand?: string; site?: string } = {}) => q("POST", { action: "note", subreddit, note: text }, opts);
const errorOf = async (res: Response) => {
  try {
    return String(((await res.clone().json()) as { error?: unknown }).error ?? "");
  } catch {
    return "";
  }
};
const same = (a: unknown, b: string) => typeof a === "string" && Date.parse(a) === Date.parse(b);

/** Every source file of the app outside node_modules, .next and the tests. */
function appFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", "test", ".git"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) appFiles(p, out);
    else if (/\.(ts|tsx|js|mjs|cjs|json|sh)$/.test(e.name) && !e.name.endsWith(".tsbuildinfo") && e.name !== "package-lock.json") out.push(p);
  }
  return out;
}
const naming = (needles: RegExp[]) => appFiles(APP_DIR).filter((f) => needles.some((n) => n.test(fs.readFileSync(f, "utf8"))));

const fetchCalls: string[] = [];
let ledgerAt: Record<string, string> = {};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-rd-notes-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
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
    throw new Error("SP-RD: no network in this check");
  });
});

beforeEach(() => {
  spawned.length = 0;
  fetchCalls.length = 0;
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(drafts, { recursive: true, force: true });
  const reg = path.join(home, ".shippost", "brands.json");
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  const reddit = { username: "acme_author", url: "https://www.reddit.com/user/acme_author", created: true };
  fs.writeFileSync(
    reg,
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://main.example", repos: [], accounts: {} },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { reddit } },
        { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: { reddit } },
      ],
    })
  );
  for (const b of ["acme", "beta"]) {
    fs.mkdirSync(path.join(drafts, "brands", b, "reddit"), { recursive: true });
    fs.writeFileSync(path.join(drafts, "brands", b, "reddit", `${RD}.md`), md);
  }
  // The ledger, relative to the real clock (days of margin either side of the 7-day line).
  const now = Date.now();
  ledgerAt = {
    acmetest: new Date(now - 3 * DAY).toISOString(),
    acmeold: new Date(now - 12 * DAY).toISOString(),
    shared: new Date(now - 1 * DAY).toISOString(),
    hand: new Date(now - 1 * DAY).toISOString(),
  };
  const line = (brand: string, url: string, at: string, draft: string, postId: string) =>
    JSON.stringify({ at, brand, channel: "reddit", account: "acme_author", postId, url, draft, option: 1, kind: "text", cost: null });
  fs.writeFileSync(
    path.join(drafts, "ledger.jsonl"),
    [
      line("acme", "https://www.reddit.com/r/AcmeTest/comments/aaa111/a_title/", ledgerAt.acmetest, "2031-08-01_100000", "aaa111"),
      line("acme", "https://old.reddit.com/r/acmeold/comments/bbb222/a_title/", ledgerAt.acmeold, "2031-08-02_100000", "bbb222"),
      line("beta", "https://www.reddit.com/r/acmeshared/comments/ccc333/a_title/", ledgerAt.shared, "2031-08-03_100000", "ccc333"),
      line("acme", "", ledgerAt.hand, "2031-08-04_100000", ""),
    ].join("\n") + "\n"
  );
});

afterAll(() => {
  vi.restoreAllMocks();
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-RD subreddit notes, last posted there and the 7-day warning", () => {
  it("saves a note per project and subreddit, and serves note, last post and warning derived from the ledger", async () => {
    const ok = await note("r/AcmeTest", "  Self promotion only on Saturdays.  ");
    expect(ok.status, `SPRD-NOTE: saving a subreddit note must answer 200 (got ${ok.status}: ${await errorOf(ok)})`).toBe(200);
    expect((await note("acmeshared", "One link per week, in the comments.")).status, "a second note saves").toBe(200);
    // A queue item targeting a subreddit with no note still gets its entry (last post, warning).
    const add = await q("POST", { date: RD, option: 1, text: "An acme post body.", subreddit: "acmeold" });
    expect(add.status, `adding a Reddit item with a subreddit answers 200 (got ${add.status}: ${await errorOf(add)})`).toBe(200);

    const a = await subs("acme");
    expect(a.acmetest?.note, "SPRD-NOTE: the note is served, trimmed, under the lowercase subreddit name").toBe("Self promotion only on Saturdays.");
    expect(same(a.acmetest?.lastPostedAt, ledgerAt.acmetest), `SPRD-LAST: r/acmetest's last post is acme's ledger line (got ${JSON.stringify(a.acmetest?.lastPostedAt)})`).toBe(true);
    expect(a.acmetest?.recent, "SPRD-LAST: acme posted in r/acmetest 3 days ago: warn").toBe(true);

    // Changed 2026-12-12 (author's ruling, "par compte"): Reddit judges the account, and acme and beta share
    // the Reddit account acme_author, so beta's post there now warns acme too.
    expect(a.acmeshared?.note, "SPRD-NOTE: acme's own note for r/acmeshared").toBe("One link per week, in the comments.");
    expect(same(a.acmeshared?.lastPostedAt, ledgerAt.shared), `SPRD-ACCOUNT: beta posted in r/acmeshared from acme's Reddit account: it counts for acme (got ${JSON.stringify(a.acmeshared?.lastPostedAt)})`).toBe(true);
    expect(a.acmeshared?.recent, "SPRD-ACCOUNT: same Reddit account, 1 day ago: warn").toBe(true);

    expect(a.acmeold?.note ?? null, "SPRD-LAST: an item's subreddit with no note has an entry with an empty note").toBe("");
    expect(same(a.acmeold?.lastPostedAt, ledgerAt.acmeold), `r/acmeold's last post (got ${JSON.stringify(a.acmeold?.lastPostedAt)})`).toBe(true);
    expect(a.acmeold?.recent, "SPRD-LAST: 12 days ago: no warning").toBe(false);

    // Another project: its own notes only, and its own recent post warns it.
    const b0 = await subs("beta");
    expect(b0.acmetest?.note ?? "", "SPRD-PROJECT: acme's note never shows for beta").toBe("");
    expect((await note("acmeshared", "Beta's own rule.", { brand: "beta" })).status).toBe(200);
    const b = await subs("beta");
    expect(b.acmeshared, "SPRD-PROJECT: beta's note and beta's own recent post in r/acmeshared").toMatchObject({ note: "Beta's own rule.", recent: true });
    expect((await subs("acme")).acmeshared?.note, "SPRD-PROJECT: beta's note did not overwrite acme's").toBe("One link per week, in the comments.");

    // Refused: a bad name, an over-long note, a cross-site call. Nothing changes.
    const before = JSON.stringify(await subs("acme"));
    for (const [sub, text] of [["acme test", "x"], ["ab", "x"], ["acmetest", "y".repeat(20000)]] as const) {
      const res = await note(sub, text);
      expect(res.status, `SPRD-NOTE: a note for ${JSON.stringify(sub)} of ${text.length} characters must be a 400 (got ${res.status})`).toBe(400);
    }
    expect((await note("acmetest", "Changed cross-site.", { site: "cross-site" })).status, "SPRD-NOTE: a cross-site note is refused").toBe(403);
    expect(JSON.stringify(await subs("acme")), "SPRD-NOTE: refused notes changed nothing").toBe(before);

    // No Reddit API, no scraping: controls first, the stub and the scanner both see a positive.
    await globalThis.fetch(CONTROL_URL).catch(() => undefined);
    expect(fetchCalls, "control: the fetch stub records a request").toContain(CONTROL_URL);
    expect(fetchCalls.filter((u) => u !== CONTROL_URL), "SPRD-NOAPI: the server made no HTTP request").toEqual([]);
    expect(naming([/tiktokstudio\/upload/]).length, "control: the scanner finds a known address in the app's files").toBeGreaterThan(0);
    expect(
      naming([/oauth\.reddit\.com/i, /reddit\.com\/api\//i, /reddit\.com\/dev\/api/i]).map((f) => path.relative(APP_DIR, f)),
      "SPRD-NOAPI: no app file names Reddit's API or OAuth hosts"
    ).toEqual([]);
  });
});
