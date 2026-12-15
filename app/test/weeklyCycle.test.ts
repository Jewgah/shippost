import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The weekly cycle (SP-AUTO): the plain Sunday run of engine/generate.sh drafts every connected
// (project, channel) pair, and app/scripts/post-next.mjs posts each queue's oldest APPROVED item on
// Tue + Thu through the queue's own trigger. HOME, the config and the drafts dir are temp folders;
// the model is a stub script; every HTTP call goes to a mock (vi.stubGlobal fetch, or a local fake
// dashboard for the CLI dry run). Nothing posts, nothing reaches a real network.

const repoRoot = path.resolve(__dirname, "..", "..");
let tmp: string;
let home: string;
let drafts: string;
let cfgPath: string;
let calls: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["HOME", "SHIPPOST_CONFIG"];

const keys = (brand: string, ch: string) => {
  fs.mkdirSync(path.join(home, ".shippost", "keys", brand), { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "keys", brand, `${ch}.json`), "{}", { mode: 0o600 });
};
// The engine's env without any SHIPPOST_* steering the test runner itself might carry.
const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("SHIPPOST_")) delete env[k];
  return { ...env, HOME: home, SHIPPOST_CONFIG: cfgPath, SHIPPOST_NO_NOTIFY: "1", ...extra };
};
const generate = (args: string[] = [], extra: Record<string, string> = {}) =>
  execFileSync("bash", [path.join(repoRoot, "engine", "generate.sh"), ...args], { env: cleanEnv(extra), encoding: "utf8" });
const callLines = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : []).map((l) => l.split("\t"));
const mdIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_\d{6}\.md$/.test(f)) : []);
const notifyLines = () => fs.readFileSync(path.join(drafts, ".run.log"), "utf8").split("\n").filter((l) => l.includes(" notify: "));

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-weekly-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  calls = path.join(tmp, "calls.tsv");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });

  // The stub model: records what each run was told, writes a 2-option draft to the path in the prompt,
  // and fails (no draft, exit 1) for the main project's Instagram.
  const stub = path.join(tmp, "claude-stub.sh");
  fs.writeFileSync(
    stub,
    [
      "#!/bin/bash",
      `printf '%s\\t%s\\t%s\\t%s\\n' "\${SHIPPOST_CHANNEL:-linkedin}" "\${SHIPPOST_BRAND_DIR:-}" "\${SHIPPOST_BRAND_NAME:-}" "\${SHIPPOST_CHANNEL_RULES:-}" >> "${calls}"`,
      `[ "\${SHIPPOST_CHANNEL:-}" = "instagram" ] && [ -z "\${SHIPPOST_BRAND_DIR:-}" ] && exit 1`,
      `out="$(printf '%s' "$*" | grep -oE 'this exact path: [^ ]+[.]md' | head -n 1 | sed 's/^this exact path: //')"`,
      `printf '# drafts\\n\\n## Option 1 - lesson - one   (9/10)\\n**A. Company post**\\nOne.\\n\\n## Option 2 - lesson - two   (8/10)\\n**A. Company post**\\nTwo.\\n' > "$out"`,
      "",
    ].join("\n")
  );
  fs.chmodSync(stub, 0o755);
  cfgPath = path.join(tmp, "config.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({ author: { name: "T" }, brand: { name: "Acme" }, output: { draftsDir: drafts, picksLogFile: ".picks.jsonl" }, engine: { claudeBin: stub, minGapHours: 46 }, app: { port: 3999 } })
  );

  // acme (main): X through the main project's x-keys.json, Facebook, Instagram. acme-shop: Facebook,
  // Instagram, and X keys that never count (X posts from the main project only). acme-np: keys, but
  // Facebook marked not planned. acme-run: keys, but run by someone else.
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "acme",
      brands: [
        { id: "acme", name: "Acme", kind: "portfolio", siteUrl: "https://acme.example", repos: [], accounts: {} },
        { id: "acme-shop", name: "Acme Shop", kind: "product", siteUrl: "https://shop.acme.example", repos: ["/r/one", "/r/two"], accounts: {} },
        { id: "acme-np", name: "Acme NP", kind: "product", siteUrl: "", repos: [], accounts: {}, notPlanned: ["facebook"] },
        { id: "acme-run", name: "Acme Run", kind: "product", siteUrl: "", repos: [], accounts: {}, managedBy: "a partner" },
      ],
    })
  );
  fs.writeFileSync(path.join(home, ".shippost", "x-keys.json"), "{}", { mode: 0o600 });
  for (const ch of ["facebook", "instagram"]) keys("acme", ch);
  for (const ch of ["facebook", "instagram", "x"]) keys("acme-shop", ch);
  keys("acme-np", "facebook");
  keys("acme-run", "facebook");

  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = cfgPath;
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("engine/generate.sh, the plain Sunday run", () => {
  it("drafts every connected pair with its own env, a failing pair stops none of the others, and ONE notification counts the drafts per project and channel", () => {
    generate();
    const runs = callLines();
    expect(runs.map((r) => `${r[0]} ${r[1] ? path.relative(drafts, r[1]) : "-"}`)).toEqual([
      "linkedin -",
      "x -",
      "facebook -",
      "instagram -",
      `facebook ${path.join("brands", "acme-shop", "facebook")}`,
      `instagram ${path.join("brands", "acme-shop", "instagram")}`,
    ]);
    const [, x, fb, , shopFb, shopIg] = runs;
    expect(x[3], "X is written from SKILL-x.md: no queue-channel rules").toBe("");
    expect(fb[3], "Facebook gets its rules from lib/channelRules.ts").toMatch(/63206/);
    expect(shopIg[3], "Instagram gets its rules").toMatch(/2200 characters.*30 hashtags/);
    expect([shopFb[2], shopIg[2]], "another project gets its name").toEqual(["Acme Shop", "Acme Shop"]);

    // The failed pair wrote nothing; every pair after it still has its draft.
    expect(mdIn(path.join(drafts, "instagram"))).toEqual([]);
    expect(fs.readFileSync(path.join(drafts, "instagram", ".failures.log"), "utf8")).toContain("FAILED rc=1");
    for (const d of ["x", "facebook", path.join("brands", "acme-shop", "facebook"), path.join("brands", "acme-shop", "instagram")])
      expect(mdIn(path.join(drafts, d)), `a draft in ${d}`).toHaveLength(1);
    expect(fs.existsSync(path.join(drafts, "brands", "acme-shop", "x")), "another project's X keys draft nothing").toBe(false);
    expect(fs.existsSync(path.join(drafts, "brands", "acme-np")), "a not-planned social is not drafted").toBe(false);
    expect(fs.existsSync(path.join(drafts, "brands", "acme-run")), "a project run by someone else is not drafted").toBe(false);

    const notes = notifyLines();
    expect(notes, "one notification for the whole run").toHaveLength(1);
    expect(notes[0]).toContain("2 drafts ready, open the shippost app and pick one. Other socials waiting for your OK: acme X 2, acme Facebook 2, acme Instagram failed, acme-shop Facebook 2, acme-shop Instagram 2");
  }, 60_000);

  it("a second plain run inside the gap: LinkedIn is skipped, each pair keeps its own guard, the failed one runs again", () => {
    fs.rmSync(calls, { force: true });
    generate();
    expect(callLines().map((r) => r[0]), "only the pair with no successful run tries again").toEqual(["instagram"]);
    const notes = notifyLines();
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain("Other socials waiting for your OK: acme X skipped (drafted in the last 46h), acme Facebook skipped (drafted in the last 46h), acme Instagram failed");
  }, 60_000);

  it("an app run (--force with a stamp) drafts only what it was asked for: no fan-out", () => {
    fs.rmSync(calls, { force: true });
    generate(["--force"], { SHIPPOST_STAMP: "2031-02-01_090000" });
    expect(callLines().map((r) => r[0])).toEqual(["linkedin"]);
    expect(notifyLines().pop()).not.toContain("Other socials");
  }, 60_000);
});

describe("socials.mjs weeklyPairs", () => {
  it("counts the main project's X by its own keys file, ~/.shippost/x-keys.json: keys/<main>/x.json alone is not read by the X poster", async () => {
    const { weeklyPairs } = await import("../scripts/socials.mjs");
    const labels = async () => (await weeklyPairs()).map((p: { label: string }) => p.label);
    expect(await labels()).toEqual(["acme X", "acme Facebook", "acme Instagram", "acme-shop Facebook", "acme-shop Instagram"]);
    const xKeys = path.join(home, ".shippost", "x-keys.json");
    fs.renameSync(xKeys, `${xKeys}.off`);
    keys("acme", "x");
    try {
      expect(await labels()).not.toContain("acme X");
    } finally {
      fs.renameSync(`${xKeys}.off`, xKeys);
      fs.rmSync(path.join(home, ".shippost", "keys", "acme", "x.json"));
    }
  });
});

describe("post-next.mjs socialsStep (Tue + Thu)", () => {
  type Call = { url: string; method: string; body: Record<string, unknown>; cookie: string | null; site: string | null };
  const sent: Call[] = [];
  let answer: (c: Call) => Response;
  const JPG = "https://cdn.acme.example/launch.jpg";
  const qdir = (ch: string, brand?: string) => (brand ? path.join(drafts, "brands", brand, ch, ".queue") : path.join(drafts, ch, ".queue"));
  const item = (ch: string, id: string, n: number, extra: Record<string, unknown>, brand?: string) => {
    fs.mkdirSync(qdir(ch, brand), { recursive: true });
    const o = { id, channel: ch, draft: "2031-03-01_120000", option: 1, topic: "t", mode: "personal", text: `Post ${id}`, repost: "", status: "queued", createdAt: `2031-03-0${n}T12:00:00.000Z`, ...extra };
    fs.writeFileSync(path.join(qdir(ch, brand), `${id}.json`), JSON.stringify(o, null, 2));
  };
  const snapshot = () => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory()) walk(p);
        else if (p.includes(`${path.sep}.queue${path.sep}`)) out[p] = fs.readFileSync(p, "utf8");
      }
    };
    walk(drafts);
    return out;
  };

  beforeAll(() => {
    // Main project: an older approved Facebook post that FAILED (never retried by the slot), one not
    // approved, then the approved one; Instagram: an approved post with no media it can take, then one with a public JPEG.
    item("facebook", "fb-failed", 1, { approved: true, status: "failed", error: "check the Page before retrying" });
    item("facebook", "fb-wait", 2, {});
    item("facebook", "fb-ok", 3, { approved: true });
    item("facebook", "fb-later", 4, { approved: true });
    item("instagram", "ig-none", 1, { approved: true, asset: "/local/candidate.png" });
    item("instagram", "ig-jpg", 2, { approved: true, asset: JPG });
    item("x", "x-ok", 1, { approved: true, image: 2 });
    item("x", "x-rest", 2, { approved: true, image: 3, xIds: ["1"] });
    item("facebook", "shop-fb", 1, { approved: true }, "acme-shop");
    item("instagram", "shop-ig", 1, { approved: false, asset: JPG }, "acme-shop");
    item("x", "shop-x", 1, { approved: true }, "acme-shop");
    item("facebook", "np-fb", 1, { approved: true }, "acme-np");
    item("facebook", "run-fb", 1, { approved: true }, "acme-run");
  });

  beforeEach(() => {
    sent.length = 0;
    answer = () => new Response(JSON.stringify({ ok: true, started: true }), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const h = new Headers(init.headers);
        const c: Call = { url: String(url), method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : {}, cookie: h.get("cookie"), site: h.get("sec-fetch-site") };
        sent.push(c);
        return answer(c);
      })
    );
  });

  const step = async (dry: boolean) => {
    const { socialsStep } = await import("../scripts/post-next.mjs");
    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...m: unknown[]) => void logged.push(m.join(" ")));
    try {
      await socialsStep(dry);
    } finally {
      spy.mockRestore();
    }
    return logged;
  };

  it("posts the oldest approved, queued item of each connected queue through its queue's trigger, and nothing where nothing is approved", async () => {
    const logged = await step(false);
    expect(sent.map((c) => [c.method, new URL(c.url).pathname, c.body, c.cookie])).toEqual([
      ["POST", "/api/x-queue", { action: "trigger", id: "x-ok", image: 2 }, null],
      ["POST", "/api/queue", { channel: "facebook", action: "trigger", id: "fb-ok" }, null],
      ["POST", "/api/queue", { channel: "instagram", action: "trigger", id: "ig-jpg" }, null],
      ["POST", "/api/queue", { channel: "facebook", action: "trigger", id: "shop-fb" }, "shippost-brand=acme-shop"],
    ]);
    expect(new URL(sent[0].url).origin, "the dashboard of the config's app.port").toBe("http://localhost:3999");
    expect(sent.map((c) => c.site), "the same-origin header the API's guard asks for").toEqual(["same-origin", "same-origin", "same-origin", "same-origin"]);
    expect(logged.some((l) => l.includes("acme-shop Instagram: nothing approved, nothing posted"))).toBe(true);
  });

  it("one queue's refusal never stops the next", async () => {
    answer = (c) =>
      c.body.channel === "facebook" && !c.cookie ? new Response(JSON.stringify({ error: "a Facebook post of this project is going out right now" }), { status: 409 }) : new Response("{}", { status: 200 });
    const logged = await step(false);
    expect(sent.map((c) => c.body.id)).toEqual(["x-ok", "fb-ok", "ig-jpg", "shop-fb"]);
    expect(logged.some((l) => /acme Facebook: not posted: POST \/api\/queue 409: a Facebook post of this project is going out right now/.test(l))).toBe(true);
  });

  it("--dry-run lists what each queue would send, sends no request and changes no queue file", async () => {
    const before = snapshot();
    const logged = await step(true);
    expect(sent, "a dry run makes no HTTP call").toEqual([]);
    expect(snapshot()).toEqual(before);
    for (const line of ["DRY RUN: acme X would post approved x-ok", "DRY RUN: acme Facebook would post approved fb-ok", "DRY RUN: acme Instagram would post approved ig-jpg", "DRY RUN: acme-shop Facebook would post approved shop-fb", "acme-shop Instagram: nothing approved, nothing posted"])
      expect(logged.some((l) => l.includes(line)), line).toBe(true);
  });

  it("the CLI --dry-run against a fake dashboard: only GETs reach it, every queue is listed", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      res.end(req.url === "/api/linkedin" ? JSON.stringify({ items: [] }) : "{}");
    });
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    const cfg = path.join(tmp, "config-cli.json");
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, "utf8")), app: { port } }));
    // Only localhost is reachable, and PATH holds node alone: a dashboard that seemed down could not be started.
    const blocker = path.join(tmp, "local-only.mjs");
    fs.writeFileSync(
      blocker,
      "const real = globalThis.fetch;\nglobalThis.fetch = (u, ...a) => { const h = new URL(String(u?.url ?? u)).hostname; if (h !== 'localhost' && h !== '127.0.0.1') throw new TypeError('blocked by the test'); return real(u, ...a); };\n"
    );
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin, { recursive: true });
    if (!fs.existsSync(path.join(bin, "node"))) fs.symlinkSync(process.execPath, path.join(bin, "node"));
    const env: NodeJS.ProcessEnv = { ...cleanEnv({ SHIPPOST_CONFIG: cfg }), PATH: bin, NODE_OPTIONS: `--import=${pathToFileURL(blocker).href}` };
    delete env.SHIPPOST_NO_NOTIFY;
    const out = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [path.join(repoRoot, "app", "scripts", "post-next.mjs"), "--dry-run"], { env, cwd: tmp });
      let s = "";
      child.stdout.on("data", (d: Buffer) => (s += d));
      child.stderr.on("data", (d: Buffer) => (s += d));
      child.on("close", () => resolve(s));
    });
    await new Promise((r) => server.close(r));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.startsWith("GET ")), `only GETs: ${seen.join(", ")}`).toBe(true);
    for (const line of ["DRY RUN: acme X would post approved x-ok", "DRY RUN: acme Facebook would post approved fb-ok", "DRY RUN: acme Instagram would post approved ig-jpg", "DRY RUN: acme-shop Facebook would post approved shop-fb"])
      expect(out, out).toContain(line);
  }, 60_000);
});
