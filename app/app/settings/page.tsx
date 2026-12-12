import Link from "next/link";
import { getStatus } from "@/lib/drafts";
import SettingsPanel from "@/components/SettingsPanel";
import BrandsPanel from "@/components/BrandsPanel";
import { listAllowlist } from "@/lib/projects";
import { getBrand } from "@/lib/brands";
import { currentBrandId } from "@/lib/currentBrand";
import { adAccountNode, formatAmount, passedCheck } from "@/lib/ads";
import { AdsButton } from "@/components/AdsControls";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const s = getStatus();
  const project = getBrand(await currentBrandId());
  const account = adAccountNode(project?.ads?.metaAdAccountId);
  const check = project && account ? passedCheck(project.id, account) : null;
  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/" className="text-sm text-muted hover:text-accent">
        ← back
      </Link>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-fg">Settings</h1>
      <p className="mb-6 mt-1 text-sm text-muted">How drafts are written and how your posts look.</p>
      <SettingsPanel
        brandName={s.brandName}
        authorName={s.authorName}
        hasLogo={s.hasLogo}
        hasAvatar={s.hasAvatar}
        companyMode={s.companyMode}
        postCount={s.recentPostCount}
      />
      {/* Same card as SettingsPanel's sections. */}
      <section className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-border bg-surface p-6 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-8">
        <div>
          <h2 className="text-sm font-semibold text-fg">Projects and accounts</h2>
          <p className="mt-1 text-xs text-muted">
            Each project has its own drafts and its own social accounts. Pick one in the top bar. Keys stay in files on this machine: they are never shown here.
          </p>
        </div>
        <BrandsPanel repos={listAllowlist()} />
      </section>
      <section id="ads" className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-border bg-surface p-6 md:grid-cols-[14rem_minmax(0,1fr)] md:gap-8">
        <div>
          <h2 className="text-sm font-semibold text-fg">Ads</h2>
          <p className="mt-1 text-xs text-muted">
            The selected project&apos;s Meta ad account. Check reads it once (currency, amount spent, spending limit, minimum daily budget); nothing else runs until it passes. shippost never changes the account, its spending limit or its payment method.
          </p>
        </div>
        <div className="space-y-2 text-sm">
          {!project || !account ? (
            <p className="text-muted">No ad account for {project?.name ?? "this project"}: set ads.metaAdAccountId, ads.knownSpendCap and ads.ceiling in brands.json (README, Ads).</p>
          ) : (
            <>
              <p className="text-fg">
                {project.name}: <span className="font-mono">{account}</span>
                {project.ads?.ceiling ? ` · ceiling ${formatAmount(project.ads.ceiling.amount)} ${project.ads.ceiling.currency}` : " · no ceiling: Boost is off"}
              </p>
              <p data-ads-check="" className="text-xs text-muted">
                {check
                  ? `Check passed ${check.at.slice(0, 10)}: ${check.currency}, amount spent ${formatAmount(check.accountSpent)}, spending limit ${formatAmount(check.spendCap)}, minimum daily budget ${formatAmount(check.minDailyBudget)}`
                  : "Not checked yet."}
              </p>
              {!project.managedBy && <AdsButton action="check" label="Check" busyLabel="Checking..." reload={false} />}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
