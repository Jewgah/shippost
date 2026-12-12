// The Projects dashboard (app/projects/page.tsx): one card per project, each social a line of three
// read-only checks, the ads, and one next step. Server-rendered from cards worked out in
// lib/dashboard.ts; only the campaign form, the plan buttons ("plan it", "not needed") and the
// "Do it with Claude" buttons (AssistButton: a terminal window with a Claude session for one job)
// are interactive, and a project run by someone else has none of them.
import CampaignForm from "./CampaignForm";
import PlanToggle from "./PlanToggle";
import AssistButton from "./AssistButton";
import { safeHref } from "./AccountsTable";
import { formatAmount, type DashCampaign, type DashCard, type DashLine } from "@/lib/dashboard";

const CAMPAIGN_PILL: Record<DashCampaign["status"], string> = {
  running: "border-green-500/40 text-green-600 dark:text-green-400",
  paused: "border-amber-500/40 text-amber-600 dark:text-amber-400",
  draft: "border-sky-500/40 text-sky-600 dark:text-sky-400",
  ended: "border-border text-muted",
};

/** A read-only check: the box and its words, so the state is never told by colour alone. */
function Check({ on, name, label }: { on: boolean; name: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span
        role="checkbox"
        aria-checked={on}
        aria-readonly="true"
        aria-disabled="true"
        aria-label={name}
        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? "border-green-500 bg-green-500/15 text-green-600 dark:text-green-400" : "border-muted text-transparent"}`}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span aria-hidden="true" className={on ? "text-fg" : "text-muted"}>
        {label}
      </span>
    </span>
  );
}

function Line({ l, projectId, managed }: { l: DashLine; projectId: string; managed: boolean }) {
  // A social the project will never have: one muted line, no checks, not a gap.
  if (l.notPlanned)
    return (
      <li data-social={l.channel} className="flex flex-wrap items-baseline justify-between gap-x-2 py-2">
        <span className="text-sm font-medium text-muted">{l.label}</span>
        <span className="inline-flex flex-wrap items-baseline gap-x-1 text-xs text-muted">
          not planned
          {!managed && <PlanToggle projectId={projectId} channel={l.channel} planned label="plan it" ariaLabel={`plan it: ${l.label}`} />}
        </span>
      </li>
    );
  return (
    <li data-social={l.channel} className="py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="text-sm font-medium text-fg">{l.label}</span>
        {!l.created ? (
          <span className="inline-flex flex-wrap items-baseline gap-x-1 gap-y-1.5">
            <a
              href={`/settings#acc-${projectId}-${l.channel}`}
              className="cursor-pointer text-xs text-accent underline-offset-2 transition-colors duration-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              no account yet: add it
            </a>
            {!managed && !l.sharedFrom && <PlanToggle projectId={projectId} channel={l.channel} planned={false} label="not needed" ariaLabel={`not needed: ${l.label}`} />}
            {!managed && !l.sharedFrom && <AssistButton projectId={projectId} job="create-account" channel={l.channel} ariaLabel={`Do it with Claude: create the ${l.label} account`} />}
          </span>
        ) : l.sharedFrom ? (
          <span className="text-xs text-muted">account of {l.sharedFrom.name ?? `${l.sharedFrom.id} (not found)`}</span>
        ) : l.unchecked ? (
          <span className="text-xs text-amber-600 dark:text-amber-400">keys present, not checked</span>
        ) : !l.connected && !managed && !l.handPosted ? (
          <AssistButton projectId={projectId} job="connect-keys" channel={l.channel} ariaLabel={`Do it with Claude: connect the ${l.label} keys`} />
        ) : null}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <Check on={l.created} name="account created" label="created" />
        {l.handPosted ? (
          <Check on={l.connected} name="posted by hand, no keys" label="posted by hand" />
        ) : (
          <Check on={l.connected} name="keys connected" label="keys connected" />
        )}
        <Check on={l.posted} name="post sent" label={l.posted ? "post sent" : "no post yet"} />
      </div>
    </li>
  );
}

function Ads({ card }: { card: DashCard }) {
  const { ads, campaigns = [] } = card.project;
  return (
    <div className="mt-3 border-t border-border pt-3 text-xs">
      <p className="text-sm">
        <span className="font-medium text-fg">Ads</span>{" "}
        <span className="text-muted">{ads?.ceiling ? `ceiling ${formatAmount(ads.ceiling.amount)} ${ads.ceiling.currency}` : ads ? "ad account, no ceiling (Boost is off)" : "no ad account"}</span>
      </p>
      {campaigns.length > 0 && (
        <ul className="mt-1 space-y-1" aria-label="Campaigns">
          {campaigns.map((c) => {
            const href = safeHref(c.url);
            return (
              <li key={c.name} data-campaign={c.name} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className={`rounded-full border px-2 py-0.5 ${CAMPAIGN_PILL[c.status]}`}>{c.status}</span>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-w-0 cursor-pointer break-all font-medium text-accent underline-offset-2 transition-colors duration-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {c.name}
                  </a>
                ) : (
                  <span className="min-w-0 break-all font-medium text-fg">{c.name}</span>
                )}
                <span className="text-muted">
                  {formatAmount(c.budget)} {c.currency} · {c.endsOn ? `ends ${c.endsOn}` : "no end date"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {!card.project.managedBy && <CampaignForm projectId={card.project.id} currency={ads?.ceiling?.currency ?? campaigns[0]?.currency ?? "EUR"} campaigns={campaigns} />}
    </div>
  );
}

export default function ProjectsDashboard({ cards }: { cards: DashCard[] }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => {
        const p = card.project;
        return (
          <section
            key={p.id}
            data-project={p.id}
            aria-labelledby={`proj-${p.id}`}
            className={`flex min-w-0 flex-col rounded-2xl border bg-surface p-4 ${p.managedBy ? "border-dashed border-border" : "border-border"}`}
          >
            <header className="flex flex-wrap items-start justify-between gap-2">
              <h2 id={`proj-${p.id}`} className="flex min-w-0 flex-wrap items-center gap-2 text-base font-semibold text-fg">
                <span className="break-all">{p.name}</span>
                {p.isDefault && <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted">main</span>}
                {p.managedBy && (
                  <span className="rounded-full border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">run by {p.managedBy}</span>
                )}
              </h2>
              <span data-plugged className={`shrink-0 font-mono text-xs ${card.total > 0 && card.plugged === card.total ? "text-green-600 dark:text-green-400" : "text-muted"}`}>
                {card.plugged} of {card.total} plugged
              </span>
            </header>
            <ul className="mt-2 divide-y divide-border">
              {card.lines.map((l) => (
                <Line key={l.channel} l={l} projectId={p.id} managed={Boolean(p.managedBy)} />
              ))}
            </ul>
            <Ads card={card} />
            <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2 pt-3">
              <p data-next-step className="min-w-0 text-sm font-medium text-fg">
                {card.nextStep}
              </p>
              {!p.managedBy && <AssistButton projectId={p.id} job="campaign" ariaLabel={`Do it with Claude: prepare a paused campaign for ${p.name}`} />}
            </div>
          </section>
        );
      })}
    </div>
  );
}
