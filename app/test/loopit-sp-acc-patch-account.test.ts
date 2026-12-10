import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-ACC): PATCH /api/brands {id, channel, account} writes one social's
// account fields for one project (handle, pageId, instagramId, username, url, loginEmail, created,
// sharedFrom) and can clear them. An unknown project is a 404, an unknown social a 400, a url that
// is not http(s) and a loginEmail with no "@" are 400s, a field named like a secret is a 400, and
// keysFile never changes through it. A refused call leaves brands.json as it was. The login email
// never reaches a log line. HOME is a temp dir: the real ~/.shippost is never read. Nothing spawns.

type Handler = (req: Request) => Promise<Response>;
type Mod = { GET?: Handler; PATCH?: Handler };
type Entry = Record<string, unknown>;
type StoredBrand = { id: string; name?: string; accounts?: Record<string, Entry> };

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

const EMAIL = "acme-social@example.com";
const KEYS_FILE = "~/.shippost/keys/acme/facebook.json";
const SECRET_VALUES = ["acme-hunter2-NEVER-STORED", "acme-token-NEVER-STORED", "acme-recovery-NEVER-STORED"];

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const shippost = () => path.join(home, ".shippost");
const regFile = () => path.join(shippost(), "brands.json");

const ROUTE_SPEC = "@/app/api/brands/route";
const route = async () => (await import(/* @vite-ignore */ ROUTE_SPEC)) as Mod;
async function patch(body: unknown, site = "same-origin"): Promise<Response> {
  const { PATCH } = await route();
  return PATCH!(
    new Request("http://localhost:3030/api/brands", {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": site },
      body: JSON.stringify(body),
    })
  );
}
const stored = (): StoredBrand[] => (JSON.parse(fs.readFileSync(regFile(), "utf8")) as { brands: StoredBrand[] }).brands;
const acmeAcc = (ch: string): Entry => stored().find((b) => b.id === "acme")?.accounts?.[ch] ?? {};

let logged: string[] = [];
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-acc-patch-"));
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
  fs.mkdirSync(shippost(), { recursive: true });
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
            accounts: { facebook: { pageId: "100000000000001", keysFile: KEYS_FILE } },
          },
        ],
      },
      null,
      2
    )
  );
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

describe("SP-ACC PATCH /api/brands {id, channel, account}", () => {
  it("writes every account field for that project and social, keeps them across a second write, and clears them", async () => {
    let res = await patch({
      id: "acme",
      channel: "facebook",
      account: { handle: "acmeco", pageId: "100000000000002", url: "https://www.facebook.com/acme", loginEmail: EMAIL, created: true },
    });
    expect(res.status, "PATCH with an account must answer 200").toBe(200);
    let fb = acmeAcc("facebook");
    expect(fb.handle, "handle written to brands.json").toBe("acmeco");
    expect(fb.pageId, "pageId written to brands.json").toBe("100000000000002");
    expect(fb.url, "url written to brands.json").toBe("https://www.facebook.com/acme");
    expect(fb.loginEmail, "loginEmail written to brands.json").toBe(EMAIL);
    expect(fb.created, "created written to brands.json as a boolean").toBe(true);
    expect(fb.keysFile, "the stored keysFile is untouched by an account write").toBe(KEYS_FILE);
    expect(stored().find((b) => b.id === "main")?.accounts?.facebook, "another project is untouched").toBeUndefined();

    // A second write, on another social and with plain http plus the other ids: the first survives it.
    res = await patch({
      id: "acme",
      channel: "reddit",
      account: { username: "acme_reddit", url: "http://www.reddit.com/user/acme_reddit", sharedFrom: "main", created: true },
    });
    expect(res.status, "PATCH reddit with an http url and sharedFrom must answer 200").toBe(200);
    const rd = acmeAcc("reddit");
    expect(rd.username).toBe("acme_reddit");
    expect(rd.url).toBe("http://www.reddit.com/user/acme_reddit");
    expect(rd.sharedFrom, "sharedFrom written to brands.json").toBe("main");
    res = await patch({ id: "acme", channel: "instagram", account: { instagramId: "17841400000000001", created: true } });
    expect(res.status).toBe(200);
    expect(acmeAcc("instagram").instagramId).toBe("17841400000000001");
    fb = acmeAcc("facebook");
    expect(fb.loginEmail, "facebook's login email survives later writes").toBe(EMAIL);
    expect(fb.url, "facebook's url survives later writes").toBe("https://www.facebook.com/acme");
    expect(fb.created, "facebook's created survives later writes").toBe(true);

    // Clearing: an empty string or null clears a field, created false means not created.
    res = await patch({ id: "acme", channel: "facebook", account: { url: "", loginEmail: null, created: false } });
    expect(res.status, "PATCH clearing fields must answer 200").toBe(200);
    fb = acmeAcc("facebook");
    expect(fb.url ?? "", "an empty url clears it").toBe("");
    expect(fb.loginEmail ?? "", "a null loginEmail clears it").toBe("");
    expect(Boolean(fb.created), "created false reads as not created").toBe(false);
    expect(fb.keysFile, "the stored keysFile is still untouched").toBe(KEYS_FILE);

    expect(logged.join("\n").includes(EMAIL), "the login email must never reach a log line").toBe(false);
    expect(spawned, "an account write starts no process").toEqual([]);
  });

  it("refuses an unknown project (404), an unknown social (400), a bad url or email (400), leaving brands.json as it was", async () => {
    const before = fs.readFileSync(regFile(), "utf8");
    const cases: Array<[unknown, number, string]> = [
      [{ id: "nobody", channel: "facebook", account: { handle: "acmeco" } }, 404, "unknown project"],
      [{ id: "acme", channel: "myspace", account: { handle: "acmeco" } }, 400, "unknown social"],
      [{ id: "acme", channel: "facebook", account: { url: "ftp://acme.example.com/page" } }, 400, "ftp url"],
      [{ id: "acme", channel: "facebook", account: { url: "javascript:alert(1)" } }, 400, "javascript url"],
      [{ id: "acme", channel: "facebook", account: { url: "www.facebook.com/acme" } }, 400, "url with no scheme"],
      [{ id: "acme", channel: "facebook", account: { loginEmail: "acme.example.com" } }, 400, "email with no @"],
    ];
    for (const [body, status, what] of cases) {
      const res = await patch(body);
      expect(res.status, `${what} must answer ${status}`).toBe(status);
      expect(fs.readFileSync(regFile(), "utf8"), `${what}: brands.json unchanged`).toBe(before);
    }
    const cross = await patch({ id: "acme", channel: "facebook", account: { loginEmail: EMAIL } }, "cross-site");
    expect(cross.status, "a cross-site account write is refused").toBe(403);
    expect(fs.readFileSync(regFile(), "utf8")).toBe(before);
  });

  it("never writes keysFile and refuses a field named like a secret", async () => {
    const res = await patch({ id: "acme", channel: "facebook", account: { handle: "acmeco", keysFile: "/tmp/acme-elsewhere.json" } });
    expect([200, 400], "a keysFile in the account is ignored or refused").toContain(res.status);
    expect(fs.readFileSync(regFile(), "utf8").includes("/tmp/acme-elsewhere.json"), "keysFile is never writable").toBe(false);
    expect(acmeAcc("facebook").keysFile).toBe(KEYS_FILE);
    const { GET } = await route();
    const view = (await (await GET!(new Request("http://localhost:3030/api/brands", { headers: { "sec-fetch-site": "same-origin" } }))).json()) as {
      brands: Array<{ id: string; accounts: Record<string, { keysFile?: string }> }>;
    };
    expect(view.brands.find((b) => b.id === "acme")?.accounts.facebook.keysFile).not.toBe("/tmp/acme-elsewhere.json");

    const secrets: Array<Record<string, string>> = [
      { password: SECRET_VALUES[0] },
      { accessToken: SECRET_VALUES[1] },
      { recoveryCode: SECRET_VALUES[2] },
    ];
    for (const s of secrets) {
      const r = await patch({ id: "acme", channel: "facebook", account: { handle: "acmeco", ...s } });
      expect(r.status, `a field named ${Object.keys(s)[0]} must be refused with 400`).toBe(400);
    }
    const text = fs.readFileSync(regFile(), "utf8");
    for (const v of SECRET_VALUES) expect(text.includes(v), "a secret value is never stored").toBe(false);
    for (const v of SECRET_VALUES) expect(logged.join("\n").includes(v), "a secret value is never logged").toBe(false);
  });
});
