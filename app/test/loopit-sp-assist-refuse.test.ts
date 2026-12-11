import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-ASSIST): POST /api/assist never starts the launcher for a cross-site
// request (403), for a project run by someone else (managedBy: a 4xx naming the manager), or for a
// social the project marked not planned (a 4xx saying "not planned"). Positive control in the same
// test: the same project's planned social with no account, same-origin, does start it once.
// brands.json is never written.
//
// The launcher is a stub: every child_process function is replaced, nothing real is started, and a
// PATH of no-op `open` / `osascript` / `claude` stands behind it in case anything slipped through.
// HOME is a temp dir: the real ~/.shippost is never read.

type Call = { fn: string; args: unknown[]; stdin: string };
const rec = vi.hoisted(() => ({ calls: [] as { fn: string; args: unknown[]; stdin: string }[] }));
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const { EventEmitter } = await import("node:events");
  const make =
    (fn: string) =>
    (...args: unknown[]) => {
      const call: Call = { fn, args, stdin: "" };
      rec.calls.push(call);
      const opts = args.find((a) => a !== null && typeof a === "object" && !Array.isArray(a)) as { input?: unknown } | undefined;
      if (opts && opts.input !== undefined && opts.input !== null) call.stdin += String(opts.input);
      if (fn === "spawnSync") return { pid: process.pid, status: 0, signal: null, output: [], stdout: Buffer.from(""), stderr: Buffer.from("") };
      if (fn.endsWith("Sync")) return Buffer.from("");
      const child = new EventEmitter() as InstanceType<typeof EventEmitter> & Record<string, unknown>;
      const stdin = {
        writable: true,
        write(c: unknown, ...rest: unknown[]) {
          call.stdin += String(c);
          const cb = rest.find((r) => typeof r === "function") as (() => void) | undefined;
          if (cb) setImmediate(cb);
          return true;
        },
        end(c?: unknown, ...rest: unknown[]) {
          if (c !== undefined && c !== null && typeof c !== "function") call.stdin += String(c);
          const cb = [c, ...rest].find((r) => typeof r === "function") as (() => void) | undefined;
          if (cb) setImmediate(cb);
          return stdin;
        },
        on() {
          return stdin;
        },
        once() {
          return stdin;
        },
        destroy() {},
      };
      Object.assign(child, { pid: process.pid, stdin, stdout: null, stderr: null, unref() {}, ref() {}, kill: () => true });
      // The launcher opens the window and returns: spawn, then a clean exit.
      setImmediate(() => child.emit("spawn"));
      setTimeout(() => {
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
      }, 20);
      const cb = args.find((a) => typeof a === "function") as ((e: null, o: string, s: string) => void) | undefined;
      if (cb) setTimeout(() => cb(null, "", ""), 20);
      return child;
    };
  const over = Object.fromEntries(["spawn", "fork", "exec", "execFile", "spawnSync", "execSync", "execFileSync"].map((n) => [n, make(n)]));
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

type Handler = (req: Request) => Promise<Response>;
const ROUTE_SPEC = "@/app/api/assist/route";

let tmp: string;
let home: string;
const saved = { HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG, PATH: process.env.PATH };
const sp = () => path.join(home, ".shippost");
const regFile = () => path.join(sp(), "brands.json");

function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
}

/** Every string a child_process call was given, arrays flattened. */
const strings = (c: Call): string[] => c.args.flatMap((a) => (typeof a === "string" ? [a] : Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []));
/** Calls that start a script under app/scripts/ (the launcher). */
const launches = () => rec.calls.filter((c) => strings(c).some((s) => /(^|[\\/])scripts[\\/][^\\/\s'"]+$/.test(s) || /[\\/]app[\\/]scripts[\\/]/.test(s)));

async function post(body: unknown, site = "same-origin"): Promise<Response> {
  let mod: { POST?: Handler };
  try {
    mod = (await import(/* @vite-ignore */ ROUTE_SPEC)) as { POST?: Handler };
  } catch (e) {
    throw new Error(`SPASSIST-ROUTE: POST /api/assist must exist (${String(e).slice(0, 200)})`);
  }
  expect(typeof mod.POST, "SPASSIST-ROUTE: POST /api/assist must exist").toBe("function");
  return mod.POST!(
    new Request("http://localhost:3030/api/assist", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": site, origin: site === "same-origin" ? "http://localhost:3030" : "https://evil.example.net" },
      body: JSON.stringify(body),
    })
  );
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-assist-refuse-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  for (const n of ["open", "osascript", "claude", "terminal-notifier"]) fs.writeFileSync(path.join(bin, n), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  process.env.PATH = `${bin}:${saved.PATH}`;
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
  fs.rmSync(sp(), { recursive: true, force: true });
  rec.calls.length = 0;
});

afterAll(() => {
  process.env.HOME = saved.HOME;
  process.env.SHIPPOST_CONFIG = saved.SHIPPOST_CONFIG;
  process.env.PATH = saved.PATH;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function seed() {
  writeJson(regFile(), {
    default: "main",
    brands: [
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: {} },
      { id: "acme", name: "Acme", kind: "product", siteUrl: "https://acme.example.com", repos: [], notPlanned: ["linkedin", "reddit"], accounts: { x: { handle: "acmehq", created: true } } },
      { id: "dadco", name: "Dad Co", kind: "product", siteUrl: "https://dadco.example.com", repos: [], managedBy: "father", accounts: { facebook: { created: true } } },
    ],
  });
}

const errorOf = async (r: Response) => {
  const t = await r.clone().text();
  try {
    const j = JSON.parse(t) as { error?: unknown };
    return typeof j.error === "string" ? j.error : t;
  } catch {
    return t;
  }
};

describe("SP-ASSIST POST /api/assist refusals", () => {
  it("cross-site, managedBy and not-planned start nothing; a valid same-origin POST does", async () => {
    seed();
    const before = fs.readFileSync(regFile(), "utf8");

    for (const site of ["cross-site", "same-site"]) {
      const r = await post({ id: "acme", job: "create-account", channel: "facebook" }, site);
      expect(r.status, `SPASSIST-CSRF: a ${site} POST must be refused with 403 (${await r.clone().text()})`).toBe(403);
    }
    await new Promise((res) => setTimeout(res, 60));
    expect(launches().length, "SPASSIST-CSRF: a cross-site POST never starts the launcher").toBe(0);

    const m = await post({ id: "dadco", job: "create-account", channel: "x" });
    expect(m.status, `SPASSIST-MANAGED: a project run by someone else is refused with a 4xx (${await m.clone().text()})`).toBeGreaterThanOrEqual(400);
    expect(m.status).toBeLessThan(500);
    expect(await errorOf(m), "SPASSIST-MANAGED: the refusal names the reason").toMatch(/managed|father/i);
    const mc = await post({ id: "dadco", job: "campaign" });
    expect(mc.status, "SPASSIST-MANAGED: any job on a managed project is refused").toBeGreaterThanOrEqual(400);
    expect(mc.status).toBeLessThan(500);

    for (const channel of ["linkedin", "reddit"]) {
      const n = await post({ id: "acme", job: "create-account", channel });
      expect(n.status, `SPASSIST-NOTPLANNED: acme/${channel} is not planned: a 4xx (${await n.clone().text()})`).toBeGreaterThanOrEqual(400);
      expect(n.status).toBeLessThan(500);
      expect(await errorOf(n), "SPASSIST-NOTPLANNED: the refusal says not planned").toMatch(/not planned/i);
    }
    await new Promise((res) => setTimeout(res, 60));
    expect(launches().length, `SPASSIST-REFUSED: a refused POST starts nothing (calls: ${JSON.stringify(rec.calls.map((c) => [c.fn, strings(c)]))})`).toBe(0);

    // Positive control: the stub does see a launch down the same path.
    const ok = await post({ id: "acme", job: "create-account", channel: "facebook" });
    expect(ok.status, `SPASSIST-LAUNCH: acme/facebook (planned, no account), same-origin, starts the session (${await ok.clone().text()})`).toBeGreaterThanOrEqual(200);
    expect(ok.status).toBeLessThan(300);
    await new Promise((res) => setTimeout(res, 60));
    expect(launches().length, `SPASSIST-LAUNCH: the launcher under app/scripts/ is started once (calls: ${JSON.stringify(rec.calls.map((c) => [c.fn, strings(c)]))})`).toBe(1);
    expect(launches()[0].stdin, "SPASSIST-STDIN: the message is on the launcher's stdin").toContain("Acme");

    expect(fs.readFileSync(regFile(), "utf8"), "SPASSIST-NOWRITE: brands.json untouched").toBe(before);
  });
});
