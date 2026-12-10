import Link from "next/link";
import { readStats } from "@/lib/stats";
import { loadConfig } from "@/lib/config";
import { readScoreCheck } from "@/scripts/score-check.mjs";
import RefreshStats from "@/components/RefreshStats";
import { currentBrandArg } from "@/lib/currentBrand";

export const dynamic = "force-dynamic";

const fmt = (n: number) => n.toLocaleString("en-US");

export default async function StatsPage() {
  if (await currentBrandArg()) return <OtherProject title="How it goes" />;
  const { stats, error } = readStats();
  const s = stats?.analysis.summary;
  const check = stats ? readScoreCheck(loadConfig().resolved.draftsDir, stats.posts) : null;
  const max = Math.max(1, ...(stats?.posts.map((p) => p.impressions) ?? [1]));
  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/" className="text-sm text-muted hover:text-accent">
        ← back
      </Link>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">How it goes</h1>
          <p className="mt-1 text-sm text-muted">
            Your LinkedIn posts, read {stats ? new Date(stats.fetchedAt).toLocaleString() : "never"}. The insights also feed the next drafts.
          </p>
        </div>
        <RefreshStats fetchedAt={stats?.fetchedAt ?? null} />
      </div>
      {error && <p className="mt-4 rounded-lg border border-red-500/40 p-3 text-sm text-red-500">Last read failed: {error}</p>}
      {!stats || !s ? (
        <p className="mt-8 text-muted">No stats yet. Press Refresh stats.</p>
      ) : (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Posts, last 30 days", fmt(s.last30.posts)],
              ["Median impressions", `${fmt(s.last30.median)}${s.prev30.posts ? ` (was ${fmt(s.prev30.median)})` : ""}`],
              ["Engagement rate", `${s.last30.engagementRate}%`],
              ["Best post ever", s.best ? fmt(s.best.impressions) : "-"],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-border p-4">
                <div className="text-xs text-muted">{label}</div>
                <div className="mt-1 font-mono text-lg text-fg">{value}</div>
              </div>
            ))}
          </div>

          <section className="mt-8">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Insights</h2>
            <ul className="mt-2 space-y-1 text-sm text-fg">
              {stats.analysis.insights.map((l) => <li key={l}>{l}</li>)}
              {!stats.analysis.insights.length && <li className="text-muted">Not enough posts to compare yet.</li>}
            </ul>
            {stats.analysis.suggestions.length > 0 && (
              <>
                <h2 className="mt-5 text-sm font-semibold uppercase tracking-wide text-muted">Do next</h2>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-fg">
                  {stats.analysis.suggestions.map((l) => <li key={l}>{l}</li>)}
                </ul>
              </>
            )}
          </section>

          {check && (
            <section className="mt-8">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Score check</h2>
              {!check.enough ? (
                <p className="mt-2 text-sm text-muted">Not enough data yet: {check.rows.length} matched post{check.rows.length === 1 ? "" : "s"}, 3 needed.</p>
              ) : (
                <>
                  <p className="mt-2 text-xs text-muted">Predicted score against real impressions. Ratio is to your median of {fmt(check.overall)}.</p>
                  <ul className="mt-2 divide-y divide-border text-sm text-fg">
                    {check.rows.map((r, i) => (
                      <li key={i} className="flex flex-wrap justify-between gap-x-4 py-2">
                        <span>{r.topic} <span className="text-muted">({r.pillar})</span></span>
                        <span className="font-mono">{(r.score ?? 0).toFixed(1)}/10 · {fmt(r.impressions)} · {r.ratio === null ? "-" : `${r.ratio.toFixed(1)}x`}</span>
                      </li>
                    ))}
                  </ul>
                  {check.pillars.length > 0 && (
                    <ul className="mt-3 space-y-1 text-sm text-fg">
                      {check.pillars.map((p) => (
                        <li key={p.pillar}>
                          {p.pillar}: average score {p.avgScore.toFixed(1)}, median {fmt(p.medianImpressions)} impressions ({p.n} posts)
                          {p.overRated && <strong className="ml-2 text-red-500">over-rated</strong>}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>
          )}

          <section className="mt-8">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Posts</h2>
            <ul className="mt-2 divide-y divide-border">
              {stats.posts.map((p) => (
                <li key={p.urn} className="py-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <a href={`https://www.linkedin.com/feed/update/${p.urn}/`} target="_blank" rel="noreferrer" className="line-clamp-1 text-sm text-fg hover:text-accent">
                      {p.text.split("\n")[0] || "(no text)"}
                    </a>
                    <span className="shrink-0 font-mono text-sm text-fg">{fmt(p.impressions)}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded bg-border">
                    <div className={`h-1.5 rounded ${p.kind === "native" ? "bg-accent" : "bg-muted"}`} style={{ width: `${Math.max(1, (p.impressions / max) * 100)}%` }} />
                  </div>
                  <div className="mt-1 text-xs text-muted">
                    {p.date.slice(0, 10)} · {p.kind === "native" ? "native" : "page share"} · {p.reactions} reactions · {p.comments} comments · {p.reposts} reposts
                    {p.kind === "native" && p.comments > 0 && (
                      <Link href={`/replies?urn=${encodeURIComponent(p.urn)}`} className="ml-2 text-accent hover:underline">
                        Answer comments
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

/** Another project (top bar picker): these pages read the author's own LinkedIn profile, which belongs to the main project. */
function OtherProject({ title }: { title: string }) {
  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/" className="text-sm text-muted hover:text-accent">
        Back
      </Link>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-fg">{title}</h1>
      <p className="mt-1 text-sm text-muted">Nothing for this project yet: this page reads your own LinkedIn profile, which belongs to the main project. Switch the Project picker back to it to see yours.</p>
    </div>
  );
}
