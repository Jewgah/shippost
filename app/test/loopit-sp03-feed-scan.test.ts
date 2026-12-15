import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";

// Acceptance check (loopit SP-03): app/scripts/feed-scan.mjs reads the Hacker News front page
// (topstories.json then item/<id>.json, the public API v0 shape), keeps the dev/AI stories (default
// keyword list, overridden by config feed.keywords), takes the 8 most commented (2026-12-15, was the 5
// with the most points: comments are what spread a post) and writes ONE
// file <draftsDir>/feed/hn-<YYYY-MM-DD>.md, overwritten on a second run the same day.
// NEVER touches the network: SHIPPOST_HN_API points the script at a fixture server on 127.0.0.1, and a
// preloaded guard rejects any fetch/https call to a host that is not loopback.

const repoRoot = path.resolve(__dirname, "..", "..");
const script = path.join(repoRoot, "app", "scripts", "feed-scan.mjs");
let tmp: string;
let guardUrl: string;
let server: http.Server;
let base: string;
const requests: string[] = [];

type Item = { id: number; type: string; title: string; score: number; descendants: number; url?: string; by: string; time: number };
let fixture: Item[] = [];

const story = (n: number, title: string, score: number, descendants: number, url?: string): Item => ({
  id: 41000000 + n,
  type: "story",
  title,
  score,
  descendants,
  by: "fixture",
  time: 1796840207,
  ...(url ? { url } : {}),
});

const FIXTURE_A: Item[] = [
  story(1, "Monarch butterflies in winter", 99901, 12, "https://example.org/fixture/monarch"),
  story(2, "Sourdough loaves for beginners", 99802, 13, "https://example.org/fixture/sourdough"),
  story(3, "Show HN: An LLM that reviews my pull requests", 9101, 383, "https://example.org/fixture/llm-reviews"),
  story(4, "Software engineers are shipping AI code they never read", 8202, 292, "https://example.org/fixture/never-read"),
  story(5, "Ask HN: How do you keep up with AI coding agents?", 7303, 191),
  story(6, "A compiler written in Rust, a programming story", 6404, 838, "https://example.org/fixture/rust-compiler"),
  story(7, "GitHub Copilot and the developer who stopped typing", 5505, 929, "https://example.org/fixture/copilot"),
  story(8, "Why software estimates are always wrong", 4606, 474, "https://example.org/fixture/estimates"),
  story(9, "Programming with an LLM pair for a year", 3707, 565, "https://example.org/fixture/pair-year"),
];

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const utcDay = () => new Date().toISOString().slice(0, 10);

const makeConfig = (name: string, feed?: { keywords: string[] }) => {
  const draftsDir = path.join(tmp, name);
  fs.mkdirSync(draftsDir, { recursive: true });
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
      ...(feed ? { feed } : {}),
    })
  );
  return { cfg, draftsDir };
};

const runScan = (cfg: string) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      "node",
      [script],
      {
        cwd: tmp,
        timeout: 30_000,
        env: {
          ...process.env,
          SHIPPOST_CONFIG: cfg,
          SHIPPOST_HN_API: base,
          SHIPPOST_NO_NOTIFY: "1",
          NODE_OPTIONS: `--import=${guardUrl}`,
        },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
        resolve({ code, out: `${stdout}\n${stderr}` });
      }
    );
  });

const hnFiles = (draftsDir: string) => {
  const dir = path.join(draftsDir, "feed");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^hn-.*\.md$/.test(f)) : [];
};

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp03-scan-"));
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
    if (u.endsWith("/topstories.json")) return json(fixture.map((s) => s.id));
    const m = /\/item\/(\d+)\.json$/.exec(u);
    if (m) return json(fixture.find((s) => s.id === Number(m[1])) ?? null);
    res.writeHead(404);
    res.end("null");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v0`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("feed-scan.mjs writes the day's Hacker News digest", () => {
  it("keeps the dev/AI stories, most commented first, with title, points, comments, story and discussion URLs", async () => {
    fixture = FIXTURE_A;
    const { cfg, draftsDir } = makeConfig("default");
    const { code, out } = await runScan(cfg);
    expect(requests.some((r) => r.endsWith("/topstories.json")), `the scan never asked the fixture API for the front page: ${out}`).toBe(true);
    expect(code, out).toBe(0);

    const files = hnFiles(draftsDir);
    expect(files.length, `feed-scan wrote no hn-<date>.md file into <draftsDir>/feed: ${out}`).toBe(1);
    expect([`hn-${localDay()}.md`, `hn-${utcDay()}.md`]).toContain(files[0]);
    const md = fs.readFileSync(path.join(draftsDir, "feed", files[0]), "utf8");

    const kept = FIXTURE_A.slice(2); // the 7 on-topic stories, under the cap of 8
    expect(md.indexOf("## 1. GitHub Copilot and the developer who stopped typing"), "the most commented story (929) is not first").toBeGreaterThan(-1);
    for (const s of kept) {
      expect(md, `missing title of a top dev/AI story: ${s.title}`).toContain(s.title);
      expect(md, `missing points of: ${s.title}`).toContain(String(s.score));
      expect(md, `missing comment count of: ${s.title}`).toContain(String(s.descendants));
      expect(md, `missing discussion URL of: ${s.title}`).toContain(`https://news.ycombinator.com/item?id=${s.id}`);
      if (s.url) expect(md, `missing story URL of: ${s.title}`).toContain(s.url);
    }
    for (const s of FIXTURE_A.slice(0, 2)) {
      expect(md, `story should have been left out (off-topic): ${s.title}`).not.toContain(s.title);
      expect(md).not.toContain(`item?id=${s.id}`);
    }
  }, 40_000);

  it("uses config feed.keywords instead of the default list and overwrites the same day's file", async () => {
    fixture = FIXTURE_A;
    const { cfg, draftsDir } = makeConfig("override");
    const first = await runScan(cfg);
    expect(first.code, first.out).toBe(0);
    expect(hnFiles(draftsDir).length, "feed-scan wrote no hn-<date>.md file").toBe(1);

    const cfg2 = path.join(tmp, "override2.config.json");
    const parsed = JSON.parse(fs.readFileSync(cfg, "utf8"));
    fs.writeFileSync(cfg2, JSON.stringify({ ...parsed, feed: { keywords: ["butterflies", "sourdough"] } }));
    const second = await runScan(cfg2);
    expect(second.code, second.out).toBe(0);

    const files = hnFiles(draftsDir);
    expect(files.length, "a second run the same day must overwrite, not add a file").toBe(1);
    const md = fs.readFileSync(path.join(draftsDir, "feed", files[0]), "utf8");
    expect(md, "config feed.keywords did not replace the default keyword list").toContain("Monarch butterflies in winter");
    expect(md).toContain("Sourdough loaves for beginners");
    expect(md).toContain("99901");
    expect(md, "the same day's file was not overwritten by the second run").not.toContain("Show HN: An LLM that reviews my pull requests");
  }, 60_000);
});
