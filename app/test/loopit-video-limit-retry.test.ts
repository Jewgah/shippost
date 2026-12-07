import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Acceptance check (loopit shimmying-wishing-lampson): scripts/make-video.mjs
// - on a subscription usage-limit failure with a reset time, the job waits ("waiting", retryAt at
//   the next such local time) and keeps the video lock instead of failing;
// - a limit message with no readable reset time still fails as before;
// - when a job ends, the oldest "queued" job of the folder is started.
// A fake claude stands in for the real one (no subscription use, no render); terminal-notifier and
// osascript are stubbed on PATH. Everything lives in a temp drafts folder.

const SCRIPT = fileURLToPath(new URL("../scripts/make-video.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const DRAFT = "2026-10-01_120000";
const DRAFT_MD = `# LinkedIn drafts - 2026-10-01 · 2 options

## ⭐ Option 1 - build-in-public - the queued one   (9.0/10)
**A. Company post**
QUEUED-OPTION-ONE body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
## Option 2 - smart-ai-workflow - the running one   (8.0/10)
**A. Company post**
RUNNING-OPTION-TWO body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

let tmp: string;
let bin: string;
let record: string;
let msgFile: string;
const children: ChildProcess[] = [];

const videos = () => path.join(tmp, ".videos");
const jobFile = (opt: number) => path.join(videos(), `${DRAFT}-o${opt}.job.json`);
const readJob = (opt: number) => {
  try {
    return JSON.parse(fs.readFileSync(jobFile(opt), "utf8"));
  } catch {
    return null;
  }
};
const calls = (): string[][] =>
  fs.existsSync(record) ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : [];
const env = () => ({
  ...process.env,
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  SHIPPOST_CONFIG: path.join(tmp, "config.json"),
  TZ: "UTC",
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T, ms: number): Promise<T> {
  const end = Date.now() + ms;
  let v = fn();
  while (!v && Date.now() < end) {
    await sleep(200);
    v = fn();
  }
  return v;
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-video-limit-"));
  const studio = path.join(tmp, "studio");
  fs.mkdirSync(studio, { recursive: true });
  fs.writeFileSync(path.join(studio, "CLAUDE.md"), "# studio\n");
  bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  record = path.join(tmp, "claude-calls.jsonl");
  msgFile = path.join(tmp, "claude-message.txt");
  const fakeClaude = path.join(bin, "fake-claude");
  fs.writeFileSync(
    fakeClaude,
    `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const msg = fs.readFileSync(${JSON.stringify(msgFile)}, "utf8");
process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: msg }) + "\\n");
process.stderr.write(msg + "\\n");
process.exit(1);
`,
    { mode: 0o755 }
  );
  for (const name of ["terminal-notifier", "osascript"]) fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B" },
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
      video: { studioDir: studio },
      engine: { claudeBin: fakeClaude, model: "test-model" },
    })
  );
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
});

beforeEach(() => {
  fs.rmSync(videos(), { recursive: true, force: true });
  fs.mkdirSync(videos(), { recursive: true });
  fs.rmSync(record, { force: true });
});

afterAll(() => {
  for (const c of children) {
    try {
      c.kill("SIGKILL");
    } catch {
      /* gone */
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("make-video.mjs usage limit and queue", () => {
  it("a usage-limit failure with a reset time waits for that time and keeps the lock; one without a reset time fails", async () => {
    // Neighbour first: no readable reset time = a plain failure, as today.
    fs.writeFileSync(msgFile, "You've hit your usage limit. Try again later.");
    const plain = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--draft", DRAFT, "--option", "2"], {
      cwd: REPO,
      env: env(),
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(plain.status, `a limit message without a reset time did not fail fast\n${plain.stdout}\n${plain.stderr}`).toBe(1);
    expect(readJob(2)?.state, "a limit message without a reset time is not a failed job").toBe("failed");

    // The case: "resets 4:15pm", machine local time (TZ=UTC here).
    fs.rmSync(videos(), { recursive: true, force: true });
    fs.writeFileSync(msgFile, "You've hit your 5-hour limit · resets 4:15pm");
    const started = Date.now();
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--draft", DRAFT, "--option", "2"], {
      cwd: REPO,
      env: env(),
      stdio: "ignore",
    });
    children.push(child);
    let exited: number | null = null;
    child.on("exit", (code) => (exited = code ?? -1));
    const job = await until(() => {
      const j = readJob(2);
      return j && (j.state === "waiting" || j.state === "failed" || j.state === "done") ? j : null;
    }, 30_000);
    expect(job?.state, `the job did not wait for the usage limit: ${JSON.stringify(job)}`).toBe("waiting");
    expect(exited, "the job exited instead of waiting").toBeNull();

    const target = new Date(started);
    target.setUTCHours(16, 15, 0, 0);
    if (target.getTime() <= started) target.setUTCDate(target.getUTCDate() + 1);
    const retryAt = typeof job.retryAt === "string" ? Date.parse(job.retryAt) : Number(job.retryAt);
    expect(Number.isFinite(retryAt), `retryAt is not a time: ${JSON.stringify(job.retryAt)}`).toBe(true);
    expect(retryAt, "retryAt is before the next 4:15pm").toBeGreaterThanOrEqual(target.getTime());
    expect(retryAt, "retryAt is not right after the next 4:15pm").toBeLessThanOrEqual(target.getTime() + 10 * 60_000);
    expect(String(job.error ?? ""), "the waiting job does not carry the limit message").toMatch(/limit/i);
    expect(fs.existsSync(path.join(videos(), ".lock")), "the waiting job released the video lock").toBe(true);
    child.kill("SIGKILL");
  }, 120_000);

  it("when a job ends, the oldest queued job is started", async () => {
    fs.writeFileSync(msgFile, "no video made");
    fs.writeFileSync(jobFile(1), JSON.stringify({ draft: DRAFT, option: 1, state: "queued", queuedAt: Date.now() - 60_000 }));
    const run = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--draft", DRAFT, "--option", "2"], {
      cwd: REPO,
      env: env(),
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(run.status, `the running job did not end as failed\n${run.stdout}\n${run.stderr}`).toBe(1);
    expect(calls().some((a) => a.join(" ").includes("RUNNING-OPTION-TWO")), "the running job never called claude").toBe(true);
    const ran = await until(() => calls().some((a) => a.join(" ").includes("QUEUED-OPTION-ONE")), 30_000);
    expect(ran, `the queued job for option 1 was never started (claude calls: ${calls().length}, job: ${JSON.stringify(readJob(1))})`).toBe(true);
    const after = await until(() => (readJob(1)?.state === "failed" ? readJob(1) : null), 30_000);
    expect(after?.state, "the chained job did not run to its end").toBe("failed");
  }, 120_000);
});
