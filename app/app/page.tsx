import { redirect } from "next/navigation";
import { getStatus, listDrafts, readDraft, renderedVisualOptions } from "@/lib/drafts";
import { pickData, rejectedOptionsByDraftId } from "@/lib/voice";
import { listQueue } from "@/lib/linkedinQueue";
import DraftList from "@/components/DraftList";
import GeneratePanel from "@/components/GeneratePanel";
import CadenceBar from "@/components/CadenceBar";
import TopPicks from "@/components/TopPicks";
import { cardByGif, defaultCards, listCards } from "@/lib/commentCards";

export const dynamic = "force-dynamic";

// The curated top list is the newest draft whose id ends in "_top" or "_top<N>" (e.g. 2026-12-06_top15).
const isTopList = (id: string) => /_top\d*$/.test(id);

export default async function Home({ searchParams }: { searchParams: Promise<{ pick?: string }> }) {
  const { pick } = await searchParams;
  const status = getStatus();
  if (status.firstLaunch) redirect("/onboarding");

  // One read of the picks log feeds both the posted badges and the cadence bar.
  const { pickedByDraftId, cadence } = pickData();
  const drafts = listDrafts(pickedByDraftId);
  const top = drafts.find((d) => isTopList(d.date));
  const topDraft = top ? readDraft(top.date) : null;
  // Runs newer than the top list stay in view; everything older folds away (kept, just hidden).
  const recent = top ? drafts.filter((d) => d.date > top.date) : drafts;
  const older = top ? drafts.filter((d) => d.date < top.date) : [];

  return (
    <div>
      <GeneratePanel />
      {drafts.length > 0 && <CadenceBar cadence={cadence} />}
      {top && topDraft && (
        <TopPicks
          date={top.date}
          options={topDraft.options}
          posted={top.postedOptions}
          removed={rejectedOptionsByDraftId()[top.date] ?? []}
          queue={listQueue()
            .filter((q) => q.draft === top.date && q.status !== "posted")
            .map((q) => ({
              id: q.id,
              option: q.option,
              status: q.status,
              approved: Boolean(q.approved),
              mode: q.mode,
              pageCard: cardByGif(q.pageCard)?.id ?? null,
              authorCard: cardByGif(q.authorCard)?.id ?? null,
            }))}
          rendered={renderedVisualOptions(top.date)}
          brandName={status.brandName}
          hasLogo={status.hasLogo}
          authorName={status.authorName}
          hasAvatar={status.hasAvatar}
          companyUrl={status.commentLinks.companyUrl ?? ""}
          cards={listCards().map(({ id, name, host, text }) => ({ id, name, host, text }))}
          defaults={Object.fromEntries(topDraft.options.map((o) => [o.n, defaultCards(o, "company")]))}
          pick={pick ? Number(pick) : undefined}
        />
      )}
      {recent.length > 0 && <DraftList drafts={recent} />}
      {older.length > 0 && (
        <details className="mt-6">
          <summary className="cursor-pointer select-none text-sm text-muted hover:text-fg">
            Older drafts ({older.length})
          </summary>
          <div className="mt-3">
            <DraftList drafts={older} />
          </div>
        </details>
      )}
    </div>
  );
}
