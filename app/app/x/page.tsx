import { redirect } from "next/navigation";
import { getStatus, listDrafts } from "@/lib/drafts";
import { pickData } from "@/lib/voice";
import DraftList from "@/components/DraftList";
import GeneratePanel from "@/components/GeneratePanel";
import CadenceBar from "@/components/CadenceBar";
import { currentBrandArg } from "@/lib/currentBrand";

export const dynamic = "force-dynamic";

export default async function XHome() {
  const status = getStatus();
  if (status.firstLaunch) redirect("/onboarding");

  const brand = await currentBrandArg();
  const { pickedByDraftId, cadence } = pickData("x", brand);
  const drafts = listDrafts(pickedByDraftId, "x", brand);
  return (
    <div>
      <GeneratePanel channel="x" />
      {drafts.length > 0 && <CadenceBar cadence={cadence} />}
      <DraftList drafts={drafts} channel="x" />
    </div>
  );
}
