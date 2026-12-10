import ChannelDraftPage from "@/components/ChannelDraftPage";

export const dynamic = "force-dynamic";

export default async function FacebookDraftPage({ params }: { params: Promise<{ date: string }> }) {
  return <ChannelDraftPage channel="facebook" date={(await params).date} />;
}
