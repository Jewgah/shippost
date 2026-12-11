import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// app/scripts/x-auth.mjs and two concurrent x-post.mjs runs, as real processes. Each one gets a
// preloaded fake `fetch` that answers X's token endpoint and logs every call to a file: nothing
// reaches X. HOME is a temp dir, so the real ~/.shippost is never read. x-auth always runs with
// --no-browser. The only real HTTP is this test calling x-auth's own 127.0.0.1 callback server.

const APP = path.resolve(__dirname, "..");
const XAUTH = path.join(APP, "scripts", "x-auth.mjs");
const XPOST = path.join(APP, "scripts", "x-post.mjs");
const CLIENT = { clientId: "acme-client-id", clientSecret: "acme-CLIENT-SECRET-value" };
const OAUTH1 = { apiKey: "acme-consumer-key", apiSecret: "acme-consumer-SECRET", accessToken: "acme-oauth1-token", accessSecret: "acme-oauth1-SECRET" };

// The fake X. A refresh token is spent with an O_EXCL marker file, so two processes racing on the
// same token see exactly what X does: the first one wins, the second gets invalid_grant.
const FAKE_X = `
import fs from 'node:fs';
import path from 'node:path';
const LOG = process.env.FAKE_X_LOG, STATE = process.env.FAKE_X_STATE;
const realFetch = globalThis.fetch;
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof URL ? input.href : input);
  const u = new URL(url);
  const headers = new Headers(init.headers || {});
  const body = typeof init.body === 'string' ? init.body : '';
  fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, method: init.method || 'GET', url, auth: headers.get('authorization') || '', body }) + '\\n');
  if (u.hostname === '127.0.0.1') return realFetch(input, init);
  if (!/(^|\\.)(x|twitter)\\.com$/.test(u.hostname)) throw new TypeError('the test blocks ' + u.hostname);
  if (u.pathname === '/2/oauth2/token') {
    const f = new URLSearchParams(body);
    if (f.get('grant_type') === 'authorization_code') {
      if (f.get('code') !== 'acme-code') return reply(400, { error: 'invalid_request' });
      return reply(200, { token_type: 'bearer', expires_in: 7200, access_token: 'acme-access-auth', refresh_token: 'acme-refresh-auth', scope: 'tweet.read tweet.write users.read media offline.access' });
    }
    const rt = f.get('refresh_token') || '';
    try { fs.writeFileSync(path.join(STATE, 'spent-' + rt), '', { flag: 'wx' }); } catch { return reply(400, { error: 'invalid_request' }); }
    // Slow enough that a second process arrives while the first one still holds the lock.
    await new Promise((r) => setTimeout(r, 300));
    return reply(200, { token_type: 'bearer', expires_in: 7200, access_token: 'acme-access-' + process.pid, refresh_token: 'acme-refresh-' + process.pid });
  }
  if (u.pathname === '/2/users/me') return reply(200, { data: { id: '1', username: 'acme_social' } });
  return reply(404, { title: 'Not Found' });
};
`;

let tmp: string;
let home: string;
let keysFile: string;
let logFile: string;
let preload: string;
const children: ChildProcess[] = [];

type Call = { pid: number; method: string; url: string; auth: string; body: string };
const calls = (): Call[] => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const tokenCalls = () => calls().filter((c) => c.url === "https://api.x.com/2/oauth2/token");
const writeKeys = (obj: Record<string, unknown>) => {
  fs.mkdirSync(path.dirname(keysFile), { recursive: true });
  fs.writeFileSync(keysFile, JSON.stringify(obj), { mode: 0o600 });
};
const readKeys = () => JSON.parse(fs.readFileSync(keysFile, "utf8"));

function start(script: string, args: string[]) {
  const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args], {
    env: { ...process.env, HOME: home, SHIPPOST_CONFIG: path.join(tmp, "config.json"), FAKE_X_LOG: logFile, FAKE_X_STATE: path.join(tmp, "state"), SHIPPOST_X_KEYS: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let out = "";
  child.stdout!.on("data", (c) => (out += c));
  child.stderr!.on("data", (c) => (out += c));
  const exited = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
  return { child, out: () => out, exited };
}

async function waitFor<T>(get: () => T | null | undefined, ms = 15_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-xauth-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(tmp, "state"), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  keysFile = path.join(home, ".shippost", "x-keys.json");
  logFile = path.join(tmp, "fetch.jsonl");
  preload = path.join(tmp, "fake-x.mjs");
  fs.writeFileSync(preload, FAKE_X);
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ output: { draftsDir: path.join(tmp, "drafts") } }));
});

afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null) c.kill("SIGKILL");
  const leaked = calls().filter((c) => !/^https:\/\/([a-z0-9-]+\.)*(x|twitter)\.com\//.test(c.url) && !c.url.startsWith("http://127.0.0.1"));
  fs.rmSync(tmp, { recursive: true, force: true });
  expect(leaked, "a request went somewhere other than the fake X").toEqual([]);
});

describe("x-auth.mjs (Authorization Code with PKCE on 127.0.0.1)", () => {
  it("prints the authorize URL; a wrong state is refused with nothing sent; the right one saves the refresh token, keeping every other key", async () => {
    writeKeys({ ...CLIENT, ...OAUTH1 });
    const port = await freePort();
    const p = start(XAUTH, ["--port", String(port), "--no-browser"]);
    const line = await waitFor(() => p.out().match(/https:\/\/x\.com\/i\/oauth2\/authorize\?\S+/)?.[0]);
    const u = new URL(line);
    const q = Object.fromEntries(u.searchParams);
    const redirect = `http://127.0.0.1:${port}/callback`;
    expect(q).toMatchObject({ response_type: "code", client_id: CLIENT.clientId, redirect_uri: redirect, scope: "tweet.read tweet.write users.read media offline.access", code_challenge_method: "S256" });
    expect(q.state.length).toBeGreaterThanOrEqual(16);
    expect(q.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // A forged callback: refused, X never asked, the file untouched, the script still waiting.
    const before = fs.readFileSync(keysFile, "utf8");
    const bad = await fetch(`${redirect}?state=not-ours&code=acme-code`);
    expect(bad.status).toBe(400);
    expect(tokenCalls()).toHaveLength(0);
    expect(fs.readFileSync(keysFile, "utf8")).toBe(before);
    expect(p.child.exitCode).toBeNull();

    const good = await fetch(`${redirect}?state=${encodeURIComponent(q.state)}&code=acme-code`);
    expect(good.status).toBe(200);
    expect(await p.exited).toBe(0);

    const [t] = tokenCalls();
    expect(t.auth).toBe(`Basic ${Buffer.from(`${CLIENT.clientId}:${CLIENT.clientSecret}`).toString("base64")}`);
    const form = Object.fromEntries(new URLSearchParams(t.body));
    expect(form).toMatchObject({ grant_type: "authorization_code", code: "acme-code", redirect_uri: redirect });
    expect(b64url(crypto.createHash("sha256").update(form.code_verifier).digest())).toBe(q.code_challenge);

    expect(readKeys()).toMatchObject({ ...CLIENT, ...OAUTH1, refreshToken: "acme-refresh-auth" });
    expect(fs.statSync(keysFile).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(keysFile))).toEqual(["x-keys.json"]);
    for (const s of [CLIENT.clientSecret, "acme-refresh-auth", "acme-access-auth"]) expect(p.out()).not.toContain(s);
  }, 30_000);

  it("no clientId/clientSecret in the keys file: exit 2, nothing listened, nothing sent", async () => {
    writeKeys({ ...OAUTH1 });
    const p = start(XAUTH, ["--port", String(await freePort()), "--no-browser"]);
    expect(await p.exited).toBe(2);
    expect(p.out()).not.toMatch(/oauth2\/authorize/);
    expect(calls()).toHaveLength(0);
  }, 30_000);
});

describe("two x-post.mjs processes refreshing at once", () => {
  it("they take the keys lock in turn: one refresh, both checks pass, the saved refresh token is the new one", async () => {
    writeKeys({ ...CLIENT, refreshToken: "acme-refresh-0" });
    const a = start(XPOST, ["--check"]);
    const b = start(XPOST, ["--check"]);
    expect([await a.exited, await b.exited], `${a.out()}\n${b.out()}`).toEqual([0, 0]);
    const refreshes = tokenCalls();
    expect(refreshes).toHaveLength(1);
    expect(new URLSearchParams(refreshes[0].body).get("refresh_token")).toBe("acme-refresh-0");
    expect(readKeys().refreshToken).toBe(`acme-refresh-${refreshes[0].pid}`);
    const me = calls().filter((c) => c.url === "https://api.x.com/2/users/me");
    expect(me.map((c) => c.auth)).toEqual([`Bearer acme-access-${refreshes[0].pid}`, `Bearer acme-access-${refreshes[0].pid}`]);
    expect(fs.readdirSync(path.dirname(keysFile))).toEqual(["x-keys.json"]);
  }, 30_000);
});
