import ProjectsDashboard from "@/components/ProjectsDashboard";
import { accountsView, defaultBrandId, listBrands } from "@/lib/brands";
import { cardOf, orderProjects, type DashProject } from "@/lib/dashboard";
import { loadConfig } from "@/lib/config";
import { postCounts, readLedger } from "@/lib/ledger";

export const dynamic = "force-dynamic";

// "Projects": one card per project of the registry, what is plugged and what is running. Read
// straight from the registry (lib/brands.ts) on every request, like /accounts. Reads only: with no
// brands.json it shows the main project and writes nothing. "Post sent" counts the ledger's lines
// (lib/ledger.ts, read only: no ledger is "no post yet"; the backfill runs on /activity, not here).
export default function ProjectsPage() {
  const def = defaultBrandId();
  const projects: DashProject[] = orderProjects(
    listBrands().map((b) => ({
      id: b.id,
      name: b.name,
      isDefault: b.id === def,
      ...(b.managedBy ? { managedBy: b.managedBy } : {}),
      accounts: accountsView(b),
      ...(b.ads ? { ads: b.ads.ceiling ? { ceiling: b.ads.ceiling } : {} } : {}),
      ...(b.campaigns ? { campaigns: b.campaigns } : {}),
    }))
  );
  const posts = postCounts(readLedger(loadConfig().resolved.draftsDir));
  const cards = projects.map((p) => cardOf(p, projects, posts[p.id]));
  const plugged = cards.reduce((n, c) => n + c.plugged, 0);
  const total = cards.reduce((n, c) => n + c.total, 0);
  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-fg">Projects</h1>
          <p className="mt-1 text-sm text-muted">What is plugged and what is running, per project. Accounts are edited in Settings.</p>
        </div>
        <p data-plugged-total className="font-mono text-sm text-fg">
          {plugged} of {total} plugged
          <span className="text-muted"> across {cards.length} project{cards.length === 1 ? "" : "s"}</span>
        </p>
      </div>
      <ProjectsDashboard cards={cards} />
    </div>
  );
}
