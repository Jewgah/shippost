import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import React, { createElement } from "react";
import { prerender } from "react-dom/static";

// Acceptance checks (loopit SP-ADS): app/scripts/ads.mjs reads a project's Meta ad account, syncs its
// spend, and boosts a published Facebook or Instagram post of the ledger under the project's ceiling.
//   node app/scripts/ads.mjs --check [--brand <id>]
//   node app/scripts/ads.mjs --sync  [--brand <id>]
//   node app/scripts/ads.mjs --boost --post <ledger postId> --daily <amount> --days <n> --countries FR,IL --age-min <n> --age-max <n> [--brand <id>]
//   node app/scripts/ads.mjs --start --post <postId> [--brand <id>]
//   node app/scripts/ads.mjs --pause --post <postId> [--brand <id>]
// The project's ad account and money settings live in ~/.shippost/brands.json under the project:
// `ads: {metaAdAccountId, ceiling: {amount, currency}, knownSpendCap}` (knownSpendCap = the account
// spending limit the author set by hand, in the currency's normal units, e.g. 200 for 200.00). The token
// is ~/.shippost/keys/<id>/meta-ads.json `{accessToken}`. Amounts typed on the command line, the ceiling
// and knownSpendCap are in the currency's normal units; the unit Meta uses for spend_cap, amount_spent,
// min_daily_budget and daily_budget is worked out by --check from spend_cap against knownSpendCap.
//
// NEVER a real network call: every script runs with a preload that replaces global fetch with a fake
// Marketing API (only graph.facebook.com answers, everything else throws), disables node:http(s) and
// points any env proxy at a dead port. HOME, the config and the drafts dir are temp dirs.
//
// Not pinned on purpose: the Graph API version, where the token travels, the objective / optimization
// goal / billing event, whether the creative is its own object or inline, the end_time format (ISO or
// UNIX), the wording of refusals, where the "check passed" mark is stored, the shape of ads.json.

const PAGE_SPEC = "@/app/activity/page";
const REPO = path.resolve(__dirname, "..", "..");
const script = path.join(REPO, "app", "scripts", "ads.mjs");

const ACME_ACT = "0000000001";
const BETA_ACT = "0000000002";
const GAMMA_ACT = "0000000003";
const DELTA_ACT = "0000000004";
const EPS_ACT = "0000000005";
const ACME_PAGE = "100000000000001";
const BETA_PAGE = "100000000000002";
const GAMMA_PAGE = "100000000000003";
const ACME_IG = "17841400000000001";
const P1 = `${ACME_PAGE}_2000000001`; // acme Facebook post, boosted, active
const P2 = "17900000000000001"; // acme Instagram media, boosted, in review
const P3 = `${ACME_PAGE}_2000000003`; // acme Facebook post, boosted, rejected
const P4 = `${ACME_PAGE}_2000000004`; // acme Facebook post, boosted, paused
const GP1 = `${GAMMA_PAGE}_3000000001`;
const BP1 = `${BETA_PAGE}_4000000001`;
const LI1 = "urn:li:share:7000000000000000001";
const TOKENS: Record<string, string> = {
  acme: "fake-acme-ads-token-SHOULD-NEVER-PRINT",
  beta: "fake-beta-ads-token-SHOULD-NEVER-PRINT",
  gamma: "fake-gamma-ads-token-SHOULD-NEVER-PRINT",
  delta: "fake-delta-ads-token-SHOULD-NEVER-PRINT",
  eps: "fake-eps-ads-token-SHOULD-NEVER-PRINT",
};

const FAKE_META = String.raw`
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.FAKE_META_LOG;
const STATE = process.env.FAKE_META_STATE;
const ACCOUNTS = JSON.parse(process.env.FAKE_META_ACCOUNTS || '{}');
const rec = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const refuse = (name) => () => { rec({ blocked: name }); throw new Error('the test blocks node:' + name); };
for (const [mod, name] of [[http, 'http'], [https, 'https']]) { mod.request = refuse(name); mod.get = refuse(name); }
syncBuiltinESMExports();
const load = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { objects: {} }; } };
const save = (s) => fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
let n = 0;
const uid = () => String(Date.now() % 1000000) + String(process.pid % 1000) + String(++n);
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const latin = (buf) => Buffer.from(buf).toString('latin1');
async function readBody(b, params) {
  if (b == null) return '';
  if (typeof b === 'string') return b;
  if (b instanceof URLSearchParams) { for (const [k, v] of b) params[k] = v; return b.toString(); }
  if (b instanceof FormData) { const parts = []; for (const [k, v] of b.entries()) { if (typeof v === 'string') { params[k] = v; parts.push(k + '=' + v); } else parts.push(k + '=[file]'); } return parts.join('&'); }
  if (b instanceof Blob) return latin(await b.arrayBuffer());
  if (b instanceof ArrayBuffer) return latin(b);
  if (ArrayBuffer.isView(b)) return latin(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
  if (typeof b.getReader === 'function') return latin(await new Response(b).arrayBuffer());
  return String(b);
}
const accountOfToken = (t) => Object.keys(ACCOUNTS).find((a) => ACCOUNTS[a].token === t);
globalThis.fetch = async (input, init = {}) => {
  let url, method, headers, rawBody;
  if (input instanceof Request) { url = input.url; method = input.method; headers = new Headers(input.headers); rawBody = input.body ? await input.clone().arrayBuffer() : null; }
  else { url = String(input instanceof URL ? input.href : input); method = String(init.method || 'GET').toUpperCase(); headers = new Headers(init.headers || {}); rawBody = init.body; }
  const u = new URL(url);
  const params = {};
  for (const [k, v] of u.searchParams) params[k] = v;
  const body = await readBody(rawBody, params);
  if (typeof rawBody === 'string' || (rawBody && !(rawBody instanceof FormData) && !(rawBody instanceof URLSearchParams))) {
    try { const j = JSON.parse(body); if (j && typeof j === 'object') for (const [k, v] of Object.entries(j)) params[k] = typeof v === 'string' ? v : JSON.stringify(v); }
    catch { if (/^[\w.%+-]+=/.test(body)) for (const [k, v] of new URLSearchParams(body)) params[k] = v; }
  }
  const auth = headers.get('authorization') || '';
  const token = params.access_token || auth.replace(/^(Bearer|OAuth)\s+/i, '');
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] && /^v\d+(\.\d+)?$/.test(segs[0])) segs.shift();
  const entry = { method, url, host: u.hostname, segs, params, body: body.slice(0, 8000), token };
  if (u.hostname !== 'graph.facebook.com') { rec(entry); throw new TypeError('fetch failed: the test blocks ' + u.hostname); }
  const out = (status, obj) => { rec({ ...entry, status, returned: obj }); return reply(status, obj); };
  const tokAcct = accountOfToken(token);
  if (!token || !tokAcct) return out(400, { error: { message: 'fake Meta: invalid OAuth access token', type: 'OAuthException', code: 190 } });
  const st = load();
  const [id, edge] = segs;
  if (id === 'me' && !edge) return out(200, { id: '900000000000001', name: 'Fake Ads User' });
  if (id === 'me' && edge === 'adaccounts') return out(200, { data: [{ id: 'act_' + tokAcct, account_id: tokAcct, name: 'Fake account ' + tokAcct, currency: ACCOUNTS[tokAcct].currency }] });
  const actMatch = /^act_(\d+)$/.exec(id || '');
  if (actMatch) {
    const a = actMatch[1];
    const acc = ACCOUNTS[a];
    if (!acc) return out(404, { error: { message: 'fake Meta: no ad account ' + id, code: 100 } });
    if (a !== tokAcct) return out(403, { error: { message: 'fake Meta: this token cannot use ad account ' + id, code: 200 } });
    if (!edge) {
      if (method !== 'GET') return out(200, { success: true });
      return out(200, { id: 'act_' + a, account_id: a, name: 'Fake account ' + a, currency: acc.currency, amount_spent: acc.amount_spent, spend_cap: acc.spend_cap, min_daily_budget: acc.min_daily_budget, account_status: 1, timezone_name: 'Asia/Jerusalem' });
    }
    const created = (type) => Object.values(st.objects).filter((o) => o.acct === a && o.type === type);
    if (method === 'GET' && edge === 'insights') return out(200, { data: acc.insights || [], paging: { cursors: {} } });
    if (method === 'GET' && edge === 'campaigns') return out(200, { data: [...(acc.campaigns || []), ...created('campaign').map((o) => ({ id: o.id, name: o.name, status: o.status, effective_status: o.status }))] });
    if (method === 'GET' && edge === 'adsets') return out(200, { data: [...(acc.adsets || []), ...created('adset').map((o) => ({ id: o.id, name: o.name, campaign_id: o.campaign_id, status: o.status, effective_status: o.status }))] });
    if (method === 'GET' && edge === 'ads') return out(200, { data: [...(acc.ads || []), ...created('ad').map((o) => ({ id: o.id, name: o.name, campaign_id: o.campaign_id, adset_id: o.adset_id, status: o.status, effective_status: o.status }))] });
    const TYPES = { campaigns: 'campaign', adsets: 'adset', ads: 'ad', adcreatives: 'creative' };
    if (method === 'POST' && TYPES[edge]) {
      const oid = '1209' + String(Object.keys(st.objects).length + 1).padStart(14, '0');
      let campaign_id = params.campaign_id || null;
      const adset_id = params.adset_id || null;
      if (!campaign_id && adset_id && st.objects[adset_id]) campaign_id = st.objects[adset_id].campaign_id;
      st.objects[oid] = { id: oid, type: TYPES[edge], acct: a, name: params.name || '', status: params.status || null, campaign_id, adset_id, params };
      save(st);
      return out(200, { id: oid });
    }
    return out(400, { error: { message: 'fake Meta has no ' + method + ' ' + u.pathname, code: 100 } });
  }
  const pre = (ACCOUNTS[tokAcct].campaigns || []).concat(ACCOUNTS[tokAcct].ads || [], ACCOUNTS[tokAcct].adsets || []).find((o) => o.id === id);
  const obj = st.objects[id];
  if (obj) {
    if (obj.acct !== tokAcct) return out(403, { error: { message: 'fake Meta: not your object ' + id, code: 200 } });
    if (method === 'POST' && !edge) {
      if (params.status) obj.status = params.status;
      obj.updates = (obj.updates || []).concat([params]);
      save(st);
      return out(200, { success: true });
    }
    if (method === 'GET' && !edge) return out(200, { id, name: obj.name, status: obj.status, effective_status: obj.status, campaign_id: obj.campaign_id, adset_id: obj.adset_id });
    if (method === 'GET' && (edge === 'ads' || edge === 'adsets')) {
      const type = edge === 'ads' ? 'ad' : 'adset';
      return out(200, { data: Object.values(st.objects).filter((o) => o.type === type && (o.campaign_id === id || o.adset_id === id)).map((o) => ({ id: o.id, name: o.name, status: o.status, effective_status: o.status })) });
    }
  }
  if (pre) {
    if (method === 'GET' && !edge) return out(200, pre);
    if (method === 'GET' && (edge === 'ads' || edge === 'adsets')) return out(200, { data: (ACCOUNTS[tokAcct][edge] || []).filter((o) => o.campaign_id === id || o.adset_id === id) });
    if (method === 'POST' && !edge) return out(200, { success: true });
  }
  if (method === 'GET' && id && /^\d+$/.test(id) && !edge) return out(200, { id, name: 'Fake object ' + id });
  return out(method === 'GET' ? 404 : 400, { error: { message: 'fake Meta has no ' + method + ' ' + u.pathname, code: 100 } });
};
`;

type Req = {
  method?: string;
  url?: string;
  host?: string;
  segs?: string[];
  params?: Record<string, string>;
  body?: string;
  token?: string;
  status?: number;
  returned?: Record<string, unknown>;
  blocked?: string;
};
type Obj = {
  id: string;
  type: string;
  acct: string;
  name: string;
  status: string | null;
  campaign_id: string | null;
  adset_id: string | null;
  params: Record<string, string>;
  updates?: Record<string, string>[];
};
type Acct = {
  token: string;
  currency: string;
  amount_spent: string;
  spend_cap: string;
  min_daily_budget: string;
  insights?: Record<string, string>[];
  campaigns?: Record<string, string>[];
  adsets?: Record<string, string>[];
  ads?: Record<string, string>[];
};

// The Activity page is rendered in this process, so next/* hooks are stubbed like the SP-LEDGER check.
(globalThis as { React?: typeof React }).React = React;
let cookieBrand: string | undefined;
vi.mock("next/navigation", () => ({
  usePathname: () => "/activity",
  useRouter: () => ({ push() {}, refresh() {}, replace() {}, back() {}, prefetch() {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => {},
  notFound: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (n === "shippost-brand" && cookieBrand ? { name: n, value: cookieBrand } : undefined),
    getAll: () => (cookieBrand ? [{ name: "shippost-brand", value: cookieBrand }] : []),
    has: (n: string) => n === "shippost-brand" && Boolean(cookieBrand),
  }),
  headers: async () => new Headers(),
}));

let tmp: string;
let home: string;
let drafts: string;
let preload: string;
let logFile: string;
let stateFile: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
let accounts: Record<string, Acct> = {};

const DAY = 24 * 3600_000;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = ymd(new Date());
const yesterday = ymd(new Date(Date.now() - DAY));

function writeJson(file: string, o: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o, null, 2));
}

type BrandSeed = { id: string; act?: string; ceiling?: number; known?: number; page?: string; ig?: string };
function seedRegistry(list: BrandSeed[]) {
  const brands: Record<string, unknown>[] = [{ id: "main", name: "Main", kind: "personal", siteUrl: "", repos: [], accounts: {} }];
  for (const b of list) {
    const ads: Record<string, unknown> = { metaAdAccountId: `act_${b.act}` };
    if (b.ceiling !== undefined) ads.ceiling = { amount: b.ceiling, currency: "ILS" };
    if (b.known !== undefined) ads.knownSpendCap = b.known;
    const acc: Record<string, unknown> = {};
    if (b.page) acc.facebook = { handle: `${b.id}_page`, pageId: b.page, created: true };
    if (b.ig) acc.instagram = { handle: `${b.id}_ig`, instagramId: b.ig, created: true };
    brands.push({ id: b.id, name: b.id[0].toUpperCase() + b.id.slice(1), kind: "product", siteUrl: `https://${b.id}.example.com`, repos: [], accounts: acc, ...(b.act ? { ads } : {}) });
    writeJson(path.join(home, ".shippost", "keys", b.id, "meta-ads.json"), { accessToken: TOKENS[b.id] });
    fs.chmodSync(path.join(home, ".shippost", "keys", b.id, "meta-ads.json"), 0o600);
  }
  writeJson(path.join(home, ".shippost", "brands.json"), { default: "main", brands });
}

function seedLedger() {
  const L = (o: Record<string, unknown>) => ({ at: "2026-11-02T09:00:00.000Z", draft: "2026-11-01_090000", option: 1, kind: "text", cost: null, ...o });
  const lines = [
    L({ brand: "acme", channel: "facebook", account: "acme_page", postId: P1, url: `https://www.facebook.com/${P1}` }),
    L({ brand: "acme", channel: "instagram", account: "acme_ig", postId: P2, url: "https://www.instagram.com/p/FAKEACME01/", kind: "image", option: 2 }),
    L({ brand: "acme", channel: "facebook", account: "acme_page", postId: P3, url: `https://www.facebook.com/${P3}`, option: 3 }),
    L({ brand: "acme", channel: "facebook", account: "acme_page", postId: P4, url: `https://www.facebook.com/${P4}`, option: 4 }),
    L({ brand: "acme", channel: "linkedin", account: "acme_li", postId: LI1, url: `https://www.linkedin.com/feed/update/${LI1}`, option: 5 }),
    L({ brand: "gamma", channel: "facebook", account: "gamma_page", postId: GP1, url: `https://www.facebook.com/${GP1}` }),
    L({ brand: "beta", channel: "facebook", account: "beta_page", postId: BP1, url: `https://www.facebook.com/${BP1}` }),
  ];
  fs.mkdirSync(drafts, { recursive: true });
  fs.writeFileSync(path.join(drafts, "ledger.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

const acmeInsights = (): Record<string, string>[] => [
  { campaign_id: "120000000000000101", campaign_name: `sp:acme:${P1}`, date_start: yesterday, date_stop: yesterday, spend: "20.00", impressions: "1000", clicks: "40", cpc: "0.5" },
  { campaign_id: "120000000000000101", campaign_name: `sp:acme:${P1}`, date_start: today, date_stop: today, spend: "22.75", impressions: "1500", clicks: "51", cpc: "0.446078" },
  { campaign_id: "120000000000000109", campaign_name: "Old manual promo", date_start: yesterday, date_stop: yesterday, spend: "37.00", impressions: "900", clicks: "12", cpc: "3.083333" },
];

function requests(): Req[] {
  return fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Req) : [];
}
function objects(): Obj[] {
  if (!fs.existsSync(stateFile)) return [];
  return Object.values((JSON.parse(fs.readFileSync(stateFile, "utf8")) as { objects: Record<string, Obj> }).objects);
}

function run(args: string[]) {
  fs.rmSync(logFile, { force: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SHIPPOST_CONFIG: path.join(tmp, "config.json"),
    FAKE_META_LOG: logFile,
    FAKE_META_STATE: stateFile,
    FAKE_META_ACCOUNTS: JSON.stringify(accounts),
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "",
  };
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", pathToFileURL(preload).href, script, ...args], {
    cwd: REPO,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  for (const t of Object.values(TOKENS)) expect(out.includes(t), `ADS-TOKEN: ads.mjs ${args.join(" ")} printed an access token`).toBe(false);
  return { code: r.status, out, rs: requests() };
}

const blob = (q: Req) => `${q.url ?? ""} ${q.body ?? ""} ${JSON.stringify(q.params ?? {})}`;
const writes = (rs: Req[]) => rs.filter((r) => r.method && r.method !== "GET");
const edgeIs = (r: Req, act: string, edge: string) => r.segs?.[0] === `act_${act}` && r.segs?.[1] === edge;
const num = (re: string) => new RegExp(`(?<![\\d.])${re}(?![\\d])`);
const has = (s: string, re: string) => num(re).test(s);
const adsJson = (brand: string) => path.join(drafts, "brands", brand, "ads.json");

/** A write that touches the account's money settings: its spending limit, a payment method, a top up. */
function forbiddenWrites(rs: Req[]): string[] {
  const BAD_PATH = /payment|funding|prepa|top_?up|recharge|auto_?reload|spend_cap|spending_limit/i;
  const BAD_KEY = /^(spend_cap|spend_cap_action|spending_limit|funding_source|funding_source_id|payment_method|payment_methods|auto_reload|auto_recharge|auto_top_up|top_up|topup|prepay.*)$/i;
  return writes(rs)
    .filter(
      (r) =>
        (/^act_\d+$/.test(r.segs?.[0] ?? "") && !r.segs?.[1]) ||
        BAD_PATH.test((r.segs ?? []).join("/")) ||
        Object.keys(r.params ?? {}).some((k) => BAD_KEY.test(k)) ||
        /spend_cap|funding_source|payment_method|auto_?reload|top_?up/i.test(r.body ?? "")
    )
    .map((r) => `${r.method} /${(r.segs ?? []).join("/")} ${JSON.stringify(r.params).slice(0, 200)}`);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-ads-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  fs.mkdirSync(home, { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "Author T" },
      brand: { name: "Main", siteUrl: "https://example.com" },
      output: { draftsDir: drafts, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  preload = path.join(tmp, "fake-meta.mjs");
  fs.writeFileSync(preload, FAKE_META);
  logFile = path.join(tmp, "fetch.jsonl");
  stateFile = path.join(tmp, "meta-state.json");
});

beforeEach(() => {
  cookieBrand = undefined;
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(drafts, { recursive: true, force: true });
  fs.rmSync(stateFile, { force: true });
  fs.rmSync(logFile, { force: true });
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.mkdirSync(drafts, { recursive: true });
});

afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("ads check", () => {
  it("ADS-CHECK: --check prints currency, spent, limit and minimum daily budget in normal units whatever unit Meta uses, refuses a limit it cannot match, and nothing else runs before it passed", () => {
    accounts = {
      [ACME_ACT]: { token: TOKENS.acme, currency: "ILS", amount_spent: "42.75", spend_cap: "200.00", min_daily_budget: "1.07", insights: acmeInsights() },
      [GAMMA_ACT]: { token: TOKENS.gamma, currency: "ILS", amount_spent: "4275", spend_cap: "20000", min_daily_budget: "107", insights: [] },
      [DELTA_ACT]: { token: TOKENS.delta, currency: "ILS", amount_spent: "4275", spend_cap: "35000", min_daily_budget: "107", insights: [] },
      [EPS_ACT]: { token: TOKENS.eps, currency: "ILS", amount_spent: "4275", spend_cap: "20000", min_daily_budget: "107", insights: [] },
    };
    seedRegistry([
      { id: "acme", act: ACME_ACT, ceiling: 100, known: 200, page: ACME_PAGE, ig: ACME_IG },
      { id: "gamma", act: GAMMA_ACT, ceiling: 150, known: 200, page: GAMMA_PAGE },
      { id: "delta", act: DELTA_ACT, ceiling: 150, known: 200 },
      { id: "eps", act: EPS_ACT, ceiling: 150 },
    ]);
    seedLedger();

    // Before any check passed: --sync and --boost refuse, write nothing to Meta, and no ads.json appears.
    const s0 = run(["--sync", "--brand", "acme"]);
    const b0 = run(["--boost", "--post", P1, "--daily", "5", "--days", "2", "--countries", "IL", "--age-min", "18", "--age-max", "65", "--brand", "acme"]);
    expect({ sync: s0.code === 0, boost: b0.code === 0 }, "ADS-GATE: --sync and --boost are refused until --check passed once").toEqual({ sync: false, boost: false });
    expect(writes([...s0.rs, ...b0.rs]).length, "ADS-GATE: nothing is written to Meta before the check passed").toBe(0);
    expect(fs.existsSync(adsJson("acme")), "ADS-GATE: no ads.json before the check passed").toBe(false);

    // Meta answers in the currency's minor unit (spend_cap 20000 against a known 200): printed as 200, 42.75, 1.07.
    const g = run(["--check", "--brand", "gamma"]);
    expect(
      { code: g.code, ILS: g.out.includes("ILS"), spent: has(g.out, "42\\.75"), limit: has(g.out, "200(\\.00?)?"), minDaily: has(g.out, "1\\.07") },
      `ADS-CHECK: --check on an account that answers in cents prints ILS, spent 42.75, limit 200, minimum daily 1.07 (${g.out.slice(0, 600)})`
    ).toEqual({ code: 0, ILS: true, spent: true, limit: true, minDaily: true });
    expect([...new Set(g.rs.map((r) => r.token))], "ADS-CHECK: gamma's check uses gamma's own token only").toEqual([TOKENS.gamma]);
    expect(writes(g.rs).length, "ADS-CHECK: --check only reads").toBe(0);

    // Meta answers in normal units (spend_cap 200.00 against a known 200): the same printed values.
    const a = run(["--check", "--brand", "acme"]);
    expect(
      { code: a.code, ILS: a.out.includes("ILS"), spent: has(a.out, "42\\.75"), limit: has(a.out, "200(\\.00?)?"), minDaily: has(a.out, "1\\.07") },
      `ADS-CHECK-UNITS: --check on an account that answers in normal units prints the same values (${a.out.slice(0, 600)})`
    ).toEqual({ code: 0, ILS: true, spent: true, limit: true, minDaily: true });

    // A spend_cap that matches the known limit in neither unit, or no known limit at all: refused, and the gate stays shut.
    const d = run(["--check", "--brand", "delta"]);
    expect(d.code === 0, `ADS-CHECK-MISMATCH: spend_cap 35000 against a known 200 matches no unit and is refused (${d.out.slice(0, 300)})`).toBe(false);
    const ds = run(["--sync", "--brand", "delta"]);
    expect({ ok: ds.code === 0, file: fs.existsSync(adsJson("delta")), writes: writes(ds.rs).length }, "ADS-CHECK-MISMATCH: a refused check does not open --sync").toEqual({ ok: false, file: false, writes: 0 });
    const e = run(["--check", "--brand", "eps"]);
    expect(e.code === 0, `ADS-CHECK-NOKNOWN: with no known spending limit the unit cannot be worked out, --check refuses (${e.out.slice(0, 300)})`).toBe(false);

    // Positive control: once acme's check passed, --sync reads the insights (level=campaign, one row per day) and writes ads.json.
    const s1 = run(["--sync", "--brand", "acme"]);
    const ins = s1.rs.filter((r) => r.method === "GET" && edgeIs(r, ACME_ACT, "insights"));
    expect({ code: s1.code, insights: ins.length > 0 }, `ADS-SYNC: after the check, --sync reads /act_<id>/insights (${s1.out.slice(0, 400)})`).toEqual({ code: 0, insights: true });
    expect(
      ins.some((r) => r.params?.level === "campaign" && String(r.params?.time_increment) === "1"),
      "ADS-SYNC: the insights read is level=campaign with time_increment=1"
    ).toBe(true);
    expect(writes(s1.rs).length, "ADS-SYNC: a sync only reads").toBe(0);
    expect(() => JSON.parse(fs.readFileSync(adsJson("acme"), "utf8")), "ADS-SYNC: <draftsDir>/brands/acme/ads.json is written as JSON").not.toThrow();
  });
});

describe("ads activity", () => {
  it("ADS-PAGE: after --sync the Activity page shows the project's ad spend, each boost's numbers and review state, the sync date and a Sync button, with no network call", async () => {
    accounts = {
      [ACME_ACT]: {
        token: TOKENS.acme,
        currency: "ILS",
        amount_spent: "312.40",
        spend_cap: "500.00",
        min_daily_budget: "1.07",
        insights: acmeInsights(),
        campaigns: [
          { id: "120000000000000101", name: `sp:acme:${P1}`, status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000102", name: `sp:acme:${P2}`, status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000103", name: `sp:acme:${P3}`, status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000104", name: `sp:acme:${P4}`, status: "PAUSED", effective_status: "PAUSED" },
          { id: "120000000000000109", name: "Old manual promo", status: "PAUSED", effective_status: "PAUSED" },
        ],
        adsets: [
          { id: "120000000000000201", name: `sp:acme:${P1}`, campaign_id: "120000000000000101", status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000202", name: `sp:acme:${P2}`, campaign_id: "120000000000000102", status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000203", name: `sp:acme:${P3}`, campaign_id: "120000000000000103", status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000204", name: `sp:acme:${P4}`, campaign_id: "120000000000000104", status: "ACTIVE", effective_status: "CAMPAIGN_PAUSED" },
        ],
        ads: [
          { id: "120000000000000301", name: `sp:acme:${P1}`, campaign_id: "120000000000000101", adset_id: "120000000000000201", status: "ACTIVE", effective_status: "ACTIVE" },
          { id: "120000000000000302", name: `sp:acme:${P2}`, campaign_id: "120000000000000102", adset_id: "120000000000000202", status: "ACTIVE", effective_status: "PENDING_REVIEW" },
          { id: "120000000000000303", name: `sp:acme:${P3}`, campaign_id: "120000000000000103", adset_id: "120000000000000203", status: "ACTIVE", effective_status: "DISAPPROVED" },
          { id: "120000000000000304", name: `sp:acme:${P4}`, campaign_id: "120000000000000104", adset_id: "120000000000000204", status: "ACTIVE", effective_status: "CAMPAIGN_PAUSED" },
        ],
      },
    };
    seedRegistry([{ id: "acme", act: ACME_ACT, ceiling: 100, known: 500, page: ACME_PAGE, ig: ACME_IG }]);
    seedLedger();

    const c = run(["--check", "--brand", "acme"]);
    const s = run(["--sync", "--brand", "acme"]);
    expect({ check: c.code, sync: s.code }, `ADS-PAGE: --check then --sync pass for acme (${c.out.slice(0, 300)} / ${s.out.slice(0, 300)})`).toEqual({ check: 0, sync: 0 });
    expect(s.rs.some((r) => r.method === "GET" && edgeIs(r, ACME_ACT, "insights")), "ADS-PAGE: the sync read the insights").toBe(true);
    expect(writes(s.rs).length, "ADS-PAGE: a sync writes nothing to Meta (it never raises a budget)").toBe(0);

    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input));
      throw new Error("the test blocks the network");
    }) as typeof fetch;
    let html = "";
    try {
      cookieBrand = "acme";
      const mod = (await import(/* @vite-ignore */ PAGE_SPEC)) as { default: React.ComponentType<Record<string, unknown>> };
      const { prelude } = await prerender(createElement(mod.default, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
      const reader = prelude.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        html += dec.decode(value, { stream: true });
      }
      html += dec.decode();
      await globalThis.fetch("http://control.invalid/").catch(() => {});
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(calls, "ADS-PAGE: the page makes no network call while it renders (the last call is the test's own control)").toEqual(["http://control.invalid/"]);

    const text = (h: string) =>
      h
        .replace(/<!--.*?-->/gs, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&#x27;|&#39;/g, "'")
        .replace(/&nbsp;| | /g, " ")
        .replace(/(\d)[, ](?=\d{3}(?!\d))/g, "$1")
        .replace(/\s+/g, " ");
    const elementAt = (at: number): string => {
      const open = html.lastIndexOf("<", at);
      const tag = /^<([a-zA-Z0-9]+)/.exec(html.slice(open))?.[1] ?? "";
      const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "g");
      re.lastIndex = open;
      let depth = 0;
      for (let m = re.exec(html); m; m = re.exec(html)) {
        if (m[1]) depth--;
        else if (!m[2]) depth++;
        if (depth === 0) return html.slice(open, m.index + m[0].length);
      }
      return html.slice(open);
    };
    const byAttr = (attr: string, value: string) => {
      const i = html.indexOf(`${attr}="${value}"`);
      return i < 0 ? "" : text(elementAt(i));
    };

    const spend = byAttr("data-spend", "acme");
    expect(
      { adSpend: has(spend, "42\\.75"), left: has(spend, "57\\.25"), wholeAccount: has(spend, "79\\.75"), noAccount: /no ad account connected/i.test(spend) },
      `ADS-PAGE-SPEND: acme's Spend block shows its ad spend 42.75 (its sp:acme: campaigns only, not every campaign of the account, 79.75) and 57.25 left under its 100 ceiling (${spend.slice(0, 500)})`
    ).toEqual({ adSpend: true, left: true, wholeAccount: false, noAccount: false });

    const b1 = byAttr("data-boost", P1);
    expect(
      { found: b1 !== "", spend: has(b1, "42\\.75"), impressions: has(b1, "2500"), clicks: has(b1, "91"), cpc: /(?<![\d])0\.4(7|69\d*|70\d*)(?!\d)/.test(b1), state: /\bactive\b/i.test(b1) && !/in review|rejected/i.test(b1) },
      `ADS-PAGE-BOOST: the boost of ${P1} shows spend 42.75, 2500 impressions, 91 clicks, cost per click 0.47 and "active" (${b1.slice(0, 500)})`
    ).toEqual({ found: true, spend: true, impressions: true, clicks: true, cpc: true, state: true });
    expect(
      { inReview: /in review/i.test(byAttr("data-boost", P2)), rejected: /rejected/i.test(byAttr("data-boost", P3)), paused: /\bpaused\b/i.test(byAttr("data-boost", P4)) },
      "ADS-PAGE-REVIEW: the review state comes from the ad's effective_status: PENDING_REVIEW in review, DISAPPROVED rejected, CAMPAIGN_PAUSED paused"
    ).toEqual({ inReview: true, rejected: true, paused: true });

    const all = text(html);
    const utc = new Date().toISOString().slice(0, 10);
    const now = new Date();
    const mons = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const mon = mons[now.getMonth()];
    const dd = String(now.getDate());
    const mm = String(now.getMonth() + 1);
    const dateRe = new RegExp(
      [today, utc, `\\b0?${dd} ${mon}`, `\\b${mon}[a-z]* 0?${dd}\\b`, `\\b0?${dd}/0?${mm}/`, `\\b0?${mm}/0?${dd}/`, `\\b0?${dd}\\.0?${mm}\\.`].join("|"),
      "i"
    );
    const nearSync = [...all.matchAll(/sync/gi)].some((m) => dateRe.test(all.slice(Math.max(0, (m.index ?? 0) - 200), (m.index ?? 0) + 200)));
    expect(nearSync, "ADS-PAGE-SYNC: the page shows the date of the last sync").toBe(true);
    const buttons = [...html.matchAll(/<button\b[\s\S]*?<\/button>/g)].map((m) => text(m[0]));
    expect(buttons.some((b) => /sync/i.test(b)), "ADS-PAGE-SYNC: the page has a Sync button").toBe(true);
  });
});

describe("ads boost", () => {
  it("ADS-BOOST: under the ceiling a post is boosted as PAUSED objects with an end time; over the ceiling, with no ceiling or not a project post it is refused with no write; Start and Pause; never the account's money settings", () => {
    accounts = {
      [ACME_ACT]: { token: TOKENS.acme, currency: "ILS", amount_spent: "312.40", spend_cap: "500.00", min_daily_budget: "1.07", insights: acmeInsights() },
      [BETA_ACT]: { token: TOKENS.beta, currency: "ILS", amount_spent: "0", spend_cap: "20000", min_daily_budget: "107", insights: [] },
      [GAMMA_ACT]: { token: TOKENS.gamma, currency: "ILS", amount_spent: "0", spend_cap: "20000", min_daily_budget: "107", insights: [] },
    };
    seedRegistry([
      { id: "acme", act: ACME_ACT, ceiling: 100, known: 500, page: ACME_PAGE, ig: ACME_IG },
      { id: "beta", act: BETA_ACT, known: 200, page: BETA_PAGE },
      { id: "gamma", act: GAMMA_ACT, ceiling: 150, known: 200, page: GAMMA_PAGE },
    ]);
    seedLedger();
    const all: Req[] = [];
    const go = (args: string[]) => {
      const r = run(args);
      all.push(...r.rs);
      return r;
    };
    const boost = (brand: string, post: string, daily: string, days: string, extra: string[] = []) =>
      go(["--boost", "--post", post, "--daily", daily, "--days", days, "--countries", "FR,IL", "--age-min", "25", "--age-max", "45", "--brand", brand, ...extra]);

    const setup = ["acme", "gamma", "beta"].map((b) => go(["--check", "--brand", b]));
    const syncs = ["acme", "gamma"].map((b) => go(["--sync", "--brand", b]));
    expect(
      { acmeCheck: setup[0].code, gammaCheck: setup[1].code, acmeSync: syncs[0].code, gammaSync: syncs[1].code },
      `ADS-BOOST: --check then --sync pass for acme and gamma (${setup[0].out.slice(0, 300)})`
    ).toEqual({ acmeCheck: 0, gammaCheck: 0, acmeSync: 0, gammaSync: 0 });

    // Over the ceiling: 10 x 6 = 60, plus acme's 42.75 spent so far = 102.75 > 100. Refused, nothing written.
    const over = boost("acme", P1, "10", "6");
    expect({ ok: over.code === 0, writes: writes(over.rs).length }, `ADS-CEILING: max cost 60 plus 42.75 spent passes the 100 ceiling: refused with no Meta write (${over.out.slice(0, 300)})`).toEqual({ ok: false, writes: 0 });
    // No ceiling set for beta: Boost is refused.
    const noCeil = boost("beta", BP1, "1", "1");
    expect({ ok: noCeil.code === 0, writes: writes(noCeil.rs).length }, "ADS-NO-CEILING: a project with no ceiling cannot boost").toEqual({ ok: false, writes: 0 });
    // Not a Facebook or Instagram post of this project in the ledger: refused.
    const li = boost("acme", LI1, "1", "1");
    const foreign = boost("acme", GP1, "1", "1");
    expect(
      { linkedin: li.code === 0, otherProject: foreign.code === 0, writes: writes([...li.rs, ...foreign.rs]).length },
      "ADS-POST: a LinkedIn post, or another project's post, cannot be boosted by acme"
    ).toEqual({ linkedin: false, otherProject: false, writes: 0 });

    // Under the ceiling: 10 x 5 = 50, plus 42.75 = 92.75 <= 100 (the older "Old manual promo" spend on the account is not acme's).
    const t0 = Date.now();
    const ok = boost("acme", P1, "10", "5");
    expect(ok.code, `ADS-BOOST-CREATE: max cost 50 plus 42.75 spent stays under the 100 ceiling: the boost is created (${ok.out.slice(0, 600)})`).toBe(0);
    const created = (r: { rs: Req[] }, act: string, edge: string) => r.rs.filter((q) => q.method === "POST" && edgeIs(q, act, edge) && (q.status ?? 0) < 400);
    const camps = created(ok, ACME_ACT, "campaigns");
    const sets = created(ok, ACME_ACT, "adsets");
    const adsC = created(ok, ACME_ACT, "ads");
    expect({ campaigns: camps.length, adsets: sets.length > 0, ads: adsC.length > 0 }, "ADS-BOOST-CREATE: one campaign, its ad set and ad on acme's account").toEqual({ campaigns: 1, adsets: true, ads: true });
    expect(camps[0].params?.name, "ADS-BOOST-NAME: the campaign is named sp:<project>:<postId>").toBe(`sp:acme:${P1}`);
    expect([[], ["NONE"]], "ADS-BOOST-CREATE: special_ad_categories is sent as []").toContainEqual(JSON.parse(camps[0].params?.special_ad_categories ?? "null"));
    const makes = (rs: Req[]) => rs.filter((q) => q.method === "POST" && /^act_\d+$/.test(q.segs?.[0] ?? "") && ["campaigns", "adsets", "ads"].includes(q.segs?.[1] ?? ""));
    expect(makes(ok.rs).map((q) => q.params?.status), "ADS-PAUSED: every campaign, ad set and ad is created with status PAUSED").toEqual(makes(ok.rs).map(() => "PAUSED"));
    const when = (v: string | undefined) => (v === undefined || v === "" ? NaN : /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v));
    for (const s of sets) {
      const end = when(s.params?.end_time);
      expect(
        end > t0 + 4 * DAY && end <= t0 + 7 * DAY,
        `ADS-END: every ad set gets an end time about 5 days out (end_time=${s.params?.end_time})`
      ).toBe(true);
      const start = when(s.params?.start_time);
      if (!Number.isNaN(start)) expect(end - start, "ADS-END: the ad set runs no longer than the days asked").toBeLessThanOrEqual(5 * DAY + 3600_000);
      const tg = JSON.parse(s.params?.targeting ?? "{}") as { geo_locations?: { countries?: string[] }; age_min?: number; age_max?: number };
      expect({ countries: [...(tg.geo_locations?.countries ?? [])].sort(), min: Number(tg.age_min), max: Number(tg.age_max) }, "ADS-TARGET: the ad set targets the countries and ages asked").toEqual({
        countries: ["FR", "IL"],
        min: 25,
        max: 45,
      });
    }
    const budgetOf = (rs: Req[]) => rs.filter((q) => q.params?.daily_budget !== undefined).map((q) => Number(q.params?.daily_budget));
    const sent = (rs: Req[], v: number) => ({ some: budgetOf(rs).length > 0, all: budgetOf(rs).every((x) => x === v) });
    expect(sent([...camps, ...sets], 10), "ADS-UNIT: on an account that counts in normal units, 10 a day is sent as daily_budget 10").toEqual({ some: true, all: true });
    expect(
      ok.rs.some((q) => q.method === "POST" && ["adcreatives", "ads"].includes(q.segs?.[1] ?? "") && blob(q).includes(P1) && /object_story_id/.test(blob(q))),
      "ADS-CREATIVE: the ad is made from the existing Page post (object_story_id = the ledger postId)"
    ).toBe(true);

    // Cents account: 10 a day becomes daily_budget 1000.
    const g = boost("gamma", GP1, "10", "3");
    expect(g.code, `ADS-UNIT: gamma's boost (30 under 150) is created (${g.out.slice(0, 300)})`).toBe(0);
    expect(sent([...created(g, GAMMA_ACT, "campaigns"), ...created(g, GAMMA_ACT, "adsets")], 1000), "ADS-UNIT: on an account that counts in cents, 10 a day is sent as daily_budget 1000").toEqual({ some: true, all: true });
    expect(makes(g.rs).map((q) => q.params?.status), "ADS-PAUSED: gamma's objects are PAUSED too").toEqual(makes(g.rs).map(() => "PAUSED"));

    // Instagram post: 1 x 1 more stays under the ceiling; the creative points at the Instagram media.
    const ig = boost("acme", P2, "1", "1");
    expect(ig.code, `ADS-IG: an Instagram post of acme can be boosted (${ig.out.slice(0, 300)})`).toBe(0);
    expect(
      ig.rs.some((q) => q.method === "POST" && /source_instagram_media_id/.test(blob(q)) && blob(q).includes(P2)),
      "ADS-IG: the creative uses source_instagram_media_id of the ledger's Instagram post"
    ).toBe(true);
    expect(makes(ig.rs).map((q) => q.params?.status), "ADS-PAUSED: the Instagram boost's objects are PAUSED").toEqual(makes(ig.rs).map(() => "PAUSED"));

    // Start: the boost's campaign, ad set and ad go ACTIVE, with no budget sent; gamma's stay PAUSED.
    const p1Campaign = String(camps[0].returned?.id);
    const ofP1 = () => objects().filter((o) => o.id === p1Campaign || o.campaign_id === p1Campaign);
    const st = go(["--start", "--post", P1, "--brand", "acme"]);
    expect(st.code, `ADS-START: --start activates the boost (${st.out.slice(0, 300)})`).toBe(0);
    const live = ofP1().filter((o) => o.type !== "creative");
    expect(
      { types: [...new Set(live.map((o) => o.type))].sort(), statuses: [...new Set(live.map((o) => o.status))] },
      "ADS-START: the campaign, its ad set and its ad are ACTIVE after Start"
    ).toEqual({ types: ["ad", "adset", "campaign"], statuses: ["ACTIVE"] });
    expect(writes(st.rs).filter((q) => Object.keys(q.params ?? {}).some((k) => /budget|bid_amount/.test(k))), "ADS-START: Start sends no budget").toEqual([]);
    expect(objects().filter((o) => o.acct === GAMMA_ACT && o.type !== "creative" && o.status !== "PAUSED").map((o) => o.id), "ADS-START: another project's boost is untouched").toEqual([]);

    // Pause: the campaign is PAUSED.
    const pa = go(["--pause", "--post", P1, "--brand", "acme"]);
    expect({ code: pa.code, campaign: objects().find((o) => o.id === p1Campaign)?.status }, `ADS-PAUSE: --pause sets the campaign to PAUSED (${pa.out.slice(0, 300)})`).toEqual({ code: 0, campaign: "PAUSED" });

    // Across every run: the boosts above were recorded (the fake sees writes), and none touched the money settings.
    expect(writes(all).length, "ADS-MONEY: the fake recorded the boosts' writes").toBeGreaterThan(5);
    expect(forbiddenWrites(all), "ADS-MONEY: shippost never writes the spending limit, a payment method or any automatic top up").toEqual([]);
  });
});
