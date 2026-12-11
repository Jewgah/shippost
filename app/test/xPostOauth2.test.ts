import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// app/scripts/x-post.mjs with OAuth 2.0 keys, run in-process (its `main`) against a fake `fetch`:
// nothing reaches X. HOME is a temp dir, so the keys file is a fixture and the real ~/.shippost is
// never read. The fake token endpoint behaves like X's: every refresh token works ONCE and is
// replaced by a new one.

const CLIENT = { clientId: "acme-client-id", clientSecret: "acme-CLIENT-SECRET-value" };
const OAUTH1 = { apiKey: "acme-consumer-key", apiSecret: "acme-consumer-SECRET", accessToken: "acme-oauth1-token", accessSecret: "acme-oauth1-SECRET" };
const ID = "2031-03-01_120000-o1-abc123";
const TOKEN_URL = "https://api.x.com/2/oauth2/token";

let tmp: string;
let home: string;
let keysFile: string;
let queueDir: string;
let calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }>;
let out: string;
const savedHome = process.env.HOME;
const savedConfig = process.env.SHIPPOST_CONFIG;
const savedKeys = process.env.SHIPPOST_X_KEYS;

// --- the fake X ---
let valid: Set<string>;
let issued: number;
let lifetime: number | undefined;
let refused: Set<string>;
let tokenCalls: Array<{ auth: string; form: URLSearchParams }>;

type Answer = { status?: number; json?: unknown };
function fakeX(route: (url: string, method: string, auth: string) => Answer | null = () => null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const headers = (init.headers ?? {}) as Record<string, string>;
      let body: unknown = init.body;
      if (typeof body === "string") {
        try {
          body = JSON.parse(body);
        } catch {
          /* form-encoded: kept as text */
        }
      }
      calls.push({ url: String(url), method, headers, body });
      const reply = (a: Answer) => new Response(a.json === undefined ? null : JSON.stringify(a.json), { status: a.status ?? 200 });
      if (String(url) === TOKEN_URL) {
        const form = new URLSearchParams(String(init.body));
        tokenCalls.push({ auth: headers.authorization, form });
        const rt = form.get("refresh_token") ?? "";
        if (form.get("grant_type") !== "refresh_token" || !valid.has(rt)) return reply({ status: 400, json: { error: "invalid_request", error_description: `Value passed for the token was invalid: ${rt}` } });
        valid.delete(rt);
        issued++;
        valid.add(`acme-refresh-${issued}`);
        return reply({ json: { token_type: "bearer", access_token: `acme-access-${issued}`, refresh_token: `acme-refresh-${issued}`, scope: "tweet.read tweet.write users.read media offline.access", ...(lifetime === undefined ? {} : { expires_in: lifetime }) } });
      }
      const auth = headers.authorization ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (refused.has(bearer)) return reply({ status: 401, json: { title: "Unauthorized", detail: "Unauthorized" } });
      const custom = route(String(url), method, auth);
      if (custom) return reply(custom);
      if (String(url) === "https://api.x.com/2/users/me") return reply({ json: { data: { id: "1", username: "acme_social" } } });
      if (String(url) === "https://api.x.com/2/tweets") return reply({ status: 201, json: { data: { id: String(1000 + calls.filter((c) => c.url.endsWith("/2/tweets")).length) } } });
      return reply({ status: 404, json: { title: "Not Found" } });
    })
  );
}

const writeKeys = (obj: Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(keysFile), { recursive: true });
  fs.writeFileSync(keysFile, JSON.stringify(obj), { mode: 0o600 });
};
const readKeys = () => JSON.parse(fs.readFileSync(keysFile, "utf8"));
const item = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  channel: "x",
  draft: "2031-03-01_120000",
  option: 1,
  topic: "t",
  mode: "personal",
  text: "the post",
  repost: "",
  thread: ["thread two"],
  comment: "https://example.com/a-link",
  status: "queued",
  createdAt: "2031-03-01T12:00:00.000Z",
  ...extra,
});
const writeItem = (o: Record<string, unknown>) => fs.writeFileSync(path.join(queueDir, `${ID}.json`), JSON.stringify(o));
const readItem = () => JSON.parse(fs.readFileSync(path.join(queueDir, `${ID}.json`), "utf8"));
const apiCalls = () => calls.filter((c) => c.url !== TOKEN_URL);
const tweetCalls = () => calls.filter((c) => c.url === "https://api.x.com/2/tweets");
const shippostDirFiles = () => fs.readdirSync(path.dirname(keysFile)).sort();

/** Every file under the drafts dir (the temp root minus HOME), read as text. */
function draftsText(): string {
  const parts: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (p === home) continue;
      if (e.isDirectory()) walk(p);
      else parts.push(fs.readFileSync(p, "utf8"));
    }
  };
  walk(tmp);
  return parts.join("\n");
}
/** No secret the run touched appears in its output or under the drafts dir. */
function expectNoSecret() {
  const secrets = [CLIENT.clientSecret, ...Array.from({ length: issued + 1 }, (_, n) => [`acme-refresh-${n}`, `acme-access-${n}`]).flat()];
  const drafts = draftsText();
  for (const s of secrets) {
    expect(out, `stdout/stderr hold ${s}`).not.toContain(s);
    expect(drafts, `a file under the drafts dir holds ${s}`).not.toContain(s);
  }
}

async function run(...argv: string[]) {
  const { main } = await import("../scripts/x-post.mjs");
  return main(argv) as Promise<number>;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-xpost2-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home);
  keysFile = path.join(home, ".shippost", "x-keys.json");
  queueDir = path.join(tmp, "x", ".queue");
  fs.mkdirSync(queueDir, { recursive: true });
  fs.mkdirSync(path.join(tmp, "x", ".visuals"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ output: { draftsDir: tmp } }));
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  delete process.env.SHIPPOST_X_KEYS;
  calls = [];
  tokenCalls = [];
  valid = new Set(["acme-refresh-0"]);
  refused = new Set();
  issued = 0;
  lifetime = 7200;
  out = "";
  const grab = (...a: unknown[]) => void (out += a.map(String).join(" ") + "\n");
  vi.spyOn(console, "log").mockImplementation(grab);
  vi.spyOn(console, "error").mockImplementation(grab);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedConfig;
  if (savedKeys === undefined) delete process.env.SHIPPOST_X_KEYS;
  else process.env.SHIPPOST_X_KEYS = savedKeys;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("x-post.mjs with OAuth 2.0 keys", () => {
  it("--check refreshes with Basic client auth, reads the handle with the Bearer token, saves the rotated refresh token atomically", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0", ...OAUTH1 });
    // An old file: a rotation must not make it look newer than the last Check (lib/brands.ts statusOf).
    fs.utimesSync(keysFile, new Date("2031-01-01T00:00:00Z"), new Date("2031-01-01T00:00:00Z"));
    const inodeBefore = fs.statSync(keysFile).ino;
    fakeX();
    expect(await run("--check")).toBe(0);
    expect(out).toMatch(/X keys work: @acme_social/);

    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].auth).toBe(`Basic ${Buffer.from(`${CLIENT.clientId}:${CLIENT.clientSecret}`).toString("base64")}`);
    expect(Object.fromEntries(tokenCalls[0].form)).toEqual({ grant_type: "refresh_token", refresh_token: "acme-refresh-0" });
    expect(apiCalls().map((c) => [c.method, c.url, c.headers.authorization])).toEqual([["GET", "https://api.x.com/2/users/me", "Bearer acme-access-1"]]);

    const saved = readKeys();
    expect(saved).toMatchObject({ ...CLIENT, ...OAUTH1, refreshToken: "acme-refresh-1", oauth2AccessToken: "acme-access-1" });
    expect(saved.oauth2ExpiresAt).toBeGreaterThan(Date.now() + 7000_000);
    expect(fs.statSync(keysFile).ino, "written aside then renamed").not.toBe(inodeBefore);
    expect(fs.statSync(keysFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(keysFile).mtime.toISOString(), "a rotation keeps the keys file's time").toBe("2031-01-01T00:00:00.000Z");
    expect(shippostDirFiles(), "no temp or lock file left").toEqual(["x-keys.json"]);
    expectNoSecret();
  });

  it("a text chain with an image: one POST /2/media/upload, then the post, the thread and the link reply, all with the Bearer token", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0" });
    const png = path.join(tmp, "x", ".visuals", `${ID}-v1.png`);
    fs.writeFileSync(png, "png-bytes");
    writeItem(item({ asset: png }));
    fakeX((url, method) => (url === "https://api.x.com/2/media/upload" && method === "POST" ? { json: { data: { id: "m55", media_key: "3_m55" } } } : null));
    expect(await run("--job", ID)).toBe(0);

    expect(apiCalls().map((c) => c.url.replace("https://api.x.com/2", ""))).toEqual(["/media/upload", "/tweets", "/tweets", "/tweets"]);
    const upload = apiCalls()[0].body as FormData;
    expect(upload).toBeInstanceOf(FormData);
    expect(upload.get("media_category")).toBe("tweet_image");
    expect(upload.get("media")).toBeInstanceOf(Blob);
    expect(tweetCalls().map((c) => c.body)).toEqual([
      { text: "the post", media: { media_ids: ["m55"] } },
      { text: "thread two", reply: { in_reply_to_tweet_id: "1001" } },
      { text: "https://example.com/a-link", reply: { in_reply_to_tweet_id: "1002" } },
    ]);
    for (const c of apiCalls()) expect(c.headers.authorization).toBe("Bearer acme-access-1");
    expect(calls.some((c) => /initialize|upload\.x\.com|1\.1/.test(c.url))).toBe(false);
    expect(readItem()).toMatchObject({ status: "posted", xIds: ["1001", "1002", "1003"] });
    expectNoSecret();
  });

  it("a video: initialize, append, finalize, STATUS until processed, then the post; never the v1.1 endpoint", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0" });
    const mp4 = path.join(tmp, "x", ".visuals", `${ID}-v4.mp4`);
    fs.writeFileSync(mp4, "mp4-bytes");
    writeItem(item({ asset: mp4, thread: [], comment: "" }));
    let polls = 0;
    fakeX((url) => {
      if (url.endsWith("/media/upload/initialize")) return { json: { data: { id: "v9" } } };
      if (url.endsWith("/v9/append")) return { status: 204 };
      if (url.endsWith("/v9/finalize")) return { json: { data: { id: "v9", processing_info: { state: "pending", check_after_secs: 0 } } } };
      if (url.includes("command=STATUS")) return { json: { data: { id: "v9", processing_info: ++polls < 2 ? { state: "in_progress", check_after_secs: 0 } : { state: "succeeded" } } } };
      return null;
    });
    expect(await run("--job", ID)).toBe(0);
    expect(apiCalls().map((c) => `${c.method} ${c.url.replace("https://api.x.com/2", "")}`)).toEqual([
      "POST /media/upload/initialize",
      "POST /media/upload/v9/append",
      "POST /media/upload/v9/finalize",
      "GET /media/upload?command=STATUS&media_id=v9",
      "GET /media/upload?command=STATUS&media_id=v9",
      "POST /tweets",
    ]);
    expect((apiCalls()[0].body as Record<string, unknown>).media_category).toBe("tweet_video");
    for (const c of apiCalls()) expect(c.headers.authorization).toBe("Bearer acme-access-1");
    expect(tweetCalls()[0].body).toEqual({ text: "the post", media: { media_ids: ["v9"] } });
  });

  it("later runs: a cached token still valid is reused; once expired the LATEST refresh token is spent, never a spent one", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0" });
    fakeX();
    expect(await run("--check")).toBe(0);
    expect(await run("--check")).toBe(0);
    expect(tokenCalls, "the second run reuses the cached token").toHaveLength(1);

    // The cached token expired: the next run refreshes with acme-refresh-1, the one saved last.
    writeKeys({ ...readKeys(), oauth2ExpiresAt: Date.now() - 1000 });
    expect(await run("--check")).toBe(0);
    expect(tokenCalls.map((t) => t.form.get("refresh_token"))).toEqual(["acme-refresh-0", "acme-refresh-1"]);
    expect(readKeys()).toMatchObject({ refreshToken: "acme-refresh-2", oauth2AccessToken: "acme-access-2" });
    expect(apiCalls().at(-1)?.headers.authorization).toBe("Bearer acme-access-2");
    expectNoSecret();
  });

  it("X gives no lifetime: every run refreshes, each with the token the previous run saved", async () => {
    lifetime = undefined;
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0" });
    fakeX();
    for (let n = 0; n < 3; n++) expect(await run("--check")).toBe(0);
    expect(tokenCalls.map((t) => t.form.get("refresh_token"))).toEqual(["acme-refresh-0", "acme-refresh-1", "acme-refresh-2"]);
    expect(readKeys().refreshToken).toBe("acme-refresh-3");
  });

  it("a 401 on the cached token: one refresh with the latest refresh token, the request retried once, the post goes out once", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0", oauth2AccessToken: "acme-access-0", oauth2ExpiresAt: Date.now() + 3600_000 });
    refused.add("acme-access-0");
    writeItem(item({ thread: [], comment: "" }));
    fakeX();
    expect(await run("--job", ID)).toBe(0);
    expect(tweetCalls().map((c) => c.headers.authorization)).toEqual(["Bearer acme-access-0", "Bearer acme-access-1"]);
    expect(tokenCalls.map((t) => t.form.get("refresh_token"))).toEqual(["acme-refresh-0"]);
    expect(readItem()).toMatchObject({ status: "posted", xIds: ["1002"] });
    expect(readKeys()).toMatchObject({ refreshToken: "acme-refresh-1", oauth2AccessToken: "acme-access-1" });
  });

  it("two runs refreshing at the same moment: one token request, both use the saved token, no spent token written back", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0" });
    fakeX();
    expect(await Promise.all([run("--check"), run("--check")])).toEqual([0, 0]);
    expect(tokenCalls).toHaveLength(1);
    expect(readKeys().refreshToken).toBe("acme-refresh-1");
    expect(apiCalls().map((c) => c.headers.authorization)).toEqual(["Bearer acme-access-1", "Bearer acme-access-1"]);
    expect(shippostDirFiles()).toEqual(["x-keys.json"]);
  });

  it("a refused refresh (spent or revoked token): exit 1, nothing posted, the item stays queued, the keys file untouched, the hint names x-auth", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-spent" });
    const before = fs.readFileSync(keysFile, "utf8");
    writeItem(item());
    fakeX();
    expect(await run("--job", ID)).toBe(1);
    expect(tweetCalls()).toHaveLength(0);
    const back = readItem();
    expect(back.status).toBe("queued");
    expect(back.error).toMatch(/HTTP 400: invalid_request.*x-auth\.mjs/);
    expect(fs.readFileSync(keysFile, "utf8")).toBe(before);
    // X's description echoed the token: it never reaches the item or the output.
    expect(JSON.stringify(back)).not.toContain("acme-refresh-spent");
    expect(out).not.toContain("acme-refresh-spent");
  });

  it("clientId and clientSecret with no refresh token: exit 2, no request at all", async () => {
    writeKeys({ ...CLIENT });
    writeItem(item());
    fakeX();
    expect(await run("--job", ID)).toBe(2);
    expect(await run("--check")).toBe(2);
    expect(calls).toHaveLength(0);
    expect(out).toMatch(/x-auth\.mjs/);
  });

  it("the four OAuth 1.0a keys beside an unfinished OAuth 2.0 set: signed as today, no token request", async () => {
    writeKeys({ ...OAUTH1, clientId: CLIENT.clientId, clientSecret: CLIENT.clientSecret });
    fakeX();
    expect(await run("--check")).toBe(0);
    expect(tokenCalls).toHaveLength(0);
    expect(calls[0].headers.authorization).toMatch(/^OAuth .*oauth_consumer_key="acme-consumer-key"/);
  });
});
