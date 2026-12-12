#!/usr/bin/env node
/**
 * ads.mjs - one project's Meta ads: read the account, read the spend, boost a published post, start
 * it, pause it. Never more than the project's ceiling, never a change to the account or its payment.
 *
 * Usage (from the repo root; no --brand, --brand <main id> or --brand main is the main project):
 *   node app/scripts/ads.mjs --check [--brand <id>]
 *   node app/scripts/ads.mjs --sync  [--brand <id>]
 *   node app/scripts/ads.mjs --boost --post <ledger postId> --daily <amount> --days <n>
 *        --countries <CC,CC> --age-min <n> --age-max <n> [--brand <id>]
 *   node app/scripts/ads.mjs --start --post <postId> [--brand <id>]
 *   node app/scripts/ads.mjs --pause --post <postId> [--brand <id>]
 *
 * Where things are:
 *  - the project's ads: `ads` of its entry in ~/.shippost/brands.json, `{metaAdAccountId (with or
 *    without act_), ceiling: {amount, currency}, knownSpendCap, maxCpc?}`; amounts in normal units;
 *  - the token: ~/.shippost/keys/<id>/meta-ads.json `{accessToken}`, that project's own file only.
 *    It is never printed, logged or written anywhere: it travels in the GET query and the POST body;
 *  - the check: ~/.shippost/ads-checks.json; the spend and the boosts: <draftsDir>/brands/<id>/ads.json
 *    (app/lib/ads.ts, which holds every money rule).
 *
 * --check: GET /act_<id>?fields=name,currency,amount_spent,spend_cap,min_daily_budget. The money unit
 *   is worked out by comparing spend_cap with ads.knownSpendCap (20000 against 200: minor units; 200.00
 *   against 200: normal units). No knownSpendCap, or no match: refused, nothing recorded. Until a check
 *   passed for the project's current account id, every other action exits 1 with no request at all.
 * --sync: GET /act_<id>/insights level=campaign time_increment=1 (every page), GET /act_<id>/ads for
 *   each ad's effective_status (the review state), GET /act_<id>/campaigns for the names.
 *   Writes ads.json, nothing to Meta. Meta's insights
 *   refresh every 15 minutes and the development tier is rate limited: run it on demand.
 * --boost: refused with no request when the post is not a Facebook or Instagram line of THIS project
 *   in <draftsDir>/ledger.jsonl, the project has no ceiling, or daily x days plus the project's spend
 *   so far (its sp:<id>: campaigns at the last sync) passes the ceiling. Else creates, all PAUSED and
 *   named sp:<id>:<postId>: the campaign (OUTCOME_ENGAGEMENT, special_ad_categories []), the ad set
 *   (daily_budget in the account's unit, targeting, start_time now, end_time now + days), the creative
 *   from the existing post (Facebook object_story_id, Instagram source_instagram_media_id), the ad.
 * --start: sets that boost's campaign, ad sets and ads ACTIVE (status only, no budget sent).
 * --pause: sets that boost's campaign PAUSED (Meta pauses its ad sets and ads with it).
 *
 * Every request goes through the global `fetch`, to graph.facebook.com only, and every POST through
 * lib/ads.ts assertSafeWrite. A project run by someone else (`managedBy`) is refused.
 * Node >= 22.18 (it imports app/lib/*.ts through type stripping).
 *
 * Exit codes: 0 ok · 1 refused, failed or bad input · 2 no token or no ad account for this project ·
 * 3 another ads run of this project holds its lock.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// The version of the Meta pages read on 2026-12-10. One constant: bump it here when Meta retires it.
const GRAPH_HOST = 'graph.facebook.com';
const GRAPH = `https://${GRAPH_HOST}/v27.0`;
// Per request; the app route gives a whole run 120 s, so a boost's six requests fit.
const TIMEOUT_MS = 15_000;
const MAX_PAGES = 50;

const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

function loadConfig() {
  const file = process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

let resolveProject, lock;
const importLib = (name) => import(pathToFileURL(join(ROOT, 'app', 'lib', name)).href);

let secret = '';
const scrub = (m) => {
  let s = String(m);
  if (secret) s = s.split(secret).join('[token]');
  return s;
};
const out = (m) => console.log(scrub(m));
const err = (m) => console.error(scrub(m));

/** The project's registry entry ({} when it is not listed). */
function entryOf(registryText, id) {
  try {
    const raw = JSON.parse(registryText ?? '');
    return (Array.isArray(raw?.brands) ? raw.brands : []).find((b) => b && b.id === id) ?? {};
  } catch {
    return {};
  }
}

/** `{accessToken}` from the project's own meta-ads.json, or null. */
export function readToken(projectId) {
  const file = join(homedir(), '.shippost', 'keys', projectId, 'meta-ads.json');
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const t = typeof raw?.accessToken === 'string' ? raw.accessToken.trim() : '';
  if (!t) return null;
  secret = t;
  try {
    if (statSync(file).mode & 0o077) err(`warning: ${file} is readable by other users: run chmod 600 on it`);
  } catch {
    /* read above */
  }
  return t;
}

class GraphError extends Error {}

async function call(url, init) {
  if (new URL(url).hostname !== GRAPH_HOST) throw new GraphError('refused: a request outside graph.facebook.com');
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new GraphError(scrub(`no answer from Meta (${(e && e.message) || e})`));
  }
  let body = {};
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!res.ok || body?.error) {
    const m = typeof body?.error?.message === 'string' ? body.error.message : '';
    throw new GraphError(scrub(`Meta answered HTTP ${res.status}${m ? `: ${m}` : ''}`));
  }
  return body;
}

const get = (path, params, token) => call(`${GRAPH}${path}?${new URLSearchParams({ ...params, access_token: token })}`, { method: 'GET' });

/** Every page of a list (data + paging.next), on graph.facebook.com only. */
async function getAll(path, params, token) {
  const rows = [];
  let url = `${GRAPH}${path}?${new URLSearchParams({ ...params, access_token: token })}`;
  for (let i = 0; i < MAX_PAGES && url; i++) {
    const r = await call(url, { method: 'GET' });
    if (Array.isArray(r?.data)) rows.push(...r.data);
    const next = typeof r?.paging?.next === 'string' ? r.paging.next : '';
    url = next && new URL(next).hostname === GRAPH_HOST ? next : '';
  }
  return rows;
}

/** The ONE write: lib/ads.ts assertSafeWrite first, then a form POST. Objects are sent as JSON text. */
async function post(lib, path, fields, token) {
  lib.assertSafeWrite(path, fields);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) body.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  body.set('access_token', token);
  return call(`${GRAPH}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
}

const flagOf = (argv) => (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
};

export async function main(argv = process.argv.slice(2)) {
  const flag = flagOf(argv);
  const actions = ['--check', '--sync', '--boost', '--start', '--pause'].filter((a) => argv.includes(a));
  if (actions.length !== 1) {
    err('usage: ads.mjs --check | --sync | --boost --post <id> --daily <n> --days <n> --countries <CC,CC> --age-min <n> --age-max <n> | --start --post <id> | --pause --post <id> [--brand <id>]');
    return 1;
  }
  const action = actions[0].slice(2);
  const cfg = loadConfig();
  const draftsDir = expandTilde(cfg?.output?.draftsDir || '~/Downloads/shippost-drafts');
  const ledger = await importLib('ledger.ts');
  const lib = await importLib('ads.ts');
  ({ resolveProject, lock } = await import(pathToFileURL(join(ROOT, 'app', 'scripts', 'fb-post.mjs')).href));
  const registryText = ledger.readRegistryText();
  const brandFlag = argv.includes('--brand') ? flag('--brand') ?? '' : null;
  const project = resolveProject(brandFlag, registryText, cfg?.brand?.name, ledger);
  if (!project) {
    err(`not a project id: ${String(brandFlag).slice(0, 60)}`);
    return 1;
  }
  const entry = entryOf(registryText, project.id);
  if (typeof entry.managedBy === 'string' && entry.managedBy.trim()) {
    err(`${project.id}'s socials are managed by ${entry.managedBy.trim()}: this project is tracked here, never boosted from here`);
    return 1;
  }
  const ads = entry.ads && typeof entry.ads === 'object' ? entry.ads : {};
  const account = lib.adAccountNode(ads.metaAdAccountId);
  if (!account) {
    err(`project "${project.id}" has no Meta ad account: set ads.metaAdAccountId in ~/.shippost/brands.json (see README, Ads)`);
    return 2;
  }
  const token = readToken(project.id);
  if (!token) {
    err(`no Meta ads token for project "${project.id}": write ~/.shippost/keys/${project.id}/meta-ads.json with {"accessToken": "..."} (chmod 600)`);
    return 2;
  }

  try {
    if (action === 'check') return await check(lib, project, ads, account, token);
    const passed = lib.passedCheck(project.id, account);
    if (!passed) {
      err(`run --check first for project "${project.id}": nothing is read or written until it passes once for ${account}`);
      return 1;
    }
    const postId = flag('--post');
    if (action !== 'sync' && (!postId || !/^[A-Za-z0-9_.:-]{1,200}$/.test(postId))) {
      err('--post <the post id from the ledger> is required');
      return 1;
    }
    // One writing run per project at a time: a double click never makes two boosts checked alone.
    const unlock = lock(join(draftsDir, 'brands', project.id, '.ads'));
    if (!unlock) {
      err(`another ads run of project ${project.id} is in progress`);
      return 3;
    }
    try {
      if (action === 'sync') return await sync(lib, draftsDir, project, account, passed, token);
      if (action === 'boost') return await boost(lib, ledger, argv, draftsDir, project, ads, account, passed, token, postId, entry);
      if (action === 'start') return await start(lib, draftsDir, project, ads, passed, token, postId);
      return await pause(lib, draftsDir, project, token, postId);
    } finally {
      unlock();
    }
  } catch (e) {
    err(`${action} failed: ${(e && e.message) || e}`);
    return 1;
  }
}

async function check(lib, project, ads, account, token) {
  if (!(typeof ads.knownSpendCap === 'number' && ads.knownSpendCap > 0)) {
    err(`refused: set ads.knownSpendCap in brands.json to the account spending limit you read in Meta (normal units, e.g. 200): shippost works out Meta's money unit from it, never by guessing`);
    return 1;
  }
  const r = await get(`/${account}`, { fields: 'name,currency,amount_spent,spend_cap,min_daily_budget' }, token);
  const currency = typeof r?.currency === 'string' ? r.currency : '';
  const unit = lib.unitOf(r?.spend_cap, ads.knownSpendCap);
  if (!unit) {
    err(`refused: Meta's spend_cap ${r?.spend_cap ?? 'none'} matches neither ${ads.knownSpendCap} nor ${ads.knownSpendCap * 100}: check the account spending limit in Meta and ads.knownSpendCap. Nothing else runs until this check passes`);
    return 1;
  }
  const rec = {
    ok: true,
    at: new Date().toISOString(),
    accountId: account,
    unit,
    currency,
    minDailyBudget: lib.toNormal(r?.min_daily_budget, unit),
    accountSpent: lib.toNormal(r?.amount_spent, unit),
    spendCap: lib.toNormal(r?.spend_cap, unit),
  };
  lib.recordAdsCheck(project.id, rec);
  const f = lib.formatAmount;
  out(`Meta ad account ${account}${r?.name ? ` (${r.name})` : ''}: currency ${currency}, amount spent ${f(rec.accountSpent)}, account spending limit ${f(rec.spendCap)}, minimum daily budget ${f(rec.minDailyBudget)} (Meta's amounts are in ${unit === 100 ? 'minor units, divided by 100' : 'normal units'})`);
  return 0;
}

async function sync(lib, draftsDir, project, account, passed, token) {
  const insights = await getAll(
    `/${account}/insights`,
    { level: 'campaign', time_increment: '1', date_preset: 'maximum', fields: 'campaign_id,campaign_name,spend,impressions,clicks,date_start,date_stop', limit: '500' },
    token
  );
  let adRows = [];
  try {
    adRows = await getAll(`/${account}/ads`, { fields: 'id,name,campaign_id,effective_status,campaign{id,name}', limit: '500' }, token);
  } catch (e) {
    err(`the review states could not be read (${(e && e.message) || e}): spend saved without them`);
  }
  // The campaigns' names, for a boost that has no insights row yet. A failure here loses nothing else.
  let campaignRows = [];
  try {
    campaignRows = await getAll(`/${account}/campaigns`, { fields: 'id,name', limit: '500' }, token);
  } catch {
    /* names also come from insights and from the ads read */
  }
  const prev = lib.readAdsFile(draftsDir, project.id);
  const file = {
    syncedAt: new Date().toISOString(),
    accountId: account,
    currency: passed.currency,
    unit: passed.unit,
    accountSpent: passed.accountSpent,
    campaigns: lib.aggregate(insights, adRows, campaignRows),
    boosts: prev?.boosts ?? [],
  };
  lib.writeJsonAtomic(lib.adsFile(draftsDir, project.id), file);
  const mine = lib.projectCampaigns(file, project.id);
  out(`synced ${insights.length} day rows: ${mine.length} boost${mine.length === 1 ? '' : 's'} of project ${project.id}, ${lib.formatAmount(lib.projectSpend(file, project.id))} ${passed.currency} spent`);
  return 0;
}

const numFlag = (flag, name) => {
  const v = flag(name);
  return v === null || v.trim() === '' ? NaN : Number(v);
};

async function boost(lib, ledger, argv, draftsDir, project, ads, account, passed, token, postId, entry) {
  const flag = flagOf(argv);
  const line = ledger.readLedger(draftsDir).find((l) => l.brand === project.id && l.postId === postId && (l.channel === 'facebook' || l.channel === 'instagram'));
  if (!line) {
    err(`refused: ${postId} is not a Facebook or Instagram post of project ${project.id} in the ledger`);
    return 1;
  }
  if (line.channel === 'facebook' && !lib.isFacebookStoryId(postId)) {
    err(`refused: ${postId} is not a Page post id (<page id>_<post id>): a Reel or a photo id cannot be boosted from here`);
    return 1;
  }
  const input = {
    daily: numFlag(flag, '--daily'),
    days: numFlag(flag, '--days'),
    countries: String(flag('--countries') ?? '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean),
    ageMin: numFlag(flag, '--age-min'),
    ageMax: numFlag(flag, '--age-max'),
  };
  const file = lib.readAdsFile(draftsDir, project.id);
  const spentSoFar = lib.projectSpend(file, project.id);
  const committed = lib.committedOf(file, new Date());
  const ceiling = ceilingOf(ads);
  const ok = lib.boostAllowed(input, { ceiling, accountCurrency: passed.currency, spentSoFar, committed });
  if (passed.minDailyBudget && input.daily < passed.minDailyBudget) err(`note: ${lib.formatAmount(input.daily)} a day is under Meta's minimum daily budget for this account (${lib.formatAmount(passed.minDailyBudget)}): Meta may refuse the ad set`);
  if (!ok.ok) {
    err(ok.error);
    return 1;
  }
  let creative;
  if (line.channel === 'facebook') creative = { object_story_id: postId };
  else {
    const igUser = instagramUserOf(entry, project.id);
    creative = { source_instagram_media_id: postId, ...(igUser ? { instagram_user_id: igUser } : {}) };
    if (!igUser) err('warning: no Instagram account id (accounts.instagram.instagramId or keys/<id>/instagram.json igUserId): the creative is sent without instagram_user_id');
  }
  const name = lib.campaignName(project.id, postId);
  const now = Date.now();
  const startTime = new Date(now).toISOString();
  const endTime = new Date(now + input.days * 24 * 60 * 60 * 1000).toISOString();
  out(
    `boost ${name}: up to ${lib.formatAmount(ok.maxCost)} ${ceiling.currency} (${lib.formatAmount(input.daily)} a day for ${input.days} days), ${lib.formatAmount(spentSoFar)} spent so far${file?.syncedAt ? ` at the sync of ${file.syncedAt.slice(0, 10)}` : ' (no sync yet)'}${committed ? `, ${lib.formatAmount(committed)} held by running boosts` : ''}, ${lib.formatAmount(ok.left)} left under the ceiling of ${lib.formatAmount(ceiling.amount)}`
  );

  // The record is written after each create, so a run cut short still knows what exists (all PAUSED).
  const rec = { postId, channel: line.channel, campaignId: '', adsetIds: [], adIds: [], daily: input.daily, days: input.days, maxCost: ok.maxCost, currency: ceiling.currency, createdAt: startTime, endTime };
  const base = file ?? { campaigns: [], boosts: [] };
  const save = () => lib.writeJsonAtomic(lib.adsFile(draftsDir, project.id), { ...base, boosts: [...(base.boosts ?? []), rec] });
  const need = (r, what) => {
    const id = String(r?.id ?? '');
    if (!/^\d{1,30}$/.test(id)) throw new Error(`Meta created the ${what} but returned no id`);
    return id;
  };
  try {
    rec.campaignId = need(await post(lib, `/${account}/campaigns`, { name, objective: 'OUTCOME_ENGAGEMENT', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false }, token), 'campaign');
    save();
    const adsetId = need(
      await post(
        lib,
        `/${account}/adsets`,
        {
          name,
          campaign_id: rec.campaignId,
          daily_budget: String(lib.toMeta(input.daily, passed.unit)),
          billing_event: 'IMPRESSIONS',
          optimization_goal: 'POST_ENGAGEMENT',
          bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
          targeting: { geo_locations: { countries: input.countries }, age_min: input.ageMin, age_max: input.ageMax },
          start_time: startTime,
          end_time: endTime,
          status: 'PAUSED',
        },
        token
      ),
      'ad set'
    );
    rec.adsetIds.push(adsetId);
    save();
    const creativeId = need(await post(lib, `/${account}/adcreatives`, { name, ...creative }, token), 'creative');
    rec.adIds.push(need(await post(lib, `/${account}/ads`, { name, adset_id: adsetId, creative: { creative_id: creativeId }, status: 'PAUSED' }, token), 'ad'));
    save();
  } catch (e) {
    err(`boost stopped: ${(e && e.message) || e}. ${rec.campaignId ? `Campaign ${rec.campaignId} exists and stays PAUSED: nothing runs or spends.` : 'Nothing was created.'}`);
    return 1;
  }
  out(`created PAUSED: campaign ${rec.campaignId}, ad set ${rec.adsetIds[0]}, ad ${rec.adIds[0]}. Nothing runs until Start (--start --post ${postId}); Meta reviews the ad before it runs.`);
  return 0;
}

const ceilingOf = (ads) =>
  ads.ceiling && typeof ads.ceiling === 'object' && typeof ads.ceiling.amount === 'number' && ads.ceiling.amount > 0 && typeof ads.ceiling.currency === 'string' ? ads.ceiling : null;

function instagramUserOf(entry, projectId) {
  const fromRegistry = entry?.accounts?.instagram?.instagramId;
  if (typeof fromRegistry === 'string' && /^\d{1,30}$/.test(fromRegistry.trim())) return fromRegistry.trim();
  try {
    const raw = JSON.parse(readFileSync(join(homedir(), '.shippost', 'keys', projectId, 'instagram.json'), 'utf8'));
    const v = typeof raw?.igUserId === 'string' || typeof raw?.igUserId === 'number' ? String(raw.igUserId).trim() : '';
    return /^\d{1,30}$/.test(v) ? v : '';
  } catch {
    return '';
  }
}

/** The boost's objects: the ones this install recorded, else the synced campaign named sp:<id>:<postId>. */
function targetOf(lib, file, project, postId) {
  const rec = lib.boostOf(file, postId);
  if (rec && /^\d{1,30}$/.test(rec.campaignId)) return { campaignId: rec.campaignId, rec };
  const synced = lib.projectCampaigns(file, project.id).filter((c) => c.postId === postId);
  const c = synced[synced.length - 1];
  return c && /^\d{1,30}$/.test(c.campaignId) ? { campaignId: c.campaignId, rec: null } : null;
}

/**
 * Start re-checks the ceiling: the money moves now, not at Boost. A boost this install made counts
 * what it can still spend; a synced campaign it did not make is read first (every ad set needs an end
 * time ahead and a budget, else nothing is started) and counts what its ad sets can still spend.
 */
async function start(lib, draftsDir, project, ads, passed, token, postId) {
  const ceiling = ceilingOf(ads);
  if (!ceiling) {
    err(`refused: project ${project.id} has no ad ceiling: nothing is started`);
    return 1;
  }
  const file = lib.readAdsFile(draftsDir, project.id);
  const t = targetOf(lib, file, project, postId);
  if (!t) {
    err(`no boost of project ${project.id} for post ${postId}: boost it first, or sync`);
    return 1;
  }
  const now = new Date();
  let adsetIds;
  let adIds;
  let cost;
  if (t.rec) {
    if (!(Date.parse(t.rec.endTime) > now.getTime())) {
      err(`refused: the boost of ${postId} ended on ${String(t.rec.endTime).slice(0, 10)}: boost it again`);
      return 1;
    }
    adsetIds = t.rec.adsetIds ?? [];
    adIds = t.rec.adIds ?? [];
    if (!adsetIds.length || !adIds.length) {
      err(`refused: the boost of ${postId} stopped before its ad was made (campaign ${t.rec.campaignId} stays PAUSED): boost it again`);
      return 1;
    }
    cost = lib.remainingOf(t.rec, file);
  } else {
    const sets = await getAll(`/${t.campaignId}/adsets`, { fields: 'id,end_time,daily_budget,lifetime_budget' }, token);
    if (!sets.length) {
      err(`refused: campaign ${t.campaignId} has no ad set to start`);
      return 1;
    }
    cost = 0;
    for (const s of sets) {
      const r = lib.adsetRemaining(s, passed.unit, now);
      if (!r.ok) {
        err(`refused: ${r.error}`);
        return 1;
      }
      cost += r.cost;
    }
    adsetIds = sets.map((s) => String(s.id));
    adIds = (await getAll(`/${t.campaignId}/ads`, { fields: 'id' }, token)).map((r) => String(r.id));
  }
  const ok = lib.underCeiling(lib.round2(cost), ceiling, lib.projectSpend(file, project.id), lib.committedOf(file, now, t.rec ?? undefined), 'starting this boost');
  if (!ok.ok) {
    err(ok.error);
    return 1;
  }
  for (const id of [t.campaignId, ...adsetIds, ...adIds]) await post(lib, `/${id}`, { status: 'ACTIVE' }, token);
  if (t.rec) mark(lib, draftsDir, project, file, t.rec, { startedAt: now.toISOString(), pausedAt: undefined });
  out(`started ${lib.campaignName(project.id, postId)}: campaign ${t.campaignId}, ${adsetIds.length} ad set${adsetIds.length === 1 ? '' : 's'}, ${adIds.length} ad${adIds.length === 1 ? '' : 's'} set ACTIVE, up to ${lib.formatAmount(ok.maxCost)} ${ceiling.currency} more (Meta still reviews the ad before it runs)`);
  return 0;
}

function mark(lib, draftsDir, project, file, rec, patch) {
  const boosts = file.boosts.map((b) => (b === rec ? JSON.parse(JSON.stringify({ ...b, ...patch })) : b));
  lib.writeJsonAtomic(lib.adsFile(draftsDir, project.id), { ...file, boosts });
}

async function pause(lib, draftsDir, project, token, postId) {
  const file = lib.readAdsFile(draftsDir, project.id);
  const t = targetOf(lib, file, project, postId);
  if (!t) {
    err(`no boost of project ${project.id} for post ${postId}`);
    return 1;
  }
  await post(lib, `/${t.campaignId}`, { status: 'PAUSED' }, token);
  if (t.rec) mark(lib, draftsDir, project, file, t.rec, { pausedAt: new Date().toISOString() });
  out(`paused ${lib.campaignName(project.id, postId)}: campaign ${t.campaignId} set PAUSED`);
  return 0;
}

const realPath = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) process.exit(await main());
