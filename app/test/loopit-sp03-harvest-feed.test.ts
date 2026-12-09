import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";

// Acceptance check (loopit SP-03): engine/harvest.sh runs the Hacker News feed scan before it prints
// FEED ITEMS, so the day's hn-<date>.md shows up in that list, and stays fail-soft: offline (closed
// port) or a hanging API (10 s timeout) never stops the harvest, which lists whatever feed files exist.
// NEVER touches the network: SHIPPOST_HN_API points at a fixture server or a closed port on 127.0.0.1,
// and a preloaded guard rejects any fetch/https call to a host that is not loopback.
// Temp configs and temp drafts folders only, with an empty repo allowlist (same harness as SP-02).

const repoRoot = path.resolve(__dirname, "..", "..");
const FEED_HEADER = "### FEED ITEMS";
let tmp: string;
let guardUrl: string;
let server: http.Server;
let hangServer: http.Server;
let base: string;
let hangBase: string;
const requests: string[] = [];

const story = (n: number, title: string, score: number, descendants: number) => ({
  id: 42000000 + n,
  type: "story",
  title,
  score,
  descendants,
  by: "fixture",
  time: 1796840207,
  url: `https://example.org/fixture/s${n}`,
});
const FIXTURE = [
  story(1, "Monarch butterflies in winter", 99901, 12),
  story(2, "Show HN: An LLM that reviews my pull requests", 9101, 383),
  story(3, "Software engineers are shipping AI code they never read", 8202, 292),
];

const makeConfig = (name: string) => {
  const draftsDir = path.join(tmp, name);
  fs.mkdirSync(path.join(draftsDir, "feed"), { recursive: true });
  const cfg = path.join(tmp, `${name}.config.json`);
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      author: { name: "Test Author", bio: "Tester bio." },
      brand: { name: "TestBrand" },
      scrub: { clientNames: [] },
      harvest: { repoAllowlistFile: path.relative(repoRoot, path.join(tmp, "allow.txt")), windowDays: 4, skillsRoot: path.join(tmp, "skills") },
      output: { draftsDir },
      engine: { claudeBin: "/usr/bin/false", minGapHours: 46 },
    })
  );
  // An author-pasted screenshot and an old digest, both older than today.
  const shot = path.join(draftsDir, "feed", "saved-shot.png");
  fs.writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const old = path.join(draftsDir, "feed", "hn-2026-11-20.md");
  fs.writeFileSync(old, "# old digest\n");
  const past = new Date(Date.now() - 20 * 86400_000);
  fs.utimesSync(old, past, past);
  const lessPast = new Date(Date.now() - 2 * 86400_000);
  fs.utimesSync(shot, lessPast, lessPast);
  return { cfg, draftsDir };
};

const harvest = (cfg: string, api: string) =>
  new Promise<{ code: number; out: string; ms: number }>((resolve) => {
    const t0 = Date.now();
    execFile(
      "bash",
      [path.join(repoRoot, "engine", "harvest.sh")],
      {
        timeout: 60_000,
        env: {
          ...process.env,
          SHIPPOST_CONFIG: cfg,
          SHIPPOST_NO_NOTIFY: "1",
          SHIPPOST_HN_API: api,
          NODE_OPTIONS: `--import=${guardUrl}`,
        },
      },
      (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
        resolve({ code, out: String(stdout), ms: Date.now() - t0 });
      }
    );
  });

const feedSection = (out: string) => {
  const i = out.indexOf(FEED_HEADER);
  if (i < 0) return "";
  const rest = out.slice(i + FEED_HEADER.length);
  const j = rest.indexOf("\n###");
  return j < 0 ? rest : rest.slice(0, j);
};

const hnFiles = (draftsDir: string) => fs.readdirSync(path.join(draftsDir, "feed")).filter((f) => /^hn-.*\.md$/.test(f));

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp03-harvest-"));
  fs.writeFileSync(path.join(tmp, "allow.txt"), "");
  fs.mkdirSync(path.join(tmp, "skills"), { recursive: true });
  const guard = path.join(tmp, "net-guard.mjs");
  fs.writeFileSync(
    guard,
    [
      "import https from 'node:https';",
      "import { syncBuiltinESMExports } from 'node:module';",
      "const deny = () => { throw new Error('loopit guard: outside network blocked'); };",
      "https.request = deny; https.get = deny; syncBuiltinESMExports();",
      "const realFetch = globalThis.fetch;",
      "globalThis.fetch = (input, init) => {",
      "  const raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input);",
      "  const host = new URL(raw).hostname;",
      "  if (host !== '127.0.0.1' && host !== 'localhost') return Promise.reject(new Error('loopit guard: outside network blocked ' + host));",
      "  return realFetch(input, init);",
      "};",
    ].join("\n")
  );
  guardUrl = pathToFileURL(guard).href;
  server = http.createServer((req, res) => {
    const u = req.url || "";
    requests.push(u);
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (u.endsWith("/topstories.json")) return json(FIXTURE.map((s) => s.id));
    const m = /\/item\/(\d+)\.json$/.exec(u);
    if (m) return json(FIXTURE.find((s) => s.id === Number(m[1])) ?? null);
    res.writeHead(404);
    res.end("null");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v0`;
  // Accepts every request and never answers: the "API slow" case.
  hangServer = http.createServer(() => undefined);
  await new Promise<void>((r) => hangServer.listen(0, "127.0.0.1", () => r()));
  hangBase = `http://127.0.0.1:${(hangServer.address() as AddressInfo).port}/v0`;
});

afterAll(async () => {
  for (const s of [server, hangServer]) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("harvest.sh scans Hacker News before FEED ITEMS and stays fail-soft", () => {
  it("writes today's hn digest and lists it under FEED ITEMS next to the author's own files", async () => {
    const { cfg, draftsDir } = makeConfig("online");
    const { code, out } = await harvest(cfg, base);
    expect(code, out).toBe(0);
    expect(requests.some((r) => r.endsWith("/topstories.json")), "harvest.sh never ran the Hacker News scan").toBe(true);
    const fresh = hnFiles(draftsDir).filter((f) => f !== "hn-2026-11-20.md");
    expect(fresh.length, "harvest.sh did not write today's hn-<date>.md").toBe(1);
    const md = fs.readFileSync(path.join(draftsDir, "feed", fresh[0]), "utf8");
    expect(md).toContain("Show HN: An LLM that reviews my pull requests");
    expect(md).not.toContain("Monarch butterflies in winter");
    const section = feedSection(out);
    expect(section, "today's hn digest is not listed under FEED ITEMS (scan must run before the section prints)").toContain(fresh[0]);
    expect(section, "the author's pasted screenshot must still be listed").toContain("saved-shot.png");
    expect(fs.existsSync(path.join(draftsDir, "feed", "hn-2026-11-20.md")), "an old hn file must be left alone").toBe(true);
  }, 60_000);

  it("goes on with the existing feed files when the API is offline or hangs", async () => {
    const off = makeConfig("offline");
    const r1 = await harvest(off.cfg, "http://127.0.0.1:9/v0");
    expect(r1.code, r1.out).toBe(0);
    expect(r1.out).toContain("SHIPPOST HARVEST");
    expect(feedSection(r1.out), "FEED ITEMS must still list the author's files when offline").toContain("saved-shot.png");
    expect(hnFiles(off.draftsDir), "no digest may be written when the API is unreachable").toEqual(["hn-2026-11-20.md"]);

    const slow = makeConfig("hanging");
    const r2 = await harvest(slow.cfg, hangBase);
    expect(r2.code, r2.out).toBe(0);
    expect(r2.ms, "a hanging API must time out after about 10 s, not stall the harvest").toBeLessThan(30_000);
    expect(feedSection(r2.out), "FEED ITEMS must still list the author's files when the API hangs").toContain("saved-shot.png");
    expect(fs.existsSync(path.join(slow.draftsDir, "feed", "hn-2026-11-20.md"))).toBe(true);
  }, 90_000);
});
