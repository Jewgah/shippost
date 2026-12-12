import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-RD, 1 of 3): a Reddit queue item carries a target subreddit and a
// title, and is posted BY HAND then marked as posted. On the generic queue (/api/queue, channel
// "reddit", project from the `shippost-brand` cookie): adding from the project's Reddit draft takes
// an optional `subreddit` (a leading "r/" stripped, letters/digits/underscore, 3 to 21 characters,
// anything else a 400 with nothing queued) and an optional `title` (trimmed; absent = the option's
// topic), both stored on the item. POST {channel: "reddit", action: "posted", id, url} marks an
// APPROVED item as posted: the url must be an https post address on a reddit.com host (www., old.,
// new. or bare) shaped /r/<sub>/comments/<id>/..., in the item's own subreddit; anything else
// (http, another host, a lookalike host, a subreddit page, a submit page, a user page, another
// subreddit) is a 400 that writes nothing. Cross-site is 403, another project's id 404. On success
// the item reads posted and the ledger gains exactly ONE line (project, channel reddit, the
// registry's account, url, draft, option, kind "text" for a post with no media, cost null); a second
// mark adds nothing. shippost sends nothing to Reddit: no HTTP request leaves the server and no
// poster script is started during the whole flow.
// HOME is a temp dir; child processes and fetch are stubbed; PATH holds no-op `open` / `osascript`.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler };
type Item = { id: string; status?: string; approved?: boolean; url?: string; subreddit?: string; title?: string };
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

const RD = "2031-08-01_100000";
const GOOD_1 = "https://old.reddit.com/r/acmetest/comments/1abc2d/an_acme_title/";
const GOOD_2 = "https://reddit.com/r/acmetest/comments/9zz8yy/the_second_acme_topic/";
const CONTROL_URL = "http://127.0.0.1:9/sprd-control";
const POSTER = /-post\.mjs|post-next/;

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const savedPath = process.env.PATH;
const draftFile = () => path.join(drafts, "brands", "acme", "reddit", `${RD}.md`);
const md = `# Reddit drafts - 2031-08-01 · 2 options

## ⭐ Option 1 - build-in-public - the first acme topic   (9.0/10)
**A. Company post**
The first acme post body, written for a subreddit.
_Why it works:_ test.

---

## Option 2 - build-in-public - the second acme topic   (8.0/10)
**A. Company post**
The second acme post body.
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
const rdLines = () => ledger().filter((l) => l.channel === "reddit");

const fetchCalls: string[] = [];

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-rd-mark-"));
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
          accounts: { reddit: { username: "acme_author", url: "https://www.reddit.com/user/acme_author", created: true } },
        },
      ],
    })
  );
  fs.mkdirSync(path.dirname(draftFile()), { recursive: true });
  fs.writeFileSync(draftFile(), md);
});

afterAll(() => {
  vi.restoreAllMocks();
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  process.env.PATH = savedPath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-RD a Reddit post: subreddit and title on the item, posted by hand, one ledger line", () => {
  it("stores subreddit and title, accepts only a reddit.com post address in that subreddit, and writes one ledger line per post", async () => {
    // Add: subreddit (r/ stripped) and title (trimmed) are stored on the item.
    const add1 = await q("POST", { date: RD, option: 1, text: "The first acme post body, written for a subreddit.", subreddit: "r/acmetest", title: "  An acme title  " });
    expect(add1.status, `SPRD-ADD: adding a Reddit post with a subreddit and a title must answer 200 (got ${add1.status}: ${await errorOf(add1)})`).toBe(200);
    const id1 = ((await add1.json()) as { item: Item }).item.id;
    const it1 = (await items()).find((i) => i.id === id1);
    expect(
      { subreddit: it1?.subreddit, title: it1?.title },
      "SPRD-ITEM: the queued Reddit item carries its target subreddit (no r/ prefix) and its own title"
    ).toEqual({ subreddit: "acmetest", title: "An acme title" });

    // An invalid subreddit is refused and queues nothing.
    for (const subreddit of ["ab", "a".repeat(22), "acme test", "acme-test", "../acmetest", "acmetest/submit"]) {
      const res = await q("POST", { date: RD, option: 2, text: "The second acme post body.", subreddit });
      expect(res.status, `SPRD-SUB: adding with subreddit ${JSON.stringify(subreddit)} must be a 400 (got ${res.status})`).toBe(400);
    }
    expect((await items()).length, "SPRD-SUB: a refused subreddit queues nothing").toBe(1);

    // No title given: the option's topic is the title.
    const add2 = await q("POST", { date: RD, option: 2, text: "The second acme post body.", subreddit: "acmetest" });
    expect(add2.status, `adding the second option must answer 200 (got ${add2.status}: ${await errorOf(add2)})`).toBe(200);
    const id2 = ((await add2.json()) as { item: Item }).item.id;
    expect((await items()).find((i) => i.id === id2)?.title, "with no title given, the title is the option's topic").toBe("the second acme topic");

    // Not approved yet: marking it posted is refused and writes nothing.
    const early = await q("POST", { action: "posted", id: id1, url: GOOD_1 });
    expect(early.status, "SPRD-MARK: an item that is not approved cannot be marked as posted").toBeGreaterThanOrEqual(400);
    expect(rdLines(), "a refused mark writes no ledger line").toEqual([]);

    for (const id of [id1, id2]) {
      const ok = await q("POST", { action: "approve", id });
      expect(ok.status, `approving a Reddit post must answer 200 (got ${ok.status}: ${await errorOf(ok)})`).toBe(200);
    }

    // Only an https reddit.com post address, in the item's own subreddit.
    const refused = [
      undefined,
      "",
      "javascript:alert(1)",
      "http://www.reddit.com/r/acmetest/comments/1abc2d/an_acme_title/",
      "https://reddit.com.evil.example/r/acmetest/comments/1abc2d/an_acme_title/",
      "https://www.reddit.com.evil.example/r/acmetest/comments/1abc2d/an_acme_title/",
      "https://www.reddit.com@evil.example/r/acmetest/comments/1abc2d/an_acme_title/",
      "https://evilreddit.com/r/acmetest/comments/1abc2d/an_acme_title/",
      "https://evil.example/r/acmetest/comments/1abc2d/an_acme_title/",
      "https://www.reddit.com/r/acmetest/",
      "https://www.reddit.com/r/acmetest/submit?title=An%20acme%20title",
      "https://www.reddit.com/user/acme_author/comments/1abc2d/an_acme_title/",
      "https://www.reddit.com/r/acmeother/comments/1abc2d/an_acme_title/",
    ];
    for (const url of refused) {
      const res = await q("POST", { action: "posted", id: id1, ...(url === undefined ? {} : { url }) });
      expect(res.status, `SPRD-URL: marking as posted with url=${JSON.stringify(url)} must be a 400 (got ${res.status})`).toBe(400);
    }
    expect((await q("POST", { action: "posted", id: id1, url: GOOD_1 }, { site: "cross-site" })).status, "SPRD-MARK: a cross-site mark is refused").toBe(403);
    expect((await q("POST", { action: "posted", id: id1, url: GOOD_1 }, { brand: "main" })).status, "SPRD-MARK: another project's item id is not found").toBe(404);
    expect(rdLines(), "SPRD-URL: no refused mark wrote a ledger line").toEqual([]);
    expect((await items()).find((i) => i.id === id1)?.status, "a refused mark leaves the item queued").toBe("queued");

    // old.reddit.com and bare reddit.com post addresses are accepted.
    const mark1 = await q("POST", { action: "posted", id: id1, url: GOOD_1 });
    expect(mark1.status, `SPRD-MARK: marking an approved Reddit post as posted must answer 200 (got ${mark1.status}: ${await errorOf(mark1)})`).toBe(200);
    const mark2 = await q("POST", { action: "posted", id: id2, url: GOOD_2 });
    expect(mark2.status, `SPRD-MARK: a bare reddit.com post address is accepted too (got ${mark2.status}: ${await errorOf(mark2)})`).toBe(200);
    const after = await items();
    expect(after.find((i) => i.id === id1), "SPRD-MARK: the item reads posted, with its address").toMatchObject({ status: "posted", url: GOOD_1 });
    expect(after.find((i) => i.id === id2)?.status).toBe("posted");

    const lines = rdLines();
    expect(lines, "SPRD-LEDGER: exactly one Reddit ledger line per post").toHaveLength(2);
    const l1 = lines.find((l) => l.url === GOOD_1);
    expect(l1, "SPRD-LEDGER: the line carries the project, the account, the address, the draft, kind text and no cost").toMatchObject({
      brand: "acme",
      channel: "reddit",
      account: "acme_author",
      url: GOOD_1,
      draft: RD,
      option: 1,
      kind: "text",
      cost: null,
    });
    expect(Number.isNaN(Date.parse(String(l1?.at))), "the line has a time").toBe(false);
    expect(lines.find((l) => l.url === GOOD_2), "the second post has its own line").toMatchObject({ brand: "acme", option: 2, kind: "text" });

    const twice = await q("POST", { action: "posted", id: id1, url: GOOD_1 });
    expect(twice.status === 200 || twice.status === 409, `marking twice is either a no-op 200 or a 409 (got ${twice.status})`).toBe(true);
    expect(rdLines(), "SPRD-LEDGER: marking twice never writes another line").toHaveLength(2);

    // Nothing is sent to Reddit: controls first, both stubs record what goes through them.
    await globalThis.fetch(CONTROL_URL).catch(() => undefined);
    const cp = await import("node:child_process");
    cp.spawn("sprd-control", []);
    expect(fetchCalls, "control: the fetch stub records a request").toContain(CONTROL_URL);
    expect(spawned.some((s) => s.startsWith("sprd-control")), "control: the child_process stub records a spawn").toBe(true);
    expect(fetchCalls.filter((u) => u !== CONTROL_URL), "SPRD-NONETWORK: the server made no HTTP request").toEqual([]);
    expect(spawned.filter((s) => POSTER.test(s)), "SPRD-NONETWORK: no poster script was started").toEqual([]);
  });
});
