import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cardOf, nextStepOf, orderProjects, type DashProject } from "@/lib/dashboard";

// SP-DASH: the Projects dashboard. The pure card maths (checks, plugged count, next step, order),
// the campaign PATCH (validation, upsert by name, survival across registry writes) and the page
// rendered from a registry. HOME is a temp dir: the real ~/.shippost is never read.
(globalThis as { React?: typeof React }).React = React;
// No next/navigation mock on purpose: the page must render with no app router mounted.

const SOCIALS = ["linkedin", "x", "facebook", "instagram", "reddit", "tiktok"];
const acc = (status: "connected" | "unchecked" | "created" | "missing", extra: Record<string, unknown> = {}) => ({ status, canCheck: false, ...extra });
const allOf = (status: "connected" | "unchecked" | "created" | "missing") => Object.fromEntries(SOCIALS.map((s) => [s, acc(status)]));
const project = (over: Partial<DashProject> = {}): DashProject => ({ id: "acme", name: "Acme", isDefault: false, accounts: allOf("missing"), ...over });

describe("dashboard cards (pure)", () => {
  it("orders the main project first and managed projects last, registry order otherwise", () => {
    const list = [
      { id: "b", isDefault: false, managedBy: "a partner" },
      { id: "c", isDefault: false },
      { id: "main", isDefault: true },
      { id: "d", isDefault: false },
    ];
    expect(orderProjects(list).map((p) => p.id)).toEqual(["main", "c", "d", "b"]);
  });

  it("walks the next step in order: create, connect, post, start the paused campaign", () => {
    const c = cardOf(project(), []);
    expect(c.nextStep).toMatch(/create the LinkedIn account/);
    const someMissing = cardOf(project({ accounts: { ...allOf("created"), facebook: acc("missing") } }), []);
    expect(someMissing.nextStep).toMatch(/create the Facebook account/);
    const created = cardOf(project({ accounts: { ...allOf("connected"), instagram: acc("created") } }), []);
    expect(created.nextStep).toMatch(/connect the Instagram account/);
    const connected = cardOf(project({ accounts: allOf("connected") }), []);
    expect(connected.plugged).toBe(6);
    expect(connected.nextStep).toMatch(/send a first post on LinkedIn/);
    const campaigns = [
      { name: "Launch", status: "running" as const, budget: 50, currency: "EUR" },
      { name: "Winter", status: "paused" as const, budget: 80, currency: "EUR" },
    ];
    const posted = cardOf(project({ accounts: allOf("connected"), campaigns }), [], Object.fromEntries(SOCIALS.map((s) => [s, 1])));
    expect(posted.nextStep).toMatch(/start the paused campaign "Winter"/);
    expect(nextStepOf(posted.lines, [campaigns[0]])).toMatch(/Everything is plugged/);
  });

  it("counts keys present on a social with no check as connected, but not on X until its check passes", () => {
    const c = cardOf(project({ accounts: { ...allOf("missing"), linkedin: acc("unchecked"), x: acc("unchecked", { canCheck: true }) } }), []);
    const [li, x] = c.lines;
    expect([li.created, li.connected]).toEqual([true, true]);
    expect([x.created, x.connected, x.unchecked]).toEqual([true, false, true]);
    expect(c.plugged).toBe(1);
  });

  it("counts a hand-posted social (TikTok) as plugged once its account exists, never asking to connect it", () => {
    const tt = (status: "created" | "missing") => cardOf(project({ accounts: { ...allOf("connected"), tiktok: acc(status) } }), []);
    const created = tt("created");
    const line = created.lines.find((l) => l.channel === "tiktok")!;
    expect([line.created, line.connected, line.handPosted]).toEqual([true, true, true]);
    expect(created.plugged).toBe(6);
    expect(created.nextStep).toMatch(/send a first post on LinkedIn/);
    expect(created.lines.filter((l) => l.channel !== "tiktok").every((l) => !l.handPosted)).toBe(true);
    const missing = tt("missing");
    expect(missing.plugged).toBe(5);
    expect(missing.nextStep).toMatch(/create the TikTok account/);
  });

  it("reads a borrowed account from the project that owns it", () => {
    const main = project({ id: "main", name: "Main", isDefault: true, accounts: { ...allOf("missing"), reddit: acc("connected") } });
    const acme = project({ accounts: { ...allOf("missing"), reddit: acc("missing", { sharedFrom: "main" }) } });
    const reddit = cardOf(acme, [main, acme]).lines[4];
    expect([reddit.created, reddit.connected, reddit.sharedFrom?.name]).toEqual([true, true, "Main"]);
  });

  it("SP-PLAN: a not-planned social keeps its line but leaves the count and the next step", () => {
    const c = cardOf(project({ accounts: { ...allOf("missing"), linkedin: acc("missing", { notPlanned: true }), x: acc("connected") } }), []);
    expect(c.lines).toHaveLength(6);
    expect(c.lines[0].notPlanned).toBe(true);
    expect([c.plugged, c.total]).toEqual([1, 5]);
    expect(c.nextStep).toMatch(/create the Facebook account/);
    const managed = cardOf(project({ managedBy: "a partner", accounts: { ...allOf("connected"), linkedin: acc("missing", { notPlanned: true }), x: acc("missing") } }), []);
    expect(managed.nextStep).toBe("Next, for a partner: create the X account.");
    const none = cardOf(project({ accounts: allOf("connected") }), []);
    expect(none.lines.some((l) => "notPlanned" in l), "nothing marked: lines as before").toBe(false);
    expect(none.total).toBe(6);
    const nothing = cardOf(project({ accounts: Object.fromEntries(SOCIALS.map((s) => [s, acc("missing", { notPlanned: true })])) }), []);
    expect([nothing.plugged, nothing.total]).toEqual([0, 0]);
    expect(nothing.nextStep).toMatch(/No social is planned/);
  });

  it("never checks post sent without a ledger count", () => {
    const c = cardOf(project({ accounts: allOf("connected") }), []);
    expect(c.lines.every((l) => !l.posted)).toBe(true);
  });
});

// ---------- the campaign PATCH and the page, against a temp registry ----------

type Handler = (req: Request) => Promise<Response>;
let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const regFile = () => path.join(home, ".shippost", "brands.json");
const read = () => JSON.parse(fs.readFileSync(regFile(), "utf8")) as { brands: { id: string; campaigns?: Record<string, unknown>[]; ads?: unknown; name: string }[] };
const route = async () => (await import("@/app/api/brands/route")) as unknown as { GET: Handler; PATCH: Handler; POST: Handler };
async function patch(body: unknown, site = "same-origin"): Promise<Response> {
  const { PATCH } = await route();
  return PATCH(new Request("http://localhost:3030/api/brands", { method: "PATCH", headers: { "content-type": "application/json", "sec-fetch-site": site }, body: JSON.stringify(body) }));
}
const ADS = { metaAdAccountId: "act_1", ceiling: { amount: 300, currency: "EUR" } };
const LAUNCH = { name: "Launch", status: "draft", budget: 50, currency: "eur", endsOn: "2027-01-31" };

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-dash-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main Co", siteUrl: "https://example.com" },
      output: { draftsDir: path.join(tmp, "drafts"), recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});
afterAll(() => {
  process.env.HOME = savedHome;
  if (savedCfg === undefined) delete process.env.SHIPPOST_CONFIG;
  else process.env.SHIPPOST_CONFIG = savedCfg;
});
beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    regFile(),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "partner", name: "Partner Co", kind: "product", managedBy: "a partner", accounts: {} },
        { id: "main", name: "Main Co", kind: "portfolio", accounts: {} },
        { id: "acme", name: "Acme", kind: "product", ads: ADS, accounts: { facebook: { created: true, connected: true, posted: true, status: "connected" } } },
      ],
    })
  );
});

describe("PATCH /api/brands {id, campaign}", () => {
  it("stores a campaign under its project only, and the same name updates it in place", async () => {
    expect((await patch({ id: "acme", campaign: LAUNCH })).status).toBe(200);
    expect((await patch({ id: "acme", campaign: { ...LAUNCH, name: "launch", status: "running", budget: 75 } })).status).toBe(200);
    const reg = read();
    expect(reg.brands.find((b) => b.id === "acme")?.campaigns).toEqual([{ name: "launch", status: "running", budget: 75, currency: "EUR", endsOn: "2027-01-31" }]);
    expect(reg.brands.filter((b) => b.id !== "acme").every((b) => !b.campaigns)).toBe(true);
  });

  it("keeps campaigns and the ad ceiling through an account PATCH, a rename and a new project", async () => {
    await patch({ id: "acme", campaign: LAUNCH });
    expect((await patch({ id: "acme", channel: "x", account: { handle: "acme" } })).status).toBe(200);
    expect((await patch({ id: "acme", name: "Acme Two" })).status).toBe(200);
    const { POST } = await route();
    const add = await POST(new Request("http://localhost:3030/api/brands", { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: JSON.stringify({ id: "acme-b", name: "Acme B", kind: "product" }) }));
    expect(add.status).toBe(200);
    const acme = read().brands.find((b) => b.id === "acme");
    expect(acme?.campaigns?.map((c) => c.name)).toEqual(["Launch"]);
    expect(acme?.ads).toEqual(ADS);
  });

  it.each([
    ["a status outside the four", { ...LAUNCH, status: "live" }, 400],
    ["a zero budget", { ...LAUNCH, budget: 0 }, 400],
    ["a negative budget", { ...LAUNCH, budget: -5 }, 400],
    ["a budget that is not a number", { ...LAUNCH, budget: "50" }, 400],
    ["an empty name", { ...LAUNCH, name: "  " }, 400],
    ["a field named like a secret", { ...LAUNCH, password: "hunter2" }, 400],
    ["a url that is not http(s)", { ...LAUNCH, url: "javascript:alert(1)" }, 400],
    ["a date that is not a day", { ...LAUNCH, endsOn: "2027-02-30" }, 400],
  ])("refuses %s and writes nothing", async (_why, campaign, status) => {
    const before = fs.readFileSync(regFile());
    const r = await patch({ id: "acme", campaign });
    expect(r.status).toBe(status);
    expect(JSON.stringify(await r.json())).not.toContain("hunter2");
    expect(fs.readFileSync(regFile()).equals(before)).toBe(true);
  });

  it("keeps a hand-edited campaign with an extra field, minus the field, through the next write", async () => {
    const reg = read();
    (reg.brands.find((b) => b.id === "acme") as { campaigns?: unknown[] }).campaigns = [{ ...LAUNCH, note: "typed by hand" }, { name: "Bad", status: "live", budget: 5, currency: "EUR" }];
    fs.writeFileSync(regFile(), JSON.stringify(reg));
    expect((await patch({ id: "acme", name: "Acme" })).status).toBe(200);
    expect(read().brands.find((b) => b.id === "acme")?.campaigns).toEqual([{ name: "Launch", status: "draft", budget: 50, currency: "EUR", endsOn: "2027-01-31" }]);
  });

  it("answers 404 for an unknown project and 403 from another site", async () => {
    const before = fs.readFileSync(regFile());
    expect((await patch({ id: "nope", campaign: LAUNCH })).status).toBe(404);
    expect((await patch({ id: "acme", campaign: LAUNCH }, "cross-site")).status).toBe(403);
    expect(fs.readFileSync(regFile()).equals(before)).toBe(true);
  });
});

describe("the /projects page", () => {
  const render = async () => {
    const { default: Page } = await import("@/app/projects/page");
    return renderToStaticMarkup(createElement(Page));
  };

  it("orders the cards, marks the managed one with no form, and never checks a hand-typed flag", async () => {
    await patch({ id: "acme", campaign: { ...LAUNCH, status: "paused" } });
    const html = await render();
    expect([...html.matchAll(/data-project="([^"]+)"/g)].map((m) => m[1])).toEqual(["main", "acme", "partner"]);
    const card = (id: string) => html.slice(html.indexOf(`data-project="${id}"`)).split("</section>")[0];
    expect(card("partner")).toContain("run by a partner");
    expect(card("partner")).toMatch(/Next, for a partner: create the LinkedIn account/);
    expect(card("partner")).not.toMatch(/<(button|form|select|textarea)\b/);
    expect(card("acme")).toMatch(/<form\b/);
    expect(card("acme")).toContain("ceiling 300 EUR");
    expect(card("acme")).toMatch(/Launch.*50 EUR.*ends 2027-01-31/s);
    // facebook: created (a real field) yes; connected/posted/status typed by hand: no.
    const fb = card("acme").slice(card("acme").indexOf('data-social="facebook"')).split("</li>")[0];
    expect([...fb.matchAll(/aria-checked="(true|false)"/g)].map((m) => m[1])).toEqual(["true", "false", "false"]);
    expect(fb).toContain("no post yet");
    expect(card("main")).toContain('href="/settings#acc-main-linkedin"');
    expect(html).toContain("0 of 18 plugged");
  });

  it("with no brands.json shows the main project only, next step create LinkedIn, and writes nothing", async () => {
    fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
    const html = await render();
    expect([...html.matchAll(/data-project="([^"]+)"/g)].map((m) => m[1])).toEqual(["main-co"]);
    expect(/data-next-step[^>]*>([^<]+)</.exec(html)?.[1]).toMatch(/create the LinkedIn account/);
    expect(fs.existsSync(path.join(home, ".shippost"))).toBe(false);
  });
});
