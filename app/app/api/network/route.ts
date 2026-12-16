import { NextResponse } from "next/server";
import { blockCrossSite } from "@/lib/guard";
import { addComment, draftNotes, isPostUrl, isProfile, isStatus, readNetwork, setPerson, updateComment } from "@/lib/network";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// GET  the people to connect with and the comments drafted so far.
export async function GET() {
  return NextResponse.json(readNetwork());
}

// POST {action, ...}  nothing here acts on LinkedIn: the page copies the text and opens LinkedIn.
//   person {profile, status?, note?}   mark a person done or skipped, or keep an edited note
//   draftNotes                         draft an invite note for every to-do person without one
//   addComment {url, post}             draft a comment on a post the author pasted
//   comment {id, draft?, status?, instruction?}  keep an edit, mark it, or redraft it
export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    if (b.action === "person") {
      if (!isProfile(b.profile)) return bad("invalid profile");
      if (b.status !== undefined && !isStatus(b.status)) return bad("invalid status");
      setPerson(b.profile, { ...(isStatus(b.status) ? { status: b.status } : {}), ...(typeof b.note === "string" ? { note: text(b.note, 300) } : {}) });
    } else if (b.action === "draftNotes") {
      await draftNotes();
    } else if (b.action === "addComment") {
      if (!isPostUrl(b.url)) return bad("paste the post's LinkedIn link (linkedin.com/feed/update/... or linkedin.com/posts/...)");
      const post = text(b.post, 3000);
      if (post.length < 20) return bad("paste the post's text too: the app cannot read LinkedIn for you");
      await addComment(b.url, post);
    } else if (b.action === "comment") {
      if (typeof b.id !== "string" || !b.id) return bad("invalid id");
      if (!readNetwork().comments.some((c) => c.id === b.id)) return bad("no such comment: reload the page", 404);
      if (b.status !== undefined && !isStatus(b.status)) return bad("invalid status");
      await updateComment(b.id, {
        ...(typeof b.draft === "string" ? { draft: text(b.draft, 1250) } : {}),
        ...(isStatus(b.status) ? { status: b.status } : {}),
        ...(text(b.instruction, 300) ? { instruction: text(b.instruction, 300) } : {}),
      });
    } else {
      return bad("unknown action");
    }
    return NextResponse.json(readNetwork());
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e), 502);
  }
}
