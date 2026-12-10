import ChannelDraftPage from "@/components/ChannelDraftPage";

export const dynamic = "force-dynamic";

export default async function InstagramDraftPage({ params }: { params: Promise<{ date: string }> }) {
  return <ChannelDraftPage channel="instagram" date={(await params).date} />;
}
