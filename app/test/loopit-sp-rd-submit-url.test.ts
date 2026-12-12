import { describe, it, expect } from "vitest";

// Acceptance check (loopit SP-RD, 2 of 3): the pure Reddit helpers, exported from `@/lib/reddit`.
//  - redditSubmitUrl(subreddit, title, text): string | null builds the "Open in Reddit" address,
//    https://www.reddit.com/r/<sub>/submit with the title and the text URL-encoded as the `title`
//    and `text` query parameters (whether Reddit honours them is NOT pinned). A leading "r/" is
//    stripped; a subreddit name that is not 3 to 21 letters, digits or underscores gives null.
//  - lastRedditPostAt(lines, brand, subreddit): string | null, over ledger lines: the `at` of the
//    latest line of channel "reddit", of that project, whose post address is in that subreddit
//    (case-insensitive); null when there is none. Derived, never typed.
//  - postedRecently(lines, brand, subreddit, now): boolean, the 7-day warning: true when that
//    project posted in that subreddit within the 7 days before `now`. Another project's post in the
//    same subreddit never triggers it. Fixed clock: `now` is passed in.

type Line = {
  at: string;
  brand: string;
  channel: string;
  account: string;
  postId: string;
  url: string;
  draft: string;
  option: number;
  kind: "text";
  cost: null;
};
type RedditMod = {
  redditSubmitUrl?: (subreddit: string, title: string, text: string) => string | null;
  lastRedditPostAt?: (lines: Line[], brand: string, subreddit: string) => string | null;
  postedRecently?: (lines: Line[], brand: string, subreddit: string, now: Date) => boolean;
};

async function lib(): Promise<RedditMod> {
  const spec = "@/lib/reddit";
  try {
    return (await import(/* @vite-ignore */ spec)) as RedditMod;
  } catch {
    return {};
  }
}

const NOW = new Date("2031-03-15T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
let seq = 0;
const L = (brand: string, url: string, at: string, channel = "reddit"): Line => {
  seq += 1;
  return { at, brand, channel, account: "acme_author", postId: `p${seq}`, url, draft: `2031-03-0${(seq % 9) + 1}_100000`, option: seq, kind: "text", cost: null };
};
const post = (sub: string, id: string) => `https://www.reddit.com/r/${sub}/comments/${id}/a_title/`;

describe("SP-RD pure Reddit helpers", () => {
  it("redditSubmitUrl builds the subreddit's submit address with title and text encoded, and refuses a bad subreddit name", async () => {
    const { redditSubmitUrl } = await lib();
    expect(typeof redditSubmitUrl, "SPRD-URLFN: redditSubmitUrl must be exported as a function").toBe("function");
    const f = redditSubmitUrl!;

    const title = "Acme & co: 100% #1? a=b";
    const text = "Line one\nLine two & more = #tag?x=1\n\nünïcödé 🚀 + spaces";
    for (const sub of ["r/acmetest", "acmetest"]) {
      const s = f(sub, title, text);
      expect(typeof s, `SPRD-URLFN: ${JSON.stringify(sub)} is a valid subreddit and gives an address`).toBe("string");
      expect(/\s/.test(String(s)), "the address holds no raw whitespace").toBe(false);
      const u = new URL(String(s));
      expect({ origin: u.origin, path: u.pathname, hash: u.hash }, "SPRD-URLFN: https://www.reddit.com/r/<sub>/submit, nothing after a #").toEqual({
        origin: "https://www.reddit.com",
        path: "/r/acmetest/submit",
        hash: "",
      });
      expect(u.searchParams.get("title"), "SPRD-URLFN: the title round-trips through the query").toBe(title);
      expect(u.searchParams.get("text"), "SPRD-URLFN: the text round-trips through the query").toBe(text);
    }
    for (const sub of ["abc", "a".repeat(21), "Acme_Test_123"]) {
      expect(typeof f(sub, "t", "x"), `SPRD-URLFN: ${JSON.stringify(sub)} is a valid subreddit name`).toBe("string");
    }
    for (const sub of ["", "r/", "ab", "r/ab", "a".repeat(22), "acme test", "acme-test", "../acmetest", "acmetest/submit", "acmetest?x=1", "acme.test"]) {
      expect(f(sub, "t", "x"), `SPRD-URLFN: ${JSON.stringify(sub)} is refused (null)`).toBeNull();
    }
  });

  it("lastRedditPostAt and postedRecently derive the last post and the 7-day warning from the ledger, per project and subreddit", async () => {
    const { lastRedditPostAt, postedRecently } = await lib();
    expect(typeof lastRedditPostAt, "SPRD-WARN: lastRedditPostAt must be exported as a function").toBe("function");
    expect(typeof postedRecently, "SPRD-WARN: postedRecently must be exported as a function").toBe("function");
    const last = lastRedditPostAt!;
    const recent = postedRecently!;

    // The latest match wins whatever the order; case-insensitive subreddit; other projects,
    // other subreddits, other channels and address-less hand marks never count.
    const lines: Line[] = [
      L("acme", post("AcmeTest", "aaa111"), ago(6)),
      L("acme", post("acmetest", "aaa000"), ago(20)),
      L("beta", post("acmetest", "bbb111"), ago(1)),
      L("acme", post("acmeother", "ccc111"), ago(1)),
      L("acme", "", ago(1)),
      L("acme", post("acmetest", "ddd111"), ago(0.5), "x"),
    ];
    expect(last(lines, "acme", "acmetest"), "SPRD-WARN: the last acme post in r/acmetest is the 6-day-old one").toBe(ago(6));
    expect(last(lines, "beta", "acmetest"), "beta's own last post").toBe(ago(1));
    expect(last(lines, "acme", "acmenone"), "no post there: null").toBeNull();
    expect(last([], "acme", "acmetest"), "empty ledger: null").toBeNull();

    expect(recent(lines, "acme", "acmetest", NOW), "SPRD-WARN: acme posted in r/acmetest 6 days ago: warn").toBe(true);
    expect(recent([L("acme", post("acmetest", "eee111"), ago(8))], "acme", "acmetest", NOW), "SPRD-WARN: 8 days ago: no warning").toBe(false);
    expect(recent([L("beta", post("acmetest", "fff111"), ago(1))], "acme", "acmetest", NOW), "SPRD-WARN: another project's post never warns").toBe(false);
    expect(recent([L("acme", post("acmeother", "ggg111"), ago(1))], "acme", "acmetest", NOW), "SPRD-WARN: another subreddit never warns").toBe(false);
    expect(recent([L("acme", "", ago(1))], "acme", "acmetest", NOW), "an address-less hand mark never warns").toBe(false);
    expect(recent([], "acme", "acmetest", NOW), "empty ledger: no warning").toBe(false);
    // The clock is the argument: the same 6-day-old post, seen 10 days later, no longer warns.
    expect(recent(lines, "acme", "acmetest", new Date(NOW.getTime() + 10 * DAY)), "SPRD-WARN: the warning follows the given clock").toBe(false);
  });
});
