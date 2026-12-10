import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-BR): adding, renaming and removing a project through /api/brands.
// POST {id, name, kind} adds, PATCH {id, name} renames, DELETE ?id= removes. An id is
// [a-z0-9-]{1,40} and unique; a cross-site call is refused; a brand that still has a queued item
// cannot be removed. Adding the first project when no registry exists keeps today's brand, still
// laid out in the drafts root (no migration). HOME is a temp dir: the real ~/.shippost is never touched.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler; PATCH?: Handler; DELETE?: Handler };
type BrandOut = { id: string; name: string; kind?: string };
type ChannelMod = { channelPaths: (channel: string, brand?: string) => { dir: string } };

vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
  const over = { spawn: fakeChild, fork: fakeChild, exec: fakeChild, execFile: fakeChild };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

let tmp: string;
let home: string;
let drafts: string;
let tick = 0;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;

const ROUTE_SPEC = "@/app/api/brands/route";
async function route(): Promise<Mod> {
  try {
    return (await import(/* @vite-ignore */ ROUTE_SPEC)) as Mod;
  } catch {
    return {};
  }
}
const missing = () => new Response(JSON.stringify({ error: "no such route" }), { status: 404 });
async function call(method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown, qs = "", site = "same-origin"): Promise<Response> {
  const h = (await route())[method];
  if (!h) return missing();
  return h(
    new Request(`http://localhost:3030/api/brands${qs}`, {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": site },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  );
}
async function listed(): Promise<BrandOut[]> {
  const res = await call("GET");
  expect(res.status, "GET /api/brands must answer 200").toBe(200);
  return ((await res.json()) as { brands: BrandOut[] }).brands;
}
const reg = () => path.join(home, ".shippost", "brands.json");
function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
  tick += 10;
  const t = new Date(Date.now() + tick * 1000);
  fs.utimesSync(file, t, t);
}
const is2xx = (r: Response) => r.status >= 200 && r.status < 300;
const is4xx = (r: Response) => r.status >= 400 && r.status < 500;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-br-mng-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main Co", siteUrl: "https://main.example" },
      output: { draftsDir: drafts, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});

beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(path.join(drafts, "brands"), { recursive: true, force: true });
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-BR /api/brands: add, rename, remove", () => {
  it("adding the first project keeps today's brand in the drafts root, and a valid id is added once", async () => {
    const add = await call("POST", { id: "acme-two", name: "Acme Two", kind: "product" });
    expect(is2xx(add), `POST a valid new project must succeed, got ${add.status}`).toBe(true);
    let list = await listed();
    expect(list.map((b) => b.id), "the new project must be listed").toContain("acme-two");
    const main = list.find((b) => b.name === "Main Co");
    expect(main, "adding a project must keep today's brand (built from config.brand)").toBeTruthy();
    expect(list.length).toBe(2);
    const { channelPaths } = (await import("@/lib/channel")) as unknown as ChannelMod;
    expect(channelPaths("linkedin", main!.id).dir, "today's brand must stay in the drafts root").toBe(drafts);
    expect(channelPaths("x", main!.id).dir).toBe(path.join(drafts, "x"));

    const dup = await call("POST", { id: "acme-two", name: "Again", kind: "product" });
    expect(is4xx(dup), `a repeated id must be refused, got ${dup.status}`).toBe(true);
    list = await listed();
    expect(list.filter((b) => b.id === "acme-two").length, "a repeated id must not be added twice").toBe(1);
    expect(list.find((b) => b.id === "acme-two")!.name).toBe("Acme Two");

    const ren = await call("PATCH", { id: "acme-two", name: "Acme Renamed" });
    expect(is2xx(ren), `PATCH rename must succeed, got ${ren.status}`).toBe(true);
    list = await listed();
    expect(list.find((b) => b.id === "acme-two")?.name, "rename must persist").toBe("Acme Renamed");
  });

  it("an id outside [a-z0-9-]{1,40} and a cross-site call are refused, nothing written", async () => {
    // Positive control: a good id is accepted, so the refusals below are not a missing route.
    const ok = await call("POST", { id: "acme", name: "Acme", kind: "product" });
    expect(is2xx(ok), `POST a valid project must succeed, got ${ok.status}`).toBe(true);
    const before = fs.readFileSync(reg(), "utf8");
    for (const id of ["Acme", "acme_x", "../evil", "a b", "", "a".repeat(41)]) {
      const r = await call("POST", { id, name: "Bad", kind: "product" });
      expect(r.status, `id ${JSON.stringify(id)} must be refused with 400`).toBe(400);
    }
    const cross = await call("POST", { id: "cross-site", name: "Cross", kind: "product" }, "", "cross-site");
    expect(cross.status, "a cross-site POST must be refused").toBe(403);
    const crossDel = await call("DELETE", undefined, "?id=acme", "cross-site");
    expect(crossDel.status, "a cross-site DELETE must be refused").toBe(403);
    expect(fs.readFileSync(reg(), "utf8"), "refused calls must not change the registry").toBe(before);
    const ids = (await listed()).map((b) => b.id);
    expect(ids).toContain("acme");
    expect(ids).not.toContain("cross-site");
  });

  it("a project with a queued item cannot be removed; one without can", async () => {
    writeJson(reg(), {
      brands: [
        { id: "me", name: "Me", kind: "personal", siteUrl: "", repos: [], accounts: {} },
        { id: "acme", name: "Acme", kind: "product", siteUrl: "", repos: [], accounts: {} },
        { id: "spare", name: "Spare", kind: "product", siteUrl: "", repos: [], accounts: {} },
      ],
    });
    // A queued X item of brand acme, in its own channel folder.
    const q = path.join(drafts, "brands", "acme", "x", ".queue");
    fs.mkdirSync(q, { recursive: true });
    fs.writeFileSync(
      path.join(q, "2031-03-02_120000-1.json"),
      JSON.stringify({ id: "2031-03-02_120000-1", channel: "x", draft: "2031-03-02_120000", option: 1, topic: "t", mode: "personal", text: "queued", repost: "", status: "queued", createdAt: "2031-03-02T12:00:00.000Z" })
    );

    const blocked = await call("DELETE", undefined, "?id=acme");
    expect(is4xx(blocked), `removing a project with a queued item must be refused, got ${blocked.status}`).toBe(true);
    expect((await listed()).map((b) => b.id), "acme must still be listed").toContain("acme");

    const okDel = await call("DELETE", undefined, "?id=spare");
    expect(is2xx(okDel), `removing a project with no queued item must succeed, got ${okDel.status}`).toBe(true);
    const ids = (await listed()).map((b) => b.id);
    expect(ids, "spare must be gone").not.toContain("spare");
    expect(ids).toContain("acme");
    expect(fs.existsSync(path.join(q, "2031-03-02_120000-1.json")), "the queued item must be untouched").toBe(true);
  });
});
