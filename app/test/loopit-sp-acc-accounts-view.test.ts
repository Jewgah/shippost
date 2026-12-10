import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-ACC): GET /api/brands is what the All accounts table reads. It lists
// every project (a project run by someone else, `managedBy`, included and named) with all five
// socials, and each social carries its public ids, url, login email, created, sharedFrom and a
// status that tells three states apart: no account yet, created but not connected, connected.
// The new fields, hand-written in brands.json, survive the next registry write. A cross-site GET
// never carries the login email. HOME is a temp dir: the real ~/.shippost is never read.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; PATCH?: Handler };
type Acc = Record<string, unknown> & { status?: string };
type BrandOut = { id: string; name: string; managedBy?: string; accounts: Record<string, Acc> };
type StoredBrand = { id: string; managedBy?: string; accounts?: Record<string, Record<string, unknown>> };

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

const SOCIALS = ["linkedin", "x", "facebook", "instagram", "reddit"];
const EMAIL = "acme-social@example.com";
const DAD_EMAIL = "dadco@example.com";

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const shippost = () => path.join(home, ".shippost");
const regFile = () => path.join(shippost(), "brands.json");

const ROUTE_SPEC = "@/app/api/brands/route";
const route = async () => (await import(/* @vite-ignore */ ROUTE_SPEC)) as Mod;
async function get(site = "same-origin"): Promise<Response> {
  const { GET } = await route();
  return GET!(new Request("http://localhost:3030/api/brands", { headers: { "sec-fetch-site": site } }));
}
function writeJson(file: string, o: unknown, mtime?: Date) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-acc-view-"));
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
  fs.rmSync(shippost(), { recursive: true, force: true });
  const past = new Date(Date.now() - 3600_000);
  writeJson(regFile(), {
    default: "main",
    brands: [
      {
        id: "main",
        name: "Main Co",
        kind: "portfolio",
        siteUrl: "https://example.com",
        repos: [],
        accounts: {
          x: { handle: "main_x", url: "https://x.com/main_x", created: true },
          reddit: { username: "acme_author", url: "https://www.reddit.com/user/acme_author", created: true },
        },
      },
      {
        id: "acme",
        name: "Acme",
        kind: "product",
        siteUrl: "https://acme.example.com",
        repos: [],
        accounts: {
          facebook: { pageId: "100000000000001", url: "https://www.facebook.com/acme", loginEmail: EMAIL, created: true },
          instagram: { instagramId: "17841400000000001", url: "https://www.instagram.com/acme", loginEmail: EMAIL, created: true },
          reddit: { sharedFrom: "main" },
        },
      },
      {
        id: "dadco",
        name: "Dad Co",
        kind: "product",
        siteUrl: "https://dadco.example.com",
        repos: [],
        managedBy: "father",
        accounts: { facebook: { url: "https://www.facebook.com/dadco", loginEmail: DAD_EMAIL, created: true } },
      },
    ],
  });
  // acme/instagram and main/x: keys present and a passing check made after them, i.e. connected.
  writeJson(path.join(shippost(), "keys", "acme", "instagram.json"), { token: "unused" }, past);
  writeJson(path.join(shippost(), "x-keys.json"), { apiKey: "unused" }, past);
  const at = Date.now();
  writeJson(path.join(shippost(), "account-checks.json"), {
    "acme/instagram": { ok: true, at, as: "@acme" },
    "main/x": { ok: true, at, as: "@main_x" },
  });
  spawned.length = 0;
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("SP-ACC GET /api/brands: every project, every social, three states", () => {
  it("lists every project with five socials, the new fields, and three distinct statuses", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { brands: BrandOut[] };
    expect(body.brands.map((b) => b.id).sort(), "every project, the managed one included").toEqual(["acme", "dadco", "main"]);
    for (const b of body.brands) for (const s of SOCIALS) expect(b.accounts?.[s]?.status, `${b.id}/${s} must carry a status`).toBeTruthy();

    const acme = body.brands.find((b) => b.id === "acme")!;
    const dad = body.brands.find((b) => b.id === "dadco")!;
    const main = body.brands.find((b) => b.id === "main")!;

    const none = acme.accounts.x.status; // no account entry at all
    const created = acme.accounts.facebook.status; // created, no keys
    const connected = acme.accounts.instagram.status; // created, keys, passing check
    expect(connected, "keys plus a passing check reads connected").toBe("connected");
    expect(main.accounts.x.status, "the main project's x keys plus a passing check reads connected").toBe("connected");
    expect(created, "an account created on the social without keys must read differently from no account yet").not.toBe(none);
    expect(created, "an account created without keys is not connected").not.toBe("connected");
    expect(none, "no account at all is not connected").not.toBe("connected");
    expect(dad.accounts.linkedin.status, "no account yet reads the same on every project").toBe(none);
    expect(main.accounts.facebook.status, "no account yet reads the same on every project").toBe(none);
    expect(dad.accounts.facebook.status, "created without keys reads the same on every project").toBe(created);

    expect(acme.accounts.facebook.url, "url is returned").toBe("https://www.facebook.com/acme");
    expect(acme.accounts.facebook.pageId).toBe("100000000000001");
    expect(acme.accounts.facebook.created, "created is returned").toBe(true);
    expect(acme.accounts.facebook.loginEmail, "the login email is returned to the app itself").toBe(EMAIL);
    expect(acme.accounts.reddit.sharedFrom, "sharedFrom is returned").toBe("main");
    expect(dad.managedBy, "who manages the project is returned").toBe("father");
    expect(main.managedBy ?? "", "a project the author runs has no managedBy").toBe("");
    expect(spawned, "listing starts no process").toEqual([]);
  });

  it("a cross-site GET never carries a login email", async () => {
    const res = await get("cross-site");
    const text = await res.text();
    expect(text.includes(EMAIL) || text.includes(DAD_EMAIL), "login email in a cross-site response").toBe(false);
  });

  it("managedBy, url, loginEmail, created and sharedFrom survive the next registry write", async () => {
    const { PATCH } = await route();
    const res = await PATCH!(
      new Request("http://localhost:3030/api/brands", {
        method: "PATCH",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ id: "main", name: "Main Co Renamed" }),
      })
    );
    expect(res.status, "renaming the main project answers 200").toBe(200);
    const brands = (JSON.parse(fs.readFileSync(regFile(), "utf8")) as { brands: StoredBrand[] }).brands;
    const acme = brands.find((b) => b.id === "acme")!;
    const dad = brands.find((b) => b.id === "dadco")!;
    expect(dad.managedBy, "managedBy dropped by a registry write").toBe("father");
    expect(acme.accounts?.facebook?.loginEmail, "loginEmail dropped by a registry write").toBe(EMAIL);
    expect(acme.accounts?.facebook?.url, "url dropped by a registry write").toBe("https://www.facebook.com/acme");
    expect(acme.accounts?.facebook?.created, "created dropped by a registry write").toBe(true);
    expect(acme.accounts?.reddit?.sharedFrom, "sharedFrom dropped by a registry write").toBe("main");
    expect(dad.accounts?.facebook?.loginEmail).toBe(DAD_EMAIL);
  });
});
