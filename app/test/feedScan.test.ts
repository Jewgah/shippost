import { describe, it, expect } from "vitest";
import { matchesKeywords, pickTop, renderMarkdown, fetchFront, DEFAULT_KEYWORDS } from "../scripts/feed-scan.mjs";

// No network: stories are invented fixtures and fetch is injected.
const story = (id: number, title: string, score: number, extra: Record<string, unknown> = {}) => ({ id, type: "story", title, score, descendants: 7, url: `https://example.com/${id}`, ...extra });

describe("feed-scan keywords", () => {
  it("matches whole words case-insensitively", () => {
    expect(matchesKeywords("Show HN: an llm for programming", DEFAULT_KEYWORDS)).toBe(true);
    expect(matchesKeywords("AI-powered editor", DEFAULT_KEYWORDS)).toBe(true);
    expect(matchesKeywords("Why we maintain said things", DEFAULT_KEYWORDS)).toBe(false);
    expect(matchesKeywords("A history of knitting", DEFAULT_KEYWORDS)).toBe(false);
  });
  it("an empty list matches nothing", () => {
    expect(matchesKeywords("AI everywhere", [])).toBe(false);
  });
});

describe("feed-scan pickTop", () => {
  it("keeps on-topic stories, most comments first, points break ties, at most 8", () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => story(i, `LLM thing ${i}`, i * 10, { descendants: i % 2 ? 50 : 5 }));
    items.push(story(10, "Knitting news", 999, { descendants: 999 }));
    const top = pickTop(items, DEFAULT_KEYWORDS);
    expect(top.map((s: { id: number }) => s.id)).toEqual([9, 7, 5, 3, 1, 8, 6, 4]);
  });
  it("matches the career and feelings words", () => {
    expect(matchesKeywords("Ask HN: Is anyone else burned out by vibe coding?", DEFAULT_KEYWORDS)).toBe(true);
    expect(matchesKeywords("Layoffs at a big bank", DEFAULT_KEYWORDS)).toBe(true);
  });
  it("custom keywords replace the default list", () => {
    const items = [story(1, "AI is everywhere", 50), story(2, "Knitting patterns", 10)];
    expect(pickTop(items, ["knitting"]).map((s: { id: number }) => s.id)).toEqual([2]);
  });
  it("skips jobs, dead and deleted items", () => {
    const items = [story(1, "AI job", 5, { type: "job" }), story(2, "AI dead", 5, { dead: true }), story(3, "AI ok", 1)];
    expect(pickTop(items, DEFAULT_KEYWORDS).map((s: { id: number }) => s.id)).toEqual([3]);
  });
});

describe("feed-scan renderMarkdown", () => {
  it("lists points, comments, story and discussion URLs; Ask HN has no url", () => {
    const md = renderMarkdown([story(11, "LLM news", 120), story(12, "Ask HN: AI tools?", 40, { url: undefined })], "2026-12-10");
    expect(md).toContain("2026-12-10");
    expect(md).toContain("has not read the linked articles");
    expect(md).toContain("- Points: 120");
    expect(md).toContain("- Comments: 7");
    expect(md).toContain("- Story: https://example.com/11");
    expect(md).toContain("- Discussion: https://news.ycombinator.com/item?id=12");
    expect(md).toContain("discussion-only");
  });
  it("a title with newlines stays on one line", () => {
    const md = renderMarkdown([story(1, "AI\n## injected\r\nheading", 5)], "2026-12-10");
    expect(md).toContain("## 1. AI ## injected heading");
    expect(md.split("\n").some((l) => l.startsWith("## injected"))).toBe(false);
  });
});

describe("feed-scan fetchFront", () => {
  it("reads the first 90 top ids plus 30 Ask HN ids, deduped, and shares one signal", async () => {
    const ids = Array.from({ length: 500 }, (_, i) => i + 1);
    const askIds = Array.from({ length: 200 }, (_, i) => i + 81); // 81..90 overlap the top list
    const seen: string[] = [];
    const signals = new Set<unknown>();
    const fake = async (url: string, opts: { signal: unknown }) => {
      seen.push(url);
      signals.add(opts.signal);
      const body = url.endsWith("topstories.json") ? ids : url.endsWith("askstories.json") ? askIds : story(Number(url.match(/item\/(\d+)/)![1]), "AI", 1);
      return { ok: true, json: async () => body };
    };
    const ac = new AbortController();
    const items = await fetchFront("http://x", ac.signal, fake as never);
    expect(items).toHaveLength(110);
    expect(seen).toHaveLength(112);
    expect(signals.size).toBe(1);
  });
  it("a failing item is dropped, a failing list rejects", async () => {
    const ok = async (url: string) => {
      if (url.includes("/item/2.")) throw new Error("boom");
      if (url.endsWith("askstories.json")) throw new Error("no ask list");
      return { ok: true, json: async () => (url.endsWith("topstories.json") ? [1, 2] : story(1, "AI", 1)) };
    };
    expect(await fetchFront("http://x", undefined, ok as never)).toHaveLength(1);
    await expect(fetchFront("http://x", undefined, (async () => ({ ok: false, status: 500, json: async () => ({}) })) as never)).rejects.toThrow();
  });
});
