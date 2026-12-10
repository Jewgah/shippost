import ChannelDraftPage from "@/components/ChannelDraftPage";

export const dynamic = "force-dynamic";

export default async function RedditDraftPage({ params }: { params: Promise<{ date: string }> }) {
  return <ChannelDraftPage channel="reddit" date={(await params).date} />;
}
