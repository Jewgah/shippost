import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-DASH): until the ads task reads campaigns from Meta, a project's
// campaigns are typed by hand through PATCH /api/brands {id, campaign: {name, status, budget,
// currency, endsOn, url?}}. A campaign is stored under its project in brands.json, a second PATCH
// with the same name updates it in place, it survives every other registry write, GET /api/brands
// returns it under its project only, and a bad status, a budget that is not a positive number, a
// field named like a secret, a non-http(s) link, an unknown project and a cross-site call are all
// refused with brands.json left byte-identical. HOME is a temp dir: the real ~/.shippost is never read.
// The storage shape is the builder's: campaigns are found by walking the project's JSON entry.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; PATCH?: Handler; POST?: Handler };
type Json = Record<string, unknown>;

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const regFile = () => path.join(home, ".shippost", "brands.json");

const ROUTE_SPEC = "@/app/api/brands/route";
const route = async () => (await import(/* @vite-ignore */ ROUTE_SPEC)) as Mod;

async function call(method: "PATCH" | "POST", body: unknown, site = "same-origin"): Promise<Response> {
  const mod = await route();
  const fn = mod[method]!;
  return fn(
    new Request("http://localhost:3030/api/brands", {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": site },
      body: JSON.stringify(body),
    })
  );
}
const patchCampaign = (id: string, campaign: unknown, site?: string) => call("PATCH", { id, campaign }, site);

function stored(id: string): Json | undefined {
  const reg = JSON.parse(fs.readFileSync(regFile(), "utf8")) as { brands: Json[] };
  return reg.brands.find((b) => b.id === id);
}
/** Every object anywhere under `root` whose `name` is `name`: the campaign, wherever it is stored. */
function findNamed(root: unknown, name: string): Json[] {
  const out: Json[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Json;
      if (o.name === name && "status" in o) out.push(o);
      Object.values(o).forEach(walk);
    }
  };
  walk(root);
  return out;
}

const WINTER = { name: "Winter launch", status: "paused", budget: 40, currency: "EUR", endsOn: "2026-12-24", url: "https://ads.example.com/campaigns/1" };
const RETARGET = { name: "Retarget", status: "running", budget: 12.5, currency: "EUR", endsOn: "2027-01-15" };

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-dash-camp-"));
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

beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    regFile(),
    JSON.stringify(
      {
        default: "main",
        brands: [
          { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: {} },
          {
            id: "acme",
            name: "Acme",
            kind: "product",
            siteUrl: "https://acme.example.com",
            repos: [],
            accounts: { facebook: { url: "https://www.facebook.com/acme", created: true } },
            ads: { metaAdAccountId: "act_0000000000", ceiling: { amount: 150, currency: "EUR" } },
          },
          { id: "beta", name: "Beta", kind: "product", siteUrl: "https://beta.example.com", repos: [], accounts: {} },
        ],
      },
      null,
      2
    )
  );
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-DASH PATCH /api/brands {id, campaign}", () => {
  it("stores campaigns under their project, updates one by name, and keeps them across every registry write", async () => {
    let res = await patchCampaign("acme", WINTER);
    expect(res.status, `SPDASH-CAMP-WRITE: PATCH with a campaign must answer 200 (${await res.clone().text()})`).toBe(200);
    res = await patchCampaign("acme", RETARGET);
    expect(res.status, "a second campaign (no url) must answer 200").toBe(200);

    let acme = stored("acme");
    const w = findNamed(acme, "Winter launch");
    expect(w.length, "SPDASH-CAMP-STORED: the campaign must be stored under its project").toBe(1);
    expect(w[0]).toMatchObject({ status: "paused", budget: 40, currency: "EUR", endsOn: "2026-12-24", url: WINTER.url });
    expect(findNamed(acme, "Retarget")[0]).toMatchObject({ status: "running", budget: 12.5, currency: "EUR", endsOn: "2027-01-15" });
    expect(findNamed(stored("beta"), "Winter launch"), "a campaign belongs to its own project only").toEqual([]);
    expect(findNamed(stored("main"), "Winter launch"), "a campaign belongs to its own project only").toEqual([]);

    // Same name again: updated in place, never a duplicate. Every one of the four statuses is accepted.
    for (const status of ["running", "ended", "draft", "paused", "running"]) {
      res = await patchCampaign("acme", { ...WINTER, status, budget: 55 });
      expect(res.status, `status "${status}" must be accepted`).toBe(200);
    }
    acme = stored("acme");
    const again = findNamed(acme, "Winter launch");
    expect(again.length, "SPDASH-CAMP-UPDATE: a PATCH naming an existing campaign updates it, it does not add a second").toBe(1);
    expect(again[0]).toMatchObject({ status: "running", budget: 55 });
    expect(findNamed(acme, "Retarget").length, "updating one campaign keeps the others").toBe(1);

    // Every other registry write keeps the campaigns and the ad account.
    expect((await call("PATCH", { id: "acme", channel: "instagram", account: { created: true } })).status, "account PATCH").toBe(200);
    expect((await call("PATCH", { id: "acme", name: "Acme Renamed" })).status, "rename PATCH").toBe(200);
    expect((await call("PATCH", { id: "main", siteUrl: "https://main.example.com" })).status, "other project PATCH").toBe(200);
    expect((await call("POST", { id: "gamma", name: "Gamma", kind: "product" })).status, "add project POST").toBe(200);
    acme = stored("acme");
    expect(findNamed(acme, "Winter launch")[0], "SPDASH-CAMP-SURVIVE: a campaign must survive every registry write").toMatchObject({ status: "running", budget: 55, currency: "EUR", endsOn: "2026-12-24" });
    expect(findNamed(acme, "Retarget")[0], "SPDASH-CAMP-SURVIVE: a campaign must survive every registry write").toMatchObject({ status: "running", budget: 12.5 });
    expect((acme as { ads?: unknown }).ads, "the ad account ceiling survives").toMatchObject({ ceiling: { amount: 150, currency: "EUR" } });

    // GET returns them under their project.
    const { GET } = await route();
    const body = (await (await GET!(new Request("http://localhost:3030/api/brands", { headers: { "sec-fetch-site": "same-origin" } }))).json()) as { brands: Json[] };
    const gAcme = body.brands.find((b) => b.id === "acme");
    expect(findNamed(gAcme, "Winter launch")[0], "SPDASH-CAMP-GET: GET /api/brands returns the project's campaigns").toMatchObject({ status: "running", budget: 55 });
    expect(findNamed(gAcme, "Retarget").length).toBe(1);
    expect(findNamed(body.brands.find((b) => b.id === "beta"), "Winter launch")).toEqual([]);
  });

  it("refuses a bad status, a non-positive budget, a secret, a bad link, an unknown project and a cross-site call, writing nothing", async () => {
    // Positive control: the same path does write when the campaign is valid.
    const ok = await patchCampaign("acme", RETARGET);
    expect(ok.status, `SPDASH-CAMP-WRITE: PATCH with a campaign must answer 200 (${await ok.clone().text()})`).toBe(200);
    expect(findNamed(stored("acme"), "Retarget").length).toBe(1);

    const before = fs.readFileSync(regFile());
    const refused: [string, () => Promise<Response>, number][] = [
      ["status outside draft/paused/running/ended", () => patchCampaign("acme", { ...WINTER, status: "active" }), 400],
      ["budget 0", () => patchCampaign("acme", { ...WINTER, budget: 0 }), 400],
      ["negative budget", () => patchCampaign("acme", { ...WINTER, budget: -5 }), 400],
      ["budget that is not a number", () => patchCampaign("acme", { ...WINTER, budget: "lots" }), 400],
      ["no name", () => patchCampaign("acme", { ...WINTER, name: "" }), 400],
      ["a password field", () => patchCampaign("acme", { ...WINTER, password: "hunter2-acme" }), 400],
      ["a non-http link", () => patchCampaign("acme", { ...WINTER, url: "javascript:alert(1)" }), 400],
      ["unknown project", () => patchCampaign("nope", WINTER), 404],
    ];
    for (const [what, run, status] of refused) {
      const res = await run();
      expect(res.status, `SPDASH-CAMP-REFUSE: ${what} must be refused with ${status}`).toBe(status);
      expect(fs.readFileSync(regFile()).equals(before), `SPDASH-CAMP-REFUSE: ${what} must leave brands.json byte-identical`).toBe(true);
    }
    const cross = await patchCampaign("acme", WINTER, "cross-site");
    expect(cross.status, "a cross-site campaign PATCH is refused").toBe(403);
    expect(fs.readFileSync(regFile()).equals(before), "a cross-site PATCH writes nothing").toBe(true);
    expect(fs.readFileSync(regFile(), "utf8")).not.toContain("hunter2-acme");
  });
});
