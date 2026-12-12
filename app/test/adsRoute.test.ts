import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// POST /api/ads: the selected project (cookie) only, refused cross-site and for a managed project,
// bad input refused before the script starts. No case here reaches Meta: the only run that starts
// the script is a project with no ad account, which stops before any request.

let tmp: string, home: string;
const saved = { HOME: process.env.HOME, CFG: process.env.SHIPPOST_CONFIG };
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ads-route-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: "acme", name: "Acme" }, { id: "partner", name: "P", managedBy: "a partner", ads: { metaAdAccountId: "act_0000000001" } }] })
  );
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Main" }, output: { draftsDir: path.join(tmp, "drafts") } }));
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});
afterEach(() => {
  process.env.HOME = saved.HOME;
  process.env.SHIPPOST_CONFIG = saved.CFG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = async (body: unknown, cookie = "acme", site = "same-origin") => {
  const { POST } = await import("@/app/api/ads/route");
  const res = await POST(new Request("http://localhost/api/ads", { method: "POST", headers: { cookie: `shippost-brand=${cookie}`, "sec-fetch-site": site }, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() };
};

describe("POST /api/ads", () => {
  it("refuses cross-site, a managed project, an unknown action and bad boost input", async () => {
    expect((await call({ action: "sync" }, "acme", "cross-site")).status).toBe(403);
    expect((await call({ action: "sync" }, "partner")).status).toBe(409);
    expect((await call({ action: "spend" })).status).toBe(400);
    expect((await call({ action: "boost", post: "1_2", daily: 10, days: 5, countries: "Israel", ageMin: 18, ageMax: 65 })).status).toBe(400);
    expect((await call({ action: "boost", post: "1 2; rm", daily: 10, days: 5, countries: "IL", ageMin: 18, ageMax: 65 })).status).toBe(400);
  });

  it("runs the script for the cookie's project and answers its line", async () => {
    const r = await call({ action: "check" });
    expect(r.status).toBe(412);
    expect(r.json.ok).toBe(false);
    expect(r.json.message).toContain('project "acme" has no Meta ad account');
  }, 30_000);
});
