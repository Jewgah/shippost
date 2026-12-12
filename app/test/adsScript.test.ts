import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ads.mjs reads a project's Meta ad account, syncs its spend, and boosts, starts and pauses posts.
// Meta is a fake (global fetch replaced by a preload that records every request, node:http(s)
// blocked); HOME and the config are temp. Fake ids only: act_0000000001, page 100000000000001.

const script = path.resolve(__dirname, "..", "scripts", "ads.mjs");
const FAKE = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
for (const m of [http, https]) { m.request = () => { throw new Error('blocked'); }; m.get = m.request; }
syncBuiltinESMExports();
const rec = process.env.FAKE_LOG;
const plan = JSON.parse(process.env.FAKE_PLAN || '{}');
let n = 0;
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(String(input));
  const p = u.pathname.replace(/^\/v\d+(\.\d+)?(?=\/)/, '');
  const method = init.method || 'GET';
  const body = typeof init.body === 'string' ? init.body : '';
  const key = method + ' ' + p;
  fs.appendFileSync(rec, JSON.stringify({ key, host: u.hostname, query: Object.fromEntries(u.searchParams), body: Object.fromEntries(new URLSearchParams(body)) }) + '\n');
  if (u.hostname !== 'graph.facebook.com') throw new TypeError('blocked ' + u.hostname);
  const r = plan[key];
  if (r) return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  if (method === 'POST' && /\/act_\d+\/(campaigns|adsets|adcreatives|ads)$/.test(p)) return new Response(JSON.stringify({ id: String(900000 + ++n) }));
  if (method === 'POST' && /^\/\d+$/.test(p)) return new Response(JSON.stringify({ success: true }));
  return new Response(JSON.stringify({ error: { message: 'unplanned ' + key } }), { status: 404 });
};
`;

const ACT = "act_0000000001";
const TOKEN = "EAA-fake-ads-token-acme-0001";
const FB_POST = "100000000000001_200000000000002";
const IG_MEDIA = "17900000000000003";
let tmp: string, home: string, drafts: string, preload: string;

const registry = (ads: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main", accounts: {} },
        { id: "acme", name: "Acme", accounts: { instagram: { instagramId: "17800000000000001" } }, ...(ads ? { ads } : {}), ...extra },
      ],
    })
  );
const ADS = { metaAdAccountId: "0000000001", ceiling: { amount: 100, currency: "ILS" }, knownSpendCap: 200 };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ads-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(path.join(home, ".shippost", "keys", "acme"), { recursive: true });
  registry(ADS);
  fs.writeFileSync(path.join(home, ".shippost", "keys", "acme", "meta-ads.json"), JSON.stringify({ accessToken: TOKEN }), { mode: 0o600 });
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Main" }, output: { draftsDir: drafts } }));
  fs.mkdirSync(drafts, { recursive: true });
  const line = (channel: string, postId: string, brand = "acme") =>
    JSON.stringify({ at: "2031-03-01T12:00:00Z", brand, channel, account: "acme", postId, url: "", draft: "d", option: 1, kind: "text", cost: null });
  fs.writeFileSync(
    path.join(drafts, "ledger.jsonl"),
    [line("facebook", FB_POST), line("instagram", IG_MEDIA), line("linkedin", "urn:li:share:1"), line("facebook", "100000000000001_300000000000003", "main"), line("facebook", "400000000000004")].join("\n") + "\n"
  );
  preload = path.join(tmp, "fake.mjs");
  fs.writeFileSync(preload, FAKE);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Req = { key: string; host: string; query: Record<string, string>; body: Record<string, string> };
const requests = (): Req[] => {
  const f = path.join(tmp, "requests.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const posts = () => requests().filter((r) => r.key.startsWith("POST"));
const clear = () => fs.rmSync(path.join(tmp, "requests.jsonl"), { force: true });
const run = (args: string[], plan: Record<string, unknown> = {}) =>
  spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args, "--brand", "acme"], {
    env: { ...process.env, HOME: home, SHIPPOST_CONFIG: path.join(tmp, "config.json"), FAKE_LOG: path.join(tmp, "requests.jsonl"), FAKE_PLAN: JSON.stringify(plan) },
    encoding: "utf8",
    timeout: 60_000,
  });
const adsJson = () => path.join(drafts, "brands", "acme", "ads.json");
const readAds = () => JSON.parse(fs.readFileSync(adsJson(), "utf8"));

const ACCOUNT = (spendCap: string, extra: Record<string, unknown> = {}) => ({
  [`GET /${ACT}`]: { body: { name: "Acme ads", currency: "ILS", amount_spent: "4275", spend_cap: spendCap, min_daily_budget: "107", ...extra } },
});
const MINOR = ACCOUNT("20000");
const NORMAL = { [`GET /${ACT}`]: { body: { currency: "ILS", amount_spent: "42.75", spend_cap: "200.00", min_daily_budget: "1.07" } } };

const BOOST = ["--boost", "--post", FB_POST, "--daily", "10", "--days", "5", "--countries", "IL,FR", "--age-min", "25", "--age-max", "45"];

describe("ads.mjs --check", () => {
  it("works out minor units from spend_cap against knownSpendCap and prints normal amounts, never the token", () => {
    const r = run(["--check"], MINOR);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("currency ILS");
    expect(r.stdout).toContain("amount spent 42.75");
    expect(r.stdout).toContain("spending limit 200");
    expect(r.stdout).toContain("minimum daily budget 1.07");
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
    expect(posts()).toEqual([]);
    expect(fs.existsSync(adsJson())).toBe(false);
  });

  it("reads normal units when spend_cap is 200.00 against 200", () => {
    const r = run(["--check"], NORMAL);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("amount spent 42.75");
    expect(r.stdout).toContain("minimum daily budget 1.07");
  });

  it("refuses when spend_cap matches neither unit, or knownSpendCap is absent, and sync then stays refused", () => {
    expect(run(["--check"], ACCOUNT("15000")).status).toBe(1);
    registry({ metaAdAccountId: "act_0000000001", ceiling: { amount: 100, currency: "ILS" } });
    clear();
    expect(run(["--check"], MINOR).status).toBe(1);
    expect(requests()).toEqual([]); // no knownSpendCap: refused before any request
    expect(run(["--sync"]).status).toBe(1);
    expect(requests()).toEqual([]);
    expect(fs.existsSync(adsJson())).toBe(false);
  });

  it("refuses a project run by someone else", () => {
    registry(ADS, { managedBy: "a partner" });
    expect(run(["--check"], MINOR).status).toBe(1);
    expect(requests()).toEqual([]);
  });
});

describe("ads.mjs before the check", () => {
  it("--sync and --boost send nothing and write no ads.json", () => {
    expect(run(["--sync"]).status).toBe(1);
    expect(run(BOOST).status).toBe(1);
    expect(requests()).toEqual([]);
    expect(fs.existsSync(adsJson())).toBe(false);
  });
});

const INSIGHTS = (rows: unknown[]) => ({ [`GET /${ACT}/insights`]: { body: { data: rows } } });
const ADS_READ = (rows: unknown[]) => ({ [`GET /${ACT}/ads`]: { body: { data: rows } } });

describe("ads.mjs --sync", () => {
  it("GETs insights per campaign and per day, writes ads.json, writes nothing to Meta", () => {
    expect(run(["--check"], MINOR).status).toBe(0);
    clear();
    const r = run(["--sync"], {
      ...INSIGHTS([
        { campaign_id: "11", campaign_name: `sp:acme:${FB_POST}`, spend: "12.50", impressions: "1000", clicks: "5", date_start: "2031-03-02" },
        { campaign_id: "11", campaign_name: `sp:acme:${FB_POST}`, spend: "7.50", impressions: "500", clicks: "3", date_start: "2031-03-03" },
        { campaign_id: "12", campaign_name: "someone else", spend: "50", impressions: "1", clicks: "1", date_start: "2031-03-02" },
      ]),
      ...ADS_READ([{ id: "31", campaign_id: "11", effective_status: "PENDING_REVIEW" }]),
    });
    expect(r.status, r.stderr).toBe(0);
    const q = requests().find((x) => x.key === `GET /${ACT}/insights`)!;
    expect(q.query.level).toBe("campaign");
    expect(q.query.time_increment).toBe("1");
    expect(requests().every((x) => x.key.startsWith("GET") && x.host === "graph.facebook.com")).toBe(true);
    const file = readAds();
    const mine = file.campaigns.find((c: { campaignId: string }) => c.campaignId === "11");
    expect(mine).toMatchObject({ brand: "acme", postId: FB_POST, spend: 20, impressions: 1500, clicks: 8, adStatus: "PENDING_REVIEW" });
    expect(mine.days).toHaveLength(2);
    expect(r.stdout).toContain("20 ILS spent");
  });
});

describe("ads.mjs --sync review states", () => {
  it("stores each boost's ad effective_status, also for a campaign with no insights row yet", () => {
    expect(run(["--check"], MINOR).status).toBe(0);
    const r = run(["--sync"], {
      ...INSIGHTS([]),
      ...ADS_READ([
        { id: "31", campaign_id: "21", effective_status: "PENDING_REVIEW" },
        { id: "32", campaign_id: "22", name: `sp:acme:${IG_MEDIA}`, effective_status: "DISAPPROVED" },
      ]),
      [`GET /${ACT}/campaigns`]: { body: { data: [{ id: "21", name: `sp:acme:${FB_POST}` }] } },
    });
    expect(r.status, r.stderr).toBe(0);
    const by = (postId: string) => readAds().campaigns.find((c: { postId: string }) => c.postId === postId);
    expect(by(FB_POST).adStatus).toBe("PENDING_REVIEW");
    expect(by(IG_MEDIA).adStatus).toBe("DISAPPROVED");
  });
});

describe("ads.mjs --boost", () => {
  const checked = (plan: Record<string, unknown> = MINOR) => {
    expect(run(["--check"], plan).status).toBe(0);
    clear();
  };

  it("creates campaign, ad set, creative and ad, every one PAUSED, the budget in the account unit, with an end time", () => {
    checked();
    const r = run(BOOST);
    expect(r.status, r.stderr).toBe(0);
    const p = posts();
    expect(p.map((x) => x.key)).toEqual([`POST /${ACT}/campaigns`, `POST /${ACT}/adsets`, `POST /${ACT}/adcreatives`, `POST /${ACT}/ads`]);
    const [camp, set, creative, ad] = p.map((x) => x.body);
    expect(camp).toMatchObject({ name: `sp:acme:${FB_POST}`, status: "PAUSED", special_ad_categories: "[]" });
    expect(set.status).toBe("PAUSED");
    expect(set.daily_budget).toBe("1000");
    expect(JSON.parse(set.targeting)).toEqual({ geo_locations: { countries: ["IL", "FR"] }, age_min: 25, age_max: 45 });
    const span = Date.parse(set.end_time) - Date.parse(set.start_time);
    expect(span).toBeGreaterThan(4.9 * 86_400_000);
    expect(span).toBeLessThanOrEqual(5 * 86_400_000);
    expect(creative.object_story_id).toBe(FB_POST);
    expect(ad.status).toBe("PAUSED");
    expect(readAds().boosts[0]).toMatchObject({ postId: FB_POST, maxCost: 50, adsetIds: [expect.any(String)], adIds: [expect.any(String)] });
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it("sends 10 as 10 on a normal-unit account, and an Instagram post as source_instagram_media_id", () => {
    checked(NORMAL);
    const r = run(["--boost", "--post", IG_MEDIA, "--daily", "10", "--days", "2", "--countries", "IL", "--age-min", "18", "--age-max", "65"]);
    expect(r.status, r.stderr).toBe(0);
    const [, set, creative] = posts().map((x) => x.body);
    expect(set.daily_budget).toBe("10");
    clear();
    // Under Meta's minimum (1.07): shown as a note, not refused (Meta itself refuses a too-small budget).
    const low = run(["--boost", "--post", IG_MEDIA, "--daily", "1", "--days", "2", "--countries", "IL", "--age-min", "18", "--age-max", "65"]);
    expect(low.status, low.stderr).toBe(0);
    expect(low.stderr).toContain("minimum daily budget");
    expect(creative).toMatchObject({ source_instagram_media_id: IG_MEDIA, instagram_user_id: "17800000000000001" });
  });

  it("refuses with no write: over the ceiling with the synced spend, no ceiling, a LinkedIn post, another project's post, a Reel id", () => {
    checked();
    expect(
      run(["--sync"], INSIGHTS([{ campaign_id: "11", campaign_name: `sp:acme:${FB_POST}`, spend: "60", impressions: "1", clicks: "1", date_start: "2031-03-02" }])).status
    ).toBe(0);
    clear();
    const over = run(BOOST); // 50 + 60 > 100
    expect(over.status).toBe(1);
    expect(over.stderr).toContain("ceiling");
    expect(run([...BOOST.slice(0, 4), "8", ...BOOST.slice(5)]).status).toBe(0); // 40 + 60 = 100: allowed
    clear();
    for (const post of ["urn:li:share:1", "100000000000001_300000000000003", "400000000000004"]) {
      // 2 a day for 1 day fits under the ceiling: only the post itself can refuse it.
      expect(run(["--boost", "--post", post, "--daily", "2", "--days", "1", "--countries", "IL", "--age-min", "18", "--age-max", "65"]).status).toBe(1);
    }
    registry({ metaAdAccountId: "act_0000000001", knownSpendCap: 200 });
    expect(run(BOOST).status).toBe(1);
    expect(posts()).toEqual([]);
  });

  it("counts what a running boost can still spend: a second boost that would pass the ceiling with it is refused", () => {
    checked();
    expect(run(BOOST).status).toBe(0); // 50
    expect(run(["--start", "--post", FB_POST]).status).toBe(0);
    clear();
    const second = run(["--boost", "--post", IG_MEDIA, "--daily", "10", "--days", "6", "--countries", "IL", "--age-min", "18", "--age-max", "30"]); // 60 + 50 held
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("running boosts");
    expect(posts()).toEqual([]);
  });
});

describe("ads.mjs --start and --pause", () => {
  it("start sets the boost's campaign, ad set and ad ACTIVE with a status only; pause sets the campaign PAUSED", () => {
    expect(run(["--check"], MINOR).status).toBe(0);
    expect(run(BOOST).status).toBe(0);
    const rec = readAds().boosts[0];
    clear();
    expect(run(["--start", "--post", FB_POST]).status).toBe(0);
    const started = posts();
    expect(started.map((x) => x.key)).toEqual([`POST /${rec.campaignId}`, `POST /${rec.adsetIds[0]}`, `POST /${rec.adIds[0]}`]);
    for (const x of started) expect(Object.keys(x.body).sort()).toEqual(["access_token", "status"]);
    expect(started.every((x) => x.body.status === "ACTIVE")).toBe(true);
    clear();
    expect(run(["--pause", "--post", FB_POST]).status).toBe(0);
    expect(posts().map((x) => [x.key, x.body.status])).toEqual([[`POST /${rec.campaignId}`, "PAUSED"]]);
  });

  it("a boost cut short leaves its PAUSED objects recorded, and Start refuses it", () => {
    expect(run(["--check"], MINOR).status).toBe(0);
    const cut = run(BOOST, { [`POST /${ACT}/ads`]: { status: 400, body: { error: { message: "bad creative" } } } });
    expect(cut.status).toBe(1);
    expect(cut.stderr).toContain("stays PAUSED");
    const rec = readAds().boosts[0];
    expect(rec.campaignId).toMatch(/^\d+$/);
    expect(rec.adIds).toEqual([]);
    clear();
    expect(run(["--start", "--post", FB_POST]).status).toBe(1);
    expect(posts()).toEqual([]);
  });

  it("starts a synced campaign it did not create only after reading an end time and a budget on every ad set", () => {
    expect(run(["--check"], MINOR).status).toBe(0);
    const synced = { ...INSIGHTS([{ campaign_id: "21", campaign_name: `sp:acme:${IG_MEDIA}`, spend: "0", impressions: "0", clicks: "0", date_start: "2031-03-02" }]) };
    expect(run(["--sync"], synced).status).toBe(0);
    clear();
    const noEnd = run(["--start", "--post", IG_MEDIA], { "GET /21/adsets": { body: { data: [{ id: "22", daily_budget: "1000" }] } } });
    expect(noEnd.status).toBe(1);
    expect(posts()).toEqual([]);
    const end = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const ok = run(["--start", "--post", IG_MEDIA], { "GET /21/adsets": { body: { data: [{ id: "22", daily_budget: "1000", end_time: end }] } }, "GET /21/ads": { body: { data: [{ id: "23" }] } } });
    expect(ok.status, ok.stderr).toBe(0);
    expect(posts().map((x) => x.key)).toEqual(["POST /21", "POST /22", "POST /23"]);
  });

  it("never writes to the ad account node, its spend cap or a payment field", () => {
    expect(run(["--check"], MINOR).status).toBe(0);
    run(BOOST);
    run(["--start", "--post", FB_POST]);
    run(["--pause", "--post", FB_POST]);
    for (const x of posts()) {
      expect(x.key).not.toBe(`POST /${ACT}`);
      expect(Object.keys(x.body).join(",")).not.toMatch(/spend_cap|funding|payment|top_?up|reload/i);
    }
  });
});
