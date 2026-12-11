import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// SP-ASSIST: POST /api/assist and the "Do it with Claude" buttons on /projects. The launcher is a
// stub (node:child_process.spawn replaced): no terminal and no claude ever start. HOME and the config
// are temp files; brands.json must come out of every call byte for byte as it went in.

(globalThis as { React?: typeof React }).React = React;
vi.mock("next/navigation", () => ({ usePathname: () => "/projects", useRouter: () => ({ push() {}, refresh() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }), headers: async () => new Headers() }));

type Call = { cmd: string; args: string[]; opts: Record<string, unknown>; stdin: string; onExit?: (code: number | null) => void };
const calls: Call[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const spawn = (cmd: string, args: string[], opts: Record<string, unknown>) => {
    const call: Call = { cmd, args, opts, stdin: "" };
    calls.push(call);
    return {
      pid: 4242,
      stdin: { end(m: string) { call.stdin += m; }, write(m: string) { call.stdin += m; return true; }, on() { return this; } },
      on(ev: string, fn: (code: number | null) => void) { if (ev === "exit") call.onExit = fn; return this; },
      unref() {},
    };
  };
  return { ...actual, spawn, default: { ...(actual.default as object), spawn } };
});

const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
let home: string;
const regFile = () => path.join(home, ".shippost", "brands.json");
const lockFile = (id: string) => path.join(home, ".shippost", "assist", `${id}.lock`);

const REGISTRY = {
  default: "acme",
  brands: [
    { id: "acme", name: "Acme", kind: "portfolio", siteUrl: "https://acme.example", repos: [], accounts: { x: { handle: "@acme", created: true, loginEmail: "owner@acme.example" } } },
    {
      id: "acme-app",
      name: "Acme App",
      kind: "product",
      siteUrl: "https://app.acme.example",
      repos: [],
      accounts: { instagram: { handle: "@acmeapp", created: true, loginEmail: "app@acme.example", password: "hunter2" }, tiktok: { handle: "acme.app", created: true } },
      notPlanned: ["linkedin"],
    },
    { id: "acme-partner", name: "Acme Partner", kind: "product", siteUrl: "", repos: [], accounts: {}, managedBy: "a partner" },
  ],
};

beforeEach(() => {
  calls.length = 0;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "assist-route-"));
  process.env.HOME = home;
  const cfg = path.join(home, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ brand: { name: "Acme" }, output: { draftsDir: path.join(home, "drafts") }, app: { port: 3030 } }));
  process.env.SHIPPOST_CONFIG = cfg;
  fs.mkdirSync(path.join(home, ".shippost", "keys", "acme-app"), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "keys", "acme-app", "facebook.json"), JSON.stringify({ token: "SECRET-KEY-VALUE" }));
  fs.writeFileSync(regFile(), JSON.stringify(REGISTRY, null, 2));
});
afterAll(() => {
  process.env.HOME = savedHome;
  if (savedCfg === undefined) delete process.env.SHIPPOST_CONFIG;
  else process.env.SHIPPOST_CONFIG = savedCfg;
});

async function post(body: unknown, site: string | null = "same-origin", host?: string): Promise<Response> {
  const { POST } = await import("@/app/api/assist/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (site) headers["sec-fetch-site"] = site;
  if (host) headers.host = host;
  return POST(new Request("http://localhost:3030/api/assist", { method: "POST", headers, body: JSON.stringify(body) }));
}

describe("POST /api/assist", () => {
  it("starts the launcher once with the message on stdin, and writes nothing to the registry", async () => {
    const before = fs.readFileSync(regFile(), "utf8");
    const r = await post({ id: "acme-app", job: "create-account", channel: "x" });
    expect(r.status).toBe(200);
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.args.some((a) => a.endsWith(path.join("app", "scripts", "assist-launch.mjs")))).toBe(true);
    expect(c.args).toEqual(expect.arrayContaining(["--project", "acme-app", "--lock", lockFile("acme-app")]));
    expect(c.stdin).toContain("Project: Acme App (id acme-app)");
    expect(c.stdin).toContain("Site: https://app.acme.example");
    expect(c.stdin).toContain("Create the missing X account");
    expect(c.stdin).toContain("loginEmail app@acme.example");
    expect(c.stdin).toContain("PATCH http://localhost:3030/api/brands");
    expect(c.stdin).toContain("Never enter a card number or any payment detail");
    expect(c.stdin).not.toContain("owner@acme.example");
    expect(c.stdin).not.toContain("hunter2");
    expect(c.stdin).not.toContain("SECRET-KEY-VALUE");
    // The message is never on the command line.
    expect(c.args.join(" ")).not.toContain("Acme App");
    expect(fs.readFileSync(regFile(), "utf8")).toBe(before);
  });

  it("points the write-back at the port the page was opened on", async () => {
    expect((await post({ id: "acme-app", job: "campaign" }, "same-origin", "127.0.0.1:3099")).status).toBe(200);
    expect(calls[0].stdin).toContain("PATCH http://localhost:3099/api/brands");
  });

  it("answers 409 while the same project's session holds the lock, even after the launcher exited; another project still starts", async () => {
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(200);
    calls[0].onExit?.(0); // the real launcher returns as soon as the window is open
    const again = await post({ id: "acme-app", job: "create-account", channel: "x" });
    expect(again.status).toBe(409);
    expect(calls).toHaveLength(1);
    expect((await post({ id: "acme", job: "campaign" })).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("takes a lock back when it went stale or its session's shell is gone", async () => {
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(200);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(lockFile("acme-app"), old, old);
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(200);
    // A session that claimed the lock with a pid that no longer runs.
    const token = fs.readFileSync(lockFile("acme-app"), "utf8").split("\n")[0];
    fs.writeFileSync(lockFile("acme-app"), `${token}\n999999\n`);
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(200);
    // A live holder (this test's own pid) keeps it.
    fs.writeFileSync(lockFile("acme-app"), `${token}\n${process.pid}\n`);
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(409);
    expect(calls).toHaveLength(3);
  });

  it("drops the lock when the launcher fails, so the next click can retry", async () => {
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(200);
    calls[0].onExit?.(1);
    expect(fs.existsSync(lockFile("acme-app"))).toBe(false);
    expect((await post({ id: "acme-app", job: "campaign" })).status).toBe(200);
  });

  it("refuses cross-site, same-site and header-less requests, a managed project and a not-planned social, starting nothing", async () => {
    expect((await post({ id: "acme-app", job: "campaign" }, "cross-site")).status).toBe(403);
    expect((await post({ id: "acme-app", job: "campaign" }, "same-site")).status).toBe(403);
    expect((await post({ id: "acme-app", job: "campaign" }, null)).status).toBe(403);
    const m = await post({ id: "acme-partner", job: "campaign" });
    expect(m.status).toBe(409);
    expect((await m.json()).error).toMatch(/managed by a partner/);
    const np = await post({ id: "acme-app", job: "create-account", channel: "linkedin" });
    expect(np.status).toBe(409);
    expect((await np.json()).error).toMatch(/not planned/);
    expect((await post({ id: "acme-app", job: "create-account", channel: "instagram" })).status).toBe(409); // already created
    expect((await post({ id: "acme-app", job: "connect-keys", channel: "facebook" })).status).toBe(409); // keys file present
    expect((await post({ id: "acme-app", job: "connect-keys", channel: "x" })).status).toBe(409); // no account yet
    const tt = await post({ id: "acme-app", job: "connect-keys", channel: "tiktok" });
    expect(tt.status).toBe(409); // posted by hand: no keys, ever
    expect((await tt.json()).error).toMatch(/TikTok is posted by hand/);
    expect((await post({ id: "acme-app", job: "create-account", channel: "facebook" })).status).toBe(409); // keys file = an account, as on the card
    expect((await post({ id: "acme-app", job: "campaign" }, "same-origin", "acme.attacker.example:3030")).status).toBe(403); // DNS rebinding
    expect((await post({ id: "acme-app", job: "create-account" })).status).toBe(400);
    expect((await post({ id: "acme-app", job: "post-something" })).status).toBe(400);
    expect((await post({ id: "nope", job: "campaign" })).status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(lockFile("acme-app"))).toBe(false);
  });
});

async function renderPage(): Promise<string> {
  const mod = (await import("@/app/projects/page")) as { default: React.ComponentType };
  const { prelude } = await prerender(createElement(mod.default));
  const reader = prelude.getReader();
  const dec = new TextDecoder();
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += dec.decode(value, { stream: true });
  }
  return html + dec.decode();
}

const section = (html: string, id: string) => {
  const start = html.indexOf(`data-project="${id}"`);
  const end = html.indexOf("</section>", start);
  return html.slice(start, end);
};
const line = (card: string, ch: string) => {
  const start = card.indexOf(`data-social="${ch}"`);
  return card.slice(start, card.indexOf("</li>", start));
};

describe("/projects: Do it with Claude", () => {
  it("puts the button on each own card and each no-account line, never on a managed card or a not-planned line, and starts nothing", async () => {
    const before = fs.readFileSync(regFile(), "utf8");
    const html = await renderPage();
    const app = section(html, "acme-app");
    expect(app.replace(/<ul[\s\S]*<\/ul>/, "")).toContain(">Do it with Claude</button>");
    expect(line(app, "x")).toContain(">Do it with Claude</button>"); // no account yet
    expect(line(app, "reddit")).toContain(">Do it with Claude</button>");
    expect(line(app, "facebook")).not.toContain("Do it with Claude"); // keys present: Check in Settings, no Claude job
    expect(line(app, "linkedin")).not.toContain("Do it with Claude");
    expect(line(app, "linkedin")).toContain("plan it");
    const partner = section(html, "acme-partner");
    expect(partner).not.toMatch(/<button|<form|<select|<textarea|role="button"|Do it with Claude/);
    expect(calls).toHaveLength(0);
    expect(fs.readFileSync(regFile(), "utf8")).toBe(before);
  });
});
