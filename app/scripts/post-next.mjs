#!/usr/bin/env node
/**
 * post-next.mjs - the scheduler's one step (launchd, Tue + Thu 9:00). Posts ONLY a top-list item Jordan
 * approved in the dashboard (company post + personal repost + comments, via the app's own queue and
 * runner); with nothing approved it posts nothing and sends a notification asking about the next pick.
 *
 *   node app/scripts/post-next.mjs            post now
 *   node app/scripts/post-next.mjs --dry-run  say what would go out, change nothing
 *   node app/scripts/post-next.mjs --remind   start the dashboard if down, then a notification that opens it
 *
 * The top list is the newest draft whose id ends in `_top` / `_top<N>`; its options are in rank order.
 * Goes through the dashboard API (starting `npm run dev` if it is down) so asset choice, comment cards
 * and pick recording stay in one place (app/api/linkedin/route.ts).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quickLine } from './stats-insights.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(APP, '..');
const BASE = 'http://localhost:3030';
const dryRun = process.argv.includes('--dry-run');
const log = (...m) => console.log(new Date().toISOString(), ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cfg = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const DRAFTS = (cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts').replace(/^~(?=\/|$)/, homedir());

// Same-origin header: the API refuses cross-site writes (lib/guard.ts) and a script sends none.
const api = async (method, body) => {
  const r = await fetch(`${BASE}/api/linkedin`, {
    method,
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} /api/linkedin ${r.status}: ${j.error ?? '?'}`);
  return j;
};

async function ensureServer() {
  try {
    await fetch(BASE, { signal: AbortSignal.timeout(5000) });
    return;
  } catch {
    /* down: start it */
  }
  log('dashboard down, starting it');
  const out = openSync(join(DRAFTS, '.linkedin', 'scheduler-server.log'), 'a');
  spawn('npm', ['run', 'dev'], { cwd: APP, detached: true, stdio: ['ignore', out, out] }).unref();
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      /* not yet */
    }
  }
  throw new Error('dashboard did not come up in 3 min');
}

// Sections A/B/C of one option, as the dashboard's post panel would fill them.
function sections(block) {
  const grab = (re) => (block.match(re)?.[1] ?? '').trim();
  return {
    text: grab(/\*\*A\. Company post\*\*\n([\s\S]*?)(?=\n\*\*[BCD]\.|\n_Why)/),
    repost: grab(/\*\*B\.[^\n]*\*\*\n([\s\S]*?)(?=\n\*\*[CD]\.|\n_Why)/),
    comment: grab(/\*\*C\. First comment\*\*\n([\s\S]*?)(?=\n\*\*D\.|\n_Why)/),
  };
}

function topList() {
  const id = readdirSync(DRAFTS).filter((f) => /_top\d*\.md$/.test(f)).sort().pop()?.slice(0, -3);
  if (!id) throw new Error('no top list (a *_top<N>.md draft) in ' + DRAFTS);
  const md = readFileSync(join(DRAFTS, `${id}.md`), 'utf8');
  const options = md
    .split(/\n(?=## )/)
    .map((b) => ({ n: Number(b.match(/^## (?:⭐ )?Option (\d+)/)?.[1]), block: b }))
    .filter((o) => o.n);
  return { id, options };
}

// Options Jordan removed from the board as irrelevant (the app's reject log): never posted, never asked about.
function removed(id) {
  try {
    return readFileSync(join(DRAFTS, '.rejects.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.date === id)
      .map((e) => e.option);
  } catch {
    return []; // no log yet
  }
}

const posted = (items, id, n) => items.some((i) => i.draft === id && i.option === n && i.status === 'posted');
const pendingItem = (items, id, n) => items.find((i) => i.draft === id && i.option === n && (i.status === 'queued' || i.status === 'failed'));

// A macOS notification; clicking it opens shippost on that post (terminal-notifier, Homebrew).
function notify(subtitle, message, url) {
  const r = spawnSync('terminal-notifier', ['-title', 'shippost', '-subtitle', subtitle, '-message', message, '-execute', `'${join(APP, 'scripts', 'open-dashboard.sh')}' '${url}'`, '-group', 'shippost-linkedin'], { stdio: 'ignore' });
  if (r.status !== 0) log(`notification not shown (terminal-notifier: ${r.error?.message ?? r.status})`);
}

// Fresh LinkedIn numbers before each slot: the next drafts read them (harvest) and the reminder
// shows the quick line. Best effort, sequential, so it never holds the browser profile while posting.
function refreshStats() {
  const r = spawnSync(process.execPath, [join(APP, 'scripts', 'linkedin-stats.mjs')], { encoding: 'utf8', timeout: 180_000 });
  log(r.status === 0 ? r.stdout.trim() : `stats not refreshed (exit ${r.status}): ${(r.stderr || '').trim().split('\n')[0]}`);
  try {
    return JSON.parse(readFileSync(join(DRAFTS, '.linkedin', 'stats.json'), 'utf8')).analysis;
  } catch {
    return null;
  }
}

async function main() {
  await ensureServer();
  const stats = dryRun ? null : refreshStats();
  // Jordan, 2026-12-07: a nudge every 3 days (launchd com.jordanperez.shippost-remind) back to the app.
  if (process.argv.includes('--remind')) {
    if (!stats) return notify('Time to check your posts', 'Open shippost: approve, remove or post a pick.', BASE);
    return notify('How your posts are doing', `${quickLine(stats)} Open the stats.`, `${BASE}/stats`);
  }
  const top = topList();
  let { items } = await api('GET');
  const gone = removed(top.id);
  const next = top.options.filter((o) => !posted(items, top.id, o.n) && !gone.includes(o.n));
  if (!next.length) return notify('Top list is empty', 'Every pick is posted. Refill it with /shippost.', BASE);
  // Jordan, 2026-12-06: "nothing should automatically post without my approval". Only an item he
  // approved in the dashboard goes out; otherwise the slot only asks him.
  const approved = next.map((o) => pendingItem(items, top.id, o.n)).find((i) => i?.approved);
  if (!approved) {
    const o = next[0];
    const hook = sections(o.block).text.split('\n')[0];
    log(`nothing approved: asking about #${o.n}`);
    if (!dryRun) notify('Next LinkedIn post needs your OK', hook, `${BASE}/?pick=${o.n}`);
    return;
  }
  if (dryRun) return log(`DRY RUN: would post approved ${approved.id}`);

  if (approved.status === 'failed') await api('POST', { action: 'requeue', id: approved.id });
  await api('POST', { action: 'trigger', id: approved.id, image: 'auto' });
  log(`posting approved ${approved.id}`);

  // The runner notifies the outcome itself. Here: only the case it cannot handle, a run that died
  // after the post went out (status posted with an error, lock released): delete it in a fresh browser.
  let done = null;
  for (let i = 0; i < 120 && !done; i++) {
    await sleep(10000);
    ({ items } = await api('GET'));
    const it = items.find((x) => x.id === approved.id);
    if (it && it.status !== 'posting' && !existsSync(join(DRAFTS, '.linkedin', '.lock'))) done = it;
  }
  if (!done) return log('still running after 20 min, check the queue panel');
  if (done.status === 'posted' && done.error && !/ROLLBACK FAILED/.test(done.error)) {
    log(`posted ${done.id} but unfinished (${done.error.split('\n')[0]}): deleting it`);
    spawnSync(process.execPath, [join(APP, 'scripts', 'linkedin-post.mjs'), '--rollback', done.id], { stdio: 'inherit' });
  }
  log(`run over: ${done.id} is ${done.status}`);
}

main().catch((e) => {
  log('ERROR', e.message);
  process.exit(1);
});
