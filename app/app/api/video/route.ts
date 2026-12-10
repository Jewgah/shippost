import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { blockCrossSite, refuseOtherProject } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { parseDraft } from "@/lib/draftParser";
import { chatSystemPrompt, cleanChatReply, extractBrief } from "@/lib/videoJob";
import { isVideoKind } from "@/lib/videoKinds";
import { lockFresh, readJson, startVideo, videoDirs, writeJson } from "@/lib/videoStart";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One-button video for a draft option. "make" spawns scripts/make-video.mjs detached (a Claude
// session in the marketing-studio repo, 5 to 40 min); "chat" is one turn of the planning chat,
// a local `claude -p` session on the author's subscription that ends with a ```brief block.
// Nothing here posts anywhere or opens a window.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const validOption = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 99;

function setup(draft: string, option: number) {
  const { c, videosDir, f } = videoDirs(draft, option);
  return { c, videosDir, draftFile: path.join(c.resolved.draftsDir, `${draft}.md`), f };
}

/** A job that died without writing its outcome (killed, machine slept) must not spin forever. */
function settle(job: Record<string, unknown> | null, lock: string) {
  const live = job?.state === "running" || job?.state === "waiting";
  if (job && live && !lockFresh(lock) && Date.now() - (Number(job.startedAt) || 0) > 60_000)
    return { ...job, state: "failed", error: job.error || "the video job stopped without finishing (see its log)" };
  // Queued behind a job that was killed before it could start this one: Make starts it again.
  if (job?.state === "queued" && !lockFresh(lock) && Date.now() - (Number(job.queuedAt) || 0) > 60_000)
    return { ...job, state: "failed", error: "the video job it was queued behind stopped: make it again" };
  return job;
}

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const draft = q.get("draft") ?? "";
  if (!isDraftId(draft)) return bad("invalid draft id");
  // No option: the job state of every option of this draft (the board's media badges).
  if (!q.has("option")) {
    const { videosDir, f } = setup(draft, 1);
    const jobs: Record<number, string> = {};
    let names: string[] = [];
    try {
      names = fs.readdirSync(videosDir);
    } catch {
      /* no job yet */
    }
    for (const name of names) {
      const m = name.match(/^(.+)-o(\d+)\.job\.json$/);
      if (!m || m[1] !== draft) continue;
      const state = settle(readJson(path.join(videosDir, name)), f.lock)?.state;
      if (typeof state === "string") jobs[Number(m[2])] = state;
    }
    return NextResponse.json({ jobs });
  }
  const option = Number(q.get("option"));
  if (!/^\d+$/.test(q.get("option") ?? "") || !validOption(option)) return bad("invalid option");
  const { f } = setup(draft, option);
  return NextResponse.json({ job: settle(readJson(f.job), f.lock), chat: readJson(f.chat)?.messages ?? [], brief: readJson(f.brief) });
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req) ?? refuseOtherProject(req);
  if (blocked) return blocked;
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    /* validated below */
  }
  const action = body.action;
  if (action !== "make" && action !== "chat") return bad("action must be make or chat");
  const draft = typeof body.draft === "string" ? body.draft : "";
  if (!isDraftId(draft)) return bad("invalid draft id");
  if (!validOption(body.option)) return bad("invalid option");
  const option = body.option;
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 4000) : "";
  if (action === "chat" && !message) return bad("empty message");

  const { c, videosDir, draftFile, f } = setup(draft, option);
  if (!fs.existsSync(draftFile)) return bad("draft not found", 404);
  if (!c.video.studioDir || !c.engine.claudeBin)
    return bad("set video.studioDir and engine.claudeBin in config.json first");

  if (action === "make") {
    if (lockFresh(f.lock)) return bad("a video is already being made, wait for it to finish", 409);
    if (body.kind !== undefined && !isVideoKind(body.kind)) return bad("unknown video kind");
    startVideo(draft, option, body.kind); // the lock is free, so this starts it
    return NextResponse.json({ started: true }, { status: 202 });
  }

  const opt = parseDraft(fs.readFileSync(draftFile, "utf8")).options.find((o) => o.n === option);
  if (!opt) return bad("no such option in this draft", 404);
  const chat = readJson(f.chat) ?? { sessionId: "", messages: [] };
  const system = chatSystemPrompt({ topic: opt.topic, text: opt.companyPost, why: opt.why, visual: opt.visual }, c.video);
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // the subscription login, never a metered key
  const turn = async (prompt: string, session: string[]) => {
    const argv = ["-p", prompt, "--output-format", "json", "--model", c.engine.model || "claude-opus-4-8", "--permission-prompts", "none", "--allowedTools", "Read Glob Grep", ...session];
    const out = await new Promise<string>((res, rej) =>
      execFile(c.engine.claudeBin, argv, { cwd: c.video.studioDir, env, timeout: 300_000, maxBuffer: 8 << 20 }, (err, stdout) =>
        err ? rej(err) : res(String(stdout))
      )
    );
    const j = JSON.parse(out);
    if (j.is_error || typeof j.result !== "string") throw new Error(j.result || "claude returned no reply");
    return j.result as string;
  };
  const fresh = async (prompt: string) => {
    const id = randomUUID();
    return { id, reply: await turn(prompt, ["--session-id", id, "--append-system-prompt", system]) };
  };

  // Turn 1 opens a session with the post as context, later turns resume it. A resume that fails
  // (the session expired or was lost) is retried once as a fresh session that carries the earlier
  // messages, so the chat never stays stuck on a dead session.
  let sessionId: string = chat.sessionId;
  let reply: string;
  try {
    if (!sessionId) {
      ({ id: sessionId, reply } = await fresh(message));
    } else {
      try {
        reply = await turn(message, ["--resume", sessionId]);
      } catch {
        const history = (chat.messages as { role: string; text: string }[])
          .slice(-12)
          .map((m) => `${m.role === "user" ? "AUTHOR" : "YOU"}: ${m.text}`)
          .join("\n\n");
        ({ id: sessionId, reply } = await fresh(
          `Our conversation so far (the earlier session was lost, continue from it):\n\n${history}\n\nAUTHOR'S NEW MESSAGE:\n${message}`
        ));
      }
    }
    const brief = extractBrief(reply);
    reply = cleanChatReply(reply);
    if (brief) writeJson(f.brief, brief);
  } catch (e) {
    return bad(`the video chat failed: ${String((e as Error).message).split("\n")[0]}`, 502);
  }
  const now = Date.now();
  chat.sessionId = sessionId;
  chat.messages.push({ role: "user", text: message, at: now }, { role: "assistant", text: reply, at: now });
  fs.mkdirSync(videosDir, { recursive: true });
  writeJson(f.chat, chat);
  return NextResponse.json({ reply, brief: readJson(f.brief), messages: chat.messages });
}
