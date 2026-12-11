import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Acceptance check (loopit SP-X2): the one-time `node app/scripts/x-auth.mjs --port <n> --no-browser`
// runs X's OAuth 2.0 Authorization Code flow with PKCE. It reads clientId and clientSecret from
// ~/.shippost/x-keys.json, listens on http://127.0.0.1:<n>, prints the authorize URL, and on the
// callback exchanges the code at POST /2/oauth2/token, then writes the refresh token into the keys
// file (mode 600, every other key kept) without ever printing it.
//
// NEVER a real network call and NEVER a window: the script runs with a preload that replaces global
// fetch with a fake X (only x.com / twitter.com hosts answer), disables node:http(s) client requests
// (its own callback server still listens), and stubs every child_process launcher so no browser can
// open even if --no-browser were ignored. The test itself plays the browser: it hits the callback on
// 127.0.0.1 at a port it picked. HOME is a temp dir.

const script = path.resolve(__dirname, "..", "scripts", "x-auth.mjs");
const CLIENT_ID = "acme-client-id-0001";
const CLIENT_SECRET = "acme-client-secret-SHOULD-NEVER-PRINT";
const CODE = "acme-auth-code-0001";
const REFRESH = "fake-refresh-auth-SHOULD-NEVER-PRINT";
const OAUTH1 = {
  apiKey: "acme-consumer-key-0001",
  apiSecret: "acme-consumer-secret-SHOULD-NEVER-PRINT",
  accessToken: "100-acme-access-token-0001",
  accessSecret: "acme-access-secret-SHOULD-NEVER-PRINT",
};
const SCOPES = ["tweet.read", "tweet.write", "users.read", "media", "offline.access"];

const FAKE_X = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.FAKE_X_LOG;
const CLIENT_ID = process.env.FAKE_X_CLIENT_ID;
const CLIENT_SECRET = process.env.FAKE_X_CLIENT_SECRET;
const rec = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const refuse = (name) => () => { rec({ blocked: name }); throw new Error('the test blocks node:' + name); };
for (const [mod, name] of [[http, 'http'], [https, 'https']]) { mod.request = refuse(name); mod.get = refuse(name); }
// No process is ever launched (a browser opener included): recorded, never run.
const child = () => { const c = new EventEmitter(); c.pid = 0; c.stdout = null; c.stderr = null; c.stdin = null; c.unref = () => c; c.ref = () => c; c.kill = () => true; setImmediate(() => { c.emit('spawn'); c.emit('exit', 0, null); c.emit('close', 0, null); }); return c; };
const launch = (name) => (...args) => { rec({ launched: name, args: JSON.stringify(args.filter((a) => typeof a !== 'function')).slice(0, 300) }); const cb = args.find((a) => typeof a === 'function'); if (cb) setImmediate(() => cb(null, '', '')); return child(); };
const launchSync = (name, ret) => (...args) => { rec({ launched: name, args: JSON.stringify(args).slice(0, 300) }); return ret(); };
cp.spawn = launch('spawn'); cp.exec = launch('exec'); cp.execFile = launch('execFile'); cp.fork = launch('fork');
cp.spawnSync = launchSync('spawnSync', () => ({ pid: 0, status: 0, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), output: [] }));
cp.execSync = launchSync('execSync', () => Buffer.alloc(0));
cp.execFileSync = launchSync('execFileSync', () => Buffer.alloc(0));
syncBuiltinESMExports();
const bodyText = async (b) => {
  if (b == null) return '';
  if (typeof b === 'string') return b;
  if (b instanceof URLSearchParams) return b.toString();
  if (b instanceof Blob) return Buffer.from(await b.arrayBuffer()).toString('utf8');
  if (ArrayBuffer.isView(b)) return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8');
  return String(b);
};
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  let url, method, headers, body;
  if (input instanceof Request) { url = input.url; method = input.method; headers = new Headers(input.headers); body = await input.clone().text(); }
  else { url = String(input instanceof URL ? input.href : input); method = String(init.method || 'GET').toUpperCase(); headers = new Headers(init.headers || {}); body = await bodyText(init.body); }
  const u = new URL(url);
  const auth = headers.get('authorization') || '';
  rec({ method, url, auth, body: body.slice(0, 4000) });
  if (!/(^|\.)(x|twitter)\.com$/.test(u.hostname)) throw new TypeError('fetch failed: the test blocks ' + u.hostname);
  if (u.pathname === '/2/oauth2/token' && method === 'POST') {
    const f = new URLSearchParams(body);
    const basic = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : null;
    const clientOk = basic !== null ? basic === CLIENT_ID + ':' + CLIENT_SECRET : f.get('client_id') === CLIENT_ID;
    if (!clientOk) return reply(401, { error: 'unauthorized_client', error_description: 'Missing valid authorization header' });
    if (f.get('grant_type') !== 'authorization_code' || f.get('code') !== process.env.FAKE_X_CODE || !f.get('code_verifier')) return reply(400, { error: 'invalid_request', error_description: 'Value passed for the authorization code was invalid.' });
    return reply(200, { token_type: 'bearer', expires_in: 7200, access_token: 'fake-access-auth-0001', scope: 'tweet.read tweet.write users.read media offline.access', refresh_token: process.env.FAKE_X_REFRESH });
  }
  if (u.pathname === '/2/users/me') return reply(auth === 'Bearer fake-access-auth-0001' ? 200 : 401, auth === 'Bearer fake-access-auth-0001' ? { data: { id: '42', name: 'Acme', username: 'acme_social' } } : { title: 'Unauthorized', status: 401 });
  return reply(404, { title: 'Not Found Error', detail: 'the fake X has no ' + method + ' ' + u.pathname });
};
`;

type Rec = { method?: string; url?: string; auth?: string; body?: string; blocked?: string; launched?: string };

let tmp: string;
let home: string;
let preload: string;
let logFile: string;
const procs: ChildProcess[] = [];

const keysFile = () => path.join(home, ".shippost", "x-keys.json");
const writeKeys = (o: Record<string, string>) => {
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(keysFile(), JSON.stringify(o), { mode: 0o600 });
  fs.chmodSync(keysFile(), 0o600);
};
const readKeysFile = () => JSON.parse(fs.readFileSync(keysFile(), "utf8")) as Record<string, string>;
const records = (): Rec[] =>
  fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Rec) : [];
const tokenCalls = () => records().filter((r) => r.url && new URL(r.url).pathname === "/2/oauth2/token");
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => res(port));
    });
  });
}

type Run = { child: ChildProcess; out: () => string; exited: () => number | null | undefined; port: number };
async function start(): Promise<Run> {
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SHIPPOST_CONFIG: path.join(tmp, "config.json"),
    FAKE_X_LOG: logFile,
    FAKE_X_CLIENT_ID: CLIENT_ID,
    FAKE_X_CLIENT_SECRET: CLIENT_SECRET,
    FAKE_X_CODE: CODE,
    FAKE_X_REFRESH: REFRESH,
    BROWSER: "/usr/bin/false",
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
  };
  delete env.SHIPPOST_X_KEYS;
  const child = spawn(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, "--port", String(port), "--no-browser"],
    { env, stdio: ["pipe", "pipe", "pipe"] }
  );
  procs.push(child);
  let out = "";
  let code: number | null | undefined;
  child.stdout?.on("data", (d) => (out += String(d)));
  child.stderr?.on("data", (d) => (out += String(d)));
  child.on("exit", (c) => (code = c ?? -1));
  return { child, out: () => out, exited: () => code, port };
}

const AUTH_URL = /https:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/oauth2\/authorize\?[^\s"'<>]+/;
async function authorizeUrl(run: Run): Promise<URL | null> {
  for (let t = 0; t < 200; t++) {
    const m = run.out().match(AUTH_URL);
    if (m) return new URL(m[0]);
    if (run.exited() !== undefined) return null;
    await sleep(100);
  }
  return null;
}
async function hitCallback(redirect: URL, params: Record<string, string>): Promise<number> {
  const u = new URL(redirect.href);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  for (let t = 0; t < 30; t++) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(10_000) });
      await r.text().catch(() => "");
      return r.status;
    } catch {
      await sleep(200);
    }
  }
  return 0;
}
async function waitExit(run: Run, ms: number) {
  for (let t = 0; t < ms / 100 && run.exited() === undefined; t++) await sleep(100);
  return run.exited();
}
const pkceOk = (challenge: string, method: string, verifier: string) =>
  method === "S256" ? crypto.createHash("sha256").update(verifier).digest("base64url") === challenge : method === "plain" && verifier === challenge;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-x2-auth-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Acme" }, output: { draftsDir: path.join(tmp, "drafts"), picksLogFile: ".picks.jsonl" }, app: {} })
  );
  preload = path.join(tmp, "fake-x.mjs");
  fs.writeFileSync(preload, FAKE_X);
  logFile = path.join(tmp, "fetch.jsonl");
});

afterEach(() => {
  for (const p of procs.splice(0)) if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
  const leaked = records().filter((r) => r.blocked || (r.url && !/^https:\/\/([a-z0-9-]+\.)*(x|twitter)\.com\//.test(r.url)));
  fs.rmSync(tmp, { recursive: true, force: true });
  expect(leaked, "a request went somewhere other than the fake X").toEqual([]);
});

describe("x-auth.mjs: OAuth 2.0 Authorization Code with PKCE on a 127.0.0.1 callback", () => {
  it("prints the authorize URL with the scopes and PKCE, exchanges the code on the callback, writes the refresh token (mode 600, other keys kept), never prints it", async () => {
    writeKeys({ ...OAUTH1, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const run = await start();
    const auth = await authorizeUrl(run);
    expect(auth, `X2-AUTH: x-auth.mjs prints an https://x.com/i/oauth2/authorize URL (exit ${run.exited()}: ${run.out().slice(0, 400)})`).not.toBeNull();
    const q = auth!.searchParams;
    expect(q.get("response_type"), "X2-AUTH: response_type").toBe("code");
    expect(q.get("client_id"), "X2-AUTH: the client id from the keys file").toBe(CLIENT_ID);
    const redirect = new URL(q.get("redirect_uri") ?? "about:blank");
    expect(`${redirect.protocol}//${redirect.hostname}:${redirect.port}`, "X2-AUTH: the callback is http://127.0.0.1 on the --port given").toBe(`http://127.0.0.1:${run.port}`);
    const scopes = (q.get("scope") ?? "").split(/\s+/).filter(Boolean);
    for (const s of SCOPES) expect(scopes, `X2-AUTH: the scope ${s} is asked for`).toContain(s);
    expect(q.get("state"), "X2-AUTH: a state").toBeTruthy();
    expect(q.get("code_challenge"), "X2-AUTH: a PKCE code challenge").toBeTruthy();
    expect(["S256", "plain"], "X2-AUTH: a PKCE method").toContain(q.get("code_challenge_method"));
    expect(run.out().includes(CLIENT_SECRET), "the client secret is not printed").toBe(false);

    const status = await hitCallback(redirect, { code: CODE, state: q.get("state")! });
    expect(status, "the callback answers the browser").toBeGreaterThanOrEqual(200);
    const code = await waitExit(run, 20_000);
    const calls = tokenCalls();
    expect(calls.length, `X2-AUTH-EXCHANGE: the code is exchanged at /2/oauth2/token (exit ${code}: ${run.out().slice(0, 400)})`).toBeGreaterThan(0);
    const f = new URLSearchParams(calls[0].body ?? "");
    expect([f.get("grant_type"), f.get("code"), f.get("redirect_uri")], "X2-AUTH-EXCHANGE: grant, code and the same redirect_uri").toEqual([
      "authorization_code",
      CODE,
      q.get("redirect_uri"),
    ]);
    expect(pkceOk(q.get("code_challenge")!, q.get("code_challenge_method")!, f.get("code_verifier") ?? ""), "X2-AUTH-EXCHANGE: the code_verifier matches the challenge").toBe(true);
    expect(code, `X2-AUTH-SAVED: the script exits 0 once the token is saved (${run.out().slice(0, 400)})`).toBe(0);

    const k = readKeysFile();
    expect(k.refreshToken, "X2-AUTH-SAVED: the refresh token is in the keys file").toBe(REFRESH);
    expect([k.clientId, k.clientSecret], "the client id and secret are kept").toEqual([CLIENT_ID, CLIENT_SECRET]);
    expect([k.apiKey, k.apiSecret, k.accessToken, k.accessSecret], "the old OAuth 1.0a keys are kept as they were").toEqual([
      OAUTH1.apiKey,
      OAUTH1.apiSecret,
      OAUTH1.accessToken,
      OAUTH1.accessSecret,
    ]);
    expect(fs.statSync(keysFile()).mode & 0o777, "the keys file is mode 600").toBe(0o600);
    expect(fs.readdirSync(path.join(home, ".shippost")).filter((n) => /tmp|\.swp$|~$/i.test(n)), "no temp file left behind").toEqual([]);
    expect(run.out().includes(REFRESH), "the refresh token is never printed").toBe(false);
    expect(run.out().includes(CLIENT_SECRET), "the client secret is never printed").toBe(false);
  }, 60_000);

  it("a callback with the wrong state exchanges nothing and writes nothing; the right state does", async () => {
    writeKeys({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const bad = await start();
    const auth1 = await authorizeUrl(bad);
    expect(auth1, `X2-AUTH: x-auth.mjs prints an https://x.com/i/oauth2/authorize URL (exit ${bad.exited()}: ${bad.out().slice(0, 400)})`).not.toBeNull();
    const redirect1 = new URL(auth1!.searchParams.get("redirect_uri") ?? "about:blank");
    await hitCallback(redirect1, { code: CODE, state: `${auth1!.searchParams.get("state")}-forged` });
    await waitExit(bad, 2_000);
    expect(tokenCalls(), "X2-AUTH-STATE: a forged state never reaches the token endpoint").toEqual([]);
    expect(readKeysFile().refreshToken, "X2-AUTH-STATE: nothing is written").toBeUndefined();
    if (bad.exited() === undefined) bad.child.kill("SIGKILL");
    await waitExit(bad, 5_000);

    // Positive control, same path: a fresh run with the right state exchanges and saves.
    const good = await start();
    const auth2 = await authorizeUrl(good);
    expect(auth2).not.toBeNull();
    await hitCallback(new URL(auth2!.searchParams.get("redirect_uri") ?? "about:blank"), { code: CODE, state: auth2!.searchParams.get("state")! });
    const code = await waitExit(good, 20_000);
    expect(tokenCalls().length, `the right state is exchanged (exit ${code}: ${good.out().slice(0, 300)})`).toBe(1);
    expect(readKeysFile().refreshToken).toBe(REFRESH);
    expect(`${bad.out()}\n${good.out()}`.includes(REFRESH)).toBe(false);
  }, 60_000);
});
