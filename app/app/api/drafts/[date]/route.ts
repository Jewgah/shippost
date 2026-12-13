import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { readDraft, deleteDraft, deleteOption, writeDraftFile } from "@/lib/drafts";
import { blockCrossSite } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { channelDir, resolveChannel } from "@/lib/channel";
import { brandArg } from "@/lib/brands";
import { loadConfig } from "@/lib/config";
import { humanizeText, parseDraft, postTextProblem, setCompanyPost } from "@/lib/draftParser";
import { TEXT_RULES } from "@/lib/channelRules";
import { acquireRunLock, releaseRunLock } from "@/lib/runLock";
import { listQueue, writeItem } from "@/lib/linkedinQueue";
import { appendVoiceEdit } from "@/scripts/voice-examples.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(req: Request, { params }: { params: Promise<{ date: string }> }) {
  try {
    const { date } = await params;
    const channel = resolveChannel(new URL(req.url).searchParams.get("channel"));
    if (!channel) return NextResponse.json({ error: "unknown channel" }, { status: 400 });
    const draft = readDraft(date, channel, brandArg(req));
    if (!draft) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ draft });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error).message) }, { status: 500 });
  }
}

// DELETE with no body removes the whole draft package; DELETE with a `{ option: n }` body removes
// just that one option (and deletes the package too if it was the last one standing).
export async function DELETE(req: Request, { params }: { params: Promise<{ date: string }> }) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  try {
    const { date } = await params;
    if (!isDraftId(date)) return NextResponse.json({ error: "invalid draft id" }, { status: 400 });

    const body = (await req.json().catch(() => ({}))) as { option?: unknown; channel?: unknown };
    const channel = resolveChannel(body?.channel ?? new URL(req.url).searchParams.get("channel"));
    if (!channel) return NextResponse.json({ error: "unknown channel" }, { status: 400 });
    if (typeof body?.option === "number") {
      const res = deleteOption(date, body.option, channel, brandArg(req));
      if (!res) return NextResponse.json({ error: "option not found" }, { status: 404 });
      return NextResponse.json({ ok: true, ...res });
    }

    if (!deleteDraft(date, channel, brandArg(req))) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ ok: true, draftDeleted: true });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error).message) }, { status: 500 });
  }
}

// PATCH {option, text}: the board's hand edit (the pencil on Top picks). Section A of that option
// becomes `text`; the rest of the file stays byte for byte (setCompanyPost). LinkedIn drafts only,
// in the selected project's own folder. Refused while a generate or AI edit run holds `.generating`
// (taken here for the write, so none starts mid-save) and while the option's post is going out.
// Same rule as the board's AI rewrite: the option's queued item takes the new text and loses its
// approval, so nothing is posted with a wording the draft no longer has. A failed item loses its
// approval and takes the new text too (the scheduler requeues an approved failed item and posts its stored text).
export async function PATCH(req: Request, { params }: { params: Promise<{ date: string }> }) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  try {
    const { date } = await params;
    if (!isDraftId(date)) return bad("invalid draft id");
    const body = (await req.json().catch(() => ({}))) as { option?: unknown; text?: unknown; channel?: unknown };
    const channel = resolveChannel(body?.channel ?? new URL(req.url).searchParams.get("channel"));
    if (!channel) return bad("unknown channel");
    if (channel !== "linkedin") return bad("only a LinkedIn post is edited by hand here");
    const option = body?.option;
    if (typeof option !== "number" || !Number.isInteger(option) || option < 1 || option > 99) return bad("invalid option");
    const text = typeof body?.text === "string" ? body.text.replace(/\r\n?/g, "\n").trim() : "";
    if (!text) return bad("the post is empty");
    // Counted as the queue counts the text it posts (/api/linkedin: UTF-16 length, after humanizing).
    const max = TEXT_RULES.linkedin.maxLength;
    const length = humanizeText(text).length;
    if (length > max) return bad(`the post is ${length} characters, over LinkedIn's ${max}`);
    const problem = postTextProblem(text);
    if (problem) return bad(problem);

    const brand = brandArg(req);
    const file = path.join(channelDir(channel, brand), `${date}.md`);
    if (!fs.existsSync(file)) return bad("draft not found", 404);

    const { draftsDir } = loadConfig().resolved;
    const lock = path.join(draftsDir, ".generating");
    const token = acquireRunLock(lock);
    if (!token) return bad("a generation or an AI edit is running: save again when it is done", 409);
    try {
      const items = listQueue(channel, brand).filter((i) => i.draft === date && i.option === option);
      if (items.some((i) => i.status === "posting")) return bad("this post is going out right now: its text can no longer change", 409);
      const md = fs.readFileSync(file, "utf8");
      const out = setCompanyPost(md, option, text);
      if (out === null) return bad("option not found", 404);
      const textOf = (s: string) => parseDraft(s).options.find((o) => o.n === option)?.companyPost.trim() ?? "";
      const before = textOf(md);
      const after = textOf(out);
      // Same wording as the draft already reads (the box opens on it): nothing to write, the approval stays.
      if (after === before) return NextResponse.json({ ok: true, changed: false, unapproved: false });

      // The approval comes off before the draft changes, so no moment has an approved item and a newer draft.
      const pending = items.filter((i) => i.status === "queued" || i.status === "failed");
      const unapproved = pending.some((i) => i.approved);
      for (const i of pending) if (i.approved) writeItem({ ...i, approved: false }, brand);
      writeDraftFile(file, out);
      // What /api/linkedin's "text" action does: a profile post, queued or failed, re-reads its text from the draft.
      for (const i of pending) if (i.mode === "personal") writeItem({ ...i, approved: false, text: after }, brand);
      // A hand edit is a voice example (the main project's LinkedIn log, as /api/edit and the queue keep it).
      if (!brand) appendVoiceEdit(draftsDir, { draft: date, option, before, after });
      return NextResponse.json({ ok: true, changed: true, unapproved });
    } finally {
      releaseRunLock(lock, token);
    }
  } catch (e) {
    return bad(String((e as Error).message), 500);
  }
}
