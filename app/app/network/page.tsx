import Link from "next/link";
import NetworkBoard from "@/components/NetworkBoard";
import { currentBrandArg } from "@/lib/currentBrand";
import { readNetwork } from "@/lib/network";

export const dynamic = "force-dynamic";

export default async function NetworkPage() {
  const other = await currentBrandArg();
  return (
    <div className="mx-auto max-w-6xl">
      <Link href="/" className="text-sm text-muted hover:text-accent">
        ← back
      </Link>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-fg">Grow your network</h1>
      {other ? (
        <p className="mt-1 text-sm text-muted">Nothing for this project yet: this page reads your own LinkedIn profile, which belongs to the main project. Switch the Project picker back to it to see yours.</p>
      ) : (
        <>
          <p className="mb-6 mt-1 text-sm text-muted">
            Most of your posts stop at your own network. Connect with the people who comment, and leave real comments on bigger posts. The app drafts, you approve: it copies the text and opens LinkedIn, and you press Connect or paste the comment yourself. LinkedIn forbids tools that send invites or comments for you.
          </p>
          <NetworkBoard initial={readNetwork()} />
        </>
      )}
    </div>
  );
}
