import { describe, it, expect, afterAll } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// scripts/make-video.mjs: a subscription usage limit with a reset time makes the job wait (lock
// kept) instead of failing, and a job that ends starts the oldest queued one. A fake claude prints
// what the test wants; terminal-notifier and osascript are stubbed on PATH. Nothing real runs.

const SCRIPT = fileURLToPath(new URL("../scripts/make-video.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const DRAFT = "2026-10-01_120000";
const DRAFT_MD = `# LinkedIn drafts - 2026-10-01 · 2 options

## Option 1 - build-in-public - first post   (9.0/10)
**A. Company post**
First post body.

_Why it works:_ test.

---
## Option 2 - build-in-public - second post   (8.0/10)
**A. Company post**
Second post body.

_Why it works:_ test.

---
`;
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A temp drafts dir whose fake claude logs each call and answers with `result` (no video). */
function setup(result: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-mvq-"));
  dirs.push(tmp);
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(tmp, "studio"));
  const record = path.join(tmp, "calls.log");
  fs.writeFileSync(
    path.join(bin, "fake-claude"),
    `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(record)}, "call\\n");
process.stdout.write(JSON.stringify({ type: "result", is_error: true, result: ${JSON.stringify(result)} }) + "\\n");
process.exit(1);
`,
    { mode: 0o755 }
  );
  for (const n of ["terminal-notifier", "osascript"]) fs.writeFileSync(path.join(bin, n), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ output: { draftsDir: tmp }, video: { studioDir: path.join(tmp, "studio") }, engine: { claudeBin: path.join(bin, "fake-claude") } })
  );
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
  fs.mkdirSync(path.join(tmp, ".videos"));
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, SHIPPOST_CONFIG: path.join(tmp, "config.json") };
  const job = (n: number) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(tmp, ".videos", `${DRAFT}-o${n}.job.json`), "utf8"));
    } catch {
      return null;
    }
  };
  const calls = () => (fs.existsSync(record) ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).length : 0);
  return { tmp, env, job, calls };
}
const args = (n: number) => ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--draft", DRAFT, "--option", String(n)];
const until = async (cond: () => boolean, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (cond()) return true;
  return false;
};

describe("make-video.mjs usage limit", () => {
  it("waits with retryAt and keeps the lock when the limit says when it resets", async () => {
    const s = setup("You've hit your 5-hour limit · resets 4:15pm");
    const child = spawn(process.execPath, args(2), { cwd: REPO, env: s.env, stdio: "ignore" });
    let exited = false;
    child.on("exit", () => (exited = true));
    try {
      expect(await until(() => s.job(2)?.state === "waiting" || exited), "the job never reached waiting").toBe(true);
      expect(exited, "the job exited instead of waiting").toBe(false);
      const j = s.job(2);
      expect(j.state).toBe("waiting");
      expect(j.error).toContain("5-hour limit");
      const t = new Date(j.retryAt);
      expect(t.getTime()).toBeGreaterThan(Date.now());
      expect(t.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 3600_000 + 10 * 60_000);
      expect([t.getHours(), t.getMinutes()]).toEqual([16, 17]);
      expect(fs.readFileSync(path.join(s.tmp, ".videos", ".lock"), "utf8")).toBe(String(child.pid));
    } finally {
      child.kill("SIGKILL");
    }
  }, 30_000);

  it("fails as before when the limit message has no readable reset time", () => {
    const s = setup("You've hit your 5-hour limit");
    const r = spawnSync(process.execPath, args(2), { cwd: REPO, env: s.env, timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(s.job(2).state).toBe("failed");
    expect(fs.existsSync(path.join(s.tmp, ".videos", ".lock"))).toBe(false);
  }, 70_000);
});

describe("make-video.mjs queue", () => {
  it("starts the oldest queued job when it ends", async () => {
    const s = setup("no video made");
    fs.writeFileSync(
      path.join(s.tmp, ".videos", `${DRAFT}-o1.job.json`),
      JSON.stringify({ draft: DRAFT, option: 1, state: "queued", queuedAt: Date.now() - 1000 })
    );
    const r = spawnSync(process.execPath, args(2), { cwd: REPO, env: s.env, timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(s.job(2).state).toBe("failed");
    // The chained run (detached) takes option 1 out of the queue and runs it.
    expect(await until(() => s.job(1)?.state === "failed"), `option 1 never ran: ${JSON.stringify(s.job(1))}`).toBe(true);
    expect(s.calls()).toBe(2);
  }, 70_000);

  it("a run that loses the lock race puts its job back in the queue", () => {
    const s = setup("no video made");
    fs.writeFileSync(path.join(s.tmp, ".videos", ".lock"), "999999");
    fs.writeFileSync(path.join(s.tmp, ".videos", `${DRAFT}-o1.job.json`), JSON.stringify({ draft: DRAFT, option: 1, state: "running", startedAt: Date.now() }));
    const r = spawnSync(process.execPath, args(1), { cwd: REPO, env: s.env, timeout: 60_000 });
    expect(r.status).toBe(3);
    expect(s.job(1).state).toBe("queued");
    expect(s.calls()).toBe(0);
  }, 70_000);
});
