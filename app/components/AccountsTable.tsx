// "All accounts": every project as a row group, every social as a line (app/accounts/page.tsx).
// Pure and server-rendered: the page passes the registry's view in, nothing is fetched here.
// The login email is shown because this page is only ever served to the author's own browser.

export type AccountStatus = "connected" | "unchecked" | "created" | "missing";
export interface AccountLine {
  status: AccountStatus;
  created: boolean;
  handle?: string;
  pageId?: string;
  instagramId?: string;
  username?: string;
  url?: string;
  loginEmail?: string;
  sharedFrom?: string;
  as?: string;
  /** The project will never have this social. */
  notPlanned?: boolean;
}
export interface ProjectAccounts {
  id: string;
  name: string;
  isDefault: boolean;
  managedBy?: string;
  accounts: Record<string, AccountLine>;
}

export const SOCIALS: { id: string; label: string }[] = [
  { id: "linkedin", label: "LinkedIn" },
  { id: "x", label: "X" },
  { id: "facebook", label: "Facebook" },
  { id: "instagram", label: "Instagram" },
  { id: "reddit", label: "Reddit" },
  { id: "tiktok", label: "TikTok" },
];

/** The three states the author tracks, plus keys that are there but not checked yet. */
export function statusLabel(a: AccountLine): string {
  if (a.status === "connected") return "connected";
  if (a.status === "unchecked") return "keys present, not checked";
  if (a.status === "created") return "created, not connected";
  return a.notPlanned ? "not planned" : "no account yet";
}

export const STATUS_PILL: Record<AccountStatus, string> = {
  connected: "border-green-500/40 text-green-600 dark:text-green-400",
  unchecked: "border-amber-500/40 text-amber-600 dark:text-amber-400",
  created: "border-sky-500/40 text-sky-600 dark:text-sky-400",
  missing: "border-border text-muted",
};

/** Only an http(s) address ever becomes a link. */
export const safeHref = (u?: string): string | null => {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:" ? p.href : null;
  } catch {
    return null;
  }
};

const idOf = (a: AccountLine): string => {
  if (a.handle) return a.handle.startsWith("@") ? a.handle : `@${a.handle}`;
  if (a.username) return `u/${a.username.replace(/^u\//, "")}`;
  if (a.pageId) return `page ${a.pageId}`;
  if (a.instagramId) return `id ${a.instagramId}`;
  return "";
};

/** A line that borrows another project's account reads that account's data. */
function resolve(p: ProjectAccounts, social: string, all: ProjectAccounts[]): { line: AccountLine; from?: ProjectAccounts } {
  const line = p.accounts[social] ?? { status: "missing" as const, created: false };
  if (!line.sharedFrom) return { line };
  const from = all.find((o) => o.id === line.sharedFrom && o.id !== p.id);
  return { line: from?.accounts[social] ?? line, from };
}

export default function AccountsTable({ projects }: { projects: ProjectAccounts[] }) {
  if (projects.length === 0) return <p className="text-sm text-muted">No project yet.</p>;
  return (
    <div className="space-y-4">
      {projects.map((p) => (
        <section key={p.id} aria-labelledby={`acc-${p.id}`} className="rounded-2xl border border-border bg-surface p-4">
          <h2 id={`acc-${p.id}`} className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
            <span className="break-all">{p.name}</span>
            {p.isDefault && <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted">main</span>}
            {p.managedBy && (
              <span className="rounded-full border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                managed by {p.managedBy}: tracked only
              </span>
            )}
          </h2>
          <table className="mt-2 w-full table-fixed text-left text-sm">
            <thead className="sr-only sm:not-sr-only">
              <tr className="text-xs text-muted">
                <th scope="col" className="w-24 py-1 pr-2 font-medium">Social</th>
                <th scope="col" className="w-44 py-1 pr-2 font-medium">Status</th>
                <th scope="col" className="py-1 pr-2 font-medium">Account</th>
                <th scope="col" className="py-1 pr-2 font-medium">Login email</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {SOCIALS.map((s) => {
                const { line, from } = resolve(p, s.id, projects);
                const shared = Boolean(p.accounts[s.id]?.sharedFrom);
                const href = safeHref(line.url);
                const id = idOf(line);
                return (
                  <tr key={s.id} data-social={s.id} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 py-2 sm:table-row">
                    <th scope="row" className="font-medium text-fg sm:py-2 sm:pr-2">
                      {s.label}
                    </th>
                    <td className="sm:py-2 sm:pr-2">
                      <span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${STATUS_PILL[line.status]}`}>
                        {shared ? "personal account" : statusLabel(line)}
                      </span>
                      {shared && <span className="ml-1 text-xs text-muted">{from ? `of ${from.name}, ${statusLabel({ ...line, notPlanned: false })}` : "(source project not found)"}</span>}
                    </td>
                    <td className="col-start-2 min-w-0 break-words sm:py-2 sm:pr-2">
                      {id && <span className="font-mono text-xs text-fg">{id}</span>}
                      {href && (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-2 cursor-pointer break-all text-xs text-accent underline-offset-2 transition-colors duration-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {href.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                        </a>
                      )}
                      {!id && !href && <span className="hidden text-xs text-muted sm:inline">-</span>}
                    </td>
                    <td className="col-start-2 min-w-0 break-all text-xs text-muted sm:py-2 sm:pr-2">{line.loginEmail ?? <span className="hidden sm:inline">-</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
