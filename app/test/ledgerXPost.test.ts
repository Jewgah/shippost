import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// x-post.mjs writes ONE ledger line per job that ends posted, nothing for a failed one, and a ledger
// it cannot write never fails the post. The X API is a fake (global fetch replaced by a preload,
// node:http(s) blocked), HOME and the config are temp: nothing real is read or sent.

const script = path.resolve(__dirname, "..", "scripts", "x-post.mjs");
const FAKE = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
for (const m of [http, https]) { m.request = () => { throw new Error('blocked'); }; m.get = m.request; }
syncBuiltinESMExports();
const state = process.env.FAKE_STATE;
let n = Number(fs.existsSync(state) ? fs.readFileSync(state, 'utf8') : 0);
const failAt = Number(process.env.FAKE_FAIL || 0);
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(String(input));
  if (!/(^|\.)x\.com$/.test(u.hostname)) throw new TypeError('blocked ' + u.hostname);
  if (u.pathname === '/2/tweets') {
    n++; fs.writeFileSync(state, String(n));
    if (n === failAt) return new Response(JSON.stringify({ title: 'Service Unavailable' }), { status: 503 });
    return new Response(JSON.stringify({ data: { id: String(5000 + n) } }), { status: 201 });
  }
  return new Response('{}', { status: 404 });
};
`;

let tmp: string, home: string, drafts: string, qdir: string, preload: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-ledger-x-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  qdir = path.join(drafts, "x", ".queue");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(qdir, { recursive: true });
  fs.writeFileSync(path.join(home, ".shippost", "x-keys.json"), JSON.stringify({ apiKey: "k", apiSecret: "s", accessToken: "t", accessSecret: "a" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".shippost", "brands.json"), JSON.stringify({ default: "acme", brands: [{ id: "acme", name: "Acme", accounts: { x: { handle: "@acme" } } }] }));
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ brand: { name: "Other" }, output: { draftsDir: drafts }, x: { costPerPost: 0.01 } }));
  preload = path.join(tmp, "fake.mjs");
  fs.writeFileSync(preload, FAKE);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const writeItem = (id: string, extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(
    path.join(qdir, `${id}.json`),
    JSON.stringify({ id, channel: "x", draft: "2031-03-01_120000", option: 1, text: "Main post", thread: [], comment: "", status: "queued", asset: null, createdAt: "2031-03-01T12:00:00Z", ...extra })
  );
const readItem = (id: string) => JSON.parse(fs.readFileSync(path.join(qdir, `${id}.json`), "utf8"));
const ledger = () => {
  const f = path.join(drafts, "ledger.jsonl");
  return fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const run = (id: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, "--job", id], {
    env: { ...process.env, HOME: home, SHIPPOST_CONFIG: path.join(tmp, "config.json"), FAKE_STATE: path.join(tmp, "n"), ...env },
    encoding: "utf8",
    timeout: 60_000,
  });

describe("x-post.mjs and the ledger", () => {
  it("a posted job appends one line; a second job a second line", () => {
    writeItem("a1");
    expect(run("a1").status).toBe(0);
    const [l] = ledger();
    expect(l).toEqual({
      at: readItem("a1").postedAt,
      brand: "acme",
      channel: "x",
      account: "acme",
      postId: "5001",
      url: "https://x.com/i/status/5001",
      draft: "2031-03-01_120000",
      option: 1,
      kind: "text",
      cost: { amount: 0.01, currency: "USD", why: "single post at 0.01 USD per post" },
    });
    writeItem("a2", { option: 2, thread: ["two"], comment: "link" });
    expect(run("a2").status).toBe(0);
    const lines = ledger();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual(l);
    expect([lines[1].postId, lines[1].kind, lines[1].cost.amount]).toEqual(["5002", "thread", 0.03]);
  });

  it("a chain that fails part way writes nothing; its retry writes one line with the chain's first id", () => {
    writeItem("b1", { thread: ["two", "three"] });
    expect(run("b1", { FAKE_FAIL: "2" }).status).toBe(1);
    expect(readItem("b1").status).toBe("failed");
    expect(ledger()).toEqual([]);
    fs.writeFileSync(path.join(qdir, "b1.json"), JSON.stringify({ ...readItem("b1"), status: "queued" }));
    expect(run("b1").status).toBe(0);
    const lines = ledger();
    expect(lines).toHaveLength(1);
    expect(lines[0].postId).toBe("5001");
  });

  it("a ledger it cannot write never fails the post", () => {
    fs.mkdirSync(path.join(drafts, "ledger.jsonl"));
    writeItem("c1");
    const r = run("c1");
    expect(r.status).toBe(0);
    expect(readItem("c1").status).toBe("posted");
  });
});
