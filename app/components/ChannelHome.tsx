import { redirect } from "next/navigation";
import { getStatus, listDrafts } from "@/lib/drafts";
import { pickData } from "@/lib/voice";
import { accountsView, keysPresent, defaultBrand, getBrand } from "@/lib/brands";
import { currentBrandArg, currentBrandId } from "@/lib/currentBrand";
import type { QueueOnlyChannel } from "@/lib/channelMeta";
import DraftList from "./DraftList";
import GeneratePanel from "./GeneratePanel";
import CadenceBar from "./CadenceBar";
import { ConnectionLine } from "./ChannelQueueBoard";

/**
 * A Facebook, Instagram or Reddit home, on the pattern of /x: generate, cadence, the drafts. A line
 * says whether the selected project has keys for the channel (lib/brands.ts accountsView: "missing"
 * is no keys file, the same test as /api/queue's hasKeys) and links to Settings: drafts are still
 * generated, edited and approved in the queue; Facebook and Instagram post an approved one on a
 * click, Reddit is posted by hand from the queue (Open in Reddit, then Mark as posted).
 */
export default async function ChannelHome({ channel }: { channel: QueueOnlyChannel }) {
  const status = getStatus();
  if (status.firstLaunch) redirect("/onboarding");

  const brand = await currentBrandArg();
  const project = getBrand(await currentBrandId()) ?? defaultBrand();
  const hasKeys = keysPresent(accountsView(project)[channel].status);
  const { pickedByDraftId, cadence } = pickData(channel, brand);
  const drafts = listDrafts(pickedByDraftId, channel, brand);
  return (
    <div>
      <div className="mb-4">
        <ConnectionLine channel={channel} hasKeys={hasKeys} />
      </div>
      <GeneratePanel channel={channel} />
      {drafts.length > 0 && <CadenceBar cadence={cadence} />}
      <DraftList drafts={drafts} channel={channel} />
    </div>
  );
}
