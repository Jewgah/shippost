import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "./config";
import { CHANNEL_LABEL } from "./channelMeta";
import { slugId } from "./ledger";

/**
 * Projects ("brands" in code: "project" already means a mined repo, see lib/projects.ts).
 *
 * The registry is `~/.shippost/brands.json`, shaped `{ "default"?: id, "brands": [ ... ] }`. It is
 * re-read on every call (a small file), so an edit shows up without a restart. With no registry,
 * or a corrupt one, there is exactly ONE brand, built from `config.brand`: the app is what it was.
 *
 * The default brand keeps today's layout (lib/channel.ts): drafts root for LinkedIn, `x/` for X,
 * `~/.shippost/x-keys.json` for X keys. Any other brand lives in `<draftsDir>/brands/<id>/<channel>/`
 * and keeps its keys in `~/.shippost/keys/<id>/<channel>.json`.
 *
 * Not `config.video.brandId` (lib/config.ts): that one names a marketing-studio brand kit, unrelated.
 *
 * Every write rewrites the file from the parsed view (parseBrand): unknown fields, invalid entries
 * and a pasted key are dropped, so a later field (ads, ledger) is added to the parser first.
 *
 * The registry holds only public identifiers (handle, page id, ...). A key value is never read
 * from it, never written to it, and never returned by any route.
 */

export const BRAND_ID_RE = /^[a-z0-9-]{1,40}$/;
export const isBrandId = (v: unknown): v is string => typeof v === "string" && BRAND_ID_RE.test(v);

export const BRAND_KINDS = ["personal", "portfolio", "product"] as const;
export type BrandKind = (typeof BRAND_KINDS)[number];
export const isBrandKind = (v: unknown): v is BrandKind => typeof v === "string" && (BRAND_KINDS as readonly string[]).includes(v);

/** Every social a brand can hold an account on. Wider than `Channel` (lib/channel.ts) on purpose. */
export const ACCOUNT_CHANNELS = ["linkedin", "x", "facebook", "instagram", "reddit", "tiktok"] as const;
export type AccountChannel = (typeof ACCOUNT_CHANNELS)[number];
export const isAccountChannel = (v: unknown): v is AccountChannel =>
  typeof v === "string" && (ACCOUNT_CHANNELS as readonly string[]).includes(v);

/**
 * The only text fields an account entry may carry: public identifiers, the keys file's path, the
 * profile address, the address the account was opened with, and the project whose account this
 * social borrows (`sharedFrom`, e.g. the author's one personal Reddit account). Plus `created`.
 */
const ACCOUNT_FIELDS = ["handle", "pageId", "instagramId", "username", "keysFile", "url", "loginEmail", "sharedFrom"] as const;
export type AccountEntry = Partial<Record<(typeof ACCOUNT_FIELDS)[number], string>> & {
  /** The account exists on the social, keys connected or not. */
  created?: boolean;
};

/** What PATCH {id, channel, account} may set. Never `keysFile`: its path is derived (keysFileFor). */
export const WRITABLE_ACCOUNT_FIELDS = ["handle", "pageId", "instagramId", "username", "url", "loginEmail", "created", "sharedFrom"] as const;
/** A field named like a secret is refused: the registry never holds a password, a token or a recovery code. */
export const SECRET_FIELD_RE = /pass|secret|token|recovery|backup|otp|mfa|2fa|totp|cookie|session|api_?key|credential|private|pin$/i;
export const ACCOUNT_VALUE_MAX = 200;

/** PURE. An http(s) address, or null. A bare host, ftp: and javascript: are not. */
export function httpUrl(v: string): string | null {
  try {
    const u = new URL(v);
    // No user:password@ in an address: the registry never holds a secret.
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname && !u.username && !u.password ? v : null;
  } catch {
    return null;
  }
}
export const isLoginEmail = (v: string): boolean => /^[^\s@]+@[^\s@]+$/.test(v);

/** An ad campaign as the author typed it (SP-ADS will read them from Meta). Never a secret: no password, no token. */
export const CAMPAIGN_STATUSES = ["draft", "paused", "running", "ended"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const isCampaignStatus = (v: unknown): v is CampaignStatus => typeof v === "string" && (CAMPAIGN_STATUSES as readonly string[]).includes(v);
export interface Campaign {
  name: string;
  status: CampaignStatus;
  /** Positive, in `currency`. */
  budget: number;
  currency: string;
  /** YYYY-MM-DD, or absent for no end date. */
  endsOn?: string;
  /** The campaign in the ad platform, http(s) only. */
  url?: string;
}
const CAMPAIGN_FIELDS = ["name", "status", "budget", "currency", "endsOn", "url"] as const;

export interface Brand {
  id: string;
  name: string;
  kind: BrandKind;
  siteUrl: string;
  /** Repo paths from the postable allowlist; a product brand's drafts are mined from these only. */
  repos: string[];
  accounts: Partial<Record<AccountChannel, AccountEntry>>;
  /** Who runs this project's socials when it is not the author (e.g. "a partner"): tracked here, never posted from here. */
  managedBy?: string;
  ads?: { metaAdAccountId: string; ceiling?: { amount: number; currency: string }; knownSpendCap?: number; maxCpc?: number };
  campaigns?: Campaign[];
  /** Socials this project will never have (e.g. no LinkedIn for a consumer app): not a gap, never queued. Absent when none. */
  notPlanned?: AccountChannel[];
}

export const BRAND_COOKIE = "shippost-brand";
export const NAME_MAX = 80;

const shippostDir = () => path.join(os.homedir(), ".shippost");
export const brandsFile = () => path.join(shippostDir(), "brands.json");
const checksFile = () => path.join(shippostDir(), "account-checks.json");

// slugId lives in lib/ledger.ts (no server-only there) so the posters, which run outside Next, share it.
export { slugId };

function parseAccounts(raw: unknown): Brand["accounts"] {
  const out: Brand["accounts"] = {};
  if (!raw || typeof raw !== "object") return out;
  for (const ch of ACCOUNT_CHANNELS) {
    const a = (raw as Record<string, unknown>)[ch];
    if (!a || typeof a !== "object") continue;
    const entry: AccountEntry = {};
    for (const f of ACCOUNT_FIELDS) {
      const v = (a as Record<string, unknown>)[f];
      if (typeof v === "string" && v.trim()) entry[f] = v.trim();
    }
    // A hand edit that is not an http(s) address never reaches a link; a bad project id is not a pointer.
    if (entry.url && !httpUrl(entry.url)) delete entry.url;
    if (entry.sharedFrom && !isBrandId(entry.sharedFrom)) delete entry.sharedFrom;
    if ((a as Record<string, unknown>).created === true) entry.created = true;
    out[ch] = entry;
  }
  return out;
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * The project's Meta ad account (SP-ADS, app/scripts/ads.mjs). Kept as soon as `metaAdAccountId` is a
 * string: a project with no `ceiling` still parses (and Boost stays refused). `knownSpendCap` is the
 * account spending limit as the author reads it in Meta, in normal units (200 for 200.00): `--check`
 * works out Meta's money unit from it. `maxCpc` is the cost per click the advice line pauses above.
 */
function parseAds(raw: unknown): Brand["ads"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { metaAdAccountId, ceiling, knownSpendCap, maxCpc } = raw as Record<string, unknown>;
  if (typeof metaAdAccountId !== "string" || !metaAdAccountId.trim()) return undefined;
  const ads: NonNullable<Brand["ads"]> = { metaAdAccountId: metaAdAccountId.trim() };
  const c = ceiling as Record<string, unknown> | undefined;
  if (c && typeof c === "object" && positive(c.amount) && typeof c.currency === "string" && c.currency.trim()) {
    ads.ceiling = { amount: c.amount, currency: c.currency.trim().toUpperCase() };
  }
  if (positive(knownSpendCap)) ads.knownSpendCap = knownSpendCap;
  if (positive(maxCpc)) ads.maxCpc = maxCpc;
  return ads;
}

/** PURE. A real calendar day written YYYY-MM-DD. */
export function isDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * PURE. One campaign, cleaned, or an error. Every field is checked by name first: a field named
 * like a secret is refused and its value never read. Shared by the PATCH (strict: any other field
 * is refused) and the parser (lenient: other fields are ignored, an invalid value drops the entry).
 */
export function cleanCampaign(raw: unknown, strict = true): { ok: true; campaign: Campaign } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "campaign must be an object of fields" };
  // The PATCH refuses any other field; a hand edit keeps the campaign and loses the extra field on the next write.
  const r = strict ? (raw as Record<string, unknown>) : Object.fromEntries(CAMPAIGN_FIELDS.map((k) => [k, (raw as Record<string, unknown>)[k]]));
  for (const k of Object.keys(r)) {
    if (SECRET_FIELD_RE.test(k)) return { ok: false, error: `"${k.slice(0, 40)}" looks like a secret: the registry never holds one` };
    if (!(CAMPAIGN_FIELDS as readonly string[]).includes(k)) return { ok: false, error: `unknown campaign field "${k.slice(0, 40)}"` };
  }
  const name = cleanName(r.name);
  if (!name) return { ok: false, error: `the campaign name must be 1 to ${NAME_MAX} characters` };
  if (!isCampaignStatus(r.status)) return { ok: false, error: `the status must be one of ${CAMPAIGN_STATUSES.join(", ")}` };
  if (typeof r.budget !== "number" || !Number.isFinite(r.budget) || r.budget <= 0) return { ok: false, error: "the budget must be a positive number" };
  if (typeof r.currency !== "string" || !/^[A-Za-z]{1,8}$/.test(r.currency.trim())) return { ok: false, error: "the currency must be a code such as EUR or USD" };
  const campaign: Campaign = { name, status: r.status, budget: r.budget, currency: r.currency.trim().toUpperCase() };
  if (r.endsOn !== undefined && r.endsOn !== null && r.endsOn !== "") {
    if (typeof r.endsOn !== "string" || !isDay(r.endsOn.trim())) return { ok: false, error: "endsOn must be a date written YYYY-MM-DD" };
    campaign.endsOn = r.endsOn.trim();
  }
  if (r.url !== undefined && r.url !== null && r.url !== "") {
    if (typeof r.url !== "string" || r.url.trim().length > ACCOUNT_VALUE_MAX || !httpUrl(r.url.trim())) return { ok: false, error: "url must be an http:// or https:// address" };
    campaign.url = r.url.trim();
  }
  return { ok: true, campaign };
}

function parseCampaigns(raw: unknown): Campaign[] {
  if (!Array.isArray(raw)) return [];
  const out: Campaign[] = [];
  for (const c of raw) {
    const r = cleanCampaign(c, false);
    if (r.ok && !out.some((o) => o.name.toLowerCase() === r.campaign.name.toLowerCase())) out.push(r.campaign);
  }
  return out;
}

/** A trimmed managedBy of 1 to 80 chars, or "" (the author runs the socials). */
function cleanManagedBy(v: unknown): string {
  return typeof v === "string" ? v.trim().slice(0, NAME_MAX) : "";
}

/** One registry entry, or null when its id is not `[a-z0-9-]{1,40}`. */
export function parseBrand(raw: unknown): Brand | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isBrandId(r.id)) return null;
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, NAME_MAX) : r.id;
  const brand: Brand = {
    id: r.id,
    name,
    kind: isBrandKind(r.kind) ? r.kind : "portfolio",
    siteUrl: typeof r.siteUrl === "string" ? r.siteUrl.trim() : "",
    repos: Array.isArray(r.repos) ? r.repos.filter((p): p is string => typeof p === "string" && p.trim() !== "") : [],
    accounts: parseAccounts(r.accounts),
  };
  const managedBy = cleanManagedBy(r.managedBy);
  if (managedBy) brand.managedBy = managedBy;
  const ads = parseAds(r.ads);
  if (ads) brand.ads = ads;
  const campaigns = parseCampaigns(r.campaigns);
  if (campaigns.length) brand.campaigns = campaigns;
  const notPlanned = Array.isArray(r.notPlanned) ? ACCOUNT_CHANNELS.filter((c) => (r.notPlanned as unknown[]).includes(c)) : [];
  if (notPlanned.length) brand.notPlanned = notPlanned;
  return brand;
}

/** PURE. The project says it will never have this social. */
export const isNotPlanned = (brand: Pick<Brand, "notPlanned"> | null | undefined, channel: string): boolean =>
  Boolean(brand?.notPlanned?.includes(channel as AccountChannel));

export interface Registry {
  default?: string;
  brands: Brand[];
}

/** PURE. The registry file's text, or null when it is not `{ brands: [...] }` with at least one valid entry. First entry wins on a repeated id. */
export function parseRegistry(text: string): Registry | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as Record<string, unknown>).brands)) return null;
  const brands: Brand[] = [];
  for (const entry of (raw as { brands: unknown[] }).brands) {
    const b = parseBrand(entry);
    if (b && !brands.some((o) => o.id === b.id)) brands.push(b);
  }
  if (brands.length === 0) return null;
  const def = (raw as Record<string, unknown>).default;
  return isBrandId(def) && brands.some((b) => b.id === def) ? { default: def, brands } : { brands };
}

function readRegistry(): Registry | null {
  try {
    return parseRegistry(fs.readFileSync(brandsFile(), "utf8"));
  } catch {
    return null; // absent: the one default brand
  }
}

/** Today's single brand, from config.json. Kind "portfolio": the generator mines every postable repo, as it always has. */
export function defaultBrand(): Brand {
  const { brand } = loadConfig();
  return { id: slugId(brand.name), name: brand.name, kind: "portfolio", siteUrl: brand.siteUrl, repos: [], accounts: {} };
}

/** The id that keeps today's layout: the registry's `default` when set, else config.brand.name as an id. */
export function defaultBrandId(reg: Registry | null = readRegistry()): string {
  return reg?.default ?? defaultBrand().id;
}

/** Every project, in registry order. One project built from config.brand when there is no usable registry. */
export function listBrands(): Brand[] {
  return readRegistry()?.brands ?? [defaultBrand()];
}

export function getBrand(id: string): Brand | null {
  return listBrands().find((b) => b.id === id) ?? null;
}

/** No brand, or the default brand's id: today's paths. */
export function isDefaultBrand(id?: string | null): boolean {
  return !id || id === defaultBrandId();
}

/** The brand a request is for: its `shippost-brand` cookie when that names a listed brand, else the default. */
export function brandFromCookieValue(value: string | null | undefined): string {
  const reg = readRegistry();
  if (isBrandId(value) && (reg?.brands ?? [defaultBrand()]).some((b) => b.id === value)) return value;
  return defaultBrandId(reg);
}

/** The path helpers' brand argument for a request: undefined for the default project, so its calls stay as they were. */
export function brandArg(req: Request | undefined): string | undefined {
  const id = brandFromRequest(req);
  return isDefaultBrand(id) ? undefined : id;
}

export function brandFromRequest(req: Request | undefined): string {
  const cookie = req?.headers?.get("cookie") ?? "";
  const m = cookie.match(/(?:^|;\s*)shippost-brand=([^;]*)/);
  let v: string | null = null;
  try {
    v = m ? decodeURIComponent(m[1].trim()) : null;
  } catch {
    v = null;
  }
  return brandFromCookieValue(v);
}

/**
 * The selected project for the engine (engine/generate.sh, engine/harvest.sh). Nothing for the main
 * project, so its runs are exactly what they were. Another project gets its own output folder, its
 * name, kind and site for the prompt, and its repos: a "product" project is mined from those only.
 */
export function brandEnv(brand: Brand | null, dir: string): Record<string, string> {
  if (!brand) return {};
  return {
    SHIPPOST_BRAND_DIR: dir,
    SHIPPOST_BRAND_NAME: brand.name,
    SHIPPOST_BRAND_KIND: brand.kind,
    SHIPPOST_BRAND_SITE: brand.siteUrl,
    SHIPPOST_BRAND_REPOS: brand.repos.join("\n"),
  };
}

// ---------- accounts ----------

/** Where a brand's keys for one social live. The default brand's X keys stay in `~/.shippost/x-keys.json`. */
export function keysFileFor(brandId: string, channel: AccountChannel): string {
  if (!isBrandId(brandId)) throw new Error("invalid brand id");
  if (channel === "x" && isDefaultBrand(brandId)) return path.join(shippostDir(), "x-keys.json");
  // The main project posts to LinkedIn through a browser session (app/scripts/linkedin-post.mjs), not a keys file.
  if (channel === "linkedin" && isDefaultBrand(brandId)) return path.join(shippostDir(), "linkedin-profile");
  return path.join(shippostDir(), "keys", brandId, `${channel}.json`);
}

/** The socials the weekly cycle drafts on Sunday and posts on Tue + Thu by itself (LinkedIn has its own runs). */
export const WEEKLY_CHANNELS = ["x", "facebook", "instagram"] as const;
export type WeeklyChannel = (typeof WEEKLY_CHANNELS)[number];

/**
 * Every (project, channel) pair of the weekly cycle (engine/generate.sh on Sunday, app/scripts/post-next.mjs
 * on Tue + Thu, through app/scripts/socials.mjs): a WEEKLY_CHANNELS social whose keys file exists
 * (keysFileFor, never read here), on a project that did not mark it not planned and that the author runs
 * himself (no managedBy). X on the main project only: the X queue queues and posts for no other
 * (api/x-queue refuseOtherProject), so another project's drafts could never go out.
 */
export function weeklyPairs(): { brand: Brand; channel: WeeklyChannel; main: boolean }[] {
  return listBrands().flatMap((brand) => {
    if (brand.managedBy) return [];
    const main = isDefaultBrand(brand.id);
    return WEEKLY_CHANNELS.filter((ch) => (main || ch !== "x") && !isNotPlanned(brand, ch) && fs.existsSync(keysFileFor(brand.id, ch))).map((channel) => ({ brand, channel, main }));
  });
}

/** "missing" is "no account yet"; "created" is an account that exists with no keys file. */
export type AccountStatus = "connected" | "unchecked" | "created" | "missing";

export interface CheckRecord {
  ok: boolean;
  at: number;
  /** What the check said it is connected as, e.g. "@handle". Never a key. */
  as?: string;
}

function readChecks(): Record<string, CheckRecord> {
  try {
    const raw = JSON.parse(fs.readFileSync(checksFile(), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/**
 * PURE. "connected" needs a keys file AND a passing check made after the file last changed. With no
 * keys file: "created" when the entry says the account exists, else "missing" (no account yet).
 */
export function statusOf(keysMtime: number | null, check: CheckRecord | undefined, created = false): AccountStatus {
  if (keysMtime === null) return created ? "created" : "missing";
  return check?.ok && check.at >= keysMtime ? "connected" : "unchecked";
}

/** A keys file is there, checked or not. An account marked created with no keys file is not. */
export const keysPresent = (s: AccountStatus): boolean => s === "connected" || s === "unchecked";

/** Only channels whose poster has a `--check` today. */
export const CHECKABLE: readonly AccountChannel[] = ["x"];

export interface AccountView extends AccountEntry {
  status: AccountStatus;
  created: boolean;
  keysFile: string;
  as?: string;
  checkedAt?: number;
  canCheck: boolean;
  /** The project will never have this social (Brand.notPlanned). Absent when planned. */
  notPlanned?: true;
}

/** A brand's five account lines, with public identifiers as stored. Reads only: never writes, never spawns. */
export function accountsView(brand: Brand): Record<AccountChannel, AccountView> {
  const checks = readChecks();
  const out = {} as Record<AccountChannel, AccountView>;
  for (const ch of ACCOUNT_CHANNELS) {
    const keysFile = keysFileFor(brand.id, ch);
    let mtime: number | null = null;
    try {
      mtime = fs.statSync(keysFile).mtimeMs;
    } catch {
      /* no keys file */
    }
    const check = checks[`${brand.id}/${ch}`];
    const { keysFile: _stored, created, ...ids } = brand.accounts[ch] ?? {};
    const status = statusOf(mtime, check, created === true);
    out[ch] = {
      ...ids,
      status,
      created: created === true,
      keysFile,
      ...(status === "connected" && check?.as ? { as: check.as } : {}),
      ...(check ? { checkedAt: check.at } : {}),
      canCheck: CHECKABLE.includes(ch),
      ...(isNotPlanned(brand, ch) ? { notPlanned: true as const } : {}),
    };
  }
  return out;
}

export function recordCheck(brandId: string, channel: AccountChannel, rec: CheckRecord): void {
  const all = readChecks();
  all[`${brandId}/${channel}`] = rec;
  writeJsonAtomic(checksFile(), all);
}

// ---------- registry writes ----------

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  // Owner-only: the registry holds login emails (not public, even if not secret).
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * The registry to write to: the file's, or (first write) today's brand pinned as the default. The
 * main project is always in it. A file that exists but does not parse is kept aside first
 * (`brands.json.corrupt-<ms>`), so one bad hand edit plus one click never loses the projects.
 */
function editableRegistry(): Registry {
  const reg = readRegistry();
  if (reg) {
    const def = defaultBrandId(reg);
    return { default: def, brands: reg.brands.some((b) => b.id === def) ? reg.brands : [defaultBrand(), ...reg.brands] };
  }
  const d = defaultBrand();
  return { default: d.id, brands: [d] };
}

function keepCorruptAside(): void {
  if (!fs.existsSync(brandsFile()) || readRegistry()) return;
  const aside = `${brandsFile()}.corrupt-${Date.now()}`;
  fs.copyFileSync(brandsFile(), aside);
  fs.chmodSync(aside, 0o600);
}

export type MutationResult = { ok: true; brand?: Brand } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): MutationResult => ({ ok: false, status, error });

/** A trimmed name of 1 to 80 chars, or null. */
export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= NAME_MAX ? t : null;
}

export function addBrand(input: { id: unknown; name: unknown; kind: unknown; siteUrl?: unknown; repos?: string[] }): MutationResult {
  if (!isBrandId(input.id)) return fail(400, "the id must be 1 to 40 of a-z, 0-9 and -");
  const name = cleanName(input.name);
  if (!name) return fail(400, `the name must be 1 to ${NAME_MAX} characters`);
  if (!isBrandKind(input.kind)) return fail(400, `the kind must be one of ${BRAND_KINDS.join(", ")}`);
  if (input.siteUrl !== undefined && typeof input.siteUrl !== "string") return fail(400, "siteUrl must be a string");
  const reg = editableRegistry();
  if (reg.brands.some((b) => b.id === input.id)) return fail(409, `a project with the id "${input.id}" already exists`);
  const brand: Brand = { id: input.id, name, kind: input.kind, siteUrl: (input.siteUrl ?? "").trim(), repos: input.repos ?? [], accounts: {} };
  keepCorruptAside();
  writeJsonAtomic(brandsFile(), { ...reg, brands: [...reg.brands, brand] });
  return { ok: true, brand };
}

export function updateBrand(input: { id: unknown; name?: unknown; siteUrl?: unknown; repos?: string[]; managedBy?: unknown }): MutationResult {
  if (!isBrandId(input.id)) return fail(400, "invalid id");
  let name: string | undefined;
  if (input.name !== undefined) {
    const n = cleanName(input.name);
    if (!n) return fail(400, `the name must be 1 to ${NAME_MAX} characters`);
    name = n;
  }
  if (input.siteUrl !== undefined && typeof input.siteUrl !== "string") return fail(400, "siteUrl must be a string");
  if (input.managedBy !== undefined && input.managedBy !== null && typeof input.managedBy !== "string") return fail(400, "managedBy must be a string");
  if (typeof input.managedBy === "string" && input.managedBy.trim().length > NAME_MAX) return fail(400, `managedBy is at most ${NAME_MAX} characters`);
  if (name === undefined && input.siteUrl === undefined && input.repos === undefined && input.managedBy === undefined) return fail(400, "nothing to change");
  const reg = editableRegistry();
  const cur = reg.brands.find((b) => b.id === input.id);
  if (!cur) return fail(404, "no such project");
  // The main project's LinkedIn and X posts (and the scheduled poster) would all be refused.
  if (typeof input.managedBy === "string" && input.managedBy.trim() && cur.id === reg.default) return fail(409, "the main project is always run by you: managedBy is for another project");
  const next: Brand = {
    ...cur,
    ...(name !== undefined ? { name } : {}),
    ...(typeof input.siteUrl === "string" ? { siteUrl: input.siteUrl.trim() } : {}),
    ...(input.repos !== undefined ? { repos: input.repos } : {}),
  };
  if (input.managedBy !== undefined) {
    const m = cleanManagedBy(input.managedBy);
    if (m) next.managedBy = m;
    else delete next.managedBy;
  }
  keepCorruptAside();
  writeJsonAtomic(brandsFile(), { ...reg, brands: reg.brands.map((b) => (b.id === cur.id ? next : b)) });
  return { ok: true, brand: next };
}

/**
 * Sets or clears one social's public fields for one project: `""` or null clears a field, `created`
 * is a boolean (false or null: not created). Every value is checked before anything is written, so
 * a refused call leaves brands.json as it was. The stored `keysFile` is kept as it is. A field
 * named like a secret is refused by NAME: its value is never stored, echoed or logged.
 */
export function updateAccount(input: { id: unknown; channel: unknown; account: unknown }): MutationResult {
  if (!isBrandId(input.id)) return fail(400, "invalid id");
  if (!isAccountChannel(input.channel)) return fail(400, `unknown social: one of ${ACCOUNT_CHANNELS.join(", ")}`);
  const a = input.account;
  if (!a || typeof a !== "object" || Array.isArray(a)) return fail(400, "account must be an object of fields");
  const patch: Record<string, string | boolean | null> = {};
  for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
    if (k === "keysFile") return fail(400, "keysFile is not writable: it is always the project's own keys path");
    if (SECRET_FIELD_RE.test(k)) return fail(400, `"${k.slice(0, 40)}" looks like a secret: the registry never holds one`);
    if (!(WRITABLE_ACCOUNT_FIELDS as readonly string[]).includes(k)) return fail(400, `unknown account field "${k.slice(0, 40)}"`);
    if (k === "created") {
      if (v !== null && typeof v !== "boolean") return fail(400, "created must be true or false");
      patch.created = v === true;
      continue;
    }
    if (v === null || v === "") {
      patch[k] = null;
      continue;
    }
    if (typeof v !== "string") return fail(400, `${k} must be a string`);
    const t = v.trim();
    if (t.length > ACCOUNT_VALUE_MAX) return fail(400, `${k} is at most ${ACCOUNT_VALUE_MAX} characters`);
    if (!t) patch[k] = null;
    else if (k === "url" && !httpUrl(t)) return fail(400, "url must be an http:// or https:// address");
    else if (k === "loginEmail" && !isLoginEmail(t)) return fail(400, "loginEmail must be an email address");
    else if (k === "sharedFrom" && (!isBrandId(t) || t === input.id)) return fail(400, "sharedFrom must be the id of another project");
    else patch[k] = t;
  }
  if (Object.keys(patch).length === 0) return fail(400, "nothing to change");
  const reg = editableRegistry();
  const cur = reg.brands.find((b) => b.id === input.id);
  if (!cur) return fail(404, "no such project");
  // A social with an account is planned: say so first (setPlanned), so the two never disagree.
  if (isNotPlanned(cur, input.channel) && (patch.created === true || typeof patch.sharedFrom === "string"))
    return fail(409, `${CHANNEL_LABEL[input.channel]} is marked not planned for this project: plan it again on the Projects page first`);
  if (typeof patch.sharedFrom === "string") {
    const src = reg.brands.find((b) => b.id === patch.sharedFrom);
    if (!src) return fail(400, "sharedFrom names no project");
    if (src.accounts[input.channel]?.sharedFrom) return fail(400, "that project borrows this account too: point at the project that owns it");
  }
  const entry: AccountEntry = { ...(cur.accounts[input.channel] ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    const f = k as keyof AccountEntry;
    if (v === null || v === false) delete entry[f];
    else (entry as Record<string, string | boolean>)[f] = v;
  }
  const accounts = { ...cur.accounts };
  if (Object.keys(entry).length > 0) accounts[input.channel] = entry;
  else delete accounts[input.channel];
  const next: Brand = { ...cur, accounts };
  keepCorruptAside();
  writeJsonAtomic(brandsFile(), { ...reg, brands: reg.brands.map((b) => (b.id === cur.id ? next : b)) });
  return { ok: true, brand: next };
}

/**
 * Marks one social of one project as not planned (`planned: false`: the project will never have it)
 * or planned again (`planned: true`). A social that has an account (created, borrowed through
 * sharedFrom, or a keys file on disk) cannot be marked not planned: 409, and every refusal is decided
 * before the file is touched. The project's other socials keep their own flag.
 */
export function setPlanned(input: { id: unknown; channel: unknown; planned: unknown }): MutationResult {
  if (!isBrandId(input.id)) return fail(400, "invalid id");
  if (!isAccountChannel(input.channel)) return fail(400, `unknown social: one of ${ACCOUNT_CHANNELS.join(", ")}`);
  if (typeof input.planned !== "boolean") return fail(400, "planned must be true or false");
  const ch = input.channel;
  const reg = editableRegistry();
  const cur = reg.brands.find((b) => b.id === input.id);
  if (!cur) return fail(404, "no such project");
  if (!input.planned) {
    const a = cur.accounts[ch];
    if (a?.created) return fail(409, `${CHANNEL_LABEL[ch]} already has an account for this project: it cannot be marked not planned`);
    if (a?.sharedFrom) return fail(409, `${CHANNEL_LABEL[ch]} uses ${a.sharedFrom}'s account for this project: it cannot be marked not planned`);
    if (fs.existsSync(keysFileFor(cur.id, ch))) return fail(409, `${CHANNEL_LABEL[ch]} has a keys file for this project: it cannot be marked not planned`);
  }
  const rest = (cur.notPlanned ?? []).filter((c) => c !== ch);
  const list = input.planned ? rest : ACCOUNT_CHANNELS.filter((c) => c === ch || rest.includes(c));
  const next: Brand = { ...cur };
  if (list.length) next.notPlanned = list;
  else delete next.notPlanned;
  keepCorruptAside();
  writeJsonAtomic(brandsFile(), { ...reg, brands: reg.brands.map((b) => (b.id === cur.id ? next : b)) });
  return { ok: true, brand: next };
}

/**
 * Adds one campaign to a project, or updates the one with the same name (any case) in place: there
 * is never a duplicate. Checked in full before the file is read, so a refused call writes nothing.
 */
export function upsertCampaign(input: { id: unknown; campaign: unknown }): MutationResult {
  if (!isBrandId(input.id)) return fail(400, "invalid id");
  const c = cleanCampaign(input.campaign);
  if (!c.ok) return fail(400, c.error);
  const reg = editableRegistry();
  const cur = reg.brands.find((b) => b.id === input.id);
  if (!cur) return fail(404, "no such project");
  const list = cur.campaigns ?? [];
  const at = list.findIndex((o) => o.name.toLowerCase() === c.campaign.name.toLowerCase());
  const next: Brand = { ...cur, campaigns: at >= 0 ? list.map((o, i) => (i === at ? c.campaign : o)) : [...list, c.campaign] };
  keepCorruptAside();
  writeJsonAtomic(brandsFile(), { ...reg, brands: reg.brands.map((b) => (b.id === cur.id ? next : b)) });
  return { ok: true, brand: next };
}

/** Removes the project from the registry only: its drafts and keys stay on disk. */
export function removeBrand(id: unknown, hasQueued: (id: string) => boolean): MutationResult {
  if (!isBrandId(id)) return fail(400, "invalid id");
  const reg = editableRegistry();
  if (!reg.brands.some((b) => b.id === id)) return fail(404, "no such project");
  if (id === reg.default) return fail(409, "the main project cannot be removed");
  if (hasQueued(id)) return fail(409, "this project still has posts waiting in its queue: post or remove them first");
  writeJsonAtomic(brandsFile(), { ...reg, brands: reg.brands.filter((b) => b.id !== id) });
  return { ok: true };
}
