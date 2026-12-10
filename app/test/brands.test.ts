import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Projects ("brands"): the registry, the per-project paths, /api/brands, the account check and the
// generator plumbing. Temp HOME, temp config and drafts dir: never ~/.shippost, never a real poster.

const spawnCalls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
let childOut = "";
let childCode = 0;
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as typeof import("node:child_process");
  const spawn = vi.fn((cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
    spawnCalls.push({ cmd, args, env: opts?.env ?? {} });
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void; unref: () => void };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.unref = () => {};
    setTimeout(() => {
      if (childOut) child.stdout.emit("data", Buffer.from(childOut));
      child.emit("close", childCode);
    }, 5);
    return child;
  });
  return { ...actual, spawn, default: { ...actual, spawn } };
});

const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const savedAllow = process.env.SHIPPOST_ALLOWLIST;
let tmp: string;
let drafts: string;
let home: string;
const brandsJson = () => path.join(home, ".shippost", "brands.json");
const readBytes = () => (fs.existsSync(brandsJson()) ? fs.readFileSync(brandsJson()) : null);

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-brands-"));
  drafts = path.join(tmp, "drafts");
  home = path.join(tmp, "home");
  fs.mkdirSync(drafts, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(tmp, "repo-a"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "allow.txt"), `${path.join(tmp, "repo-a")}\n`);
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "Test Author" }, brand: { name: "Test Brand", siteUrl: "https://example.test" }, output: { draftsDir: drafts } })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.SHIPPOST_ALLOWLIST = path.join(tmp, "allow.txt");
  process.env.HOME = home;
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  if (savedAllow === undefined) delete process.env.SHIPPOST_ALLOWLIST;
  else process.env.SHIPPOST_ALLOWLIST = savedAllow;
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(path.join(drafts, "brands"), { recursive: true, force: true });
  spawnCalls.length = 0;
  childOut = "";
  childCode = 0;
});

const writeRegistry = (data: unknown) => {
  fs.mkdirSync(path.dirname(brandsJson()), { recursive: true });
  fs.writeFileSync(brandsJson(), typeof data === "string" ? data : JSON.stringify(data));
};
const req = (method: string, body?: unknown, opts: { query?: string; headers?: Record<string, string> } = {}) =>
  new Request(`http://localhost/api/brands${opts.query ?? ""}`, {
    method,
    headers: { "content-type": "application/json", ...(opts.headers ?? {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

describe("parseRegistry (pure)", () => {
  it("drops invalid ids, keeps the first of a repeated id, and never carries a non-public account field", async () => {
    const { parseRegistry } = await import("@/lib/brands");
    const reg = parseRegistry(
      JSON.stringify({
        brands: [
          { id: "Bad Id", name: "x" },
          { id: "acme", name: "Acme", kind: "product", accounts: { x: { handle: "acme", apiKey: "k-should-vanish" } } },
          { id: "acme", name: "Second" },
          { id: "../evil", name: "y" },
        ],
      })
    );
    expect(reg?.brands.map((b) => [b.id, b.name])).toEqual([["acme", "Acme"]]);
    expect(JSON.stringify(reg)).not.toContain("k-should-vanish");
    expect(parseRegistry("{not json")).toBeNull();
    expect(parseRegistry(JSON.stringify({ brands: [{ id: "NO" }] }))).toBeNull();
  });

  it("statusOf: missing without a file, connected only after a passing check newer than the file", async () => {
    const { statusOf } = await import("@/lib/brands");
    expect(statusOf(null, { ok: true, at: 5 })).toBe("missing");
    expect(statusOf(10, undefined)).toBe("unchecked");
    expect(statusOf(10, { ok: true, at: 5 })).toBe("unchecked");
    expect(statusOf(10, { ok: false, at: 20 })).toBe("unchecked");
    expect(statusOf(10, { ok: true, at: 20 })).toBe("connected");
  });
});

describe("listBrands and channelPaths", () => {
  it("no registry: one brand from config.brand, today's paths", async () => {
    const { listBrands } = await import("@/lib/brands");
    const { channelPaths } = await import("@/lib/channel");
    const list = listBrands();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "test-brand", name: "Test Brand" });
    expect(channelPaths("linkedin").dir).toBe(drafts);
    expect(channelPaths("linkedin", "test-brand").dir).toBe(drafts);
    expect(channelPaths("x", "test-brand").dir).toBe(path.join(drafts, "x"));
    expect(fs.existsSync(brandsJson())).toBe(false);
  });

  it("a corrupt registry falls back to the one brand", async () => {
    writeRegistry("{ broken");
    const { listBrands } = await import("@/lib/brands");
    expect(listBrands().map((b) => b.id)).toEqual(["test-brand"]);
  });

  it("another brand lives in brands/<id>/<channel>/, an edit shows without a restart, a bad id never becomes a folder", async () => {
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme", kind: "product" }] });
    const { listBrands } = await import("@/lib/brands");
    const { channelPaths } = await import("@/lib/channel");
    const { queueDir } = await import("@/lib/linkedinQueue");
    const p = channelPaths("x", "acme");
    expect(p.dir).toBe(path.join(drafts, "brands", "acme", "x"));
    for (const f of [p.picks, p.rejects, p.corpus, p.result]) expect(path.dirname(f)).toBe(p.dir);
    expect(queueDir("linkedin", "acme")).toBe(path.join(drafts, "brands", "acme", "linkedin", ".queue"));
    expect(() => channelPaths("linkedin", "../evil")).toThrow();
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme Renamed" }] });
    expect(listBrands().find((b) => b.id === "acme")?.name).toBe("Acme Renamed");
  });

  it("drafts, picks and queue of another brand are its own", async () => {
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme" }] });
    const { listDrafts } = await import("@/lib/drafts");
    const { recordPick, pickedOptionsByDraftId } = await import("@/lib/voice");
    const dir = path.join(drafts, "brands", "acme", "linkedin");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "2031-01-01_000000.md"), "# Drafts\n\n## Option 1 - Pillar: lesson - Topic: acme thing\n\n**A. Company post**\n\nHello from acme.\n");
    expect(listDrafts(undefined, "linkedin", "acme").map((d) => d.date)).toEqual(["2031-01-01_000000"]);
    expect(listDrafts(undefined, "linkedin").some((d) => d.date === "2031-01-01_000000")).toBe(false);
    recordPick({ date: "2031-01-01_000000", option: 1, pillar: "", topic: "", companyPost: "", brand: "acme" });
    expect(pickedOptionsByDraftId("linkedin", "acme")["2031-01-01_000000"]).toEqual([1]);
    expect(pickedOptionsByDraftId("linkedin")["2031-01-01_000000"]).toBeUndefined();
  });
});

describe("/api/brands", () => {
  it("GET: 200, five account lines, no registry created, nothing spawned, no key value", async () => {
    fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
    fs.writeFileSync(path.join(home, ".shippost", "x-keys.json"), JSON.stringify({ apiKey: "SECRET-AAA", apiSecret: "SECRET-BBB", accessToken: "SECRET-CCC", accessSecret: "SECRET-DDD" }));
    const { GET } = await import("@/app/api/brands/route");
    const res = await GET(req("GET"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRET-");
    const j = JSON.parse(text);
    expect(j.brands).toHaveLength(1);
    const acc = j.brands[0].accounts;
    expect(Object.keys(acc).sort()).toEqual(["facebook", "instagram", "linkedin", "reddit", "x"]);
    expect(acc.x.status).toBe("unchecked");
    expect(acc.linkedin.status).toBe("missing");
    expect(fs.existsSync(brandsJson())).toBe(false);
    expect(spawnCalls).toHaveLength(0);
  });

  it("POST: a bad id is 400 and writes nothing; the first add keeps today's brand on the drafts root", async () => {
    const { POST, GET } = await import("@/app/api/brands/route");
    const { channelPaths } = await import("@/lib/channel");
    for (const id of ["Acme", "acme_1", "", "a".repeat(41), "../x"]) {
      expect((await POST(req("POST", { id, name: "Acme", kind: "product" }))).status).toBe(400);
    }
    expect(fs.existsSync(brandsJson())).toBe(false);
    const res = await POST(req("POST", { id: "acme", name: "Acme", kind: "product", repos: [path.join(tmp, "repo-a"), "/not/allowlisted"] }));
    expect(res.status).toBe(200);
    const list = (await (await GET(req("GET"))).json()).brands;
    expect(list.map((b: { id: string }) => b.id)).toEqual(["test-brand", "acme"]);
    expect(list[0]).toMatchObject({ name: "Test Brand", isDefault: true });
    expect(list[1].repos).toEqual([path.join(tmp, "repo-a")]);
    expect(channelPaths("linkedin", "test-brand").dir).toBe(drafts);
    expect(channelPaths("linkedin", "acme").dir).toBe(path.join(drafts, "brands", "acme", "linkedin"));
  });

  it("POST: a repeated id is 409 and a cross-site call is 403, both byte for byte unchanged", async () => {
    const { POST, DELETE } = await import("@/app/api/brands/route");
    await POST(req("POST", { id: "acme", name: "Acme", kind: "product" }));
    const before = readBytes();
    expect((await POST(req("POST", { id: "acme", name: "Other", kind: "personal" }))).status).toBe(409);
    expect((await POST(req("POST", { id: "beta", name: "Beta", kind: "personal" }, { headers: { "sec-fetch-site": "cross-site" } }))).status).toBe(403);
    expect((await DELETE(req("DELETE", undefined, { query: "?id=acme", headers: { "sec-fetch-site": "cross-site" } }))).status).toBe(403);
    expect((await POST(req("POST", { id: "beta", name: "Beta", kind: "nope" }))).status).toBe(400);
    expect(readBytes()?.equals(before!)).toBe(true);
  });

  it("PATCH renames; DELETE refuses a project with a queued item and the main project, removes otherwise", async () => {
    const { POST, PATCH, DELETE, GET } = await import("@/app/api/brands/route");
    await POST(req("POST", { id: "acme", name: "Acme", kind: "product" }));
    expect((await PATCH(req("PATCH", { id: "acme", name: "Acme Two" }))).status).toBe(200);
    expect((await (await GET(req("GET"))).json()).brands[1].name).toBe("Acme Two");

    const q = path.join(drafts, "brands", "acme", "x", ".queue");
    fs.mkdirSync(q, { recursive: true });
    const item = JSON.stringify({ id: "q1", status: "queued", createdAt: "2031-01-01" });
    fs.writeFileSync(path.join(q, "q1.json"), item);
    const before = readBytes();
    expect((await DELETE(req("DELETE", undefined, { query: "?id=acme" }))).status).toBe(409);
    expect(readBytes()?.equals(before!)).toBe(true);
    expect(fs.readFileSync(path.join(q, "q1.json"), "utf8")).toBe(item);

    expect((await DELETE(req("DELETE", undefined, { query: "?id=test-brand" }))).status).toBe(409);

    fs.writeFileSync(path.join(q, "q1.json"), JSON.stringify({ id: "q1", status: "posted", createdAt: "2031-01-01" }));
    expect((await DELETE(req("DELETE", undefined, { query: "?id=acme" }))).status).toBe(200);
    expect((await (await GET(req("GET"))).json()).brands.map((b: { id: string }) => b.id)).toEqual(["test-brand"]);
  });

  it("check: runs the X poster with --check on the project's own keys file, then the line reads connected", async () => {
    const { POST, GET } = await import("@/app/api/brands/route");
    await POST(req("POST", { id: "acme", name: "Acme", kind: "product" }));
    const keys = path.join(home, ".shippost", "keys", "acme", "x.json");
    fs.mkdirSync(path.dirname(keys), { recursive: true });
    fs.writeFileSync(keys, JSON.stringify({ apiKey: "SECRET-1" }));
    expect((await (await GET(req("GET"))).json()).brands[1].accounts.x.status).toBe("unchecked");

    childOut = "X keys work: @acme_app\n";
    const res = await POST(req("POST", { action: "check", id: "acme", channel: "x" }));
    expect(res.status).toBe(200);
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].args.some((a) => a.endsWith(path.join("scripts", "x-post.mjs")))).toBe(true);
    expect(spawnCalls[0].args).toContain("--check");
    expect(spawnCalls[0].env.SHIPPOST_X_KEYS).toBe(keys);
    const x = (await (await GET(req("GET"))).json()).brands[1].accounts.x;
    expect(x).toMatchObject({ status: "connected", as: "@acme_app" });

    // A failing check never reads connected, and a social with no poster yet is refused without a spawn.
    childOut = "X said 401\n";
    childCode = 1;
    expect((await POST(req("POST", { action: "check", id: "acme", channel: "x" }))).status).toBe(502);
    expect((await (await GET(req("GET"))).json()).brands[1].accounts.x.status).toBe("unchecked");
    expect((await POST(req("POST", { action: "check", id: "acme", channel: "reddit" }))).status).toBe(400);
    expect(spawnCalls).toHaveLength(2);
    expect(fs.readFileSync(brandsJson(), "utf8")).not.toContain("SECRET");
  });
});

describe("the selected project reaches the routes through its cookie", () => {
  const cookie = { cookie: "other=1; shippost-brand=acme" };

  it("generate: another project runs in its own folder with its name, kind, site and repos; the main project passes none", async () => {
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.test", repos: ["/r/one", "/r/two"] }] });
    const { POST } = await import("@/app/api/generate/route");
    const r1 = await POST(new Request("http://localhost/api/generate", { method: "POST", headers: cookie, body: "{}" }));
    expect((await r1.json()).started).toBe(true);
    const env = spawnCalls[0].env;
    expect(env.SHIPPOST_BRAND_DIR).toBe(path.join(drafts, "brands", "acme", "linkedin"));
    expect(env).toMatchObject({ SHIPPOST_BRAND_NAME: "Acme", SHIPPOST_BRAND_KIND: "product", SHIPPOST_BRAND_SITE: "https://acme.test", SHIPPOST_BRAND_REPOS: "/r/one\n/r/two" });
    await new Promise((r) => setTimeout(r, 30)); // the fake run closes and releases the lock

    const r2 = await POST(new Request("http://localhost/api/generate", { method: "POST", body: "{}" }));
    expect((await r2.json()).started).toBe(true);
    expect(Object.keys(spawnCalls[1].env).filter((k) => k.startsWith("SHIPPOST_BRAND_"))).toEqual([]);
    await new Promise((r) => setTimeout(r, 30));
  });

  it("an unknown project in the cookie is the main project", async () => {
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }] });
    const { brandFromRequest } = await import("@/lib/brands");
    expect(brandFromRequest(new Request("http://localhost/", { headers: cookie }))).toBe("test-brand");
  });

  it("queues: another project lists its own queue, and posting for it is refused", async () => {
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme" }] });
    const q = path.join(drafts, "brands", "acme", "x", ".queue");
    fs.mkdirSync(q, { recursive: true });
    fs.writeFileSync(path.join(q, "a1.json"), JSON.stringify({ id: "a1", status: "queued", createdAt: "2031-01-01", draft: "2031-01-01_000000", option: 1 }));
    const x = await import("@/app/api/x-queue/route");
    const items = (await (await x.GET(new Request("http://localhost/api/x-queue", { headers: cookie }))).json()).items;
    expect(items.map((i: { id: string }) => i.id)).toEqual(["a1"]);
    const main = (await (await x.GET(new Request("http://localhost/api/x-queue"))).json()).items;
    expect(main.some((i: { id: string }) => i.id === "a1")).toBe(false);
    const post = await x.POST(new Request("http://localhost/api/x-queue", { method: "POST", headers: cookie, body: JSON.stringify({ action: "check" }) }));
    expect(post.status).toBe(409);
    const li = await import("@/app/api/linkedin/route");
    expect((await li.POST(new Request("http://localhost/api/linkedin", { method: "POST", headers: cookie, body: "{}" }))).status).toBe(409);
    expect(spawnCalls).toHaveLength(0);
  });
});

describe("plan-review fixes", () => {
  it("a corrupt registry is kept aside before the first write, and the main project stays in the file", async () => {
    writeRegistry("{ broken,");
    const { POST } = await import("@/app/api/brands/route");
    expect((await POST(req("POST", { id: "acme", name: "Acme", kind: "product" }))).status).toBe(200);
    const aside = fs.readdirSync(path.join(home, ".shippost")).filter((f) => f.startsWith("brands.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(home, ".shippost", aside[0]), "utf8")).toBe("{ broken,");
    expect(JSON.parse(fs.readFileSync(brandsJson(), "utf8")).brands.map((b: { id: string }) => b.id)).toEqual(["test-brand", "acme"]);
  });

  it("a registry without the main project gets it back on the next write", async () => {
    writeRegistry({ brands: [{ id: "acme", name: "Acme" }] });
    const { POST } = await import("@/app/api/brands/route");
    await POST(req("POST", { id: "beta", name: "Beta", kind: "personal" }));
    const j = JSON.parse(fs.readFileSync(brandsJson(), "utf8"));
    expect(j.default).toBe("test-brand");
    expect(j.brands.map((b: { id: string }) => b.id)).toEqual(["test-brand", "acme", "beta"]);
  });

  it("a queued item blocks DELETE whatever its file name or other fields", async () => {
    writeRegistry({ default: "test-brand", brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme" }] });
    const q = path.join(drafts, "brands", "acme", "reddit", ".queue");
    fs.mkdirSync(q, { recursive: true });
    fs.writeFileSync(path.join(q, "odd.name.json"), JSON.stringify({ status: "queued" }));
    const { DELETE } = await import("@/app/api/brands/route");
    expect((await DELETE(req("DELETE", undefined, { query: "?id=acme" }))).status).toBe(409);
  });

  it("the main project's LinkedIn line reads its browser session, and other routes refuse another project", async () => {
    fs.mkdirSync(path.join(home, ".shippost", "linkedin-profile"), { recursive: true });
    const { GET } = await import("@/app/api/brands/route");
    expect((await (await GET(req("GET"))).json()).brands[0].accounts.linkedin.status).toBe("unchecked");
    writeRegistry({ brands: [{ id: "test-brand", name: "Test Brand" }, { id: "acme", name: "Acme" }] });
    const idea = await import("@/app/api/idea/route");
    const res = await idea.POST(new Request("http://localhost/api/idea", { method: "POST", headers: { cookie: "shippost-brand=acme" }, body: "{}" }));
    expect(res.status).toBe(409);
  });
});
