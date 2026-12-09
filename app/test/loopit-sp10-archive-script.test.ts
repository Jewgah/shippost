import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Acceptance check (loopit SP-10): app/scripts/archive-drafts.mjs moves (never deletes) batch files
// older than 30 days from <draftsDir> into <draftsDir>/archive/. --dry-run only lists them.
// Never moved: the board, any *_top*.md list, recent-posts.md, a draft a queue item in status
// queued / posting / failed points to, a draft newer than 30 days. Age comes from the file name.
// Everything runs on a temp config + an fs.mkdtemp drafts folder, guarded before any spawn.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "..", "scripts", "archive-drafts.mjs");
const EM = "\u2014";
const DAY = 86_400_000;
const d = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

const batch = (topic: string) => `# LinkedIn drafts test batch\n\n## Option 1 ${EM} build-in-public ${EM} ${topic}   (8.5/10)\n**A. Company post**\nInvented text about ${topic}.\n\n_Why it works:_ test.\n\n---\n`;

let tmp: string;
beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp10-script-")));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Every file under dir (recursive) -> its content. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else out[r] = fs.readFileSync(path.join(dir, r), "utf8");
    }
  };
  walk("");
  return out;
}

function world(name: string) {
  const root = path.join(tmp, name);
  const draftsDir = path.join(root, "drafts");
  fs.mkdirSync(path.join(draftsDir, ".linkedin"), { recursive: true });
  const cfg = path.join(root, "config.json");
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      author: { name: "Test Author" },
      brand: { name: "TestBrand" },
      scrub: { clientNames: [] },
      output: { draftsDir, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      engine: { claudeBin: "/usr/bin/false" },
      app: {},
    })
  );
  return { root, draftsDir, cfg };
}

/** Safety guard: never run the script on anything outside this test's mkdtemp folder. */
function guard(draftsDir: string, cfg: string) {
  const real = fs.realpathSync(draftsDir);
  expect(real.startsWith(tmp + path.sep), `GUARD: drafts dir ${real} is not under the temp folder`).toBe(true);
  expect(real.includes(`${path.sep}Projects${path.sep}shippost${path.sep}drafts`)).toBe(false);
  expect(real.includes(`${path.sep}.shippost`)).toBe(false);
  const parsed = JSON.parse(fs.readFileSync(cfg, "utf8"));
  expect(fs.realpathSync(parsed.output.draftsDir)).toBe(real);
}

function run(draftsDir: string, cfg: string, args: string[] = []) {
  guard(draftsDir, cfg);
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    env: { PATH: process.env.PATH ?? "", HOME: path.dirname(cfg), SHIPPOST_CONFIG: cfg } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: 30_000,
  });
}

const item = (id: string, draft: string, status: string) => ({
  id,
  draft,
  option: 1,
  topic: "t",
  pillar: "build-in-public",
  mode: "personal",
  text: "Invented post text",
  repost: "",
  status,
  createdAt: new Date(Date.now() - 40 * DAY).toISOString(),
});

describe("archive-drafts script", () => {
  it("dry-run lists, a real run moves exactly the old unprotected batches, a second run changes nothing", () => {
    const { draftsDir, cfg } = world("main");
    const w = (f: string, body: string) => {
      fs.mkdirSync(path.dirname(path.join(draftsDir, f)), { recursive: true });
      fs.writeFileSync(path.join(draftsDir, f), body);
    };
    const board = `${d(70)}_top`;
    const toMove = [
      `${d(40)}_101500.md`, // timestamped run
      `${d(90)}.md`, // legacy one-per-day id
      `${d(35)}_stemsplit.md`, // product-scoped run
      `${d(60)}_090000.md`, // a POSTED item points to it: posted is not a reason to keep it
      `${d(45)}_080000.md`, // mtime is fresh (an edit touched it): age comes from the name
      `${d(50)}_131313.md`, // no queue item at all
    ];
    const toKeep = [
      `${board}.md`, // the board (named by .board)
      `${d(80)}_top5.md`, // another *_top*.md list, also a valid-looking id
      `${d(55)}_111111.md`, // queued item
      `${d(56)}_121212.md`, // posting item
      `${d(57)}_141414.md`, // failed item
      `${d(27)}_090000.md`, // newer than 30 days
      `${d(20)}_151515.md`, // newer than 30 days with an OLD mtime: age comes from the name
      `${d(5)}.md`,
      "recent-posts.md",
      "voice-sample.md",
      `hn-${d(60)}.md`, // feed scan file, not a batch
    ];
    for (const f of [...toMove, ...toKeep]) w(f, batch(f));
    w(".board", `${board}\n`);
    w(".picks.jsonl", "{}\n");
    // Media keyed on draft ids stay where they are.
    w(`.visuals/${d(40)}_101500-o1.png`, "png bytes");
    w(`.videos/${d(60)}_090000-o1.mp4`, "mp4 bytes");
    w(`x/${d(60)}.md`, batch("x channel draft"));
    const q = (o: ReturnType<typeof item>) => w(`.linkedin/${o.id}.json`, JSON.stringify(o));
    q(item("qposted", `${d(60)}_090000`, "posted"));
    q(item("qqueued", `${d(55)}_111111`, "queued"));
    q(item("qposting", `${d(56)}_121212`, "posting"));
    q(item("qfailed", `${d(57)}_141414`, "failed"));
    w(`.linkedin/qposted.render.json`, "{}");
    const old = new Date(Date.now() - 200 * DAY);
    fs.utimesSync(path.join(draftsDir, `${d(20)}_151515.md`), old, old);
    fs.utimesSync(path.join(draftsDir, `${d(45)}_080000.md`), new Date(), new Date());

    const before = snapshot(draftsDir);

    // --dry-run: lists every file it would move, moves nothing.
    const dry = run(draftsDir, cfg, ["--dry-run"]);
    expect(dry.status, `ARCHIVE-DRYRUN: the script must exit 0 on --dry-run (stderr: ${String(dry.stderr).slice(0, 300)})`).toBe(0);
    for (const f of toMove) expect(dry.stdout, `ARCHIVE-DRYRUN: --dry-run output must list ${f}`).toContain(f.replace(/\.md$/, ""));
    expect(snapshot(draftsDir), "ARCHIVE-DRYRUN: --dry-run must not move or change any file").toEqual(before);

    // Real run.
    const real = run(draftsDir, cfg);
    expect(real.status, `ARCHIVE-MOVE: the script must exit 0 (stderr: ${String(real.stderr).slice(0, 300)})`).toBe(0);
    const after = snapshot(draftsDir);
    const expected: Record<string, string> = {};
    for (const [k, v] of Object.entries(before)) {
      const base = path.basename(k);
      expected[toMove.includes(k) ? path.join("archive", base) : k] = v;
    }
    for (const f of toMove) {
      expect(fs.existsSync(path.join(draftsDir, f)), `ARCHIVE-MOVE: ${f} should have left the drafts folder`).toBe(false);
      expect(after[path.join("archive", f)], `ARCHIVE-MOVE: ${f} should be in archive/ with its content unchanged`).toBe(before[f]);
    }
    for (const f of toKeep) expect(after[f], `ARCHIVE-KEEP: ${f} must stay in the drafts folder untouched`).toBe(before[f]);
    expect(after, "ARCHIVE-MOVE: only the old unprotected batches move; nothing else is moved, changed or deleted").toEqual(expected);

    // Second run: nothing new to move, nothing changes.
    const again = run(draftsDir, cfg);
    expect(again.status, "ARCHIVE-AGAIN: a second run must exit 0").toBe(0);
    expect(snapshot(draftsDir), "ARCHIVE-AGAIN: a second run must change nothing").toEqual(after);
  });

  it("never overwrites a file already in archive/ (same name): both copies survive", () => {
    const { draftsDir, cfg } = world("collide");
    const name = `${d(40)}_101500.md`;
    const other = `${d(41)}_101500.md`;
    fs.mkdirSync(path.join(draftsDir, "archive"), { recursive: true });
    fs.writeFileSync(path.join(draftsDir, "archive", name), "ARCHIVED COPY of the batch");
    fs.writeFileSync(path.join(draftsDir, name), "ROOT COPY of the batch");
    fs.writeFileSync(path.join(draftsDir, other), batch("no collision"));
    fs.writeFileSync(path.join(draftsDir, "recent-posts.md"), "recent");

    const r = run(draftsDir, cfg);
    expect(r.status, `ARCHIVE-COLLIDE: the script must exit 0 (stderr: ${String(r.stderr).slice(0, 300)})`).toBe(0);
    const after = snapshot(draftsDir);
    expect(after[path.join("archive", name)], "ARCHIVE-COLLIDE: the file already in archive/ must never be overwritten").toBe("ARCHIVED COPY of the batch");
    expect(Object.values(after).filter((v) => v === "ROOT COPY of the batch").length, "ARCHIVE-COLLIDE: the colliding drafts-folder file must survive (left in place or archived under another name)").toBe(1);
    expect(after[path.join("archive", other)], "ARCHIVE-COLLIDE: a non-colliding old batch still moves in the same run").toBe(batch("no collision"));
    expect(Object.keys(after).length, "ARCHIVE-COLLIDE: no file may be lost").toBe(4);
  });
});
