import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Acceptance check (loopit async-churning-shannon): scripts/make-video.mjs runs the headless video
// job through the `claude` CLI named by config `engine.claudeBin`, on the user's subscription.
// A fake claude records how it was called and produces no video, so the job must end "failed".
// Nothing real runs: no claude call, no render, no notification (terminal-notifier and osascript
// are stubbed on PATH).

const SCRIPT = fileURLToPath(new URL("../scripts/make-video.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const DRAFT = "2026-10-01_120000";
const DRAFT_MD = `# LinkedIn drafts - 2026-10-01 · 2 options

## ⭐ Option 1 - build-in-public - first post   (9.0/10)
**A. Company post**
First post body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
## Option 2 - smart-ai-workflow - a lesson about retries   (8.0/10)
**A. Company post**
Retries are not a strategy.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

type Call = { argv: string[]; cwd: string; hasKey: boolean };

let tmp: string;
let studio: string;
let calls: Call[] = [];
let run: ReturnType<typeof spawnSync>;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-make-video-"));
  studio = path.join(tmp, "studio");
  fs.mkdirSync(studio, { recursive: true });
  fs.writeFileSync(path.join(studio, "CLAUDE.md"), "# studio\n");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const record = path.join(tmp, "claude-calls.jsonl");
  const fakeClaude = path.join(bin, "fake-claude");
  fs.writeFileSync(
    fakeClaude,
    `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), hasKey: Object.prototype.hasOwnProperty.call(process.env, "ANTHROPIC_API_KEY") }) + "\\n");
process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "no video made" }) + "\\n");
process.exit(1);
`,
    { mode: 0o755 }
  );
  for (const name of ["terminal-notifier", "osascript"]) {
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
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

  run = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, "--draft", DRAFT, "--option", "2"], {
    cwd: REPO,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      SHIPPOST_CONFIG: path.join(tmp, "config.json"),
      ANTHROPIC_API_KEY: "sk-ant-loopit-must-not-reach-claude",
    },
    encoding: "utf8",
    timeout: 120_000,
  });
  calls = fs.existsSync(record)
    ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call)
    : [];
}, 150_000);

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const output = () => `exit=${run.status} signal=${run.signal}\n${String(run.stdout ?? "").slice(-1500)}\n${String(run.stderr ?? "").slice(-1500)}`;

describe("make-video.mjs", () => {
  it("runs claude headless, non-interactive, with hooks kept and without the API key", () => {
    expect(calls.length, `make-video never invoked engine.claudeBin\n${output()}`).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.argv.includes("-p") || c.argv.includes("--print"), "claude was not run with -p").toBe(true);
      const i = c.argv.indexOf("--permission-prompts");
      expect(i, "claude argv lacks --permission-prompts").toBeGreaterThanOrEqual(0);
      expect(c.argv[i + 1], "--permission-prompts is not none").toBe("none");
      expect(c.argv, "claude was run with --safe-mode (drops the hooks)").not.toContain("--safe-mode");
      const m = c.argv.indexOf("--model");
      expect(m >= 0 ? c.argv[m + 1] : undefined, "claude did not get engine.model").toBe("test-model");
      expect(c.hasKey, "ANTHROPIC_API_KEY reached the claude process").toBe(false);
      expect(fs.realpathSync(c.cwd), "claude did not run in video.studioDir").toBe(fs.realpathSync(studio));
    }
  });

  it("a run that produced no video ends with a failed job file and leaves the draft without a _Video:_ line", () => {
    const jobFile = path.join(tmp, ".videos", `${DRAFT}-o2.job.json`);
    expect(fs.existsSync(jobFile), `no job file at .videos/${DRAFT}-o2.job.json\n${output()}`).toBe(true);
    const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
    expect(job.state, "the job is not marked failed").toBe("failed");
    expect(typeof job.error === "string" && job.error.length > 0, "a failed job carries no error").toBe(true);
    expect(fs.readFileSync(path.join(tmp, `${DRAFT}.md`), "utf8")).not.toMatch(/^_Video:_/im);
    expect(fs.existsSync(path.join(tmp, ".videos", `${DRAFT}-o2.mp4`))).toBe(false);
  });
});
