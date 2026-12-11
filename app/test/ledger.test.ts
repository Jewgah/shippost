import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendLedger,
  backfillLines,
  collapse,
  kindOf,
  linkedinLine,
  postCounts,
  postingProject,
  readLedger,
  xCost,
  xLine,
  type LedgerLine,
} from "@/lib/ledger";
import { accountRows, formatMoney, newestFirst, spendOf } from "@/lib/activity";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ledger-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const line = (o: Partial<LedgerLine> = {}): LedgerLine => ({
  at: "2031-03-10T10:00:00.000Z",
  brand: "acme",
  channel: "x",
  account: "acme",
  postId: "1001",
  url: "https://x.com/i/status/1001",
  draft: "2031-03-01_120000",
  option: 1,
  kind: "text",
  cost: null,
  ...o,
});
const ctx = { brand: "acme", accounts: { x: { handle: "@acme" }, linkedin: { url: "https://www.linkedin.com/company/acme/" } }, cfg: {} };

describe("the ledger writer", () => {
  it("appends one JSON line per post, every key present, and reads it back", () => {
    expect(appendLedger(tmp, line())).toBe("added");
    expect(appendLedger(tmp, line({ postId: "1002", url: "u2" }))).toBe("added");
    const raw = fs.readFileSync(path.join(tmp, "ledger.jsonl"), "utf8").trim().split("\n");
    expect(raw).toHaveLength(2);
    expect(Object.keys(JSON.parse(raw[0])).sort()).toEqual(["account", "at", "brand", "channel", "cost", "draft", "kind", "option", "postId", "url"]);
    expect(readLedger(tmp).map((l) => l.postId)).toEqual(["1001", "1002"]);
  });

  it("never doubles a post: same channel and id, or a hand mark of a draft and option already there", () => {
    appendLedger(tmp, line());
    expect(appendLedger(tmp, line({ at: "2031-03-11T00:00:00Z" }))).toBe("duplicate");
    // The same id on another channel is another post.
    expect(appendLedger(tmp, line({ channel: "linkedin" }))).toBe("added");
    // A hand mark (no id) of the draft and option the poster recorded: skipped.
    expect(appendLedger(tmp, line({ postId: "", url: "" }))).toBe("duplicate");
    const reddit = line({ channel: "reddit", postId: "", url: "" });
    expect(appendLedger(tmp, reddit)).toBe("added");
    expect(appendLedger(tmp, reddit)).toBe("duplicate");
    expect(readLedger(tmp)).toHaveLength(3);
  });

  it("keeps the line with the link when the hand mark came first", () => {
    appendLedger(tmp, line({ postId: "", url: "" }));
    expect(appendLedger(tmp, line())).toBe("added");
    const lines = readLedger(tmp);
    expect(lines).toHaveLength(1);
    expect(lines[0].postId).toBe("1001");
  });

  it("collapses two writers that raced to the first line", () => {
    expect(collapse([line(), line({ at: "later" })])).toHaveLength(1);
  });

  it("never throws when the ledger cannot be written, and reads a folder as an empty ledger", () => {
    fs.mkdirSync(path.join(tmp, "ledger.jsonl"));
    expect(appendLedger(tmp, line())).toBe("error");
    expect(readLedger(tmp)).toEqual([]);
  });

  it("keeps only an http(s) address as a post's link", () => {
    fs.writeFileSync(path.join(tmp, "ledger.jsonl"), `${JSON.stringify(line({ url: "javascript:alert(1)" }))}\n${JSON.stringify(line({ postId: "2", url: "https://x.com/i/status/2" }))}\n`);
    expect(readLedger(tmp).map((l) => l.url)).toEqual(["", "https://x.com/i/status/2"]);
    expect(xLine({ status: "posted", xIds: ["3"], url: "javascript:x" }, ctx)!.url).toBe("https://x.com/i/status/3");
  });

  it("skips a broken line and keeps the rest", () => {
    fs.writeFileSync(path.join(tmp, "ledger.jsonl"), `${JSON.stringify(line())}\nnot json\n{"at":""}\n${JSON.stringify(line({ postId: "9" }))}\n`);
    expect(readLedger(tmp).map((l) => l.postId)).toEqual(["1001", "9"]);
  });
});

describe("what a post is and what it cost", () => {
  it("kind: thread for more than one post, else by the attached file, else text", () => {
    expect(kindOf(null)).toBe("text");
    expect(kindOf("/a/b-v1.png")).toBe("image");
    expect(kindOf("/a/b-v4.mp4")).toBe("video");
    expect(kindOf("/a/deck.pdf")).toBe("carousel");
    expect(kindOf("/a/b-v1.png", 3)).toBe("thread");
  });

  it("X price: 0.20 USD a post whose text holds an http(s) URL, 0.015 USD any other, summed; the config overrides with a flat price", () => {
    const one = xCost({}, ["just text"]);
    expect([one.amount, one.currency]).toEqual([0.015, "USD"]);
    expect(one.why).toMatch(/1 post: 1 without at 0\.015 USD/);
    expect(xCost({}, ["read https://example.com/a"]).amount).toBe(0.2);
    expect(xCost({}, ["see http://example.com"]).amount).toBe(0.2);
    // A bare domain or the word "https" is not an address.
    expect(xCost({}, ["example.com and https alone"]).amount).toBe(0.015);
    const chain = xCost({}, ["post", "thread two", "https://example.com/link"]);
    expect(chain.amount).toBe(0.23);
    expect(chain.why).toMatch(/3 posts: 1 with a URL at 0\.20, 2 without at 0\.015 USD/);
    // A non-number price is not an override: the two classes apply.
    expect(xCost({ x: { costPerPost: "0.01" } }, ["a"]).amount).toBe(0.015);
    expect(xCost({ x: { costPerPost: 0.01, costCurrency: "eur" } }, ["a https://example.com"])).toEqual({ amount: 0.01, currency: "EUR", why: "single post at 0.01 EUR per post" });
    const t = xCost({ x: { costPerPost: 0.01 } }, ["a", "b", "c", "d"]);
    expect(t.amount).toBe(0.04);
    expect(t.why).toMatch(/thread of 4 posts/);
  });
});

describe("lines from queue items (the posters' seam and the backfill)", () => {
  const li = { draft: "d1", option: 2, status: "posted", postedAt: "2031-03-02T09:00:00.000Z", urn: "urn:li:activity:7", mode: "company", asset: "/v/i-v4.mp4" };

  it("LinkedIn: a finished post becomes a line; a half-posted (error) or queued item does not", () => {
    expect(linkedinLine(li, ctx)).toEqual({
      at: li.postedAt,
      brand: "acme",
      channel: "linkedin",
      account: "https://www.linkedin.com/company/acme/",
      postId: "urn:li:activity:7",
      url: "https://www.linkedin.com/feed/update/urn:li:activity:7/",
      draft: "d1",
      option: 2,
      kind: "video",
      cost: null,
    });
    expect(linkedinLine({ ...li, error: "the repost failed" }, ctx)).toBeNull();
    expect(linkedinLine({ ...li, status: "queued" }, ctx)).toBeNull();
    expect(linkedinLine({ ...li, urn: undefined }, ctx)).toBeNull();
    // No registry account: the page address in company mode, the author in personal mode.
    const cfg = { brand: { linkedinPageUrl: "https://www.linkedin.com/company/acme-co/" }, author: { name: "Ann Acme" } };
    expect(linkedinLine(li, { brand: "acme", accounts: {}, cfg })?.account).toBe("https://www.linkedin.com/company/acme-co/");
    expect(linkedinLine({ ...li, mode: "personal" }, { brand: "acme", accounts: {}, cfg })?.account).toBe("Ann Acme");
  });

  it("X: the first id, the handle without @, kind from the thread only, the price from every post", () => {
    const x = { draft: "d2", option: 1, status: "posted", postedAt: "2031-03-03T00:00:00Z", xIds: ["5", "6"], url: "https://x.com/i/status/5", text: "t", thread: [], comment: "link" };
    const l = xLine(x, { ...ctx, cfg: { x: { costPerPost: 0.01 } } })!;
    expect([l.postId, l.url, l.account, l.kind, l.cost?.amount]).toEqual(["5", "https://x.com/i/status/5", "acme", "text", 0.02]);
    expect(xLine({ ...x, thread: ["a"], xIds: ["5", "6", "7"] }, ctx)!.kind).toBe("thread");
    // No override: the default classes, the link reply priced with a URL.
    expect(xLine({ ...x, comment: "https://example.com/l" }, ctx)!.cost).toMatchObject({ amount: 0.215, currency: "USD" });
    // More ids than texts left on the item: each extra id is one more post without a URL.
    expect(xLine({ ...x, comment: "", xIds: ["5", "6"] }, ctx)!.cost?.amount).toBe(0.03);
    expect(xLine({ ...x, status: "failed" }, ctx)).toBeNull();
  });

  it("backfill: posted items not yet in the ledger, skipping queued, failed, half-posted and recorded ones; again adds nothing", () => {
    const existing = [line({ channel: "linkedin", postId: "urn:li:activity:1" })];
    const items = [
      { ...li, urn: "urn:li:activity:1" },
      { ...li, urn: "urn:li:activity:2" },
      { ...li, urn: "urn:li:activity:3", error: "follow-ups missing" },
      { ...li, status: "queued", urn: undefined },
    ];
    const xs = [
      { draft: "d", option: 1, status: "posted", xIds: ["9"], url: "https://x.com/i/status/9", postedAt: "2031-03-04T00:00:00Z" },
      { draft: "d", option: 2, status: "failed", xIds: ["10"] },
    ];
    const added = backfillLines(existing, items, xs, ctx);
    expect(added.map((l) => `${l.channel}:${l.postId}`)).toEqual(["linkedin:urn:li:activity:2", "x:9"]);
    expect(backfillLines([...existing, ...added], items, xs, ctx)).toEqual([]);
  });

  it("counts posts per project and channel", () => {
    expect(postCounts([line(), line({ postId: "2" }), line({ brand: "beta", channel: "reddit" })])).toEqual({ acme: { x: 2 }, beta: { reddit: 1 } });
  });
});

describe("the posting project (the posters read the registry themselves)", () => {
  it("registry default when listed, else the config name as an id", () => {
    const reg = JSON.stringify({ default: "acme", brands: [{ id: "acme", name: "Acme", accounts: { x: { handle: "@acme" } } }, { id: "beta" }] });
    expect(postingProject(reg, "Whatever")).toEqual({ id: "acme", accounts: { x: { handle: "@acme" } } });
    expect(postingProject(JSON.stringify({ default: "gone", brands: [{ id: "acme" }] }), "Acme Co").id).toBe("acme-co");
    expect(postingProject(null, "Acme Co").id).toBe("acme-co");
    expect(postingProject("{broken", undefined).id).toBe("your-brand");
  });
});

describe("activity summaries", () => {
  const now = new Date("2031-03-20T12:00:00Z");
  it("one row per project and channel, counts for 7 and 30 days, the newest post", () => {
    const lines = [
      line({ at: "2031-03-19T00:00:00Z", postId: "a" }),
      line({ at: "2031-03-01T00:00:00Z", postId: "b", account: "" }),
      line({ at: "2031-01-01T00:00:00Z", postId: "c" }),
      line({ at: "2031-03-18T00:00:00Z", channel: "reddit", postId: "", url: "" }),
    ];
    const rows = accountRows(lines, now);
    expect(rows.map((r) => [r.channel, r.last7, r.last30, r.newest.postId])).toEqual([
      ["x", 1, 2, "a"],
      ["reddit", 1, 1, ""],
    ]);
    expect(newestFirst(lines).map((l) => l.postId)).toEqual(["a", "", "b", "c"]);
  });

  it("spend per currency, this month and in total, never added across currencies", () => {
    const lines = [
      line({ at: "2031-03-02T00:00:00Z", cost: { amount: 0.01, currency: "USD", why: "w" } }),
      line({ at: "2031-02-02T00:00:00Z", cost: { amount: 0.02, currency: "USD", why: "w" } }),
      line({ at: "2031-03-05T00:00:00Z", cost: { amount: 3, currency: "EUR", why: "w" } }),
      line({ at: "2031-03-06T00:00:00Z", cost: null }),
    ];
    const s = spendOf(lines, now);
    expect(s.month).toEqual({ USD: 0.01, EUR: 3 });
    expect(s.total).toEqual({ USD: 0.03, EUR: 3 });
    expect(formatMoney(s.total)).toBe("3 EUR · 0.03 USD");
    expect(formatMoney({})).toBe("nothing");
  });
});
