import "server-only";
import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";
import { loadConfig } from "./config";
import type { AccountChannel } from "./brands";

export interface CheckOutcome {
  ok: boolean;
  /** The poster's last line, e.g. "X keys work: @handle". Posters never print a key. */
  message: string;
  /** "@handle" when the line names one. */
  as?: string;
}

/** The poster each checkable social uses, run with `--check`. */
const POSTERS: Partial<Record<AccountChannel, { script: string; keysEnv: string }>> = {
  x: { script: "x-post.mjs", keysEnv: "SHIPPOST_X_KEYS" },
};

/**
 * Run a poster's `--check` against one keys file and answer with its last line. `spawn` is
 * injectable so tests never start a real poster.
 */
export function runPosterCheck(channel: AccountChannel, keysFile: string, spawn: typeof nodeSpawn = nodeSpawn): Promise<CheckOutcome> {
  const poster = POSTERS[channel];
  if (!poster) return Promise.resolve({ ok: false, message: `no check for ${channel} yet` });
  const { repoRoot } = loadConfig().resolved;
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(repoRoot, "app", "scripts", poster.script), "--check"], {
      cwd: repoRoot,
      env: { ...process.env, [poster.keysEnv]: keysFile },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const add = (c: Buffer) => (out = (out + c.toString()).slice(-4000));
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    let settled = false;
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const line = out.trim().split("\n").filter((l) => !/warning/i.test(l) || /chmod/.test(l)).pop() ?? "";
      const as = code === 0 ? line.match(/@[A-Za-z0-9_]{1,30}/)?.[0] : undefined;
      res({ ok: code === 0, message: line || (code === null ? "the check timed out" : `the check exited ${code}`), ...(as ? { as } : {}) });
    };
    child.on("error", () => done(1));
    child.on("close", done);
  });
}
