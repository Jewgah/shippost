import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDraft } from "@/lib/draftParser";
import { cleanChatReply, extractBrief, setVideoLine } from "@/lib/videoJob";

const opt = (n: number, star = false, extra = "") => `## ${star ? "⭐ " : ""}Option ${n} - build-in-public - topic ${n}   (8.0/10)
${extra}**A. Company post**
Video: this sentence is part of post ${n}.

**B. Repost caption**
Caption ${n}.

_Why it works:_ reason ${n}.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---`;
const MD = [`# LinkedIn drafts - 2026-12-06`, `_Video:_ /batch.mp4`, "", opt(1, true), opt(2, false, "_Video:_ /old.mp4\n"), opt(3), "", "Pillars used: x"].join("\n");
const content = (md: string) => md.split("\n").filter((l) => l.trim() && !/^_Video:_/.test(l));

describe("setVideoLine", () => {
  for (const n of [1, 2, 3]) {
    it(`points option ${n} at the new video and leaves the rest alone`, () => {
      const before = parseDraft(MD);
      const out = setVideoLine(MD, n, "/v/new.mp4");
      const after = parseDraft(out);
      expect(content(out)).toEqual(content(MD));
      const block = out.split(/\n(?=## )/).find((b) => b.includes(`Option ${n} `))!;
      expect(block.match(/^_Video:_/gm)).toHaveLength(1);
      for (const o of after.options) {
        const b = before.options.find((x) => x.n === o.n)!;
        expect(o.video).toBe(o.n === n ? "/v/new.mp4" : b.video);
        expect([o.companyPost, o.repostCaption, o.why, o.visual]).toEqual([b.companyPost, b.repostCaption, b.why, b.visual]);
      }
      expect(after.video).toBe("/batch.mp4");
      expect(setVideoLine(out, n, "/v/new.mp4")).toBe(out);
    });
  }
  it("keeps CRLF line endings and throws on an unknown option", () => {
    const crlf = MD.replace(/\n/g, "\r\n");
    expect(setVideoLine(crlf, 3, "/x.mp4")).not.toMatch(/[^\r]\n/);
    expect(() => setVideoLine(MD, 9, "/x.mp4")).toThrow();
  });
});

describe("extractBrief", () => {
  it("takes the last brief block and ignores other fences", () => {
    const reply = 'a\n```brief\n{"v":1}\n```\nb\n```brief\n{"v":2}\n```\n```json\n{"v":3}\n```';
    expect(extractBrief(reply)).toEqual({ v: 2 });
    expect(extractBrief('```json\n{"v":3}\n```')).toBeNull();
    expect(extractBrief("")).toBeNull();
    expect(extractBrief("```brief\nnot json\n```")).toBeNull();
  });
});

describe("cleanChatReply", () => {
  it("drops the terminal-only tail and the banned glyphs, keeps the reply and its brief", () => {
    const body = 'Three concepts.\n\nI recommend B.\n\n```brief\n{"concept":"B"}\n```\n\nWhich hook do you prefer?';
    const leaked = `${body.replace("I recommend B.", "I recommend B \u2014 it hits \u2192 fast.")}\n\n_Handled directly, no agents dispatched._\n\n---\n\n**Your move**\n1. Décision: pick A or B (quand tu veux)`;
    const out = cleanChatReply(leaked);
    expect(out).toBe(body.replace("I recommend B.", "I recommend B - it hits to fast."));
    expect(extractBrief(out)).toEqual({ concept: "B" });
    expect(cleanChatReply(`${body}\n\n## À toi\n1. x\n\n_Handled directly, no agents dispatched._`)).toBe(body);
    expect(cleanChatReply(body)).toBe(body);
    // Seen live: the dispatch line in the middle, right above the brief fence.
    const mid = 'Going with the hybrid.\n\n_Handled directly, no agents dispatched._\n\n```brief\n{"concept":"hybrid"}\n```';
    const midOut = cleanChatReply(mid);
    expect(midOut).toBe('Going with the hybrid.\n\n```brief\n{"concept":"hybrid"}\n```');
    expect(extractBrief(midOut)).toEqual({ concept: "hybrid" });
    expect(cleanChatReply("Your move matters here: pick a hook.")).toBe("Your move matters here: pick a hook.");
  });
});

describe("the video job script", () => {
  it("fails cleanly when claude renders nothing, without the API key and without touching the draft", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mkvid-"));
    const drafts = path.join(tmp, "drafts");
    fs.mkdirSync(drafts);
    fs.writeFileSync(path.join(drafts, "2026-12-06.md"), MD);
    const argsFile = path.join(tmp, "argv.json");
    // A fake claude: records how it was called, renders nothing. No real model is ever started.
    const fake = path.join(tmp, "claude");
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node\nrequire("fs").writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify({argv: process.argv.slice(2), key: "ANTHROPIC_API_KEY" in process.env, cwd: process.cwd()}));\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ output: { draftsDir: drafts }, video: { studioDir: tmp }, engine: { claudeBin: fake, model: "m1" } }));
    // Stub notifiers first on PATH: a test run must never pop a real macOS notification.
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    for (const n of ["terminal-notifier", "osascript"]) fs.writeFileSync(path.join(bin, n), `#!/bin/sh\necho ${n} "$@" >> ${JSON.stringify(path.join(tmp, "notified"))}\n`, { mode: 0o755 });
    const script = path.join(__dirname, "..", "scripts", ["make", "video.mjs"].join("-"));
    const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, "--draft", "2026-12-06", "--option", "2"], {
      env: { ...process.env, SHIPPOST_CONFIG: path.join(tmp, "config.json"), ANTHROPIC_API_KEY: "sk-test", PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
      timeout: 60_000,
    });
    expect(r.status).toBe(1);
    const seen = JSON.parse(fs.readFileSync(argsFile, "utf8"));
    expect(seen.key).toBe(false);
    expect(fs.realpathSync(seen.cwd)).toBe(fs.realpathSync(tmp));
    expect(seen.argv).toContain("-p");
    expect(seen.argv).not.toContain("--safe-mode");
    expect(seen.argv.join(" ")).toContain("--permission-prompts none");
    expect(seen.argv[seen.argv.indexOf("--model") + 1]).toBe("m1");
    const job = JSON.parse(fs.readFileSync(path.join(drafts, ".videos", "2026-12-06-o2.job.json"), "utf8"));
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/no video/);
    expect(fs.readFileSync(path.join(drafts, "2026-12-06.md"), "utf8")).toBe(MD);
    expect(fs.existsSync(path.join(drafts, ".videos", "2026-12-06-o2.mp4"))).toBe(false);
    expect(fs.existsSync(path.join(drafts, ".videos", ".lock"))).toBe(false);
    expect(fs.readFileSync(path.join(tmp, "notified"), "utf8")).toMatch(/^terminal-notifier .*Video failed/);
  }, 70_000);

  const ffmpeg = spawnSync("sh", ["-c", "command -v ffmpeg"], { encoding: "utf8" }).stdout.trim();
  it.skipIf(!ffmpeg)("on a render: keeps the mp4, writes the option's _Video:_ line, attaches it to the queued item, notifies", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mkvid-"));
    const drafts = path.join(tmp, "drafts");
    fs.mkdirSync(path.join(drafts, ".linkedin"), { recursive: true });
    fs.writeFileSync(path.join(drafts, "2026-12-06.md"), MD);
    const item = { id: "q1", draft: "2026-12-06", option: 3, status: "queued" };
    fs.writeFileSync(path.join(drafts, ".linkedin", "q1.json"), JSON.stringify(item));
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    // Fake claude: renders a 1 s 1080x1350 clip to the path the prompt names. Fake notifier: logs.
    fs.writeFileSync(
      path.join(bin, "claude"),
      `#!/usr/bin/env node\nconst out = /exact absolute path: (\\S+)/.exec(process.argv.join(" "))[1];\nrequire("child_process").execFileSync(${JSON.stringify(ffmpeg)}, ["-v","error","-f","lavfi","-i","color=c=blue:s=1080x1350:d=1","-pix_fmt","yuv420p",out]);\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(path.join(bin, "terminal-notifier"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(path.join(tmp, "notified"))}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ output: { draftsDir: drafts }, video: { studioDir: tmp }, engine: { claudeBin: path.join(bin, "claude") } }));
    const script = path.join(__dirname, "..", "scripts", ["make", "video.mjs"].join("-"));
    const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, "--draft", "2026-12-06", "--option", "3"], {
      env: { ...process.env, SHIPPOST_CONFIG: path.join(tmp, "config.json"), PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
      timeout: 60_000,
    });
    expect(r.status, String(r.stdout) + String(r.stderr)).toBe(0);
    const mp4 = path.join(drafts, ".videos", "2026-12-06-o3.mp4");
    expect(fs.existsSync(mp4)).toBe(true);
    expect(fs.existsSync(path.join(drafts, ".videos", "2026-12-06-o3.render.mp4"))).toBe(false);
    const md = fs.readFileSync(path.join(drafts, "2026-12-06.md"), "utf8");
    expect(md).toBe(setVideoLine(MD, 3, mp4));
    expect(JSON.parse(fs.readFileSync(path.join(drafts, ".videos", "2026-12-06-o3.job.json"), "utf8"))).toMatchObject({ state: "done", video: mp4 });
    expect(fs.statSync(path.join(drafts, ".visuals", "q1-v5.mp4")).size).toBe(fs.statSync(mp4).size);
    expect(JSON.parse(fs.readFileSync(path.join(drafts, ".linkedin", "q1.json"), "utf8")).attachVideo).toBe(mp4);
    expect(fs.readFileSync(path.join(tmp, "notified"), "utf8")).toMatch(/Video ready/);
  }, 70_000);
});
