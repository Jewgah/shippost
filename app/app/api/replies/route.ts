import { NextResponse } from "next/server";
import { blockCrossSite } from "@/lib/guard";
import { draftReplies, isUrn, postReply, readThread, refreshThread, saveThread } from "@/lib/replies";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// GET ?urn=  the saved thread (null if never read).
export async function GET(req: Request) {
  const urn = new URL(req.url).searchParams.get("urn");
  if (!isUrn(urn)) return bad("invalid urn");
  return NextResponse.json({ thread: readThread(urn) });
}

// POST {action, urn, ...}
//   load                         re-read the comments from LinkedIn, then draft the unanswered ones
//   regenerate {key, instruction} redraft one reply with the author's change request
//   save {key, draft}            keep a hand edit
//   post {key, text}             reply on LinkedIn under that comment
export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!isUrn(b.urn)) return bad("invalid urn");
  const urn = b.urn;
  // Never trimmed: a key is "profile:" plus the first 60 characters, which can end on a space.
  const key = typeof b.key === "string" ? b.key.slice(0, 300) : "";
  try {
    if (b.action === "load") return NextResponse.json({ thread: await draftReplies(await refreshThread(urn)) });
    const t = readThread(urn);
    if (!t) return bad("load the comments first", 404);
    if (!t.comments.some((c) => c.key === key)) return bad("no such comment: reload the comments", 404);
    if (b.action === "regenerate") return NextResponse.json({ thread: await draftReplies(t, [key], text(b.instruction, 500) || "try a different angle") });
    if (b.action === "save") {
      const next = { ...t, comments: t.comments.map((c) => (c.key === key ? { ...c, draft: text(b.draft, 1250) } : c)) };
      saveThread(next);
      return NextResponse.json({ thread: next });
    }
    if (b.action === "post") {
      const reply = text(b.text, 1250);
      if (!reply) return bad("the reply is empty");
      return NextResponse.json({ thread: await postReply(urn, key, reply) });
    }
    return bad("unknown action");
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e), 502);
  }
}
