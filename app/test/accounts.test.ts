import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// SP-ACC: every social account of every project, editable through PATCH /api/brands, shown in the
// All accounts table; a project whose socials someone else runs (`managedBy`) is never queued.
// Temp HOME and config: never ~/.shippost. Child processes are stubbed: nothing is spawned.
(globalThis as { React?: typeof React }).React = React;

const spawned: string[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const fake = () => ({ unref() {}, on() { return this; }, once() { return this; }, kill() {}, pid: 0, stdout: null, stderr: null });
  const stub = (cmd: unknown) => {
    spawned.push(String(cmd));
    return fake();
  };
  const over = { spawn: stub, fork: stub, exec: stub, execFile: stub };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

let tmp: string;
let home: string;
let drafts: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const brandsJson = () => path.join(home, ".shippost", "brands.json");
const bytes = () => fs.readFileSync(brandsJson());
const stored = () => JSON.parse(fs.readFileSync(brandsJson(), "utf8"));
const FB = "2031-06-01_100000";

const REGISTRY = {
  default: "main",
  brands: [
    { id: "main", name: "Main", kind: "portfolio", siteUrl: "", repos: [], accounts: { reddit: { username: "acme-person", created: true } } },
    { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], accounts: { x: { handle: "acme", keysFile: "/stored/x.json" } } },
    { id: "acme-fam", name: "Acme Family", kind: "product", siteUrl: "", repos: [], managedBy: "father", accounts: {} },
  ],
};
const writeRegistry = (data: unknown = REGISTRY) => {
  fs.mkdirSync(path.dirname(brandsJson()), { recursive: true });
  fs.writeFileSync(brandsJson(), JSON.stringify(data, null, 2));
};

const req = (url: string, method: string, body?: unknown, h: Record<string, string> = {}) =>
  new Request(`http://localhost:3030${url}`, {
    method,
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...h },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const brands = () => import("@/app/api/brands/route");
const patch = async (body: unknown, h?: Record<string, string>) => (await brands()).PATCH(req("/api/brands", "PATCH", body, h));

let logged: string[] = [];
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-acc-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "Author T" }, brand: { name: "Main", siteUrl: "https://main.example.com" }, output: { draftsDir: drafts }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
});
beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(path.join(drafts, "brands"), { recursive: true, force: true });
  spawned.length = 0;
  logged = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      logged.push(a.map(String).join(" "));
    });
  }
});
afterAll(() => {
  vi.restoreAllMocks();
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("registry: the new account fields", () => {
  it("parse keeps url, loginEmail, created and sharedFrom, drops a non-http url and a non-boolean created", async () => {
    const { parseRegistry } = await import("@/lib/brands");
    const reg = parseRegistry(
      JSON.stringify({
        brands: [
          {
            id: "acme",
            name: "Acme",
            managedBy: " father ",
            accounts: {
              facebook: { pageId: "123", url: "https://facebook.com/acme", loginEmail: "acme@example.com", created: true, sharedFrom: "main" },
              x: { url: "javascript:alert(1)", created: "yes", sharedFrom: "../evil" },
            },
          },
        ],
      })
    );
    const b = reg!.brands[0];
    expect(b.managedBy).toBe("father");
    expect(b.accounts.facebook).toEqual({ pageId: "123", url: "https://facebook.com/acme", loginEmail: "acme@example.com", created: true, sharedFrom: "main" });
    expect(b.accounts.x).toEqual({});
  });

  it("statusOf tells no account, created without keys, and keys apart", async () => {
    const { statusOf, keysPresent } = await import("@/lib/brands");
    expect(["missing", "created", "unchecked", "connected"].map((s) => keysPresent(s as never))).toEqual([false, false, true, true]);
    expect(statusOf(null, undefined)).toBe("missing");
    expect(statusOf(null, undefined, true)).toBe("created");
    expect(statusOf(10, undefined, true)).toBe("unchecked");
    expect(statusOf(10, { ok: true, at: 20 }, true)).toBe("connected");
  });
});

describe("PATCH /api/brands {id, channel, account}", () => {
  it("writes the fields, keeps them across a rename and another social's write, and GET shows them with status created", async () => {
    writeRegistry();
    const fields = { pageId: "987", url: "https://facebook.com/acme", loginEmail: "acme@example.com", created: true, sharedFrom: "main" };
    const res = await patch({ id: "acme", channel: "facebook", account: fields });
    expect(res.status).toBe(200);
    expect(stored().brands[1].accounts.facebook).toEqual(fields);
    expect(stored().brands[1].accounts.x.keysFile).toBe("/stored/x.json");
    expect(fs.statSync(brandsJson()).mode & 0o777, "the registry stays owner-only").toBe(0o600);

    expect((await patch({ id: "acme", name: "Acme Two" })).status).toBe(200);
    expect((await patch({ id: "acme", channel: "x", account: { handle: "acme2" } })).status).toBe(200);
    expect((await patch({ id: "main", channel: "reddit", account: { handle: "me" } })).status).toBe(200);
    const after = stored();
    expect(after.brands[1].accounts.facebook).toEqual(fields);
    expect(after.brands[1].accounts.x).toEqual({ handle: "acme2", keysFile: "/stored/x.json" });
    expect(after.brands[2].managedBy).toBe("father");

    const j = await (await (await brands()).GET(req("/api/brands", "GET"))).json();
    const acme = j.brands.find((b: { id: string }) => b.id === "acme");
    expect(acme.accounts.facebook).toMatchObject({ ...fields, status: "created" });
    expect(acme.accounts.instagram).toMatchObject({ status: "missing", created: false });
    expect(j.brands.find((b: { id: string }) => b.id === "acme-fam").managedBy).toBe("father");
    expect(logged.join("\n")).not.toContain("acme@example.com");
  });

  it("an empty string or null clears a field, created false reads not created", async () => {
    writeRegistry();
    await patch({ id: "acme", channel: "facebook", account: { pageId: "1", url: "https://example.com/a", created: true } });
    expect((await patch({ id: "acme", channel: "facebook", account: { pageId: "", url: null, created: false } })).status).toBe(200);
    expect(stored().brands[1].accounts.facebook).toBeUndefined();
    const j = await (await (await brands()).GET(req("/api/brands", "GET"))).json();
    expect(j.brands[1].accounts.facebook).toMatchObject({ status: "missing", created: false });
  });

  it("refuses bad input with brands.json byte-identical, and never stores or logs a secret", async () => {
    writeRegistry();
    const before = bytes();
    const cases: [unknown, number, Record<string, string>?][] = [
      [{ id: "nope", channel: "x", account: { handle: "a" } }, 404],
      [{ id: "acme", channel: "snapchat", account: { handle: "a" } }, 400],
      [{ id: "acme", channel: "x", account: { url: "ftp://example.com" } }, 400],
      [{ id: "acme", channel: "x", account: { url: "javascript:alert(1)" } }, 400],
      [{ id: "acme", channel: "x", account: { url: "example.com" } }, 400],
      [{ id: "acme", channel: "x", account: { loginEmail: "no-at-sign" } }, 400],
      [{ id: "acme", channel: "x", account: { keysFile: "/tmp/evil.json" } }, 400],
      [{ id: "acme", channel: "x", account: { password: "hunter2-SECRET" } }, 400],
      [{ id: "acme", channel: "x", account: { accessToken: "tok-SECRET" } }, 400],
      [{ id: "acme", channel: "x", account: { recoveryCode: "rc-SECRET" } }, 400],
      [{ id: "acme", channel: "x", account: { created: "yes" } }, 400],
      [{ id: "acme", channel: "x", account: { sharedFrom: "acme" } }, 400],
      [{ id: "acme", channel: "x", account: { sharedFrom: "no-such-project" } }, 400],
      [{ id: "acme", channel: "x", account: { url: "https://user:pw-SECRET@example.com/" } }, 400],
      [{ id: "acme", channel: "x", name: "Mixed", account: { handle: "a" } }, 400],
      [{ id: "main", managedBy: "father" }, 409],
      [{ id: "acme", channel: "x", account: { handle: "a" } }, 403, { "sec-fetch-site": "cross-site" }],
    ];
    for (const [body, status, h] of cases) {
      const res = await patch(body, h);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(await res.text()).not.toContain("SECRET");
      expect(bytes().equals(before), JSON.stringify(body)).toBe(true);
    }
    expect(logged.join("\n")).not.toContain("SECRET");
  });

  it("a cross-site GET lists the projects without any login email", async () => {
    writeRegistry();
    await patch({ id: "acme", channel: "facebook", account: { loginEmail: "acme@example.com", created: true } });
    const same = await (await (await brands()).GET(req("/api/brands", "GET"))).text();
    expect(same).toContain("acme@example.com");
    for (const site of ["cross-site", "same-site"]) {
      const cross = await (await (await brands()).GET(req("/api/brands", "GET", undefined, { "sec-fetch-site": site }))).text();
      expect(JSON.parse(cross).brands, site).toHaveLength(3);
      expect(cross, site).not.toContain("acme@example.com");
    }
  });

  it("PATCH {id, managedBy} sets and clears it", async () => {
    writeRegistry();
    expect((await patch({ id: "acme", managedBy: "father" })).status).toBe(200);
    expect(stored().brands[1].managedBy).toBe("father");
    expect((await patch({ id: "acme", managedBy: "" })).status).toBe(200);
    expect(stored().brands[1].managedBy).toBeUndefined();
  });
});

describe("a managed project is never queued", () => {
  const cookie = (id: string) => ({ cookie: `shippost-brand=${id}` });
  const draft = (brand: string) => {
    const dir = path.join(drafts, "brands", brand, "facebook");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${FB}.md`), `# drafts\n\n## Option 1 - build-in-public - the topic   (9.0/10)\n**A. Company post**\nBody.\n\n_Why it works:_ t.\n\n---\n`);
  };
  const queueFiles = (brand: string) => {
    const dir = path.join(drafts, "brands", brand, "facebook", ".queue");
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  };

  it("refuses add, approve and trigger on /api/queue, and POST on /api/x-queue and /api/linkedin, naming the manager", async () => {
    writeRegistry();
    draft("acme-fam");
    const { POST } = await import("@/app/api/queue/route");
    const add = await POST(req("/api/queue?channel=facebook", "POST", { channel: "facebook", date: FB, option: 1, text: "Hello" }, cookie("acme-fam")));
    expect(add.status).toBe(409);
    expect((await add.json()).error).toContain("father");
    expect(queueFiles("acme-fam")).toEqual([]);

    // An item queued before the project became managed is never touched.
    const qdir = path.join(drafts, "brands", "acme-fam", "facebook", ".queue");
    fs.mkdirSync(qdir, { recursive: true });
    const itemFile = path.join(qdir, `${FB}-o1-abcdef.json`);
    fs.writeFileSync(itemFile, JSON.stringify({ id: `${FB}-o1-abcdef`, channel: "facebook", draft: FB, option: 1, status: "queued", text: "Earlier" }));
    const itemBefore = fs.readFileSync(itemFile);
    for (const extra of [{ action: "approve" }, { action: "approve", approved: false }, { action: "trigger" }]) {
      const r = await POST(req("/api/queue?channel=facebook", "POST", { channel: "facebook", id: `${FB}-o1-abcdef`, ...extra }, cookie("acme-fam")));
      expect(r.status, JSON.stringify(extra)).toBe(409);
      expect((await r.json()).error).toContain("father");
    }
    expect(fs.readFileSync(itemFile).equals(itemBefore)).toBe(true);
    const x = await (await import("@/app/api/x-queue/route")).POST(req("/api/x-queue", "POST", { date: FB, option: 1, text: "Hi" }, cookie("acme-fam")));
    expect(x.status).toBe(409);
    expect((await x.json()).error).toContain("father");
    const li = await (await import("@/app/api/linkedin/route")).POST(req("/api/linkedin", "POST", { date: FB, option: 1, text: "Hi" }, cookie("acme-fam")));
    expect(li.status).toBe(409);
    expect((await li.json()).error).toContain("father");
    expect(spawned).toEqual([]);
  });

  it("an unmanaged product project still adds to its queue", async () => {
    writeRegistry();
    draft("acme");
    const { POST } = await import("@/app/api/queue/route");
    const add = await POST(req("/api/queue?channel=facebook", "POST", { channel: "facebook", date: FB, option: 1, text: "Hello" }, cookie("acme")));
    expect(add.status).toBe(200);
    expect(queueFiles("acme")).toHaveLength(1);
  });
});

describe("AccountsTable", () => {
  it("shows no account yet, created, personal account, the manager and only http(s) links", async () => {
    const { default: AccountsTable } = await import("@/components/AccountsTable");
    const line = (o: Record<string, unknown> = {}) => ({ status: "missing", created: false, ...o });
    const html = renderToStaticMarkup(
      createElement(AccountsTable, {
        projects: [
          { id: "main", name: "Main", isDefault: true, accounts: { reddit: line({ status: "created", created: true, username: "acme-person", loginEmail: "me@example.com" }) } },
          {
            id: "acme",
            name: "Acme",
            isDefault: false,
            accounts: {
              facebook: line({ status: "created", created: true, pageId: "42", url: "https://facebook.com/acme", loginEmail: "acme@example.com" }),
              x: line({ url: "javascript:alert(1)" }),
              reddit: line({ sharedFrom: "main" }),
            },
          },
          { id: "acme-fam", name: "Acme Family", isDefault: false, managedBy: "father", accounts: {} },
        ] as never,
      })
    );
    const row = (project: string, social: string) => {
      const sec = html.split("<section").find((s) => s.includes(`id="acc-${project}"`)) ?? "";
      return /<tr data-social="([a-z]+)"[^>]*>(.*?)<\/tr>/gs.exec(sec.slice(sec.indexOf(`data-social="${social}"`) - 10))?.[2] ?? "";
    };
    expect(row("acme", "facebook")).toContain("created, not connected");
    expect(row("acme", "facebook")).toContain('href="https://facebook.com/acme"');
    expect(row("acme", "facebook")).toContain("acme@example.com");
    expect(row("acme", "instagram")).toContain("no account yet");
    expect(html).not.toContain("javascript:");
    expect(row("acme", "reddit")).toContain("personal account");
    expect(row("acme", "reddit")).toContain("u/acme-person");
    expect(html).toContain("managed by father");
    expect(row("acme-fam", "linkedin")).toContain("no account yet");
  });
});
