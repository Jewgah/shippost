import ChannelDraftPage from "@/components/ChannelDraftPage";

export const dynamic = "force-dynamic";

export default async function TikTokDraftPage({ params }: { params: Promise<{ date: string }> }) {
  return <ChannelDraftPage channel="tiktok" date={(await params).date} />;
}
