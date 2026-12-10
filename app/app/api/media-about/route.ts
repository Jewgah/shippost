import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "@/lib/config";
import { blockCrossSite, refuseOtherProject } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { parseDraft } from "@/lib/draftParser";
import { cleanField } from "@/lib/steering";
import { askClaude } from "@/lib/claude";
import { imagePromptFor, parseImageVerdict } from "@/lib/mediaPrompt";
import { cleanChatReply } from "@/lib/videoJob";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// "About this media" for a post's generated image or video: GET explains, in plain words, what it shows
// and why it fits the post (cached per media file, refreshed when the file changes); POST turns the
// author's change request (or, with no media yet, their direction for the first image) into the next render's input (a rewritten image prompt, or a "changes" line in
// the video brief). The client then starts the render itself, through /api/render or /api/video.
// Claude runs with no tools: the post text and the author's words are data only.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const readJson = (f: string) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

function load(date: string, option: number) {
  const dir = loadConfig().resolved.draftsDir;
  const draftFile = path.join(dir, `${date}.md`);
  if (!fs.existsSync(draftFile)) return null;
  const opt = parseDraft(fs.readFileSync(draftFile, "utf8")).options.find((o) => o.n === option);
  if (!opt) return null;
  const png = path.join(dir, ".visuals", `${date}-o${option}.png`);
  const aboutFile = path.join(dir, ".visuals", `${date}-o${option}.about.json`);
  const videoBase = path.join(dir, ".videos", `${date}-o${option}`);
  // The board shows the video when there is one, else the image: explain the one on screen.
  const kind = opt.video && fs.existsSync(opt.video) ? "video" : fs.existsSync(png) ? "image" : null;
  const about = readJson(aboutFile) ?? {};
  const prompt: string = about.prompt || imagePromptFor(opt.topic, opt.visual);
  return { opt, kind, png, aboutFile, about, prompt, briefFile: `${videoBase}.brief.json`, jobFile: `${videoBase}.job.json` };
}

function params(date: unknown, option: unknown) {
  const n = Number(option);
  return typeof date === "string" && isDraftId(date) && Number.isInteger(n) && n >= 1 && n <= 99 ? { date, option: n } : null;
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const p = params(q.get("date"), q.get("option"));
  if (!p) return bad("invalid date or option");
  const m = load(p.date, p.option);
  if (!m) return bad("no such option", 404);
  if (!m.kind) return NextResponse.json({ kind: null });
  const file = m.kind === "video" ? m.opt.video : m.png;
  const stamp = mtime(file);
  if (m.about.why && m.about.kind === m.kind && m.about.stamp === stamp)
    return NextResponse.json({ kind: m.kind, why: m.about.why, prompt: m.kind === "image" ? m.prompt : undefined });

  const job = readJson(m.jobFile);
  const made =
    m.kind === "image"
      ? `An IMAGE rendered from this prompt:\n${m.prompt}`
      : `A VIDEO${job?.kind ? ` (a /${job.kind} video)` : ""}${readJson(m.briefFile) ? ` made from this brief:\n${JSON.stringify(readJson(m.briefFile))}` : ", concept picked by the video tool"}.`;
  const why = cleanChatReply(
    await askClaude(
      [
        "Explain to the author, in 2 or 3 short plain sentences, what this media for their LinkedIn post shows and why it fits the post (the idea or metaphor behind it). If the link is weak, say so honestly in one sentence. No dashes, no arrows, no markdown.",
        `POST:\n${m.opt.companyPost}`,
        m.opt.visual ? `SUGGESTED VISUALS THE MEDIA CAME FROM:\n${m.opt.visual}` : "",
        made,
      ]
        .filter(Boolean)
        .join("\n\n"),
      { timeoutMs: 120_000 },
    ),
  ).trim();
  fs.writeFileSync(m.aboutFile, JSON.stringify({ ...m.about, kind: m.kind, stamp, why }, null, 2));
  return NextResponse.json({ kind: m.kind, why, prompt: m.kind === "image" ? m.prompt : undefined });
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req) ?? refuseOtherProject(req);
  if (blocked) return blocked;
  const body = await req.json().catch(() => ({}));
  const p = params(body.date, body.option);
  if (!p) return bad("invalid date or option");
  if (body.action === "suggest") return suggest(p.date, p.option);
  if (body.action === "check") return check(p.date, p.option);
  const instruction = cleanField(body.instruction, 1000);
  if (!instruction) return bad("say what to change");
  const m = load(p.date, p.option);
  if (!m) return bad("no such option", 404);
  // No media yet: the author's words shape the post's FIRST image, from the prompt a plain
  // "Generate image" would have used.

  if (m.kind === "video") {
    // The next render reads the brief: keep it, add what to change.
    const brief = readJson(m.briefFile) ?? {};
    fs.writeFileSync(m.briefFile, JSON.stringify({ ...brief, changes: instruction }, null, 2));
    return NextResponse.json({ kind: "video", videoKind: readJson(m.jobFile)?.kind });
  }
  const out = await askClaude(
    [
      "Rewrite this image prompt for a local diffusion model (Flux) so the next render applies the author's change. Keep what they did not ask to change. Answer with the new prompt only, one line, no quotes.",
      `POST (context):\n${m.opt.companyPost}`,
      `CURRENT PROMPT:\n${m.prompt}`,
      `THE AUTHOR'S CHANGE:\n${instruction}`,
    ].join("\n\n"),
    { timeoutMs: 120_000 },
  );
  const line = cleanChatReply(out).split("\n").find((l) => l.trim()) ?? "";
  const prompt = cleanField(line.trim().replace(/^["']|["']$/g, ""), 2000);
  if (!prompt) return bad("could not rewrite the prompt, try again", 502);
  return NextResponse.json({ kind: "image", prompt }); // /api/render records it when the client starts the render
}

/** "AI suggest": Claude looks at the post and the media itself (the image file; a video through its
 *  brief) and writes the change request the author would want, free to throw the concept away. */
async function suggest(date: string, option: number) {
  const m = load(date, option);
  if (!m?.kind) return bad("this post has no media yet", 404);
  const brief = readJson(m.briefFile);
  const out = await askClaude(
    [
      "You art-direct the media for a LinkedIn post (personal profile, a developer's raw first-person voice). Judge the current media against the post: does it make the post stop the scroll and land its point at a glance in a feed?",
      `POST:\n${m.opt.companyPost}`,
      m.kind === "image"
        ? `CURRENT IMAGE: Read this file and look at it: ${m.png}\nIt was rendered from this prompt:\n${m.prompt}`
        : `CURRENT VIDEO${readJson(m.jobFile)?.kind ? ` (a /${readJson(m.jobFile).kind} video)` : ""}, made from this brief:\n${brief ? JSON.stringify(brief) : "(no brief, the video tool picked the concept)"}`,
      "Write the ONE change request the author should send to regenerate it. Be free and smart: if the concept is weak, unclear or off-message, replace it entirely with a better idea (say \"New concept: ...\"); if it works, name the precise fixes (what is unreadable, wrong, missing, off-style). Concrete, visual, 1 to 3 sentences, written as an instruction (\"Make...\", \"New concept: ...\"). Text inside an image renders badly, so avoid asking for written words in it. No dashes, no arrows, no markdown. Answer with the instruction only.",
    ].join("\n\n"),
    { readDirs: m.kind === "image" ? [path.dirname(m.png)] : [], timeoutMs: 180_000 },
  );
  const suggestion = cleanChatReply(out).trim().slice(0, 1000); // the cap a regenerate accepts
  if (!suggestion) return bad("no suggestion came back, try again", 502);
  return NextResponse.json({ suggestion });
}

/** Auto-check after "Generate image": the same art-director eye as "AI suggest", but a verdict
 *  {ok, change} instead of a change request. Anything unparsable answers ok, so nothing re-renders. */
async function check(date: string, option: number) {
  const m = load(date, option);
  if (m?.kind !== "image") return bad("this post has no image yet", 404);
  const out = await askClaude(
    [
      "You art-direct the image for a LinkedIn post (personal profile, a developer's raw first-person voice). Judge the rendered image against the post: does it stop the scroll and land the post's point at a glance in a feed? Flag only real problems: garbled or unwanted text, broken anatomy or objects, an unclear or off-message subject, an ugly composition. A merely good image is ok.",
      `POST:\n${m.opt.companyPost}`,
      `CURRENT IMAGE: Read this file and look at it: ${m.png}\nIt was rendered from this prompt:\n${m.prompt}`,
      'Answer with ONE JSON object and nothing else: {"ok": true} when the image works, or {"ok": false, "change": "<one concrete visual instruction to fix it, 1 or 2 sentences, no written words in the image, no dashes, no arrows>"}.',
    ].join("\n\n"),
    { readDirs: [path.dirname(m.png)], timeoutMs: 180_000 },
  );
  const v = parseImageVerdict(out);
  return NextResponse.json(v.ok ? { ok: true } : { ok: false, change: v.change.slice(0, 1000) });
}
