import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-LEDGER, 1 of 3): every post that goes out appends ONE line to
// `<draftsDir>/ledger.jsonl`. Driven here through the posters and hand-marks that exist today:
// app/scripts/x-post.mjs --job <id> (X) and POST /api/pick with channel "reddit" (Reddit's
// "I posted this"). A failed post writes nothing, a resumed chain writes one line for the post
// (its first id), and a ledger that cannot be written never makes the post fail.
//
// NEVER a real network call: the script runs with a preload that replaces global fetch with a fake
// X (only x.com / twitter.com hosts answer), disables node:http(s), and points any env proxy at a
// dead port. HOME and SHIPPOST_CONFIG are temp: the real ~/.shippost and drafts are never touched.

const script = path.resolve(__dirname, "..", "scripts", "x-post.mjs");
const DRAFT = "2031-03-01_120000";
const KEYS = {
  apiKey: "test-consumer-key-0001",
  apiSecret: "test-consumer-secret-0001",
  accessToken: "100-test-access-token-0001",
  accessSecret: "test-access-secret-0001",
};
const KINDS = ["text", "image", "video", "carousel", "thread"];

const FAKE_X = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.FAKE_X_LOG;
const rec = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const refuse = (name) => () => { rec({ blocked: name }); throw new Error('the test blocks node:' + name); };
for (const [mod, name] of [[http, 'http'], [https, 'https']]) { mod.request = refuse(name); mod.get = refuse(name); }
syncBuiltinESMExports();
let tweets = 0;
const start = Number(process.env.FAKE_X_START_ID || 1000);
const failAt = Number(process.env.FAKE_X_FAIL_TWEET || 0);
const failStatus = Number(process.env.FAKE_X_FAIL_STATUS || 503);
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof URL ? input.href : input instanceof Request ? input.url : input);
  const method = String((input instanceof Request ? input.method : init.method) || 'GET').toUpperCase();
  let body = '';
  if (typeof init.body === 'string') body = init.body;
  const u = new URL(url);
  rec({ method, url });
  if (!/(^|\.)(x|twitter)\.com$/.test(u.hostname)) throw new TypeError('fetch failed: the test blocks ' + u.hostname);
  const p = u.pathname;
  if (p === '/2/tweets' && method === 'POST') {
    tweets++;
    if (tweets === failAt) return reply(failStatus, { title: 'Refused', detail: 'fake failure', status: failStatus });
    let text = ''; try { text = JSON.parse(body).text; } catch {}
    return reply(201, { data: { id: String(start + tweets), text } });
  }
  if (p === '/2/users/me') return reply(200, { data: { id: '42', name: 'Example', username: 'example_user' } });
  return reply(404, { title: 'Not Found Error', detail: 'the fake X has no ' + p });
};
`;

type Line = Record<string, unknown>;
let tmp: string;
let home: string;
let drafts: string;
let qdir: string;
let preload: string;
let logFile: string;

const ledgerFile = () => path.join(drafts, "ledger.jsonl");
const ledger = (): Line[] => {
  const f = ledgerFile();
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Line);
};
const writeItem = (o: Record<string, unknown>) => fs.writeFileSync(path.join(qdir, `${o.id}.json`), JSON.stringify(o, null, 2));
const readItem = (id: string) => JSON.parse(fs.readFileSync(path.join(qdir, `${id}.json`), "utf8"));
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  channel: "x",
  draft: DRAFT,
  option: 2,
  topic: "the ledger",
  mode: "personal",
  text: `Main post of ${id}: every post now lands in one ledger.`,
  thread: [] as string[],
  comment: "",
  repost: "",
  status: "queued",
  asset: null,
  createdAt: "2031-03-01T12:00:00.000Z",
  ...extra,
});

function run(args: string[], extra: Record<string, string> = {}) {
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args],
    {
      env: {
        ...process.env,
        HOME: home,
        SHIPPOST_CONFIG: path.join(tmp, "config.json"),
        FAKE_X_LOG: logFile,
        NODE_USE_ENV_PROXY: "1",
        HTTPS_PROXY: "http://127.0.0.1:9",
        HTTP_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "",
        ...extra,
      },
      encoding: "utf8",
      timeout: 60_000,
    }
  );
  return { code: r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

/** The shape every ledger line has, whatever the channel. */
function expectShape(l: Line, where: string) {
  for (const k of ["at", "brand", "channel", "account", "postId", "url", "draft", "option", "kind", "cost"])
    expect(Object.prototype.hasOwnProperty.call(l, k), `LEDGER-SHAPE: ${where}: the line has a "${k}" field, got ${JSON.stringify(l)}`).toBe(true);
  expect(Number.isNaN(Date.parse(String(l.at))), `LEDGER-SHAPE: ${where}: "at" is a date`).toBe(false);
  expect(KINDS, `LEDGER-SHAPE: ${where}: kind is one of ${KINDS.join("|")}`).toContain(l.kind);
  if (l.cost !== null) {
    const c = l.cost as Record<string, unknown>;
    expect(typeof c.amount === "number" && Number.isFinite(c.amount) && c.amount >= 0, `LEDGER-SHAPE: ${where}: cost.amount is a number >= 0`).toBe(true);
    expect(typeof c.currency === "string" && c.currency.trim().length > 0, `LEDGER-SHAPE: ${where}: cost.currency is set`).toBe(true);
    expect(typeof c.why === "string" && c.why.trim().length > 0, `LEDGER-SHAPE: ${where}: cost.why says what the price is`).toBe(true);
  }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-ledger-posters-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "Main Co" },
      output: { draftsDir: drafts, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  // The registry: the main project's X account is the one the fake X reports for the keys.
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "example_user", created: true }, reddit: { username: "example_user", created: true } } },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { reddit: { username: "acme", created: true } } },
      ],
    })
  );
  const kf = path.join(home, ".shippost", "x-keys.json");
  fs.writeFileSync(kf, JSON.stringify(KEYS), { mode: 0o600 });
  fs.chmodSync(kf, 0o600);
  qdir = path.join(drafts, "x", ".queue");
  fs.mkdirSync(qdir, { recursive: true });
  fs.mkdirSync(path.join(drafts, "x", ".visuals"), { recursive: true });
  preload = path.join(tmp, "fake-x.mjs");
  fs.writeFileSync(preload, FAKE_X);
  logFile = path.join(tmp, "fetch.jsonl");
});

afterEach(() => {
  const leaked = fs.existsSync(logFile)
    ? fs
        .readFileSync(logFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { blocked?: string; url?: string })
        .filter((r) => r.blocked || (r.url && !/^https:\/\/([a-z0-9-]+\.)*(x|twitter)\.com\//.test(r.url)))
    : [];
  fs.rmSync(tmp, { recursive: true, force: true });
  expect(leaked, "a request went somewhere other than the fake X").toEqual([]);
});

describe("SP-LEDGER: the X poster appends one line per post", () => {
  it("a single post is one 'text' line, a chain is one 'thread' line; each names the project, the account, the post and its X price", () => {
    writeItem(item("solo"));
    const r1 = run(["--job", "solo"]);
    expect(r1.code, `the post goes out (${r1.out.slice(0, 300)})`).toBe(0);
    let lines = ledger();
    expect(lines.length, `LEDGER-X-APPEND: one posted X item appends exactly one line to <draftsDir>/ledger.jsonl, got ${lines.length}`).toBe(1);
    const a = lines[0];
    expectShape(a, "x single post");
    expect(a.channel).toBe("x");
    expect(a.brand, "the default project of the registry").toBe("main");
    expect(String(a.account).replace(/^@/, ""), "the X account that posted").toBe("example_user");
    expect(String(a.postId)).toBe("1001");
    expect(String(a.url)).toMatch(/^https:\/\/x\.com\/.*status\/1001$/);
    expect(a.draft).toBe(DRAFT);
    expect(a.option).toBe(2);
    expect(a.kind, "one post, no media, no thread").toBe("text");
    expect(a.cost, "LEDGER-X-COST: an X post records its price class, never null").not.toBeNull();

    // A second item, a chain of three posts: still one line, for the first post.
    writeItem(item("chain", { option: 3, thread: ["Thread one.", "Thread two."] }));
    const r2 = run(["--job", "chain"], { FAKE_X_START_ID: "5000" });
    expect(r2.code, `the chain goes out (${r2.out.slice(0, 300)})`).toBe(0);
    lines = ledger();
    expect(lines.length, "LEDGER-X-APPEND: the chain appends ONE line, the first line is untouched").toBe(2);
    expect(lines[0]).toEqual(a);
    const b = lines[1];
    expectShape(b, "x chain");
    expect(String(b.postId), "the chain's line is its first post").toBe("5001");
    expect(String(b.url)).toMatch(/status\/5001$/);
    expect(b.option).toBe(3);
    expect(b.kind).toBe("thread");
    expect(b.cost).not.toBeNull();
  }, 120_000);

  it("a refused post and a chain that stops half way write nothing; the retry that completes it writes one line for its first post", () => {
    writeItem(item("refused"));
    const r1 = run(["--job", "refused"], { FAKE_X_FAIL_TWEET: "1", FAKE_X_FAIL_STATUS: "403" });
    expect(readItem("refused").status, `nothing went out (${r1.out.slice(0, 200)})`).toBe("queued");
    expect(ledger(), "LEDGER-X-FAIL: a refused post writes nothing").toEqual([]);

    writeItem(item("half", { thread: ["Thread one.", "Thread two."] }));
    run(["--job", "half"], { FAKE_X_FAIL_TWEET: "2", FAKE_X_FAIL_STATUS: "503", FAKE_X_START_ID: "2000" });
    const failed = readItem("half");
    expect(failed.status, "the chain stopped after its first post").toBe("failed");
    expect(failed.xIds).toEqual(["2001"]);
    expect(ledger(), "LEDGER-X-FAIL: a failed post (even after part of its chain went out) writes nothing").toEqual([]);

    // Retry: back to queued with the ids kept. Positive control on the same path: now one line.
    writeItem({ ...failed, status: "queued" });
    const r3 = run(["--job", "half"], { FAKE_X_START_ID: "3000" });
    expect(readItem("half").status, `the retry completes it (${r3.out.slice(0, 200)})`).toBe("posted");
    const lines = ledger();
    expect(lines.length, "LEDGER-X-RETRY: the completed chain appends exactly one line").toBe(1);
    expect(String(lines[0].postId), "LEDGER-X-RETRY: the line names the chain's first post, not the retry's").toBe("2001");
    expect(String(lines[0].url)).toMatch(/status\/2001$/);
  }, 120_000);

  it("a ledger that cannot be written never makes the post fail", () => {
    fs.mkdirSync(ledgerFile(), { recursive: true }); // a folder where the file should be: every append fails
    writeItem(item("blocked"));
    const r = run(["--job", "blocked"]);
    expect({ code: r.code, status: readItem("blocked").status }, `LEDGER-NEVER-FAILS: the post still succeeds (${r.out.slice(0, 300)})`).toEqual({
      code: 0,
      status: "posted",
    });
  }, 120_000);
});

describe("SP-LEDGER: Reddit 'I posted this' appends one line", () => {
  type Handler = (req: Request) => Promise<Response>;
  const pick = async (body: Record<string, unknown>, cookie?: string) => {
    const { POST } = (await import("@/app/api/pick/route")) as unknown as { POST: Handler };
    return POST(
      new Request("http://localhost:3030/api/pick", {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      })
    );
  };

  it("for the selected project, with no post id and no cost; a refused mark writes nothing", async () => {
    const saved = { home: process.env.HOME, cfg: process.env.SHIPPOST_CONFIG };
    process.env.HOME = home;
    process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
    try {
      const bad = await pick({ channel: "reddit", date: "not-a-draft", option: 1, companyPost: "x" });
      expect(bad.status).toBe(400);
      expect(ledger(), "LEDGER-REDDIT: a refused mark writes nothing").toEqual([]);

      const ok = await pick({ channel: "reddit", date: DRAFT, option: 4, pillar: "p", topic: "a reddit post", companyPost: "Posted on Reddit by hand." });
      expect(ok.status).toBe(200);
      let lines = ledger();
      expect(lines.length, "LEDGER-REDDIT: a Reddit 'I posted this' appends exactly one line").toBe(1);
      expectShape(lines[0], "reddit mark");
      expect(lines[0].channel).toBe("reddit");
      expect(lines[0].brand).toBe("main");
      expect(lines[0].draft).toBe(DRAFT);
      expect(lines[0].option).toBe(4);
      expect(lines[0].cost, "posting by hand costs nothing").toBeNull();

      // Another project selected in the top bar: its line names that project.
      const other = await pick(
        { channel: "reddit", date: DRAFT, option: 1, pillar: "p", topic: "acme on reddit", companyPost: "Acme posted on Reddit by hand." },
        "shippost-brand=acme"
      );
      expect(other.status).toBe(200);
      lines = ledger();
      expect(lines.length, "LEDGER-REDDIT: one ledger for every project, one more line").toBe(2);
      expect(lines[1].brand, "LEDGER-REDDIT: the line names the selected project").toBe("acme");
      expect(lines[1].channel).toBe("reddit");
    } finally {
      process.env.HOME = saved.home;
      process.env.SHIPPOST_CONFIG = saved.cfg;
    }
  });
});
