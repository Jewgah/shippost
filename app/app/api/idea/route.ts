import { NextResponse } from "next/server";
import { blockCrossSite, refuseOtherProject } from "@/lib/guard";
import { addIdeaToBoard, MAX_IMAGE_BYTES, saveFeedImage, viralIdeas, type Idea } from "@/lib/ideas";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

// POST multipart {note, images[]}: three viral-recipe ideas. POST json {action:"add", idea}: onto the board.
export async function POST(req: Request) {
  const blocked = blockCrossSite(req) ?? refuseOtherProject(req);
  if (blocked) return blocked;
  try {
    if ((req.headers.get("content-type") ?? "").includes("application/json")) {
      const b = (await req.json()) as { action?: string; idea?: Idea };
      const i = b.idea;
      if (b.action !== "add" || !i || typeof i.post !== "string" || !i.post.trim() || i.post.length > 3000) return bad("invalid idea");
      return NextResponse.json(addIdeaToBoard({ topic: String(i.topic ?? "idea"), post: i.post, why: String(i.why ?? ""), visual: String(i.visual ?? "") }));
    }
    const form = await req.formData();
    const note = String(form.get("note") ?? "").slice(0, 2000);
    const files = form.getAll("images").filter((f): f is File => f instanceof File).slice(0, 6);
    if (!note.trim() && !files.length) return bad("write a note or paste a screenshot");
    const images: string[] = [];
    for (const f of files) {
      if (f.size > MAX_IMAGE_BYTES) return bad(`${f.name || "an image"} is over 10 MB`);
      images.push(saveFeedImage(Buffer.from(await f.arrayBuffer()), f.type));
    }
    return NextResponse.json({ ideas: await viralIdeas(note, images), images: images.length });
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e), 502);
  }
}
