import Link from "next/link";
import AccountsTable from "@/components/AccountsTable";
import { accountsView, defaultBrandId, listBrands } from "@/lib/brands";

export const dynamic = "force-dynamic";

// "All accounts": every social of every project in one place, read straight from the registry
// (lib/brands.ts). Edit them in Settings, Projects and accounts. Reads only.
export default function AccountsPage() {
  const def = defaultBrandId();
  const projects = listBrands().map((b) => ({
    id: b.id,
    name: b.name,
    isDefault: b.id === def,
    ...(b.managedBy ? { managedBy: b.managedBy } : {}),
    accounts: accountsView(b),
  }));
  return (
    <div className="mx-auto max-w-5xl">
      <Link href="/settings" className="text-sm text-muted hover:text-accent">
        Settings
      </Link>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-fg">All accounts</h1>
      <p className="mb-6 mt-1 text-sm text-muted">Every social of every project: created or not, its address, the email it was opened with, connected or not. Edit them in Settings.</p>
      <AccountsTable projects={projects} />
    </div>
  );
}
