import "server-only";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import { spawnDetached } from "./spawnDetached";
import { videoFiles } from "./videoJob";

// Starting a video job, shared by POST /api/video (make) and /api/linkedin (approve). One job runs
// at a time (`.videos/.lock`, heartbeat every minute); a start while it is held queues the option,
// and the running job starts the oldest queued one when it ends (scripts/make-video.mjs).

export const VIDEO_STALE_MS = 15 * 60 * 1000;

export function videoDirs(draft: string, option: number) {
  const c = loadConfig();
  const videosDir = path.join(c.resolved.draftsDir, ".videos");
  return { c, videosDir, f: videoFiles(videosDir, draft, option) };
}

export const readJson = (file: string) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
export const writeJson = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(v, null, 2));
  fs.renameSync(file + ".tmp", file);
};
export const lockFresh = (lock: string) => {
  try {
    return Date.now() - fs.statSync(lock).mtimeMs < VIDEO_STALE_MS;
  } catch {
    return false;
  }
};

/** Start this option's video job now, or queue it behind the job holding the lock. */
export function startVideo(draft: string, option: number, kind?: string): "started" | "queued" {
  const { c, f } = videoDirs(draft, option);
  if (lockFresh(f.lock)) {
    writeJson(f.job, { draft, option, kind, state: "queued", queuedAt: Date.now() });
    return "queued";
  }
  writeJson(f.job, { draft, option, kind, state: "running", phase: "starting", startedAt: Date.now() });
  spawnDetached(path.join(c.resolved.repoRoot, "app", "scripts", "make-video.mjs"), ["--draft", draft, "--option", String(option)], f.log);
  return "started";
}

/**
 * This option already has a video on the way: queued, waiting for the usage limit, or running,
 * all behind a live lock. A queued job with no live lock was stranded (the job ahead was killed
 * before it could start the next one) and does not count.
 */
export function videoBusy(draft: string, option: number): boolean {
  const { f } = videoDirs(draft, option);
  const state = readJson(f.job)?.state;
  return (state === "queued" || state === "waiting" || state === "running") && lockFresh(f.lock);
}
