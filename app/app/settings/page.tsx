import Link from "next/link";
import { getStatus } from "@/lib/drafts";
import SettingsPanel from "@/components/SettingsPanel";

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
    </div>
  );
}
