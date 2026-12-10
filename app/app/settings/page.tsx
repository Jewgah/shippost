import Link from "next/link";
import { getStatus } from "@/lib/drafts";
import SettingsPanel from "@/components/SettingsPanel";
import BrandsPanel from "@/components/BrandsPanel";
import { listAllowlist } from "@/lib/projects";

export const dynamic = "force-dynamic";

export default function SettingsPage() {
  const s = getStatus();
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
    </div>
  );
}
