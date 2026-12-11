import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Acceptance check (loopit SP-ASSIST): POST /api/assist {id, job, channel?} from the dashboard's
// "Do it with Claude" button starts the launcher script under app/scripts/ ONCE, with the first
// message on its stdin: the project's name and site, the job, what the registry holds for THAT
// project (its own handles and its own login email), the standing rules (no password or code typed,
// no spending limit raised, the result written back through PATCH /api/brands). No key value, no
// field named like a secret, no other project's login email. A second POST for the same project
// answers 409 while the session it started runs (the launcher has returned by then, as the real one
// does once the window is open); another project is not blocked. brands.json is never written.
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
const APP_DIR = fileURLToPath(new URL("..", import.meta.url));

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-assist-route-"));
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
      { id: "main", name: "Main Co", kind: "portfolio", siteUrl: "https://example.com", repos: [], accounts: { x: { handle: "main_x", created: true } } },
      {
        id: "acme",
        name: "Acme",
        kind: "product",
        siteUrl: "https://acme.example.com",
        repos: [],
        ads: { metaAdAccountId: "act_0000000000", ceiling: { amount: 150, currency: "EUR" } },
        notPlanned: ["linkedin"],
        accounts: {
          x: { handle: "acmehq", created: true },
          instagram: { instagramId: "17841400000000001", loginEmail: "ops@acme.example.com", created: true },
          // A hand edit that put a secret in the registry: never echoed.
          facebook: { password: "HUNTER2-LOOPIT-SECRET", recoveryCodes: "RECOVERY-LOOPIT-SECRET" },
        },
      },
      {
        id: "beta",
        name: "Beta",
        kind: "product",
        siteUrl: "https://beta.example.com",
        repos: [],
        accounts: { facebook: { url: "https://www.facebook.com/beta", loginEmail: "owner@beta.example.com", created: true }, x: { handle: "betahq", created: true } },
      },
    ],
  });
  // Key values on disk, outside the registry: never in a message.
  writeJson(path.join(sp(), "keys", "acme", "x.json"), { apiKey: "LOOPIT-KEY-VALUE-acme", apiSecret: "LOOPIT-KEY-VALUE-acme-2" });
  writeJson(path.join(sp(), "x-keys.json"), { apiKey: "LOOPIT-KEY-VALUE-main" });
}

function launcherCalled(n: number, why: string): Call {
  const l = launches();
  expect(l.length, `${why}: the launcher script under app/scripts/ must be started exactly ${n} time(s), got ${l.length} (all child_process calls: ${JSON.stringify(rec.calls.map((c) => [c.fn, strings(c)]))})`).toBe(n);
  const last = l[l.length - 1];
  const script = strings(last).find((s) => /scripts[\\/]/.test(s))!;
  const opts = last.args.find((a) => a !== null && typeof a === "object" && !Array.isArray(a)) as { cwd?: string } | undefined;
  const abs = [script, path.resolve(opts?.cwd ?? process.cwd(), script), path.resolve(APP_DIR, script)].find((p) => fs.existsSync(p));
  expect(abs, `SPASSIST-LAUNCHER: the launcher must be a real file under app/scripts/, got ${script}`).toBeTruthy();
  expect(path.dirname(fs.realpathSync(abs!)), "SPASSIST-LAUNCHER: one script under app/scripts/").toBe(fs.realpathSync(path.join(APP_DIR, "scripts")));
  return last;
}

describe("SP-ASSIST POST /api/assist", () => {
  it("starts the launcher once with the built message on stdin, 409 on the same project while it runs, never writes the registry", async () => {
    seed();
    const before = fs.readFileSync(regFile(), "utf8");

    const r1 = await post({ id: "acme", job: "create-account", channel: "facebook" });
    expect(r1.status, `SPASSIST-LAUNCH: a same-origin POST for a social with no account must start the session (${await r1.clone().text()})`).toBeGreaterThanOrEqual(200);
    expect(r1.status).toBeLessThan(300);
    await new Promise((res) => setTimeout(res, 60));
    const first = launcherCalled(1, "SPASSIST-LAUNCH");
    const msg = first.stdin;
    expect(msg.trim().length, "SPASSIST-STDIN: the first message goes to the launcher on stdin").toBeGreaterThan(0);

    // Project, site, job.
    expect(msg, "SPASSIST-MSG: the project name").toContain("Acme");
    expect(msg, "SPASSIST-MSG: the project site").toContain("acme.example.com");
    expect(msg, "SPASSIST-MSG: the social of the job").toMatch(/Facebook/);
    expect(msg, "SPASSIST-MSG: the job is to create the account").toMatch(/creat/i);
    // What the registry holds for THIS project, its own login email included.
    expect(msg, "SPASSIST-MSG: what the registry already holds (acme's X handle)").toContain("acmehq");
    expect(msg, "SPASSIST-MSG: the project's own login email").toContain("ops@acme.example.com");
    // Standing rules.
    expect(msg, "SPASSIST-RULES: never type a password").toMatch(/password/i);
    expect(msg, "SPASSIST-RULES: never type a code").toMatch(/\bcodes?\b/i);
    expect(msg, "SPASSIST-RULES: never raise a spending limit").toMatch(/spend/i);
    expect(msg, "SPASSIST-RULES: write the result back through the projects API").toContain("/api/brands");
    // Never a secret, never another project's login email, never anything from outside the registry.
    for (const s of ["HUNTER2-LOOPIT-SECRET", "RECOVERY-LOOPIT-SECRET", "LOOPIT-KEY-VALUE"]) expect(msg, `SPASSIST-SECRET: the message must not carry ${s}`).not.toContain(s);
    expect(msg, "SPASSIST-EMAIL: another project's login email").not.toContain("owner@beta.example.com");

    // Same project, while the session it started runs (the launcher itself has returned): 409.
    const r2 = await post({ id: "acme", job: "campaign" });
    expect(r2.status, `SPASSIST-409: a second session for the same project must answer 409 (${await r2.clone().text()})`).toBe(409);
    await new Promise((res) => setTimeout(res, 60));
    launcherCalled(1, "SPASSIST-409: a refused POST starts nothing");

    // Another project is not blocked, and its message holds its own data only.
    const r3 = await post({ id: "beta", job: "connect-keys", channel: "x" });
    expect(r3.status, `SPASSIST-OTHER: another project is not blocked by acme's session (${await r3.clone().text()})`).toBeGreaterThanOrEqual(200);
    expect(r3.status).toBeLessThan(300);
    await new Promise((res) => setTimeout(res, 60));
    const second = launcherCalled(2, "SPASSIST-OTHER").stdin;
    expect(second, "SPASSIST-OTHER: Beta's message names Beta").toContain("Beta");
    expect(second).toContain("beta.example.com");
    expect(second, "SPASSIST-OTHER: the job is to connect the keys").toMatch(/connect|keys/i);
    expect(second, "SPASSIST-OTHER: Beta's own login email").toContain("owner@beta.example.com");
    expect(second, "SPASSIST-EMAIL: Beta's message never carries acme's login email").not.toContain("ops@acme.example.com");
    expect(second).not.toContain("LOOPIT-KEY-VALUE");

    expect(fs.readFileSync(regFile(), "utf8"), "SPASSIST-NOWRITE: starting a session never writes brands.json").toBe(before);
  });
});
