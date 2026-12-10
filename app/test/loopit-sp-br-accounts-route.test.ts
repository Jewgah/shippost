import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-BR): GET /api/brands lists the projects with one status per social
// (linkedin, x, facebook, instagram, reddit): "connected" after a successful check, "unchecked"
// when the keys file is present, "missing" when it is not. Public identifiers are returned, key
// VALUES never: not in any response, not in any log line. The default brand still reads
// ~/.shippost/x-keys.json. HOME is a temp dir: the real keys are never read. Nothing is spawned.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; POST?: Handler; PATCH?: Handler; DELETE?: Handler };
type Account = { status?: string; handle?: string; [k: string]: unknown };
type BrandOut = { id: string; name: string; kind?: string; accounts?: Record<string, Account> };

const spawned: string[] = [];
const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const stub = (name: string) => (...args: unknown[]) => {
    spawned.push(`${name} ${JSON.stringify(args.slice(0, 2))}`);
    return fakeChild();
  };
  const over = { spawn: stub("spawn"), fork: stub("fork"), exec: stub("exec"), execFile: stub("execFile"), execSync: stub("execSync"), spawnSync: stub("spawnSync"), execFileSync: stub("execFileSync") };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const SECRETS = {
  apiKey: "sp-br-api-key-NEVER-IN-A-RESPONSE",
  apiSecret: "sp-br-api-secret-NEVER-IN-A-RESPONSE",
  accessToken: "sp-br-access-token-NEVER-IN-A-RESPONSE",
  accessSecret: "sp-br-access-secret-NEVER-IN-A-RESPONSE",
};
const DEFAULT_SECRETS = {
  apiKey: "sp-br-default-key-NEVER-IN-A-RESPONSE",
  apiSecret: "sp-br-default-secret-NEVER-IN-A-RESPONSE",
  accessToken: "sp-br-default-token-NEVER-IN-A-RESPONSE",
  accessSecret: "sp-br-default-asecret-NEVER-IN-A-RESPONSE",
};
const ALL_SECRETS = [...Object.values(SECRETS), ...Object.values(DEFAULT_SECRETS)];
const SOCIALS = ["linkedin", "x", "facebook", "instagram", "reddit"];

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
    return {}; // no route yet: every call answers 404, like a missing endpoint
  }
}
const get = async () => {
  const { GET } = await route();
  if (!GET) return new Response(JSON.stringify({ error: "no such route" }), { status: 404 });
  return GET(new Request("http://localhost:3030/api/brands", { method: "GET", headers: { "sec-fetch-site": "same-origin" } }));
};
const shippost = () => path.join(home, ".shippost");
function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
  tick += 10;
  const t = new Date(Date.now() + tick * 1000);
  fs.utimesSync(file, t, t);
}

let logged: string[] = [];
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-br-acc-"));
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
  fs.rmSync(shippost(), { recursive: true, force: true });
  spawned.length = 0;
  logged = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
});

afterAll(() => {
  vi.restoreAllMocks();
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function expectNoSecret(where: string, text: string) {
  for (const s of ALL_SECRETS) expect(text.includes(s), `${where} leaked a key value`).toBe(false);
}

describe("SP-BR GET /api/brands: account status, never key values", () => {
  it("a product brand: x keys present is unchecked, facebook without keys is missing, public ids returned", async () => {
    writeJson(path.join(shippost(), "brands.json"), {
      brands: [
        { id: "me", name: "Me", kind: "personal", siteUrl: "https://example.com", repos: [], accounts: {} },
        {
          id: "acme",
          name: "Acme",
          kind: "product",
          siteUrl: "https://acme.example",
          repos: [],
          accounts: {
            x: { handle: "acme_x", keysFile: "~/.shippost/keys/acme/x.json" },
            facebook: { pageId: "100000000000001", keysFile: "~/.shippost/keys/acme/facebook.json" },
          },
        },
      ],
    });
    writeJson(path.join(shippost(), "keys", "acme", "x.json"), SECRETS);

    const res = await get();
    expect(res.status, "GET /api/brands must answer 200").toBe(200);
    const text = await res.text();
    expectNoSecret("GET /api/brands", text);
    const body = JSON.parse(text) as { brands: BrandOut[] };
    const acme = body.brands.find((b) => b.id === "acme");
    expect(acme, "brand acme must be listed").toBeTruthy();
    expect(acme!.kind).toBe("product");
    for (const s of SOCIALS) expect(acme!.accounts?.[s]?.status, `acme must report a status for ${s}`).toMatch(/^(connected|unchecked|missing)$/);
    expect(acme!.accounts!.x.status, "x keys file present, never checked").toBe("unchecked");
    expect(acme!.accounts!.x.handle, "the public handle is returned").toBe("acme_x");
    expect(acme!.accounts!.facebook.status, "facebook has no keys file").toBe("missing");
    expect(acme!.accounts!.reddit.status, "reddit is not in the registry").toBe("missing");
    expectNoSecret("console output", logged.join("\n"));
    expectNoSecret("brands.json", fs.readFileSync(path.join(shippost(), "brands.json"), "utf8"));
    expect(spawned, "listing must not start any process").toEqual([]);
  });

  it("no registry: the default brand still reads ~/.shippost/x-keys.json, and its values never leave", async () => {
    // Negative state first: no keys anywhere, x is missing.
    let res = await get();
    expect(res.status, "GET /api/brands must answer 200").toBe(200);
    let body = (await res.json()) as { brands: BrandOut[] };
    expect(body.brands.length, "no registry: exactly one default brand").toBe(1);
    expect(body.brands[0].name).toBe("Main Co");
    expect(body.brands[0].accounts?.x?.status, "no x-keys.json yet").toBe("missing");

    writeJson(path.join(shippost(), "x-keys.json"), DEFAULT_SECRETS);
    res = await get();
    const text = await res.text();
    expectNoSecret("GET /api/brands (default brand)", text);
    body = JSON.parse(text) as { brands: BrandOut[] };
    expect(body.brands[0].accounts?.x?.status, "the default brand's x reads ~/.shippost/x-keys.json").toBe("unchecked");
    expectNoSecret("console output", logged.join("\n"));
    expect(fs.existsSync(path.join(shippost(), "brands.json")), "a GET must not create the registry").toBe(false);
  });
});
