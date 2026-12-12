// Ads per project (SP-ADS): the money rules, the unit of Meta's amounts, and the file the Activity
// page reads. The ONE CLI that talks to Meta is app/scripts/ads.mjs; it imports this file through
// Node's type stripping (like lib/ledger.ts), so: erasable TypeScript only, node built-ins only, no
// relative import, no `server-only`.
//
// Files:
//  - `<draftsDir>/brands/<id>/ads.json` (every project, the main one included): the last sync's
//    campaigns and the boosts this install created. Written by ads.mjs only; read by /activity.
//  - `~/.shippost/ads-checks.json`: per project, the `--check` that passed (account id, money unit,
//    currency, minimum daily budget). `--sync`, `--boost` and `--start` refuse until it holds one
//    for the project's current account id.
//
// Money rules (each one tested in test/ads.test.ts):
//  - no request ever writes the ad account node itself, its spend_cap, a payment or funding method
//    or any automatic top-up: assertSafeWrite is the only gate a write goes through;
//  - every campaign, ad set and ad is created PAUSED, every ad set carries an end_time;
//  - a boost whose maximum cost (daily x days) plus the project's spend so far exceeds the project's
//    ceiling is refused before any write, and a project with no ceiling cannot boost at all;
//  - an update sends a status and nothing else: shippost never raises a budget by itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Meta's money unit for one account: 100 = minor units (cents, agorot), 1 = the currency's normal units. */
export type MoneyUnit = 100 | 1;

const num = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
export const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * PURE. The unit of an account's amounts, worked out by reading: its `spend_cap` as Meta returns it
 * against the limit the author read in Meta (`knownSpendCap`, normal units). 20000 against 200 is
 * minor units, 200.00 against 200 normal units. Null when neither matches (or either is missing):
 * nothing is assumed.
 */
export function unitOf(spendCapRaw: unknown, knownSpendCap: unknown): MoneyUnit | null {
  const n = num(spendCapRaw);
  const k = num(knownSpendCap);
  if (!Number.isFinite(n) || !Number.isFinite(k) || n <= 0 || k <= 0) return null;
  if (Math.abs(n - k * 100) < 0.5) return 100;
  if (Math.abs(n - k) < 0.005) return 1;
  return null;
}

/** PURE. An account amount (amount_spent, spend_cap, min_daily_budget, daily_budget) in normal units. */
export function toNormal(raw: unknown, unit: MoneyUnit): number {
  const n = num(raw);
  return Number.isFinite(n) ? round2(n / unit) : 0;
}

/** PURE. A normal-units amount as Meta takes it on this account: 10 is 10, or 1000 in minor units. */
export function toMeta(normal: number, unit: MoneyUnit): number {
  return unit === 100 ? Math.round(normal * 100) : round2(normal);
}

/**
 * PURE. An insights `spend` in normal units. Meta's Ad Campaign Insights reference types it as a
 * "numeric string" with the example "100.50": the currency's normal units, never divided by the
 * account unit (doing so would undercount the spend a hundred times and let a boost pass the ceiling).
 */
export function spendToNormal(raw: unknown): number {
  const n = num(raw);
  return Number.isFinite(n) && n > 0 ? round2(n) : 0;
}

/** PURE. "42.75", "200", "1.07": an amount in normal units, no trailing zeros. */
export const formatAmount = (n: number) => String(round2(n));

// --- names: the spend maps back to the project ---

const BRAND_ID_RE = /^[a-z0-9-]{1,40}$/;
const CAMPAIGN_RE = /^sp:([a-z0-9-]{1,40}):(\S{1,200})$/;

/** PURE. The name of a boost's campaign, ad set and ad. */
export const campaignName = (brand: string, postId: string) => `sp:${brand}:${postId}`;

/** PURE. `{brand, postId}` for a campaign named sp:<brand>:<postId>, else null (not a shippost boost). */
export function parseCampaignName(name: unknown): { brand: string; postId: string } | null {
  const m = typeof name === "string" ? CAMPAIGN_RE.exec(name.trim()) : null;
  return m ? { brand: m[1], postId: m[2] } : null;
}

/** PURE. `act_<digits>` from an id written with or without the prefix, or null. */
export function adAccountNode(id: unknown): string | null {
  const s = typeof id === "string" || typeof id === "number" ? String(id).trim() : "";
  const m = /^(?:act_)?(\d{1,30})$/.exec(s);
  return m ? `act_${m[1]}` : null;
}

/**
 * PURE. A Facebook post id a creative's `object_story_id` takes: `<page id>_<post id>` (what /feed and
 * /photos answer). A Reel's bare video id is not one: it is refused before any write.
 */
export const isFacebookStoryId = (postId: string) => /^[0-9A-Za-z]{1,60}_[0-9A-Za-z]{1,60}$/.test(postId);

/**
 * PURE. For an ad set this install did not create (`--start` of a synced campaign): what it can
 * still spend, in normal units, or an error when it has no end time, has ended, or has no budget.
 * A daily budget counts every day left, rounded up.
 */
export function adsetRemaining(row: unknown, unit: MoneyUnit, now: Date): { ok: true; cost: number } | { ok: false; error: string } {
  const o = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  const id = String(o.id ?? "?");
  const end = Date.parse(String(o.end_time ?? ""));
  if (!Number.isFinite(end)) return { ok: false, error: `ad set ${id} has no end time: shippost never starts one` };
  if (end <= now.getTime()) return { ok: false, error: `ad set ${id} has already ended` };
  const life = num(o.lifetime_budget);
  if (Number.isFinite(life) && life > 0) return { ok: true, cost: toNormal(life, unit) };
  const daily = num(o.daily_budget);
  if (Number.isFinite(daily) && daily > 0) return { ok: true, cost: round2(toNormal(daily, unit) * Math.ceil((end - now.getTime()) / 86_400_000)) };
  return { ok: false, error: `ad set ${id} shows no budget: shippost never starts it` };
}

// --- review state ---

/** PURE. A boost's review state from its AD's effective_status. */
export function reviewState(effectiveStatus: unknown): string {
  const s = typeof effectiveStatus === "string" ? effectiveStatus.trim().toUpperCase() : "";
  if (s === "PENDING_REVIEW" || s === "IN_PROCESS") return "in review";
  if (s === "ACTIVE") return "active";
  if (s === "DISAPPROVED") return "rejected";
  if (s === "PAUSED" || s === "CAMPAIGN_PAUSED" || s === "ADSET_PAUSED") return "paused";
  return s ? s.toLowerCase().replace(/_/g, " ") : "unknown";
}

// --- the sync's numbers ---

export interface AdsDay {
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
}

export interface AdsCampaign {
  campaignId: string;
  name: string;
  /** The project and post a `sp:<brand>:<postId>` name maps to; null for any other campaign. */
  brand: string | null;
  postId: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  days: AdsDay[];
  /** The first ad's effective_status ("" when the ads read gave none). */
  adStatus: string;
}

export interface BoostRecord {
  postId: string;
  channel: string;
  campaignId: string;
  adsetIds: string[];
  adIds: string[];
  /** Normal units. */
  daily: number;
  days: number;
  maxCost: number;
  currency: string;
  createdAt: string;
  endTime: string;
  startedAt?: string;
  /** Set by --pause, cleared by --start. */
  pausedAt?: string;
}

export interface AdsFile {
  syncedAt?: string;
  accountId?: string;
  currency?: string;
  unit?: MoneyUnit;
  /** The whole account's amount_spent at the check (normal units). NOT the project's spend. */
  accountSpent?: number;
  campaigns: AdsCampaign[];
  boosts: BoostRecord[];
}

const int = (v: unknown) => {
  const n = num(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

/**
 * PURE. Insights rows (level=campaign, time_increment=1), ad rows (effective_status) and campaign rows
 * (names) into one entry per campaign. A campaign with no insights row yet (a new boost) is listed with
 * zero numbers and its ad's review state.
 */
export function aggregate(insightRows: unknown[], adRows: unknown[], campaignRows: unknown[] = []): AdsCampaign[] {
  const byId = new Map<string, AdsCampaign>();
  const get = (id: string, name: string) => {
    let c = byId.get(id);
    if (!c) {
      const p = parseCampaignName(name);
      c = { campaignId: id, name, brand: p?.brand ?? null, postId: p?.postId ?? null, spend: 0, impressions: 0, clicks: 0, days: [], adStatus: "" };
      byId.set(id, c);
    } else if (!c.name && name) {
      const p = parseCampaignName(name);
      Object.assign(c, { name, brand: p?.brand ?? null, postId: p?.postId ?? null });
    }
    return c;
  };
  for (const r of insightRows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const name = typeof o.campaign_name === "string" ? o.campaign_name : "";
    const id = String(o.campaign_id ?? name);
    if (!id) continue;
    const c = get(id, name);
    const day: AdsDay = { date: String(o.date_start ?? ""), spend: spendToNormal(o.spend), impressions: int(o.impressions), clicks: int(o.clicks) };
    c.days.push(day);
    c.spend = round2(c.spend + day.spend);
    c.impressions += day.impressions;
    c.clicks += day.clicks;
  }
  // Campaign names first (a new boost has no insights row yet), then each ad's effective_status.
  for (const r of campaignRows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (o.id !== undefined && typeof o.name === "string") get(String(o.id), o.name);
  }
  for (const r of adRows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const camp = (o.campaign && typeof o.campaign === "object" ? o.campaign : {}) as Record<string, unknown>;
    const adset = (o.adset && typeof o.adset === "object" ? o.adset : {}) as Record<string, unknown>;
    // The campaign's name, else the ad's own name when it is sp:<brand>:<postId> (a boost names all three).
    const name = typeof camp.name === "string" && camp.name ? camp.name : parseCampaignName(o.name) ? String(o.name) : "";
    let id = String(o.campaign_id ?? camp.id ?? adset.campaign_id ?? "");
    if (!id && name) id = [...byId.values()].find((c) => c.name === name)?.campaignId ?? `name:${name}`;
    if (!id) continue;
    const c = get(id, name);
    if (!c.adStatus && typeof o.effective_status === "string") c.adStatus = o.effective_status;
  }
  for (const c of byId.values()) c.days.sort((a, b) => a.date.localeCompare(b.date));
  return [...byId.values()];
}

/** PURE. The campaigns that are this project's: named sp:<brand>:<postId>. Any other campaign on the account is not. */
export const projectCampaigns = (file: Pick<AdsFile, "campaigns"> | null, brand: string): AdsCampaign[] =>
  (file?.campaigns ?? []).filter((c) => c.brand === brand && c.postId);

/** PURE. The project's ad spend so far (normal units): its own sp:<brand>: campaigns of the last sync, never the account's amount_spent. */
export const projectSpend = (file: Pick<AdsFile, "campaigns"> | null, brand: string): number =>
  round2(projectCampaigns(file, brand).reduce((n, c) => n + c.spend, 0));

/** PURE. What a boost can still spend: its maximum less what the last sync saw it spend. */
export function remainingOf(b: Pick<BoostRecord, "campaignId" | "maxCost">, file: Pick<AdsFile, "campaigns"> | null): number {
  const spent = (file?.campaigns ?? []).find((c) => c.campaignId === b.campaignId)?.spend ?? 0;
  return round2(Math.max(0, b.maxCost - spent));
}

/**
 * PURE. Money the project's RUNNING boosts can still spend (started, not paused since, end time
 * ahead): counted on top of the spend so far, so two boosts that overlap cannot pass the ceiling
 * together. A boost created but never started commits nothing (it is PAUSED). `except` leaves out
 * the boost being started.
 */
export function committedOf(file: AdsFile | null, now: Date, except?: BoostRecord): number {
  let n = 0;
  for (const b of file?.boosts ?? []) {
    if (b === except || !b.startedAt || b.pausedAt || !(Date.parse(b.endTime) > now.getTime())) continue;
    n += remainingOf(b, file);
  }
  return round2(n);
}

/** PURE. Cost per click, 2 decimals, or null with no click. */
export const costPerClick = (spend: number, clicks: number): number | null => (clicks > 0 ? round2(spend / clicks) : null);

// --- the ceiling ---

export interface BoostInput {
  daily: number;
  days: number;
  countries: string[];
  ageMin: number;
  ageMax: number;
}

export const MAX_DAYS = 90;
export const MIN_AGE = 18;
export const MAX_AGE = 65;

/**
 * PURE. Whether a boost may be created, before any write. Refused: no ceiling for the project, a
 * ceiling in another currency than the account's, a maximum cost (daily x days) that plus the spend
 * so far passes the ceiling, and input that cannot make a boost (no budget, days, countries, ages).
 * Meta's minimum daily budget is shown, not enforced here: Meta refuses a budget under it. Ages start at 18
 * (Meta shows no ad to youth in the EU, EEA and Switzerland).
 */
export function boostAllowed(
  b: BoostInput,
  ctx: { ceiling?: { amount: number; currency: string } | null; accountCurrency?: string; spentSoFar: number; committed?: number }
): { ok: true; maxCost: number; left: number } | { ok: false; error: string } {
  const c = ctx.ceiling;
  if (!c || !(c.amount > 0)) return { ok: false, error: "this project has no ad ceiling (ads.ceiling in brands.json): Boost is off" };
  if (ctx.accountCurrency && c.currency.toUpperCase() !== ctx.accountCurrency.toUpperCase()) {
    return { ok: false, error: `the ceiling is in ${c.currency} but the ad account is in ${ctx.accountCurrency}: set the ceiling in ${ctx.accountCurrency}` };
  }
  if (!Number.isFinite(b.daily) || b.daily <= 0) return { ok: false, error: "the daily budget must be a positive number" };
  if (!Number.isInteger(b.days) || b.days < 1 || b.days > MAX_DAYS) return { ok: false, error: `the number of days must be a whole number from 1 to ${MAX_DAYS}` };
  if (!b.countries.length || b.countries.length > 25 || b.countries.some((x) => !/^[A-Z]{2}$/.test(x))) return { ok: false, error: "countries must be 1 to 25 two-letter codes such as IL,FR" };
  if (!Number.isInteger(b.ageMin) || !Number.isInteger(b.ageMax) || b.ageMin < MIN_AGE || b.ageMax > MAX_AGE || b.ageMin > b.ageMax) {
    return { ok: false, error: `the age range must be whole numbers from ${MIN_AGE} to ${MAX_AGE}, the first not above the second` };
  }
  const maxCost = round2(b.daily * b.days);
  return underCeiling(maxCost, c, ctx.spentSoFar, ctx.committed ?? 0, "this boost");
}

/** PURE. `cost` plus the spend so far plus the running boosts' commitments, against the ceiling. */
export function underCeiling(
  cost: number,
  c: { amount: number; currency: string },
  spentSoFar: number,
  committed: number,
  what: string
): { ok: true; maxCost: number; left: number } | { ok: false; error: string } {
  const spent = Math.max(0, spentSoFar);
  const held = Math.max(0, committed);
  if (cost + spent + held > c.amount + 1e-9) {
    return {
      ok: false,
      error: `refused: ${what} can cost up to ${formatAmount(cost)} ${c.currency}, plus ${formatAmount(spent)} already spent${held ? ` and ${formatAmount(held)} the running boosts can still spend` : ""}, which passes the project's ceiling of ${formatAmount(c.amount)} ${c.currency}`,
    };
  }
  return { ok: true, maxCost: cost, left: round2(c.amount - spent - held - cost) };
}

// --- the advice line ---

/** The advice waits until the boost has spent enough for this many clicks at the project's limit. */
export const ADVICE_MIN_CLICKS_WORTH = 3;

/**
 * PURE. One advice line for a running boost, from fixed thresholds on its own numbers (README, Ads):
 * nothing until it has spent ADVICE_MIN_CLICKS_WORTH times the project's cost-per-click limit
 * (`ads.maxCpc`); then pause when it has no click, or when its cost per click is over the limit;
 * else keep it running. It never advises a higher budget. Null for a boost that is not running.
 */
export function recommend(c: Pick<AdsCampaign, "spend" | "clicks" | "adStatus">, maxCpc: number | undefined, currency = ""): { pause: boolean; text: string } | null {
  if (reviewState(c.adStatus) !== "active") return null;
  const cur = currency ? ` ${currency}` : "";
  if (!maxCpc || !(maxCpc > 0)) return { pause: false, text: "No advice: set a cost-per-click limit (ads.maxCpc in brands.json)" };
  const minSpend = round2(maxCpc * ADVICE_MIN_CLICKS_WORTH);
  if (c.spend < minSpend) return { pause: false, text: `Too early: advice after ${formatAmount(minSpend)}${cur} spent` };
  const cpc = costPerClick(c.spend, c.clicks);
  if (cpc === null) return { pause: true, text: `Pause it: ${formatAmount(c.spend)}${cur} spent and no click` };
  if (cpc > maxCpc) return { pause: true, text: `Pause it: ${cpc.toFixed(2)}${cur} a click, over your limit of ${formatAmount(maxCpc)}${cur}` };
  return { pause: false, text: `Keep it running: ${cpc.toFixed(2)}${cur} a click, under your limit of ${formatAmount(maxCpc)}${cur}` };
}

// --- the one write gate ---

const CREATE_RE = /^\/act_\d{1,30}\/(campaigns|adsets|adcreatives|ads)$/;
const OBJECT_RE = /^\/\d{1,30}$/;
/** A field that could touch money beyond a boost's own budget: never sent. (billing_event, the ad set's charge event, is not one.) */
const FORBIDDEN_FIELD_RE = /spend_cap|spending_limit|funding|payment|billing_?(method|info|address)|auto_?(reload|top|recharge|refill)|top_?up|recharge|credit|card|balance|prepay/i;
const UPDATE_FIELDS = new Set(["status", "access_token"]);

/**
 * PURE. Throws unless a POST to Graph `path` with `fields` is one a boost may send: a campaign, ad
 * set, creative or ad created under `/act_<id>/...` (campaign, ad set and ad with status PAUSED, the
 * ad set with an end_time), or a status-only update (ACTIVE or PAUSED) of one object id. Never the
 * ad account node itself, never a money field, never a budget change.
 */
export function assertSafeWrite(p: string, fields: Record<string, unknown>): void {
  for (const k of Object.keys(fields)) if (FORBIDDEN_FIELD_RE.test(k)) throw new Error(`refused: shippost never sends "${k}"`);
  const create = CREATE_RE.exec(p);
  if (create) {
    const edge = create[1];
    if (edge !== "adcreatives" && fields.status !== "PAUSED") throw new Error(`refused: a new ${edge.replace(/s$/, "")} is always created PAUSED`);
    if (edge === "adsets" && !String(fields.end_time ?? "").trim()) throw new Error("refused: an ad set always has an end time");
    return;
  }
  if (OBJECT_RE.test(p)) {
    for (const k of Object.keys(fields)) if (!UPDATE_FIELDS.has(k)) throw new Error(`refused: an update sends a status only, never "${k}"`);
    if (fields.status !== "ACTIVE" && fields.status !== "PAUSED") throw new Error("refused: an update sets ACTIVE or PAUSED only");
    return;
  }
  throw new Error(`refused: shippost never writes to ${p.replace(/\?.*$/, "").slice(0, 80)}`);
}

// --- files ---

export const adsFile = (draftsDir: string, brand: string) => {
  if (!BRAND_ID_RE.test(brand)) throw new Error("invalid project id");
  return path.join(draftsDir, "brands", brand, "ads.json");
};
export const adsChecksFile = () => path.join(os.homedir(), ".shippost", "ads-checks.json");

export interface AdsCheck {
  ok: true;
  at: string;
  accountId: string;
  unit: MoneyUnit;
  currency: string;
  minDailyBudget: number;
  accountSpent: number;
  spendCap: number;
}

/** PURE. A parsed ads.json, or null. Lenient: a hand-edited entry missing a list gets an empty one. */
export function parseAdsFile(text: string): AdsFile | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const campaigns = Array.isArray(raw.campaigns)
    ? (raw.campaigns as AdsCampaign[]).filter((c) => c && typeof c === "object" && typeof c.campaignId === "string").map((c) => {
        const p = parseCampaignName(c.name);
        return { ...c, brand: p?.brand ?? null, postId: p?.postId ?? null, spend: Number(c.spend) || 0, impressions: Number(c.impressions) || 0, clicks: Number(c.clicks) || 0, days: Array.isArray(c.days) ? c.days : [], adStatus: typeof c.adStatus === "string" ? c.adStatus : "" };
      })
    : [];
  const boosts = Array.isArray(raw.boosts) ? (raw.boosts as BoostRecord[]).filter((b) => b && typeof b === "object" && typeof b.postId === "string" && typeof b.campaignId === "string") : [];
  const out: AdsFile = { campaigns, boosts };
  if (typeof raw.syncedAt === "string") out.syncedAt = raw.syncedAt;
  if (typeof raw.accountId === "string") out.accountId = raw.accountId;
  if (typeof raw.currency === "string") out.currency = raw.currency;
  if (raw.unit === 100 || raw.unit === 1) out.unit = raw.unit;
  if (typeof raw.accountSpent === "number") out.accountSpent = raw.accountSpent;
  return out;
}

/** A project's ads.json, or null when there is none (or it does not parse). */
export function readAdsFile(draftsDir: string, brand: string): AdsFile | null {
  try {
    return parseAdsFile(fs.readFileSync(adsFile(draftsDir, brand), "utf8"));
  } catch {
    return null;
  }
}

export function writeJsonAtomic(file: string, data: unknown, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode });
  fs.renameSync(tmp, file);
}

function readChecks(): Record<string, AdsCheck> {
  try {
    const raw = JSON.parse(fs.readFileSync(adsChecksFile(), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/** The project's passed check for this account, or null: `--sync`, `--boost` and `--start` refuse without one. */
export function passedCheck(brand: string, accountId: string): AdsCheck | null {
  const r = readChecks()[brand];
  return r && r.ok === true && r.accountId === accountId && (r.unit === 100 || r.unit === 1) ? r : null;
}

export function recordAdsCheck(brand: string, rec: AdsCheck): void {
  const all = readChecks();
  all[brand] = rec;
  writeJsonAtomic(adsChecksFile(), all, 0o600);
}

/** PURE. The newest boost this install made for a post, or null. */
export function boostOf(file: AdsFile | null, postId: string): BoostRecord | null {
  const all = (file?.boosts ?? []).filter((b) => b.postId === postId);
  return all.length ? all[all.length - 1] : null;
}
