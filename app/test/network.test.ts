import { describe, it, expect } from "vitest";
import { aggregatePeople, isPostUrl, isProfile } from "../lib/network";

const c = (profile: string, author: string, text: string, mine = false) => ({ key: `${profile}:${text}`, profile, author, headline: "Dev", text, mine, answered: false });
const thread = (urn: string, post: string, comments: ReturnType<typeof c>[]) => ({ urn, post, readAt: "", comments });

describe("network aggregatePeople", () => {
  const threads = [
    thread("urn:li:activity:1", "Stumbled upon this Reddit post\nmore", [c("ann", "Ann", "so true"), c("me", "Me", "thanks", true), c("bob", "Bob", "hm")]),
    thread("urn:li:activity:2", "Second post", [c("ann", "Ann", "again"), c("bad/../x", "Evil", "x")]),
  ];
  it("counts comments per person, never the author nor an invalid profile, most comments first", () => {
    const people = aggregatePeople(threads as never, { people: {}, comments: [] });
    expect(people.map((p) => [p.profile, p.comments])).toEqual([["ann", 2], ["bob", 1]]);
    expect(people[0].posts).toEqual(["Stumbled upon this Reddit post", "Second post"]);
    expect(people[0].lastComment).toBe("again");
  });
  it("keeps the saved status and note, done people after the to-do ones", () => {
    const people = aggregatePeople(threads as never, { people: { ann: { status: "done", note: "Hi Ann" } }, comments: [] });
    expect(people.map((p) => p.profile)).toEqual(["bob", "ann"]);
    expect(people[1]).toMatchObject({ status: "done", note: "Hi Ann" });
  });
});

describe("network validators", () => {
  it("accepts LinkedIn post links only", () => {
    expect(isPostUrl("https://www.linkedin.com/feed/update/urn:li:activity:7535989463299072000/")).toBe(true);
    expect(isPostUrl("https://www.linkedin.com/posts/someone_ai-activity-7535-abcd")).toBe(true);
    expect(isPostUrl("https://evil.com/linkedin.com/posts/x")).toBe(false);
    expect(isPostUrl("javascript:alert(1)")).toBe(false);
    expect(isPostUrl('https://www.linkedin.com/posts/x"><script>')).toBe(false);
  });
  it("profile slugs cannot carry a path", () => {
    expect(isProfile("jordan-perez-123")).toBe(true);
    expect(isProfile("../settings")).toBe(false);
  });
});
