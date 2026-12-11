import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-X2): GET /api/x-queue, the data behind the X queue cards.
//  - each item carries `price: {amount, currency: "USD"}`, what posting it will cost: every post it
//    sends (the post, each thread post, the link reply) is 0.20 USD when its text holds an http(s)
//    URL and 0.015 USD otherwise (X's "Post: Create (with URL)" vs "Post: Create");
//  - `hasKeys` is true for either key shape (the four OAuth 1.0a keys, or clientId + clientSecret +
//    refreshToken), false for an incomplete one, and no key value ever reaches the response.
// Attached media is NOT priced here (not confirmed by X whether it counts as "with URL").
// Child processes are stubbed: nothing renders, nothing posts, no network. HOME is a temp dir.

type Handler = (req: Request) => Promise<Response>;

vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() { return true; }, pid: 0, stdout: null, stderr: null });
  const stub = () => () => fakeChild();
  const over = { spawn: stub(), fork: stub(), exec: stub(), execFile: stub() };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const DRAFT = "2031-03-02_120000";
const CLIENT_SECRET = "acme-client-secret-NEVER-IN-A-RESPONSE";
const REFRESH = "acme-refresh-token-NEVER-IN-A-RESPONSE";
const OAUTH1_SECRET = "acme-access-secret-NEVER-IN-A-RESPONSE";

let tmp: string;
let home: string;
let xq: string;
const saved = { HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG };

const xItem = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  channel: "x",
  draft: DRAFT,
  option: 1,
  topic: `topic ${id}`,
  mode: "personal",
  text: `x post ${id}`,
  thread: [],
  comment: "",
  repost: "",
  status: "queued",
  createdAt: "2031-03-02T12:00:00.000Z",
  ...extra,
});
const put = (o: Record<string, unknown>) => {
  fs.mkdirSync(xq, { recursive: true });
  fs.writeFileSync(path.join(xq, `${o.id}.json`), JSON.stringify(o, null, 2));
};
const writeKeys = (o: Record<string, string>) => {
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "x-keys.json"), JSON.stringify(o), { mode: 0o600 });
};
async function getQueue(): Promise<{ status: number; text: string; body: { items?: Array<Record<string, unknown>>; hasKeys?: unknown } }> {
  const { GET } = (await import("@/app/api/x-queue/route")) as unknown as { GET: Handler };
  const res = await GET(new Request("http://localhost:3030/api/x-queue", { headers: { "sec-fetch-site": "same-origin" } }));
  const text = await res.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* asserted by the caller */
  }
  return { status: res.status, text, body };
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-x2-queue-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home; // the keys file is looked up under ~/.shippost: never the real one here
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "Acme" },
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  xq = path.join(tmp, "x", ".queue");
});

beforeEach(() => {
  for (const d of [xq, path.join(home, ".shippost")]) fs.rmSync(d, { recursive: true, force: true });
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("GET /api/x-queue: the price class of each queued post", () => {
  it("0.015 USD per post without a URL, 0.20 USD per post whose text holds one, summed over the chain", async () => {
    put(xItem("p-plain", { text: "Shipped the queue today: no link in this one, 0.20 is just a number." }));
    put(xItem("p-url", { text: "The write-up is at https://acme.example/post if you want the details." }));
    // Not named by the task: a chain whose link reply holds a plain http URL. 2 posts at 0.015 + 1 at 0.20.
    put(xItem("p-chain", { text: "A chain with no link up top.", thread: ["Second post, still no link."], comment: "Read more: http://acme.example/thread" }));
    const r = await getQueue();
    expect(r.status, "the queue answers").toBe(200);
    const byId = Object.fromEntries((r.body.items ?? []).map((i) => [String(i.id), i.price as { amount?: unknown; currency?: unknown } | undefined]));
    const got = (id: string) => {
      const p = byId[id];
      return p && typeof p.amount === "number" ? { amount: Math.round(p.amount * 1e6) / 1e6, currency: p.currency } : p ?? null;
    };
    expect(
      { plain: got("p-plain"), url: got("p-url"), chain: got("p-chain") },
      "X2-QUEUE-PRICE: each queued X item carries price {amount, currency} for the posts it will send"
    ).toEqual({
      plain: { amount: 0.015, currency: "USD" },
      url: { amount: 0.2, currency: "USD" },
      chain: { amount: 0.23, currency: "USD" },
    });
  });
});

describe("GET /api/x-queue: hasKeys for either key shape", () => {
  it("true for OAuth 2.0 keys and for the four OAuth 1.0a keys, false for incomplete ones, never the values", async () => {
    put(xItem("k1"));
    writeKeys({ clientId: "acme-client-id-0001", clientSecret: CLIENT_SECRET });
    const incomplete = await getQueue();
    expect(incomplete.body.hasKeys, "X2-QUEUE-KEYS: OAuth 2.0 keys without a refresh token are not ready").toBe(false);

    writeKeys({ clientId: "acme-client-id-0001", clientSecret: CLIENT_SECRET, refreshToken: REFRESH });
    const oauth2 = await getQueue();
    expect(oauth2.body.hasKeys, "X2-QUEUE-KEYS: clientId + clientSecret + refreshToken are ready").toBe(true);

    writeKeys({ apiKey: "acme-consumer-key", apiSecret: "acme-consumer-secret", accessToken: "100-acme", accessSecret: OAUTH1_SECRET });
    const oauth1 = await getQueue();
    expect(oauth1.body.hasKeys, "X2-QUEUE-KEYS: the four OAuth 1.0a keys are still ready").toBe(true);

    for (const r of [incomplete, oauth2, oauth1])
      for (const s of [CLIENT_SECRET, REFRESH, OAUTH1_SECRET]) expect(r.text.includes(s), "a key value reached the response").toBe(false);
  });
});
