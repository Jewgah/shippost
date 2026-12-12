import { describe, it, expect } from "vitest";
import {
  adAccountNode,
  adsetRemaining,
  aggregate,
  assertSafeWrite,
  boostAllowed,
  committedOf,
  costPerClick,
  parseCampaignName,
  projectSpend,
  recommend,
  reviewState,
  spendToNormal,
  toMeta,
  toNormal,
  unitOf,
  type AdsFile,
} from "@/lib/ads";
import { parseBrand } from "@/lib/brands";

// The money rules of lib/ads.ts with real inputs (fake ids only).

describe("the money unit", () => {
  it("is worked out from spend_cap against the known limit, never assumed", () => {
    expect(unitOf("20000", 200)).toBe(100);
    expect(unitOf("200.00", 200)).toBe(1);
    expect(unitOf("200", 200)).toBe(1);
    expect(unitOf("15000", 200)).toBeNull();
    expect(unitOf("0", 200)).toBeNull();
    expect(unitOf("20000", undefined)).toBeNull();
  });
  it("converts both ways", () => {
    expect(toNormal("4275", 100)).toBe(42.75);
    expect(toNormal("42.75", 1)).toBe(42.75);
    expect(toMeta(10, 100)).toBe(1000);
    expect(toMeta(10, 1)).toBe(10);
    expect(toMeta(1.07, 100)).toBe(107);
  });
  it("reads insights spend as normal units, whole or not", () => {
    expect(spendToNormal("100.50")).toBe(100.5);
    expect(spendToNormal("150")).toBe(150);
    expect(spendToNormal("")).toBe(0);
  });
});

describe("names and review states", () => {
  it("maps sp:<brand>:<postId> back to the project, and nothing else", () => {
    expect(parseCampaignName("sp:acme:100_200")).toEqual({ brand: "acme", postId: "100_200" });
    expect(parseCampaignName("Summer sale")).toBeNull();
    expect(parseCampaignName("sp:ACME:1")).toBeNull();
    expect(adAccountNode("0000000001")).toBe("act_0000000001");
    expect(adAccountNode("act_0000000001")).toBe("act_0000000001");
    expect(adAccountNode("act_x")).toBeNull();
  });
  it("names the review state from the ad's effective_status", () => {
    expect(reviewState("PENDING_REVIEW")).toBe("in review");
    expect(reviewState("IN_PROCESS")).toBe("in review");
    expect(reviewState("ACTIVE")).toBe("active");
    expect(reviewState("DISAPPROVED")).toBe("rejected");
    for (const s of ["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]) expect(reviewState(s)).toBe("paused");
    expect(reviewState("")).toBe("unknown");
  });
  it("takes each boost's review state from its ad, the name from the campaign read or the ad's own name", () => {
    const campaigns = aggregate(
      [],
      [
        { id: "31", campaign_id: "21", effective_status: "PENDING_REVIEW" },
        { id: "32", name: "sp:acme:5_6", effective_status: "DISAPPROVED" },
        { id: "33", campaign_id: "23", name: "sp:acme:7_8", effective_status: "CAMPAIGN_PAUSED" },
      ],
      [{ id: "21", name: "sp:acme:1_2" }]
    );
    const by = (postId: string) => campaigns.find((c) => c.postId === postId);
    expect(reviewState(by("1_2")?.adStatus)).toBe("in review");
    expect(reviewState(by("5_6")?.adStatus)).toBe("rejected");
    expect(reviewState(by("7_8")?.adStatus)).toBe("paused");
  });
  it("sums only the project's own campaigns", () => {
    const campaigns = aggregate(
      [
        { campaign_id: "1", campaign_name: "sp:acme:1_2", spend: "10", impressions: "100", clicks: "4", date_start: "2031-01-02" },
        { campaign_id: "2", campaign_name: "sp:other:3_4", spend: "30", impressions: "1", clicks: "1", date_start: "2031-01-02" },
        { campaign_id: "3", campaign_name: "by hand", spend: "70", impressions: "1", clicks: "1", date_start: "2031-01-02" },
      ],
      [{ id: "9", campaign_id: "1", effective_status: "ACTIVE" }]
    );
    expect(projectSpend({ campaigns }, "acme")).toBe(10);
    expect(campaigns.find((c) => c.campaignId === "1")?.adStatus).toBe("ACTIVE");
    expect(costPerClick(10, 4)).toBe(2.5);
    expect(costPerClick(10, 0)).toBeNull();
  });
});

describe("the ceiling", () => {
  const base = { daily: 10, days: 5, countries: ["IL"], ageMin: 18, ageMax: 65 };
  const ceiling = { amount: 100, currency: "ILS" };
  it("refuses with no ceiling, over the ceiling, in another currency, under 18", () => {
    expect(boostAllowed(base, { ceiling: null, spentSoFar: 0 }).ok).toBe(false);
    expect(boostAllowed(base, { ceiling, spentSoFar: 51 }).ok).toBe(false);
    expect(boostAllowed(base, { ceiling, spentSoFar: 50 })).toEqual({ ok: true, maxCost: 50, left: 0 });
    expect(boostAllowed(base, { ceiling, spentSoFar: 0, committed: 51 }).ok).toBe(false);
    expect(boostAllowed(base, { ceiling, accountCurrency: "EUR", spentSoFar: 0 }).ok).toBe(false);
    expect(boostAllowed({ ...base, ageMin: 17 }, { ceiling, spentSoFar: 0 }).ok).toBe(false);
    expect(boostAllowed({ ...base, days: 0 }, { ceiling, spentSoFar: 0 }).ok).toBe(false);
  });
  it("holds what started boosts can still spend, never a paused, ended or unstarted one", () => {
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const b = (extra: object) => ({ postId: "1_2", channel: "facebook", campaignId: "5", adsetIds: [], adIds: [], daily: 10, days: 3, maxCost: 30, currency: "ILS", createdAt: "", endTime: later, ...extra });
    const file: AdsFile = { campaigns: aggregate([{ campaign_id: "5", campaign_name: "sp:acme:1_2", spend: "12", date_start: "x" }], []), boosts: [b({ startedAt: "s" })] };
    expect(committedOf(file, new Date())).toBe(18);
    expect(committedOf({ ...file, boosts: [b({})] }, new Date())).toBe(0);
    expect(committedOf({ ...file, boosts: [b({ startedAt: "s", pausedAt: "p" })] }, new Date())).toBe(0);
    expect(committedOf({ ...file, boosts: [b({ startedAt: "s", endTime: "2000-01-01T00:00:00Z" })] }, new Date())).toBe(0);
  });
  it("reads a foreign ad set's remaining cost, and refuses one with no end time or no budget", () => {
    const now = new Date("2031-01-01T00:00:00Z");
    expect(adsetRemaining({ id: "1", daily_budget: "1000", end_time: "2031-01-03T00:00:00Z" }, 100, now)).toEqual({ ok: true, cost: 20 });
    expect(adsetRemaining({ id: "1", lifetime_budget: "5000", end_time: "2031-01-03T00:00:00Z" }, 100, now)).toEqual({ ok: true, cost: 50 });
    expect(adsetRemaining({ id: "1", daily_budget: "1000" }, 100, now).ok).toBe(false);
    expect(adsetRemaining({ id: "1", end_time: "2031-01-03T00:00:00Z" }, 100, now).ok).toBe(false);
    expect(adsetRemaining({ id: "1", daily_budget: "1000", end_time: "2030-01-03T00:00:00Z" }, 100, now).ok).toBe(false);
  });
});

describe("the one write gate", () => {
  it("lets PAUSED creates and status-only updates through", () => {
    expect(() => assertSafeWrite("/act_1/campaigns", { name: "n", status: "PAUSED", special_ad_categories: [] })).not.toThrow();
    expect(() => assertSafeWrite("/act_1/adsets", { status: "PAUSED", end_time: "2031-01-01T00:00:00Z", billing_event: "IMPRESSIONS", daily_budget: "1000" })).not.toThrow();
    expect(() => assertSafeWrite("/act_1/adcreatives", { object_story_id: "1_2" })).not.toThrow();
    expect(() => assertSafeWrite("/123", { status: "ACTIVE" })).not.toThrow();
  });
  it("refuses the account node, money fields, an active create, an ad set with no end, a budget change", () => {
    expect(() => assertSafeWrite("/act_1", { spend_cap: "1" })).toThrow();
    expect(() => assertSafeWrite("/act_1", { name: "x" })).toThrow();
    expect(() => assertSafeWrite("/act_1/campaigns", { status: "ACTIVE" })).toThrow();
    expect(() => assertSafeWrite("/act_1/ads", { status: "ACTIVE" })).toThrow();
    expect(() => assertSafeWrite("/act_1/adsets", { status: "PAUSED" })).toThrow();
    expect(() => assertSafeWrite("/123", { status: "ACTIVE", daily_budget: "99999" })).toThrow();
    expect(() => assertSafeWrite("/123", { status: "DELETED" })).toThrow();
    expect(() => assertSafeWrite("/act_1/campaigns", { status: "PAUSED", funding_source: "1" })).toThrow();
    expect(() => assertSafeWrite("/act_1/adspixels", { status: "PAUSED" })).toThrow();
    expect(() => assertSafeWrite("/me/adaccounts", {})).toThrow();
  });
});

describe("the advice line", () => {
  it("waits for a minimum spend, then advises a pause over the limit or with no click, never a raise", () => {
    const run = (spend: number, clicks: number) => recommend({ spend, clicks, adStatus: "ACTIVE" }, 2, "ILS");
    expect(recommend({ spend: 50, clicks: 0, adStatus: "PAUSED" }, 2)).toBeNull();
    expect(run(5, 0)).toMatchObject({ pause: false, text: expect.stringContaining("Too early") });
    expect(run(6, 0)).toMatchObject({ pause: true });
    expect(run(10, 4)).toMatchObject({ pause: true, text: expect.stringContaining("2.50") });
    expect(run(10, 5)).toMatchObject({ pause: false, text: expect.stringContaining("Keep") });
    expect(recommend({ spend: 10, clicks: 1, adStatus: "ACTIVE" }, undefined)?.pause).toBe(false);
    for (const [s, c] of [[5, 0], [6, 0], [10, 4], [10, 5]]) expect(run(s, c)!.text).not.toMatch(/raise|increase/i);
  });
});

describe("brands.json ads", () => {
  it("keeps knownSpendCap and maxCpc, and an account with no ceiling still parses", () => {
    expect(parseBrand({ id: "acme", ads: { metaAdAccountId: "act_1", knownSpendCap: 200, maxCpc: 2, ceiling: { amount: 50, currency: "ils" } } })?.ads).toEqual({
      metaAdAccountId: "act_1",
      knownSpendCap: 200,
      maxCpc: 2,
      ceiling: { amount: 50, currency: "ILS" },
    });
    expect(parseBrand({ id: "acme", ads: { metaAdAccountId: "act_1", knownSpendCap: 200 } })?.ads).toEqual({ metaAdAccountId: "act_1", knownSpendCap: 200 });
    expect(parseBrand({ id: "acme", ads: { ceiling: { amount: 50, currency: "EUR" } } })?.ads).toBeUndefined();
  });
});
