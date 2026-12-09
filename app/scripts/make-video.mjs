#!/usr/bin/env node
/**
 * make-video.mjs - make ONE marketing-quality video for a draft option, headless.
 *
 * Usage (from the repo, normally spawned by POST /api/video {action: "make"}):
 *   node app/scripts/make-video.mjs --draft <id> --option <n>
 *
 * Runs a Claude Code session (engine.claudeBin, the local subscription login, never an API key) in
 * the marketing-studio checkout (video.studioDir) with the post, the brief agreed in the video chat
 * (<draftsDir>/.videos/<draft>-o<n>.brief.json, when there is one) and one job: render a 4:5 MP4 to
 * a path this script names. Progress and the outcome go to <draft>-o<n>.job.json, which the
 * dashboard polls. On success the MP4 becomes <draft>-o<n>.mp4, the option gets its `_Video:_` line,
 * and a queued or failed LinkedIn item for that option gets it as candidate 5. Nothing is posted.
 *
 * A subscription usage limit with a reset time ("resets 4:15pm") sets job.json "waiting" with
 * `retryAt` and the job keeps the lock until then, then retries (twice at most). When the job ends,
 * it starts the oldest "queued" job.json in .videos/ (an Approve made while it ran).
 *
 * Exit codes: 0 done · 1 failed (job.json says why) · 2 bad arguments · 3 another video job holds the lock.
 */
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STALE_MS = 15 * 60 * 1000;
const RUN_TIMEOUT_MS = 40 * 60 * 1000;
const DRAFT_ID_RE = /^\d{4}-\d{2}-\d{2}(_(\d{6}|(?=.{1,40}$)(?=.*[a-z])[a-z0-9]+(-[a-z0-9]+)*))?$/;

const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const log = (...m) => console.log(new Date().toISOString(), ...m);
function loadConfig() {
  const file = process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const draft = flag('--draft') ?? '';
const option = Number(flag('--option'));
if (!DRAFT_ID_RE.test(draft) || !Number.isInteger(option) || option < 1) {
  console.error('usage: make-video.mjs --draft <id> --option <n>');
  process.exit(2);
}

const cfg = loadConfig();
const DRAFTS = expandTilde(cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts');
const VIDEOS = join(DRAFTS, '.videos');
const base = join(VIDEOS, `${draft}-o${option}`);
const JOB = `${base}.job.json`;
const RENDER = `${base}.render.mp4`;
const FINAL = `${base}.mp4`;
const DRAFT_FILE = join(DRAFTS, `${draft}.md`);
const writeAtomic = (file, text) => {
  writeFileSync(file + '.tmp', text);
  renameSync(file + '.tmp', file);
};

// One video job at a time (one render saturates the machine). Same lock shape as linkedin-post.mjs.
const LOCK = join(VIDEOS, '.lock');
let beat;
function lock() {
  mkdirSync(VIDEOS, { recursive: true });
  try {
    if (Date.now() - statSync(LOCK).mtimeMs > STALE_MS) unlinkSync(LOCK);
  } catch {
    /* no lock */
  }
  try {
    writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
    beat = setInterval(() => {
      try {
        utimesSync(LOCK, new Date(), new Date());
      } catch {
        /* gone */
      }
    }, 60_000);
    beat.unref();
    return true;
  } catch {
    return false;
  }
}
function unlock() {
  clearInterval(beat);
  try {
    if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK);
  } catch {
    /* already gone */
  }
}

// The marketing-studio skill picked under "Generate media" (none = the default motion design video),
// written into job.json by the route; read before this job rewrites the file.
const KIND = (() => {
  try {
    const k = JSON.parse(readFileSync(JOB, 'utf8')).kind;
    return typeof k === 'string' && /^[a-z]+(-[a-z]+)*$/.test(k) ? k : undefined;
  } catch {
    return undefined;
  }
})();
let job = { draft, option, kind: KIND, state: 'running', phase: 'starting', startedAt: Date.now() };
function saveJob(patch) {
  job = { ...job, ...patch, updatedAt: Date.now() };
  writeAtomic(JOB, JSON.stringify(job, null, 2));
}

function notify(title, message) {
  const r = spawnSync('terminal-notifier', ['-title', 'shippost', '-subtitle', title, '-message', message, '-group', 'shippost-video'], { stdio: 'ignore' });
  if (r.status === 0) return;
  const q = (s) => JSON.stringify(String(s));
  spawnSync('osascript', ['-e', `display notification ${q(message)} with title "shippost" subtitle ${q(title)}`], { stdio: 'ignore' });
}

function jobPrompt(opt, brief) {
  const v = cfg.video ?? {};
  return [
    `Make ONE marketing-quality video for this LinkedIn post, with this repo's /marketing pipeline (marketing-studio skills, the Remotion studio, the "${v.brandId || 'default'}" brand kit). Real /marketing quality: designed scenes, product screens, kinetic type, pacing and music, not basic motion design.`,
    KIND ? `TYPE: a /${KIND} video. Follow this repo's skills/${KIND}/SKILL.md for its format and recipe, adapted to the hard requirements below (they win on any conflict, e.g. no paid voice).` : '',
    `POST TOPIC: ${opt.topic}\n\nPOST:\n${opt.companyPost}`,
    opt.visual ? `SUGGESTED VISUALS:\n${opt.visual}` : '',
    brief ? `AGREED BRIEF (follow it):\n${JSON.stringify(brief, null, 2)}` : 'No brief was agreed: pick the strongest concept yourself.',
    `Hard requirements:
- Output exactly one MP4, 1080x1350 (4:5), 20 to 60 s, hook in the first 2.5 s, CTA "${v.cta || ''}" on the end card.
- Write the final file to this exact absolute path: ${RENDER}
- Headless: never open a window, a browser, a preview server UI or Remotion Studio. Render from the CLI.
- No paid APIs (no ElevenLabs or other paid voice, no paid image or video generation): music and on-screen text only.
- Never post or upload anything anywhere. Never commit or push.
- Work only inside this repo and the output path above.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (r.error) return statSync(file).size > 0 ? null : 'the render is empty'; // no ffprobe: trust a non-empty file
  const [w, h] = String(r.stdout).trim().split(',').map(Number);
  return w > 0 && h > 0 ? null : `the render is not a playable video (${(r.stderr || '').trim().split('\n')[0] || 'no video stream'})`;
}

// Mirror of lib/linkedinQueue.ts attachVideo for the option's queued or failed item: candidate 5.
function attachToQueue(video) {
  const qdir = join(DRAFTS, '.linkedin');
  let names = [];
  try {
    names = readdirSync(qdir).filter((n) => /^[\w-]+\.json$/.test(n));
  } catch {
    return;
  }
  for (const n of names) {
    try {
      const item = JSON.parse(readFileSync(join(qdir, n), 'utf8'));
      if (item.draft !== draft || item.option !== option || !['queued', 'failed'].includes(item.status)) continue;
      const vdir = join(DRAFTS, '.visuals');
      mkdirSync(vdir, { recursive: true });
      const tmp = join(vdir, `${item.id}-v5.tmp.mp4`);
      copyFileSync(video, tmp);
      renameSync(tmp, join(vdir, `${item.id}-v5.mp4`));
      writeAtomic(join(qdir, n), JSON.stringify({ ...item, attachVideo: video }, null, 2));
      log(`attached to queue item ${item.id}`);
    } catch (e) {
      log(`queue item ${n} not updated: ${e.message}`);
    }
  }
}

function runClaude(prompt) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // the subscription login, never a metered key
  const argv = ['-p', prompt, ...(cfg.engine?.model ? ['--model', cfg.engine.model] : []), '--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--allowedTools', 'Bash Read Write Edit Glob Grep', '--output-format', 'stream-json', '--verbose'];
  return new Promise((res) => {
    let child;
    try {
      child = spawn(expandTilde(cfg.engine.claudeBin), argv, { cwd: expandTilde(cfg.video.studioDir), env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return res({ code: null, error: String(e.message) });
    }
    let buf = '';
    let stderr = '';
    let raw = ''; // stdout lines that are not stream-json events (a limit message can come as plain text)
    let lastWrite = 0;
    let result = '';
    const timer = setTimeout(() => {
      log('timed out, stopping claude');
      child.kill('SIGTERM');
    }, RUN_TIMEOUT_MS);
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          if (raw.length < 4000) raw += line + '\n';
          continue;
        }
        if (ev.type === 'result') result = String(ev.result ?? '');
        const text = ev.type === 'assistant' ? (ev.message?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join(' ') : '';
        if (text && Date.now() - lastWrite > 5000) {
          lastWrite = Date.now();
          saveJob({ phase: text.trim().split('\n').pop().slice(0, 160) });
        }
      }
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < 4000) stderr += d;
    });
    let done = false;
    const end = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      res(r);
    };
    child.on('error', (e) => end({ code: null, error: String(e.message) }));
    child.on('close', (code, signal) => end({ code, signal, stderr, result, raw: raw + buf }));
  });
}

async function main() {
  if (!lock()) {
    console.error('another video job is running');
    requeueSelf(); // a job.json the running job wrote (it carries a pid) is left alone
    process.exit(3);
  }
  try {
    return await run();
  } finally {
    unlock();
    await startNextQueued();
  }
}

// The route wrote this job.json "running" just before spawning; losing the lock race to another
// job would strand it as running, so it goes back to "queued" and that job's chain starts it.
function requeueSelf() {
  try {
    const cur = JSON.parse(readFileSync(JOB, 'utf8'));
    if (cur.state === 'running' && !cur.pid) writeAtomic(JOB, JSON.stringify({ draft, option, kind: cur.kind, state: 'queued', queuedAt: cur.startedAt ?? Date.now() }, null, 2));
  } catch {
    /* no job file */
  }
}

// When a job ends, the oldest queued job (an Approve while this one ran) starts, detached like the route does it.
async function startNextQueued() {
  try {
    const { oldestQueued } = await import('../lib/videoQueue.ts');
    const jobs = [];
    for (const n of readdirSync(VIDEOS)) {
      if (!n.endsWith('.job.json')) continue;
      try {
        jobs.push(JSON.parse(readFileSync(join(VIDEOS, n), 'utf8')));
      } catch {
        /* unreadable: skip */
      }
    }
    const next = oldestQueued(jobs);
    if (!next || !DRAFT_ID_RE.test(next.draft)) return;
    const nb = join(VIDEOS, `${next.draft}-o${next.option}`);
    writeAtomic(`${nb}.job.json`, JSON.stringify({ draft: next.draft, option: next.option, kind: next.kind, state: 'running', phase: 'starting', startedAt: Date.now() }, null, 2));
    const out = openSync(`${nb}.log`, 'a');
    spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', fileURLToPath(import.meta.url), '--draft', next.draft, '--option', String(next.option)], {
      cwd: ROOT,
      detached: true,
      env: process.env,
      stdio: ['ignore', out, out],
    }).unref();
    closeSync(out);
    log(`started the next queued video: ${next.draft} option ${next.option}`);
  } catch (e) {
    log(`the next queued video did not start: ${e?.message ?? e}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const fail = (error) => {
    saveJob({ state: 'failed', error, finishedAt: Date.now() });
    rmSync(RENDER, { force: true });
    log(`failed: ${error}`);
    notify('Video failed', error.slice(0, 180));
    return 1;
  };
  try {
    saveJob({ state: 'running', phase: 'starting', error: undefined, pid: process.pid });
    if (!cfg.video?.studioDir || !cfg.engine?.claudeBin) return fail('set video.studioDir and engine.claudeBin in config.json');
    const { parseDraft, setVideoLine } = await import('../lib/draftParser.ts');
    const opt = parseDraft(readFileSync(DRAFT_FILE, 'utf8')).options.find((o) => o.n === option);
    if (!opt) return fail(`no option ${option} in draft ${draft}`);
    let brief = null;
    try {
      brief = JSON.parse(readFileSync(`${base}.brief.json`, 'utf8'));
    } catch {
      /* no chat brief: claude picks the concept */
    }
    const { limitRetryAt } = await import('../lib/videoQueue.ts');
    for (let attempt = 0; ; attempt++) {
      rmSync(RENDER, { force: true });
      saveJob({ state: 'running', phase: 'Claude is building the video in marketing-studio', retryAt: undefined, error: undefined });
      const r = await runClaude(jobPrompt(opt, brief));
      log(`claude exited ${r.code ?? r.signal ?? r.error}`);
      if (existsSync(RENDER)) break;
      // The subscription's usage limit: every job would hit it, so this one keeps the lock (the
      // heartbeat runs on), waits for the announced reset and tries again, at most twice.
      const said = [r.result, r.stderr, r.raw].filter(Boolean).join('\n');
      const retryAt = r.signal ? null : limitRetryAt(said);
      if (retryAt && attempt < 2) {
        const limit = said.split('\n').find((l) => /limit/i.test(l))?.trim().slice(0, 300) || 'usage limit';
        const at = new Date(retryAt).toTimeString().slice(0, 5);
        saveJob({ state: 'waiting', retryAt, error: limit, phase: `usage limit, retries at ${at}` });
        log(`usage limit, waiting until ${new Date(retryAt).toISOString()}`);
        notify('Video waiting', `Usage limit, retries at ${at}`);
        await sleep(Math.max(0, retryAt - Date.now()));
        continue;
      }
      const why = r.error || (r.signal ? `stopped (${r.signal}, 40 min limit)` : (r.result || r.stderr || r.raw || '').trim().split('\n').pop() || `exit ${r.code}`);
      return fail(`no video was rendered: ${why.slice(0, 400)}`);
    }
    const bad = probe(RENDER);
    if (bad) return fail(bad);
    renameSync(RENDER, FINAL);
    // Re-read: the author may have edited the draft during the 15 minutes.
    writeAtomic(DRAFT_FILE, setVideoLine(readFileSync(DRAFT_FILE, 'utf8'), option, FINAL));
    attachToQueue(FINAL);
    saveJob({ state: 'done', phase: 'done', video: FINAL, finishedAt: Date.now() });
    log(`done: ${FINAL}`);
    notify('Video ready', `${opt.topic}: open the board to watch it`);
    return 0;
  } catch (e) {
    return fail(String(e?.message ?? e));
  }
}

main().then((code) => process.exit(code));
