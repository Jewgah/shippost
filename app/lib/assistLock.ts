import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isBrandId } from "./brands";

// One "Do it with Claude" session per project (app/api/assist/route.ts). The route takes the lock
// BEFORE it starts the launcher; the session in the terminal appends its shell's pid as line 2 and
// deletes the lock when claude exits (app/scripts/assist-launch.mjs). Same O_EXCL + owner-token
// pattern as lib/runLock.ts, but per project and with a holder pid, because the launcher process
// returns as soon as the window is open while the session keeps running.

/** A lock with no pid yet: the window never opened if this passes without the session claiming it. */
export const START_MS = 2 * 60 * 1000;
/** Any lock older than this is taken back, holder or not (a reused pid must not block forever). */
export const MAX_MS = 24 * 60 * 60 * 1000;

export const assistDir = () => path.join(os.homedir(), ".shippost", "assist");
export function assistLockFile(id: string): string {
  if (!isBrandId(id)) throw new Error("invalid project id");
  return path.join(assistDir(), `${id}.lock`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** PURE apart from the pid probe. Whether a lock with this text and age can be taken back. */
export function lockIsStale(text: string, ageMs: number, isAlive: (pid: number) => boolean = alive): boolean {
  if (ageMs >= MAX_MS) return true;
  const pid = Number((text.split("\n")[1] ?? "").trim());
  if (Number.isInteger(pid) && pid > 0) return !isAlive(pid);
  return ageMs >= START_MS;
}

/** Atomically take the project's lock: the owner token, or null while a session holds it. Other errors throw. */
export function acquireAssistLock(id: string): string | null {
  const file = assistLockFile(id);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const token = `${Date.now()}.${process.pid}.${Math.random().toString(36).slice(2, 10)}`;
  const tryCreate = () => {
    try {
      fs.writeFileSync(file, `${token}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      return false;
    }
  };
  if (tryCreate()) return token;
  try {
    if (!lockIsStale(fs.readFileSync(file, "utf8"), Date.now() - fs.statSync(file).mtimeMs)) return null;
    fs.unlinkSync(file);
  } catch {
    /* raced with the session's own cleanup: retry the create */
  }
  return tryCreate() ? token : null;
}

/** Delete the lock only if it is still ours. */
export function releaseAssistLock(id: string, token: string): void {
  try {
    const file = assistLockFile(id);
    if (fs.readFileSync(file, "utf8").split("\n")[0] === token) fs.unlinkSync(file);
  } catch {
    /* already gone */
  }
}
