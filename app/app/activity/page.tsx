import Link from "next/link";
import { loadConfig } from "@/lib/config";
import { defaultBrandId, getBrand, listBrands, type Brand } from "@/lib/brands";
import { currentBrandId } from "@/lib/currentBrand";
import { listQueue } from "@/lib/linkedinQueue";
import { appendLedger, backfillLines, readLedger, X_PRICE, type LedgerLine } from "@/lib/ledger";
import { accountRows, formatMoney, newestFirst, spendOf } from "@/lib/activity";
import { CHANNELS, CHANNEL_LABEL, isChannel } from "@/lib/channelMeta";
import { adAccountNode, committedOf, costPerClick, passedCheck, projectCampaigns, projectSpend, readAdsFile, recommend, reviewState, round2, type AdsFile } from "@/lib/ads";
import { AdsButton, BoostForm } from "@/components/AdsControls";

export const dynamic = "force-dynamic";

// "Activity": per project and per account, every post sent and what it cost. Reads posts from the
// ledger only (lib/ledger.ts), never from a social network: no network call while it renders.
// The only write: the backfill, which copies posted LinkedIn and X queue items the ledger does not
// hold yet (idempotent, so rendering again adds nothing). Ad spend comes from the project's ads.json,
// written by app/scripts/ads.mjs --sync (the Sync button): never read from Meta while it renders.

const label = (c: string) => (isChannel(c) ? CHANNEL_LABEL[c] : c);
const day = (at: string) => at.slice(0, 10);

/** The posted queue items of the default project (the only queues the posters post) into the ledger. */
function backfill(draftsDir: string): void {
  const brand = defaultBrandId();
  const ctx = { brand, accounts: (getBrand(brand)?.accounts ?? {}) as Record<string, Record<string, unknown>>, cfg: rawConfig() };
  for (const line of backfillLines(readLedger(draftsDir), listQueue("linkedin"), listQueue("x"), ctx)) appendLedger(draftsDir, line);
}

/** The config fields the lines read: the X price override (`x.costPerPost`, `x.costCurrency`) and the LinkedIn fallback names. */
function rawConfig() {
  const c = loadConfig();
  return { x: c.x, brand: { linkedinPageUrl: c.brand.linkedinPageUrl }, author: { name: c.author.name } };
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ project?: string; channel?: string }> }) {
  const { project, channel } = (await searchParams) ?? {};
  const all = project === "all";
  const draftsDir = loadConfig().resolved.draftsDir;
  backfill(draftsDir);
  const ledger = readLedger(draftsDir);

  const current = await currentBrandId();
  const brands = listBrands();
  const shown: Brand[] = all ? brands : brands.filter((b) => b.id === current);
  const nameOf = (id: string) => brands.find((b) => b.id === id)?.name ?? id;
  const mine = all ? ledger : ledger.filter((l) => l.brand === current);
  const now = new Date();
  const rows = accountRows(mine, now);
  const chan = isChannel(channel) ? channel : null;
  const posts = newestFirst(chan ? mine.filter((l) => l.channel === chan) : mine);
  const href = (p: { project?: string | null; channel?: string | null }) => {
    const q = new URLSearchParams();
    if (p.project) q.set("project", p.project);
    if (p.channel) q.set("channel", p.channel);
    const s = q.toString();
    return s ? `/activity?${s}` : "/activity";
  };
  const adsOf = new Map(shown.map((b) => [b.id, readAdsFile(draftsDir, b.id)]));
  const cur = brands.find((b) => b.id === current);
  const curAds = readAdsFile(draftsDir, current);
  const curAccount = adAccountNode(cur?.ads?.metaAdAccountId);
  const minDaily = curAccount ? passedCheck(current, curAccount)?.minDailyBudget : undefined;
  const boostCtx = cur?.ads && !cur.managedBy ? { ceiling: cur.ads.ceiling, spent: projectSpend(curAds, current), held: committedOf(curAds, now), minDaily } : null;
  const chip = (on: boolean) =>
    `inline-flex min-h-[44px] items-center rounded-lg border px-3 text-sm transition ${on ? "border-accent text-accent" : "border-border text-muted hover:text-accent"}`;

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/" className="text-sm text-muted hover:text-accent">
        ← back
      </Link>
      <div className="mt-4">
        <h1 className="text-2xl font-semibold tracking-tight text-fg">Activity</h1>
        <p className="mt-1 text-sm text-muted">
          Every post sent and what it cost, {all ? "for all projects" : `for ${nameOf(current)}`}. Only posts sent through shippost or marked as posted by hand are counted: a post written directly in the social app, or marked by hand before this page existed, does not appear.
        </p>
      </div>

      <nav aria-label="Project" className="mt-4 flex flex-wrap gap-2">
        <Link href={href({ channel: chan })} className={chip(!all)} aria-current={!all ? "page" : undefined}>
          {nameOf(current)}
        </Link>
        <Link href={href({ project: "all", channel: chan })} className={chip(all)} aria-current={all ? "page" : undefined}>
          All projects
        </Link>
      </nav>

      <section className="mt-8">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Accounts</h2>
        {rows.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No post recorded yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {rows.map((r) => (
              <li key={`${r.brand}/${r.channel}`} data-account={`${r.brand}/${r.channel}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <div className="min-w-0">
                  <span className="text-sm font-medium text-fg">{label(r.channel)}</span>
                  <span className="ml-2 break-all text-sm text-fg">{r.account ? r.account : <span className="text-muted">no handle in the registry</span>}</span>
                  {all && <span className="ml-2 text-xs text-muted">{nameOf(r.brand)}</span>}
                </div>
                <div className="flex flex-wrap items-baseline gap-x-4 font-mono text-sm text-fg">
                  <span>
                    <span data-last7="">{r.last7}</span> <span className="text-muted">in 7 days</span>
                  </span>
                  <span>
                    <span data-last30="">{r.last30}</span> <span className="text-muted">in 30 days</span>
                  </span>
                  <span className="text-muted">
                    last{" "}
                    {r.newest.url ? (
                      <a href={r.newest.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                        {day(r.newest.at)}
                      </a>
                    ) : (
                      day(r.newest.at)
                    )}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Spend</h2>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          {shown.map((b) => (
            <SpendBlock key={b.id} brand={b} lines={ledger.filter((l) => l.brand === b.id)} now={now} ads={adsOf.get(b.id) ?? null} actionable={b.id === current && !b.managedBy} />
          ))}
        </div>
      </section>

      <section className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Posts</h2>
        </div>
        <nav aria-label="Channel" className="mt-2 flex flex-wrap gap-2">
          <Link href={href({ project: all ? "all" : null })} className={chip(!chan)} aria-current={!chan ? "page" : undefined}>
            All channels
          </Link>
          {CHANNELS.map((c) => (
            <Link key={c} href={href({ project: all ? "all" : null, channel: c })} className={chip(chan === c)} aria-current={chan === c ? "page" : undefined}>
              {CHANNEL_LABEL[c]}
            </Link>
          ))}
        </nav>
        {posts.length === 0 ? (
          <p className="mt-3 text-sm text-muted">{chan ? `No ${label(chan)} post recorded.` : "No post recorded yet."}</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {posts.map((p, i) => (
              <PostRow
                key={`${p.channel}-${p.postId || `${p.draft}-${p.option}`}-${i}`}
                post={p}
                project={all ? nameOf(p.brand) : null}
                boost={boostCtx && p.brand === current && p.postId && (p.channel === "facebook" || p.channel === "instagram") ? boostCtx : null}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

type BoostCtx = { ceiling?: { amount: number; currency: string }; spent: number; held: number; minDaily?: number };

function PostRow({ post, project, boost }: { post: LedgerLine; project: string | null; boost: BoostCtx | null }) {
  return (
    <li data-post={post.postId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
      <div className="min-w-0 text-sm text-fg">
        <span className="font-mono">{day(post.at)}</span>
        <span className="ml-2">{label(post.channel)}</span>
        {post.account && <span className="ml-2 break-all text-muted">{post.account}</span>}
        {project && <span className="ml-2 text-xs text-muted">{project}</span>}
        <div className="mt-0.5 text-xs text-muted">
          {post.kind} · draft {post.draft || "-"} option {post.option}
          {post.postId ? "" : " · marked by hand"}
        </div>
      </div>
      <div className="flex shrink-0 items-baseline gap-3 text-sm">
        <span className="font-mono text-fg" title={post.cost?.why}>
          {post.cost ? formatMoney({ [post.cost.currency]: post.cost.amount }) : <span className="text-muted">no cost</span>}
        </span>
        {post.url && (
          <a href={post.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            Open
          </a>
        )}
        {boost && <BoostForm postId={post.postId} ceiling={boost.ceiling} spent={boost.spent} held={boost.held} minDaily={boost.minDaily} />}
      </div>
    </li>
  );
}

/** `actionable`: the buttons act on the project picked in the top bar (POST /api/ads reads the cookie), so only its block has them. */
function SpendBlock({ brand, lines, now, ads, actionable }: { brand: Brand; lines: LedgerLine[]; now: Date; ads: AdsFile | null; actionable: boolean }) {
  const s = spendOf(lines, now);
  const ceiling = brand.ads?.ceiling;
  const synced = Boolean(ads?.syncedAt);
  const currency = ads?.currency || ceiling?.currency || "";
  const adSpend = projectSpend(ads, brand.id);
  const held = committedOf(ads, now);
  const left = ceiling ? round2(ceiling.amount - adSpend - held) : null;
  const boosts = boostsOf(ads, brand.id);
  return (
    <div data-spend={brand.id} className="rounded-xl border border-border p-4">
      <div className="text-sm font-medium text-fg">{brand.name}</div>
      <dl className="mt-2 space-y-1 text-sm">
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted">Posting, this month</dt>
          <dd className="font-mono text-fg">{formatMoney(s.month)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted">Posting, in total</dt>
          <dd className="font-mono text-fg">{formatMoney(s.total)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted">Ad spend</dt>
          <dd data-ad-spend="" className="text-fg">
            {!brand.ads ? "no ad account connected" : synced ? <span className="font-mono">{formatMoney({ [currency]: adSpend })}</span> : "ad account set, not synced yet"}
          </dd>
        </div>
        {ceiling && (
          <div className="flex flex-wrap justify-between gap-x-3">
            <dt className="text-muted">Ad ceiling</dt>
            <dd className="font-mono text-fg">
              {formatMoney({ [ceiling.currency]: ceiling.amount })}
              <span data-ad-left="" className="ml-2 font-sans text-muted">
                {synced ? `left: ${formatMoney({ [ceiling.currency]: left ?? 0 })}${held ? ` (${formatMoney({ [ceiling.currency]: held })} held by running boosts)` : ""}` : "left: unknown until the first sync"}
              </span>
            </dd>
          </div>
        )}
        {brand.ads && !ceiling && (
          <div className="flex flex-wrap justify-between gap-x-3">
            <dt className="text-muted">Ad ceiling</dt>
            <dd className="text-fg">none set: Boost is off</dd>
          </div>
        )}
      </dl>
      {brand.ads && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span data-last-sync="">{ads?.syncedAt ? `last sync ${ads.syncedAt.slice(0, 16).replace("T", " ")} UTC` : "never synced"}</span>
          {actionable && <AdsButton action="sync" label="Sync ad spend" busyLabel="Syncing..." />}
        </div>
      )}
      {boosts.length > 0 && (
        <ul aria-label="Boosted posts" className="mt-3 divide-y divide-border border-t border-border">
          {boosts.map((b) => (
            <BoostRow key={b.postId} boost={b} currency={currency} maxCpc={brand.ads?.maxCpc} actionable={actionable} />
          ))}
        </ul>
      )}
      {lines.some((l) => l.channel === "x") && (
        <p className="mt-2 text-xs text-muted">
          X posts are priced at X&apos;s pay-per-use rates read {X_PRICE.readOn}: {X_PRICE.post} {X_PRICE.currency} a post, {X_PRICE.withUrl.toFixed(2)} {X_PRICE.currency} when its text holds a link (config x.costPerPost overrides).
        </p>
      )}
    </div>
  );
}

interface BoostView {
  postId: string;
  spend: number;
  impressions: number;
  clicks: number;
  adStatus: string;
  started: boolean;
}

/** One line per boosted post of the project: its synced sp:<id>:<postId> campaigns, plus a boost made since the last sync. */
function boostsOf(ads: AdsFile | null, brand: string): BoostView[] {
  const out = new Map<string, BoostView>();
  for (const c of projectCampaigns(ads, brand)) {
    const id = c.postId as string;
    const v = out.get(id) ?? { postId: id, spend: 0, impressions: 0, clicks: 0, adStatus: "", started: false };
    out.set(id, { ...v, spend: round2(v.spend + c.spend), impressions: v.impressions + c.impressions, clicks: v.clicks + c.clicks, adStatus: c.adStatus || v.adStatus });
  }
  for (const b of ads?.boosts ?? []) {
    const v = out.get(b.postId) ?? { postId: b.postId, spend: 0, impressions: 0, clicks: 0, adStatus: "PAUSED", started: false };
    out.set(b.postId, { ...v, started: Boolean(b.startedAt && !b.pausedAt) });
  }
  return [...out.values()];
}

function BoostRow({ boost, currency, maxCpc, actionable }: { boost: BoostView; currency: string; maxCpc?: number; actionable: boolean }) {
  const cpc = costPerClick(boost.spend, boost.clicks);
  const state = reviewState(boost.adStatus);
  const advice = recommend(boost, maxCpc, currency);
  const running = state === "active" || boost.started;
  return (
    <li data-boost={boost.postId} className="space-y-1 py-2 text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="break-all font-mono text-fg">{boost.postId}</span>
        <span data-review="" className="text-muted">
          {state}
        </span>
      </div>
      <div className="flex flex-wrap gap-x-4 font-mono text-fg">
        <span>
          {formatMoney({ [currency]: boost.spend })} <span className="font-sans text-muted">spent</span>
        </span>
        <span>
          {boost.impressions} <span className="font-sans text-muted">impressions</span>
        </span>
        <span>
          {boost.clicks} <span className="font-sans text-muted">clicks</span>
        </span>
        <span>
          {cpc === null ? "-" : `${cpc.toFixed(2)} ${currency}`} <span className="font-sans text-muted">per click</span>
        </span>
      </div>
      {advice && (
        <p data-advice="" className={advice.pause ? "text-red-500" : "text-muted"}>
          Recommendation: {advice.text}
        </p>
      )}
      {actionable && (
        <div className="flex flex-wrap gap-2">
          {running ? <AdsButton action="pause" post={boost.postId} label="Pause" busyLabel="Pausing..." /> : <AdsButton action="start" post={boost.postId} label="Start" busyLabel="Starting..." />}
        </div>
      )}
    </li>
  );
}
