import Link from "next/link";
import { notFound } from "next/navigation";
import { readDraft } from "@/lib/drafts";
import { rejectedOptionsByDraftId } from "@/lib/voice";
import { formatDraftId } from "@/lib/draftId";
import { currentBrandArg } from "@/lib/currentBrand";
import { CHANNEL_LABEL, channelHref, type QueueOnlyChannel } from "@/lib/channelMeta";
import DraftCarousel from "./DraftCarousel";

/** One Facebook, Instagram or Reddit draft, on the pattern of /x/draft/[date]. */
export default async function ChannelDraftPage({ channel, date }: { channel: QueueOnlyChannel; date: string }) {
  const brand = await currentBrandArg();
  const draft = readDraft(date, channel, brand);
  if (!draft) notFound();
  const rejectedOptions = rejectedOptionsByDraftId(channel, brand)[date] ?? [];
  const label = CHANNEL_LABEL[channel];

  return (
    <div>
      <Link href={channelHref(channel)} className="text-sm text-muted hover:text-accent">
        Back to all {label} drafts
      </Link>
      <div className="my-4">
        <h1 className="font-mono text-lg text-fg">{draft.title || `${label} drafts - ${formatDraftId(date)}`}</h1>
        <div className="mt-1 font-mono text-xs text-muted">{formatDraftId(date)}</div>
        {draft.instruction && (
          <p className="mt-2 rounded-lg border border-border bg-surface/60 px-3 py-2 text-xs text-muted">{draft.instruction}</p>
        )}
      </div>
      <DraftCarousel
        options={draft.options}
        date={date}
        brandName=""
        hasLogo={false}
        companyMode={false}
        authorName=""
        hasAvatar={false}
        rejectedOptions={rejectedOptions}
        channel={channel}
      />
    </div>
  );
}
