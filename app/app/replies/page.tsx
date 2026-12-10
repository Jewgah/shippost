import Link from "next/link";
import { readStats } from "@/lib/stats";
import RepliesBoard from "@/components/RepliesBoard";
import { currentBrandArg } from "@/lib/currentBrand";

export const dynamic = "force-dynamic";

export default async function RepliesPage({ searchParams }: { searchParams: Promise<{ urn?: string }> }) {
  const { urn } = await searchParams;
  if (await currentBrandArg()) return <OtherProject title="Answer comments" />;
  // Own native posts only: a share's comments live on the page's post, not on yours.
  const posts = (readStats().stats?.posts ?? [])
    .filter((p) => p.kind === "native")
    .map((p) => ({ urn: p.urn, date: p.date, text: p.text, impressions: p.impressions, comments: p.comments }));
  return (
    <div className="mx-auto max-w-6xl">
      <Link href="/" className="text-sm text-muted hover:text-accent">
        ← back
      </Link>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-fg">Answer comments</h1>
      <p className="mb-6 mt-1 text-sm text-muted">Pick a post. Each comment gets a drafted reply: edit it, regenerate it, or post it under the comment.</p>
      <RepliesBoard posts={posts} initial={urn && posts.some((p) => p.urn === urn) ? urn : null} />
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
