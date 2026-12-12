import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lastRedditPostAt, postedRecently, redditPostOf, redditSubmitUrl, subredditName } from "@/lib/reddit";

// SP-RD: Reddit posted by hand. The pure helpers, then /api/queue on channel reddit: subreddit and
// title at add, Mark as posted (address checks, one ledger line), subreddit notes and the `subreddits`
// view. HOME and the drafts dir are temp folders; fetch is a spy that must never be called.

const DRAFT = "2026-12-10_120000";
const md = (topic: string) => `# drafts

## Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
A post about ${topic}.

_Why it works:_ test.
`;

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const fetchSpy = vi.fn();
const realFetch = globalThis.fetch;

const req = (method: string, body?: unknown, opts: { brand?: string; site?: string; qs?: string } = {}) =>
  new Request(`http://localhost/api/queue${opts.qs ?? "?channel=reddit"}`, {
    method,
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": opts.site ?? "same-origin",
      cookie: `shippost-brand=${opts.brand ?? "acme"}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const route = () => import("@/app/api/queue/route");
const post = async (body: Record<string, unknown>, opts: { brand?: string; site?: string } = {}) =>
  (await route()).POST(req("POST", { channel: "reddit", ...body }, opts));
const list = async (brand = "acme") => (await (await route()).GET(req("GET", undefined, { brand }))).json();
const ledgerFile = () => path.join(tmp, "ledger.jsonl");
const ledger = () => (fs.existsSync(ledgerFile()) ? fs.readFileSync(ledgerFile(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const acmeQueue = () => path.join(tmp, "brands", "acme", "reddit", ".queue");
const addApproved = async (extra: Record<string, unknown> = {}) => {
  const j = await (await post({ date: DRAFT, option: 1, text: "A post.", ...extra })).json();
  expect((await post({ action: "approve", id: j.item.id })).status).toBe(200);
  return j.item.id as string;
};
const POST_URL = "https://www.reddit.com/r/acme_dev/comments/abc123/a_post_about_acme/";

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-rd-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main" },
        { id: "acme", name: "Acme", kind: "product", accounts: { reddit: { username: "acme_poster", created: true } } },
      ],
    })
  );
  fs.mkdirSync(path.join(tmp, "reddit"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "reddit", `${DRAFT}.md`), md("main topic"));
  fs.mkdirSync(path.join(tmp, "brands", "acme", "reddit"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "brands", "acme", "reddit", `${DRAFT}.md`), md("acme topic"));
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(acmeQueue(), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "reddit", ".queue"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "brands", "acme", "reddit", ".subreddits.json"), { force: true });
  fs.rmSync(path.join(tmp, "reddit", ".subreddits.json"), { force: true });
  fs.rmSync(ledgerFile(), { force: true });
  fetchSpy.mockClear();
});

describe("lib/reddit pure helpers", () => {
  it("subredditName strips r/ and keeps 3 to 21 letters, digits or underscores", () => {
    expect(subredditName("r/acme_dev")).toBe("acme_dev");
    expect(subredditName("/r/Acme_Dev")).toBe("Acme_Dev");
    expect(subredditName("acme")).toBe("acme");
    for (const v of ["ab", "a".repeat(22), "acme-dev", "acme dev", "", "r/", null, 3]) expect(subredditName(v), String(v)).toBeNull();
  });

  it("redditSubmitUrl prefills title and text, encoded; a bad name is null", () => {
    const u = redditSubmitUrl("r/acme_dev", "Hello & bye", "Line 1\nLine 2 #x");
    expect(u).toBe("https://www.reddit.com/r/acme_dev/submit?title=Hello%20%26%20bye&text=Line%201%0ALine%202%20%23x");
    const p = new URL(u!);
    expect([p.searchParams.get("title"), p.searchParams.get("text")]).toEqual(["Hello & bye", "Line 1\nLine 2 #x"]);
    expect(redditSubmitUrl("a-b", "t", "x")).toBeNull();
  });

  it("redditPostOf takes only an https reddit.com post address", () => {
    expect(redditPostOf(POST_URL)).toEqual({ subreddit: "acme_dev", id: "abc123" });
    expect(redditPostOf("https://old.reddit.com/r/acme_dev/comments/abc123")).toEqual({ subreddit: "acme_dev", id: "abc123" });
    expect(redditPostOf("https://new.reddit.com/r/acme_dev/comments/abc123/x/?utm=1")?.id).toBe("abc123");
    expect(redditPostOf("https://reddit.com/r/acme_dev/comments/abc123/")?.id).toBe("abc123");
    for (const bad of [
      "http://www.reddit.com/r/acme_dev/comments/abc123/",
      "https://reddit.com.evil.example/r/acme_dev/comments/abc123/",
      "https://www.reddit.com@evil.example/r/acme_dev/comments/abc123/",
      "https://evil.example/r/acme_dev/comments/abc123/",
      "https://www.reddit.com/r/acme_dev/",
      "https://www.reddit.com/r/acme_dev/submit",
      "https://www.reddit.com/user/acme_poster/comments/abc123/",
      "javascript:alert(1)//www.reddit.com/r/acme_dev/comments/abc123/",
      "",
    ])
      expect(redditPostOf(bad), bad).toBeNull();
  });

  it("lastRedditPostAt and postedRecently: that project, that subreddit, reddit lines with an address only", () => {
    const now = new Date("2026-12-11T12:00:00.000Z");
    const line = (o: Partial<{ at: string; brand: string; channel: string; url: string }>) => ({
      at: "2026-12-09T12:00:00.000Z",
      brand: "acme",
      channel: "reddit",
      url: POST_URL,
      ...o,
    });
    const lines = [
      line({}),
      line({ at: "2026-11-01T00:00:00.000Z" }),
      line({ brand: "main", at: "2026-12-10T00:00:00.000Z" }),
      line({ channel: "x", at: "2026-12-10T00:00:00.000Z" }),
      line({ url: "", at: "2026-12-10T06:00:00.000Z" }),
      line({ url: "https://www.reddit.com/r/other_sub/comments/zz1/", at: "2026-12-10T07:00:00.000Z" }),
    ];
    expect(lastRedditPostAt(lines, "acme", "r/ACME_DEV")).toBe("2026-12-09T12:00:00.000Z");
    expect(postedRecently(lines, "acme", "acme_dev", now)).toBe(true);
    expect(postedRecently(lines, "acme", "acme_dev", new Date("2026-12-20T00:00:00.000Z"))).toBe(false);
    expect(postedRecently(lines.slice(2), "acme", "acme_dev", now), "another project, channel, hand mark or subreddit never counts").toBe(false);
    expect(lastRedditPostAt([], "acme", "acme_dev")).toBeNull();
  });

  it("the 7-day warning follows the Reddit account across projects, never an empty one", () => {
    const now = new Date("2026-12-11T12:00:00.000Z");
    const other = { at: "2026-12-10T00:00:00.000Z", brand: "beta", channel: "reddit", url: POST_URL, account: "u/Shared_User" };
    expect(postedRecently([other], "acme", "acme_dev", now, "shared_user"), "same account, other project").toBe(true);
    expect(lastRedditPostAt([other], "acme", "acme_dev", "shared_user")).toBe(other.at);
    expect(postedRecently([other], "acme", "acme_dev", now, "someone_else"), "other account").toBe(false);
    expect(postedRecently([other], "acme", "acme_dev", now), "no account given: project only").toBe(false);
    expect(postedRecently([{ ...other, account: "" }], "acme", "acme_dev", now, ""), "two empty accounts never match").toBe(false);
  });
});

describe("/api/queue reddit: subreddit and title at add", () => {
  it("stores the subreddit (r/ stripped) and the author's title; an empty title falls back to the topic", async () => {
    const a = await (await post({ date: DRAFT, option: 1, text: "A post.", subreddit: "r/acme_dev", title: "  My own title  " })).json();
    expect(a.item).toMatchObject({ subreddit: "acme_dev", title: "My own title" });
    const b = await (await post({ date: DRAFT, option: 1, text: "A post.", title: "   " })).json();
    expect(b.item.title).toBe("acme topic");
    expect(b.item.subreddit).toBeUndefined();
  });

  it("refuses a bad subreddit with a 400 and queues nothing", async () => {
    for (const s of ["ab", "acme-dev", "x".repeat(22), 42]) {
      const res = await post({ date: DRAFT, option: 1, text: "A post.", subreddit: s });
      expect(res.status, String(s)).toBe(400);
    }
    expect(fs.existsSync(acmeQueue()) ? fs.readdirSync(acmeQueue()) : []).toEqual([]);
  });
});

describe("/api/queue reddit: Mark as posted", () => {
  it("needs an approved item, a post address in its subreddit, writes ONE ledger line, and a second mark adds nothing", async () => {
    const j = await (await post({ date: DRAFT, option: 1, text: "A post.", subreddit: "acme_dev" })).json();
    expect((await post({ action: "posted", id: j.item.id, url: POST_URL })).status, "not approved yet").toBe(409);
    expect((await post({ action: "approve", id: j.item.id })).status).toBe(200);
    for (const url of [
      "http://www.reddit.com/r/acme_dev/comments/abc123/",
      "https://reddit.com.evil.example/r/acme_dev/comments/abc123/",
      "https://www.reddit.com@evil.example/r/acme_dev/comments/abc123/",
      "https://www.reddit.com/r/acme_dev/",
      "https://www.reddit.com/r/other_sub/comments/abc123/",
      "javascript:alert(1)",
      "",
      undefined,
    ])
      expect((await post({ action: "posted", id: j.item.id, ...(url === undefined ? {} : { url }) })).status, String(url)).toBe(400);
    expect((await post({ action: "posted", id: j.item.id, url: POST_URL }, { site: "cross-site" })).status).toBe(403);
    expect((await post({ action: "posted", id: j.item.id, url: POST_URL }, { brand: "main" })).status).toBe(404);
    expect(ledger()).toEqual([]);

    const ok = await post({ action: "posted", id: j.item.id, url: POST_URL.replace("acme_dev", "ACME_dev") });
    expect(ok.status).toBe(200);
    const lines = ledger();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ brand: "acme", channel: "reddit", account: "acme_poster", postId: "abc123", draft: DRAFT, option: 1, kind: "text", cost: null });
    const item = (await list()).items.find((i: { id: string }) => i.id === j.item.id);
    expect(item).toMatchObject({ status: "posted", url: POST_URL.replace("acme_dev", "ACME_dev") });

    expect((await post({ action: "posted", id: j.item.id, url: POST_URL })).status).toBe(409);
    expect(ledger()).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("an item queued with no subreddit takes the address's, and Facebook still has no posted action", async () => {
    const id = await addApproved();
    expect((await post({ action: "posted", id, url: POST_URL })).status).toBe(200);
    expect((await list()).items[0].subreddit).toBe("acme_dev");
    const fb = await (await route()).POST(req("POST", { channel: "facebook", action: "posted", id, url: POST_URL }, { qs: "?channel=facebook" }));
    expect(fb.status).toBe(400);
  });
});

describe("/api/queue reddit: notes and the subreddits view", () => {
  it("saves a trimmed note per project, refuses a bad name or an over-long note, and lists notes, targets and recent posts", async () => {
    expect((await post({ action: "note", subreddit: "r/Acme_Dev", note: "  1 in 10 posts may be promo.  " })).status).toBe(200);
    expect((await post({ action: "note", subreddit: "a-b", note: "x" })).status).toBe(400);
    expect((await post({ action: "note", subreddit: "acme_dev", note: "x".repeat(501) })).status).toBe(400);
    expect((await post({ action: "note", subreddit: "acme_dev", note: "x" }, { site: "cross-site" })).status).toBe(403);
    expect((await post({ action: "note", subreddit: "__proto__", note: "proto note" })).status).toBe(200);
    await addApproved({ subreddit: "target_sub" });

    const id = await addApproved({ subreddit: "acme_dev" });
    expect((await post({ action: "posted", id, url: POST_URL })).status).toBe(200);

    const subs = (await list()).subreddits;
    expect(Object.keys(subs).sort()).toEqual(["__proto__", "acme_dev", "target_sub"]);
    expect(subs.acme_dev).toMatchObject({ note: "1 in 10 posts may be promo.", recent: true });
    expect(typeof subs.acme_dev.lastPostedAt).toBe("string");
    expect(subs.target_sub).toEqual({ note: "", lastPostedAt: null, recent: false });
    expect(subs.__proto__).toMatchObject({ note: "proto note" });

    // The main project sees neither acme's notes nor its posts.
    const main = (await list("main")).subreddits;
    expect(main).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("no app file outside the tests names Reddit's API host", () => {
    const root = path.resolve(__dirname, "..");
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (["node_modules", ".next", "test"].includes(e.name)) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|mjs|js)$/.test(e.name) && /oauth\.reddit\.com|reddit\.com\/api/.test(fs.readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    for (const d of ["app", "lib", "components", "scripts"]) walk(path.join(root, d));
    expect(hits).toEqual([]);
  });
});
