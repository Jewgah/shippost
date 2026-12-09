#!/usr/bin/env node
/**
 * replies-watch.mjs - catch new comments on a fresh post while replying still helps its reach.
 *
 * Usage (launchd com.<user>.shippost-replies, every 30 min; or by hand):
 *   node app/scripts/replies-watch.mjs            check, draft, notify
 *   node app/scripts/replies-watch.mjs --dry-run  say which posts would be checked, change nothing
 *   node app/scripts/replies-watch.mjs --now      ignore the quiet hours (a run by hand)
 *
 * For each of the author's native posts younger than 48 h (from <draftsDir>/.linkedin/stats.json), it
 * asks the local app to re-read the comments and draft a reply for each new one (POST /api/replies
 * {action: "load"}: the same thing as the Replies page's "Reload comments"). When comments arrived
 * since the last read, one notification says so and its click opens that post's Replies page.
 * NOTHING is posted here: a reply only goes out on the author's own two clicks in the app.
 *
 * It learns about a new post from the stats: when they are older than 6 h, or older than the last post
 * the app published, it starts a stats refresh (the same as the Stats page's button) and the next
 * round sees the post. That is how a post written by hand on LinkedIn gets watched too.
 *
 * Quiet: no post in the window, outside 08:00-23:00, or a LinkedIn post being published (its lock)
 * means no browser is started at all. A post with no new comment costs one headless read, no AI call.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'http://localhost:3030';
const WINDOW_MS = 48 * 3600 * 1000;
const dryRun = process.argv.includes('--dry-run');
const log = (...m) => console.log(new Date().toISOString(), 'replies-watch:', ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The posts worth watching: the author's own native posts, younger than the window. */
export function fresh(posts, now = Date.now()) {
  // The urn ends up in the notification's click command: only LinkedIn's own shape gets through.
  return (posts ?? []).filter((p) => p?.kind === 'native' && /^urn:li:activity:\d{10,25}$/.test(String(p.urn)) && now - Date.parse(p.date) >= 0 && now - Date.parse(p.date) < WINDOW_MS);
}
/** Comments that still need an answer and were not there at the last read. */
export function newComments(before, after) {
  const seen = new Set((before?.comments ?? []).map((c) => c.key));
  return (after?.comments ?? []).filter((c) => !c.mine && !c.answered && !seen.has(c.key));
}

/** Stats need a refresh: never fetched, older than 6 h, or older than the newest post the app published. */
export function statsStale(fetchedAt, postedAts, now = Date.now()) {
  const at = Date.parse(fetchedAt ?? '');
  if (!Number.isFinite(at) || now - at > 6 * 3600 * 1000) return true;
  return postedAts.some((p) => Date.parse(p) > at);
}

// ponytail: same server start and notification as post-next.mjs, copied (that file runs on import); share them if a third script needs them.
async function ensureServer(drafts) {
  try {
    await fetch(BASE, { signal: AbortSignal.timeout(5000) });
    return;
  } catch {
    /* down: start it */
  }
  log('dashboard down, starting it');
  const out = openSync(join(drafts, '.linkedin', 'scheduler-server.log'), 'a');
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
function notify(subtitle, message, url) {
  const r = spawnSync('terminal-notifier', ['-title', 'shippost', '-subtitle', subtitle, '-message', message, '-execute', `'${join(APP, 'scripts', 'open-dashboard.sh')}' '${url}'`, '-group', 'shippost-replies'], { stdio: 'ignore' });
  if (r.status !== 0) log(`notification not shown (terminal-notifier: ${r.error?.message ?? r.status})`);
}

async function main() {
  const cfg = JSON.parse(readFileSync(join(APP, '..', 'config.json'), 'utf8'));
  const drafts = (cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts').replace(/^~(?=\/|$)/, homedir());
  const q = join(drafts, '.linkedin');
  const hour = new Date().getHours();
  if (!process.argv.includes('--now') && (hour < 8 || hour >= 23)) return log('quiet hours (23:00-08:00), skipping');
  if (existsSync(join(q, '.lock'))) return log('a post is being published, skipping this round');
  let stats = {};
  try {
    stats = JSON.parse(readFileSync(join(q, 'stats.json'), 'utf8'));
  } catch {
    /* no stats yet */
  }
  const postedAts = [];
  try {
    for (const f of readdirSync(q)) {
      if (!f.endsWith('.json') || f.endsWith('.render.json') || f.startsWith('stats')) continue;
      try {
        const it = JSON.parse(readFileSync(join(q, f), 'utf8'));
        if (it.status === 'posted' && it.postedAt) postedAts.push(it.postedAt);
      } catch {
        /* unreadable item: skip */
      }
    }
  } catch {
    /* no queue yet */
  }
  const stale = statsStale(stats.fetchedAt, postedAts);
  const posts = fresh(stats.posts);
  if (dryRun) return log(`DRY RUN: stats ${stale ? 'would be refreshed' : 'are fresh'}; would check ${posts.map((p) => p.urn).join(', ') || 'no post'}`);
  if (!stale && !posts.length) return log('no post younger than 48 h, nothing to watch');

  await ensureServer(drafts);
  if (stale) {
    const r = await fetch(`${BASE}/api/stats`, { method: 'POST' }).catch(() => null);
    log(r?.ok ? 'stats refresh started, a new post is seen at the next round' : `stats refresh not started (${r?.status ?? 'no answer'})`);
    if (!posts.length) return;
    await sleep(90_000); // the stats run uses the same LinkedIn profile: let it finish before reading comments
  }
  for (const p of posts) {
    const url = `${BASE}/api/replies`;
    const before = (await (await fetch(`${url}?urn=${encodeURIComponent(p.urn)}`)).json()).thread;
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'load', urn: p.urn }), signal: AbortSignal.timeout(8 * 60 * 1000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      log(`${p.urn}: ${j.error ?? `HTTP ${r.status}`}`);
      continue;
    }
    const fresh_ = newComments(before, j.thread);
    log(`${p.urn}: ${fresh_.length} new comment(s)`);
    if (!fresh_.length) continue;
    const first = fresh_[0];
    notify(
      `${fresh_.length} new comment${fresh_.length > 1 ? 's' : ''}, replies drafted`,
      `${first.author}: ${String(first.text).replace(/\s+/g, ' ').slice(0, 110)}`,
      `${BASE}/replies?urn=${p.urn}`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((e) => {
    log('ERROR', e.message);
    process.exit(1);
  });
