import { describe, expect, it } from "vitest";
import { analyze, features, median, quickLine, toMarkdown } from "../scripts/stats-insights.mjs";
import { urnDate } from "../scripts/linkedin-stats.mjs";

const NOW = Date.parse("2026-12-09T12:00:00Z");
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const post = (o: Record<string, unknown>) => ({ urn: "urn:li:activity:1", date: day(1), text: "I built a thing. How do you handle it?", kind: "native", impressions: 100, reactions: 1, comments: 0, reposts: 0, ...o });

describe("stats insights", () => {
  it("median handles even, odd and empty", () => {
    expect(median([])).toBe(0);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 10])).toBe(3); // (2+3)/2 rounded
  });

  it("judges a share on the shared post too", () => {
    const f = features(post({ kind: "share", text: "Proud of this", sharedText: "At Acme we ship.\n#AI\nlink in comments" }));
    expect(f.native).toBe(false);
    expect(f.firstPersonOnly).toBe(false);
    expect(f.noHashtags).toBe(false);
    expect(f.noLinkLine).toBe(false);
  });

  it("native vs share insight needs 2+ per side and a 1.5x gap", () => {
    const posts = [post({ impressions: 900 }), post({ impressions: 700 }), post({ kind: "share", impressions: 100 }), post({ kind: "share", impressions: 120 })];
    const a = analyze(posts, NOW);
    expect(a.insights[0]).toMatch(/^Native posts on your profile: median 800 impressions vs 110/);
    expect(a.suggestions).toContain("Post natively on your profile, never share a page post.");
    expect(analyze(posts.slice(0, 3), NOW).suggestions).toEqual([]); // 1 share only
  });

  it("skips style traits under 6 native posts and says so", () => {
    const a = analyze([post({ impressions: 5000 }), post({ text: "We ship.", impressions: 10 }), post({ impressions: 4000 }), post({ text: "We do.", impressions: 20 })], NOW);
    expect(a.suggestions).toEqual([]);
    expect(a.insights.join()).toMatch(/Only 4 native posts/);
  });

  it("compares style among natives once there are 6", () => {
    const i = (n: number) => post({ text: "I made it.", impressions: n });
    const we = (n: number) => post({ text: "We made it.", impressions: n });
    const a = analyze([i(900), i(800), i(700), we(100), we(90), we(80), post({ kind: "share", text: "I", impressions: 5 }), post({ kind: "share", text: "I", impressions: 5 })], NOW);
    expect(a.suggestions).toContain('Write as "I", never "we" or "our".');
  });

  it("summary splits the last 30 days from the 30 before", () => {
    const a = analyze([post({ date: day(2), impressions: 300 }), post({ date: day(40), impressions: 50 }), post({ date: day(90), impressions: 9000 })], NOW);
    expect(a.summary.last30).toMatchObject({ posts: 1, median: 300 });
    expect(a.summary.prev30).toMatchObject({ posts: 1, median: 50 });
    expect(a.summary.best?.impressions).toBe(9000);
    expect(quickLine(a)).toBe("Last 30 days: 1 posts, median 300 impressions (prev 30 days: 50). Best ever: 9.0k.");
    expect(toMarkdown(a, "2026-12-09T00:00:00Z")).toMatch(/^### YOUR POST PERFORMANCE/);
  });

  it("reads the date out of an activity id", () => {
    expect(urnDate("7535989463299072000").slice(0, 10)).toBe("2026-12-08"); // the viral post, measured
  });
});
