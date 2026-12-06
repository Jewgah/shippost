import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "@/lib/config";
import { blockCrossSite } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { parseDraft } from "@/lib/draftParser";
import { spawnDetached } from "@/lib/spawnDetached";
import { chatSystemPrompt, cleanChatReply, extractBrief, videoFiles } from "@/lib/videoJob";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One-button video for a draft option. "make" spawns scripts/make-video.mjs detached (a Claude
// session in the marketing-studio repo, 5 to 40 min); "chat" is one turn of the planning chat,
// a local `claude -p` session on the author's subscription that ends with a ```brief block.
// Nothing here posts anywhere or opens a window.

const STALE_MS = 15 * 60 * 1000; // the job heartbeats its lock every minute
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const validOption = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 99;

function setup(draft: string, option: number) {
  const c = loadConfig();
  const videosDir = path.join(c.resolved.draftsDir, ".videos");
  return { c, videosDir, draftFile: path.join(c.resolved.draftsDir, `${draft}.md`), f: videoFiles(videosDir, draft, option) };
}
const readJson = (file: string) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const writeJson = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(v, null, 2));
  fs.renameSync(file + ".tmp", file);
};
const lockFresh = (lock: string) => {
  try {
    return Date.now() - fs.statSync(lock).mtimeMs < STALE_MS;
  } catch {
    return false;
  }
};

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const draft = q.get("draft") ?? "";
  const option = Number(q.get("option"));
  if (!isDraftId(draft)) return bad("invalid draft id");
  if (!/^\d+$/.test(q.get("option") ?? "") || !validOption(option)) return bad("invalid option");
  const { f } = setup(draft, option);
  let job = readJson(f.job);
  // A job that died without writing its outcome (killed, machine slept) must not spin forever.
  if (job?.state === "running" && !lockFresh(f.lock) && Date.now() - (job.startedAt ?? 0) > 60_000)
    job = { ...job, state: "failed", error: job.error || "the video job stopped without finishing (see its log)" };
  return NextResponse.json({ job, chat: readJson(f.chat)?.messages ?? [], brief: readJson(f.brief) });
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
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
    writeJson(f.job, { draft, option, state: "running", phase: "starting", startedAt: Date.now() });
    spawnDetached(path.join(c.resolved.repoRoot, "app", "scripts", "make-video.mjs"), ["--draft", draft, "--option", String(option)], f.log);
    return NextResponse.json({ started: true }, { status: 202 });
  }

  // chat: turn 1 opens a session with the post as context, later turns resume it.
  const opt = parseDraft(fs.readFileSync(draftFile, "utf8")).options.find((o) => o.n === option);
  if (!opt) return bad("no such option in this draft", 404);
  const chat = readJson(f.chat) ?? { sessionId: "", messages: [] };
  const first = !chat.sessionId;
  const sessionId: string = chat.sessionId || randomUUID();
  const argv = [
    "-p", message,
    "--output-format", "json",
    "--model", c.engine.model || "claude-opus-4-8",
    "--permission-prompts", "none",
    "--allowedTools", "Read Glob Grep",
    ...(first
      ? ["--session-id", sessionId, "--append-system-prompt", chatSystemPrompt({ topic: opt.topic, text: opt.companyPost, why: opt.why, visual: opt.visual }, c.video)]
      : ["--resume", sessionId]),
  ];
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // the subscription login, never a metered key
  let reply: string;
  try {
    const out = await new Promise<string>((res, rej) =>
      execFile(c.engine.claudeBin, argv, { cwd: c.video.studioDir, env, timeout: 300_000, maxBuffer: 8 << 20 }, (err, stdout) =>
        err ? rej(err) : res(String(stdout))
      )
    );
    const j = JSON.parse(out);
    if (j.is_error || typeof j.result !== "string") throw new Error(j.result || "claude returned no reply");
    reply = j.result;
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
