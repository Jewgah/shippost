import { describe, it, expect } from "vitest";
import { CHANNELS, channelFromPath, channelHref, draftHref, isChannel } from "@/lib/channelMeta";
import { TEXT_RULES, hashtagCount, instagramCanPost, mediaProblem, rulesPrompt, textLength, textProblem, titleProblem } from "@/lib/channelRules";
import { X_LIMIT } from "@/lib/xText";

describe("channel list", () => {
  it("has the six channels, one tab each, with LinkedIn at the root", () => {
    expect([...CHANNELS]).toEqual(["linkedin", "x", "facebook", "instagram", "reddit", "tiktok"]);
    expect(CHANNELS.map(channelHref)).toEqual(["/", "/x", "/facebook", "/instagram", "/reddit", "/tiktok"]);
    expect(draftHref("reddit", "2026-12-10_120000")).toBe("/reddit/draft/2026-12-10_120000");
    expect(draftHref("linkedin", "2026-12-10_120000")).toBe("/draft/2026-12-10_120000");
    expect(isChannel("snapchat")).toBe(false);
  });

  it("reads the channel from a page path", () => {
    expect(channelFromPath("/")).toBe("linkedin");
    expect(channelFromPath("/draft/2026-12-10_120000")).toBe("linkedin");
    expect(channelFromPath("/x/draft/1")).toBe("x");
    expect(channelFromPath("/instagram")).toBe("instagram");
    expect(channelFromPath("/settings")).toBe("linkedin");
  });
});

describe("text rules table", () => {
  it("has one row per channel; X follows xText", () => {
    expect(Object.keys(TEXT_RULES).sort()).toEqual([...CHANNELS].sort());
    expect(TEXT_RULES.x.maxLength).toBe(X_LIMIT);
    expect(TEXT_RULES.instagram).toMatchObject({ maxLength: 2200, maxHashtags: 30, mediaRequired: true });
    expect(TEXT_RULES.facebook.mediaRequired).toBe(false);
  });

  it("counts code points (an emoji is one), X weighted", () => {
    expect(textLength("facebook", "a😀")).toBe(2);
    expect(textLength("x", "a😀")).toBe(3);
  });

  it("refuses a text over the max and too many hashtags, at the edge exactly", () => {
    expect(textProblem("instagram", "a".repeat(2200))).toBeNull();
    expect(textProblem("instagram", "a".repeat(2201))).toMatch(/2201 characters, over Instagram's 2200/);
    const tags = (n: number) => Array.from({ length: n }, (_, i) => `#tag${i}`).join(" ");
    expect(textProblem("instagram", tags(30))).toBeNull();
    expect(textProblem("instagram", tags(31))).toMatch(/31 hashtags/);
    expect(textProblem("facebook", tags(40))).toBeNull(); // no hashtag limit there
  });

  it("does not count a URL fragment or an HTML entity as a hashtag", () => {
    expect(hashtagCount("see https://acme.example/page#top and &#39; then #real")).toBe(1);
    expect(hashtagCount("#one,#two")).toBe(2);
  });

  it("needs a Reddit title of at most 300, and no title elsewhere", () => {
    expect(titleProblem("reddit", "")).toMatch(/needs a title/);
    expect(titleProblem("reddit", "t".repeat(300))).toBeNull();
    expect(titleProblem("reddit", "t".repeat(301))).toMatch(/301/);
    expect(titleProblem("facebook", "")).toBeNull();
  });

  it("TikTok: 2200 in UTF-16 units (an emoji is two), a video required, named in the prompt", () => {
    expect(TEXT_RULES.tiktok).toMatchObject({ maxLength: 2200, mediaRequired: true, videoOnly: true });
    expect(textLength("tiktok", "a😀")).toBe(3);
    expect(textProblem("tiktok", "a".repeat(2200))).toBeNull();
    expect(textProblem("tiktok", "a".repeat(2201))).toMatch(/2201 characters, over TikTok's 2200/);
    expect(textProblem("tiktok", "a".repeat(2199) + "😀")).toMatch(/over TikTok's 2200/);
    expect(mediaProblem("tiktok", false)).toMatch(/TikTok needs a video/);
    expect(mediaProblem("tiktok", false)).not.toMatch(/image/);
    expect(mediaProblem("tiktok", true)).toBeNull();
    expect(rulesPrompt("tiktok")).toMatch(/TikTok post: at most 2200 characters.*with a video/);
  });

  it("asks for media on Instagram only", () => {
    expect(mediaProblem("instagram", false)).toMatch(/image or a video/);
    expect(mediaProblem("instagram", true)).toBeNull();
    expect(mediaProblem("facebook", false)).toBeNull();
  });

  it("gives the engine the same numbers", () => {
    expect(rulesPrompt("instagram")).toMatch(/2200 characters.*30 hashtags/);
    expect(rulesPrompt("reddit")).toMatch(/300 characters/);
  });
});

describe("Instagram media", () => {
  // The address approval writes once it put a local image online (app/scripts/ig-image.mjs).
  const hosted = "https://firebasestorage.googleapis.com/v0/b/acme-images/o/shippost%2Facme%2F2026-12-10_120000-o1-abc123.jpg?alt=media&token=00000000-0000-4000-8000-000000000000";
  it("takes a Firebase Storage download address whose path ends in .jpg, in approval and in the poster", async () => {
    expect(instagramCanPost({ asset: hosted })).toBe(true);
    expect(instagramCanPost({ asset: [hosted, hosted] })).toBe(true);
    expect(instagramCanPost({ asset: hosted.replace("abc123.jpg", "abc123.png") })).toBe(false);
    const { planOf } = await import("@/scripts/ig-post.mjs");
    expect(planOf(hosted)).toEqual({ kind: "image", urls: [hosted] });
  });
});
