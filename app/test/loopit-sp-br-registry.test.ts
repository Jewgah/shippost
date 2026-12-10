import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-BR): the project ("brand") registry and its path layout.
// The registry is ~/.shippost/brands.json (HOME is a temp dir here, never the real one).
// Absent or corrupt: ONE brand built from config.brand, laid out exactly as today.
// A non-default brand lives under <draftsDir>/brands/<id>/<channel>/, and an id that is not
// [a-z0-9-]{1,40} never becomes a listed brand nor a path outside the drafts dir.

type Paths = { dir: string; picks: string; rejects: string; corpus: string; result: string };
type ChannelMod = { channelPaths: (channel: string, brand?: string) => Paths };
type Brand = { id: string; name: string; kind: string; siteUrl?: string; repos?: string[]; accounts?: Record<string, unknown> };
type BrandsMod = { listBrands?: () => Brand[] | Promise<Brand[]> };

let tmp: string;
let home: string;
let drafts: string;
let reg: string;
let tick = 0;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;

// A variable specifier: the module does not exist before the task, and the typecheck must not care.
const BRANDS_SPEC = "@/lib/brands";
async function brands(): Promise<Brand[] | null> {
  let mod: BrandsMod;
  try {
    mod = (await import(/* @vite-ignore */ BRANDS_SPEC)) as BrandsMod;
  } catch {
    return null;
  }
  return typeof mod.listBrands === "function" ? await mod.listBrands() : null;
}
const channel = async () => (await import("@/lib/channel")) as unknown as ChannelMod;

/** Write the registry with a distinct mtime each time, so an mtime cache cannot hide a change. */
function writeReg(content: string) {
  fs.mkdirSync(path.dirname(reg), { recursive: true });
  fs.writeFileSync(reg, content);
  tick += 10;
  const t = new Date(Date.now() + tick * 1000);
  fs.utimesSync(reg, t, t);
}

const REGISTRY = {
  brands: [
    { id: "me", name: "Me", kind: "personal", siteUrl: "https://example.com", repos: [], accounts: {} },
    {
      id: "acme",
      name: "Acme",
      kind: "product",
      siteUrl: "https://acme.example",
      repos: [],
      accounts: { x: { handle: "acme_x", keysFile: "~/.shippost/keys/acme/x.json" } },
    },
    { id: "acme", name: "Acme duplicate", kind: "product", siteUrl: "", repos: [], accounts: {} },
    { id: "Bad_ID", name: "Bad", kind: "product", siteUrl: "", repos: [], accounts: {} },
    { id: "../evil", name: "Evil", kind: "product", siteUrl: "", repos: [], accounts: {} },
    { id: "a".repeat(41), name: "Too long", kind: "product", siteUrl: "", repos: [], accounts: {} },
  ],
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-br-reg-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  process.env.HOME = home; // ~/.shippost resolves into the temp dir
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
  reg = path.join(home, ".shippost", "brands.json");
});

beforeEach(() => fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true }));

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ID_RE = /^[a-z0-9-]{1,40}$/;

async function expectSingleDefault(label: string) {
  const list = await brands();
  expect(list, `${label}: listBrands() must exist and return the brands`).not.toBeNull();
  expect(list!.length, `${label}: exactly one default brand expected`).toBe(1);
  const only = list![0];
  expect(only.name, `${label}: the default brand is built from config.brand`).toBe("Main Co");
  expect(only.id).toMatch(ID_RE);
  const { channelPaths } = await channel();
  // The default brand keeps today's layout: LinkedIn in the drafts root, X in x/.
  expect(channelPaths("linkedin", only.id).dir, `${label}: default brand LinkedIn dir must stay the drafts root`).toBe(drafts);
  expect(channelPaths("x", only.id).dir, `${label}: default brand X dir must stay x/`).toBe(path.join(drafts, "x"));
  expect(channelPaths("linkedin").dir).toBe(drafts);
  expect(channelPaths("x").dir).toBe(path.join(drafts, "x"));
}

describe("SP-BR brand registry and paths", () => {
  it("no registry: one brand from config.brand, today's layout", async () => {
    await expectSingleDefault("absent registry");
  });

  it("corrupt registry: still one default brand, today's layout", async () => {
    writeReg("{ this is not json");
    await expectSingleDefault("corrupt registry");
  });

  it("a registry lists its valid brands once, and a non-default brand lives under brands/<id>/<channel>/", async () => {
    writeReg(JSON.stringify(REGISTRY));
    const list = await brands();
    expect(list, "listBrands() must exist and return the brands").not.toBeNull();
    const ids = list!.map((b) => b.id);
    expect(ids, "registry brands must be listed").toEqual(expect.arrayContaining(["me", "acme"]));
    expect(ids.filter((i) => i === "acme").length, "a repeated id must be listed once").toBe(1);
    for (const id of ids) expect(id, "an invalid id must never be listed").toMatch(ID_RE);
    const acme = list!.find((b) => b.id === "acme")!;
    expect(acme.kind).toBe("product");
    expect(acme.name).toBe("Acme");

    const { channelPaths } = await channel();
    for (const ch of ["linkedin", "x"]) {
      const p = channelPaths(ch, "acme");
      const want = path.join(drafts, "brands", "acme", ch);
      expect(p.dir, `non-default brand ${ch} dir must be brands/acme/${ch}`).toBe(want);
      for (const k of ["picks", "rejects", "corpus", "result"] as const) {
        expect(path.dirname(p[k]), `brand acme ${ch} ${k} must live in its own dir`).toBe(want);
      }
    }
    // Callers that pass no brand keep today's layout.
    expect(channelPaths("linkedin").dir).toBe(drafts);
    expect(channelPaths("x").dir).toBe(path.join(drafts, "x"));
  });

  it("an id that is not [a-z0-9-]{1,40} never resolves outside the drafts dir", async () => {
    writeReg(JSON.stringify(REGISTRY));
    const { channelPaths } = await channel();
    // Positive control: a valid brand id resolves under brands/ (fails if the brand argument is ignored).
    expect(channelPaths("x", "acme").dir, "valid id must resolve under brands/acme/x").toBe(path.join(drafts, "brands", "acme", "x"));
    for (const bad of ["../evil", "../../etc", "Bad_ID", "a/b", "a".repeat(41)]) {
      let dir: string | null = null;
      try {
        dir = channelPaths("x", bad).dir;
      } catch {
        dir = null; // refusing is fine
      }
      if (dir !== null) {
        const rel = path.relative(drafts, path.resolve(dir));
        expect(rel.startsWith("..") || path.isAbsolute(rel), `id ${bad} escaped the drafts dir: ${dir}`).toBe(false);
        expect(dir.includes(".."), `id ${bad} left a .. in the path: ${dir}`).toBe(false);
        expect(dir.includes(bad), `invalid id ${bad} was used as a folder: ${dir}`).toBe(false);
      }
    }
  });
});
