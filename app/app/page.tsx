import { redirect } from "next/navigation";
import { archivedCount, getStatus, listDrafts, readDraft, renderedVisualOptions } from "@/lib/drafts";
import { pickData, rejectedOptionsByDraftId } from "@/lib/voice";
import { listQueue } from "@/lib/linkedinQueue";
import DraftList from "@/components/DraftList";
import GeneratePanel from "@/components/GeneratePanel";
import CadenceBar from "@/components/CadenceBar";
import { boardId } from "@/scripts/board.mjs";
import { loadConfig } from "@/lib/config";
import TopPicks from "@/components/TopPicks";
import { cardByGif, defaultCards, listCards } from "@/lib/commentCards";
import { currentBrandArg } from "@/lib/currentBrand";

export const dynamic = "force-dynamic";

// The board is ONE permanent list, named by <draftsDir>/.board (scripts/board.mjs): a newer top file never replaces it.

export default async function Home({ searchParams }: { searchParams: Promise<{ pick?: string }> }) {
  const { pick } = await searchParams;
  const status = getStatus();
  if (status.firstLaunch) redirect("/onboarding");

  // Another project (top bar picker): its own drafts only. The board, its queue and its visuals are the main project's.
  const brand = await currentBrandArg();
  if (brand) {
    const own = pickData("linkedin", brand);
    const brandDrafts = listDrafts(own.pickedByDraftId, "linkedin", brand);
    return (
      <div>
        <GeneratePanel />
        {brandDrafts.length > 0 && <CadenceBar cadence={own.cadence} />}
        {brandDrafts.length > 0 ? (
          <DraftList drafts={brandDrafts} />
        ) : (
          <p className="mt-6 text-sm text-muted">No LinkedIn drafts for this project yet: generate the first ones above.</p>
        )}
      </div>
    );
  }

  // One read of the picks log feeds both the posted badges and the cadence bar.
  const { pickedByDraftId, cadence } = pickData();
  const drafts = listDrafts(pickedByDraftId);
  const board = boardId(loadConfig().resolved.draftsDir);
  const top = drafts.find((d) => d.date === board);
  const topDraft = top ? readDraft(top.date) : null;
  // Runs newer than the top list stay in view; everything older folds away (kept, just hidden).
  // A batch already merged into the board (its options carry `_Source:_ <batch>.md option N`) is not shown twice.
  const merged = (id: string) => Boolean(topDraft?.options.some((o) => o.raw.includes(`_Source:_ ${id}.md option `)));
  const recent = top ? drafts.filter((d) => d.date > top.date && !merged(d.date)) : drafts;
  const older = top ? drafts.filter((d) => d.date < top.date || (d.date > top.date && merged(d.date))) : [];

  const archived = archivedCount();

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
              authorCard: cardByGif(q.authorCard)?.id ?? null,
            }))}
          rendered={renderedVisualOptions(top.date)}
          brandName={status.brandName}
          hasLogo={status.hasLogo}
          authorName={status.authorName}
          hasAvatar={status.hasAvatar}
          cards={listCards().map(({ id, name, host, text }) => ({ id, name, host, text }))}
          defaults={Object.fromEntries(topDraft.options.map((o) => [o.n, defaultCards(o, "personal").author]))}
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
      {archived > 0 && <p className="mt-2 text-xs text-muted">{archived} archived</p>}
    </div>
  );
}
