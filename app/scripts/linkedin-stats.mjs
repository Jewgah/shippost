#!/usr/bin/env node
/**
 * Read the author's own LinkedIn post stats (impressions, reactions, comments, reposts) from their
 * activity page, headless, with the same logged-in profile the poster uses. Writes, in
 * <draftsDir>/.linkedin/:
 *   stats.json         { fetchedAt, posts, analysis }   (the dashboard's /stats page)
 *   stats.md           the harvest section the drafting engine reads (what worked, what to do)
 *   stats-history.jsonl one summary line per run (the trend)
 *   stats.err          the last failure, removed on success
 * Exit 0 ok, 1 failed, 3 logged out (run `npm run linkedin -- --login` once).
 *
 * DOM measured 2026-12-09 (LinkedIn's obfuscated SDUI build, class names are useless): each own post
 * holds exactly one a[href*="/analytics/post-summary/urn:li:activity:N"]; its text box is the first
 * [data-testid="expandable-text-box"] (a second one = the post shares another post); the 4 lines
 * before "N impressions" are reactions, comments, reposts, sends, a zero showing as a zero-width space.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyze, quickLine, toMarkdown } from './stats-insights.mjs';
import { readScoreCheck, scoreCheckLines } from './score-check.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROFILE_DIR = join(homedir(), '.shippost', 'linkedin-profile');
const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
// Read per call (not at import) so a caller that sets SHIPPOST_CONFIG after importing still gets its own folder.
const drafts = () => {
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json'), 'utf8'));
  } catch {
    /* defaults */
  }
  return expandTilde(cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts');
};
const log = (...m) => console.log(new Date().toISOString(), ...m);
const fail = (msg, code = 1) => {
  mkdirSync(join(drafts(), '.linkedin'), { recursive: true });
  writeFileSync(join(drafts(), '.linkedin', 'stats.err'), `${new Date().toISOString()} ${msg}\n`);
  console.error(msg);
  process.exit(code);
};

// A LinkedIn activity id carries its creation time in the top bits (ms since epoch, id >> 22).
export const urnDate = (id) => new Date(Number(BigInt(id) >> 22n)).toISOString();

async function scrape() {
  const { chromium } = await import('playwright').catch(() => fail('playwright is not installed: run npm install in app/'));
  mkdirSync(PROFILE_DIR, { recursive: true });
  const ctx = await chromium
    .launchPersistentContext(PROFILE_DIR, { headless: true, channel: 'chromium', viewport: { width: 1280, height: 900 } })
    .catch((e) => fail(`could not start chromium (a post going out right now holds the profile?): ${String(e?.message ?? e).split('\n')[0]}`));
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto('https://www.linkedin.com/in/me/recent-activity/all/', { waitUntil: 'domcontentloaded', timeout: 90_000 });
    if (/\/(login|checkpoint|uas|authwall|signup)(\/|\?|#|$)/.test(page.url())) fail('logged out of LinkedIn: run `npm run linkedin -- --login` in app/ once', 3);
    await page.waitForSelector('a[href*="/analytics/post-summary/"]', { timeout: 45_000 }).catch(() => fail('no post analytics links found on the activity page (layout changed?)'));
    // ~6 scrolls load roughly the last 20 to 25 activity items.
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 4000);
      await page.waitForTimeout(1500);
    }
    return await page.evaluate(() => {
      const SEL = 'a[href*="/analytics/post-summary/"]';
      const num = (s) => (/^[\d,]+$/.test((s ?? '').trim()) ? Number(s.trim().replace(/,/g, '')) : 0);
      const out = [];
      const seen = new Set();
      for (const a of document.querySelectorAll(SEL)) {
        const id = (a.href.match(/activity:(\d+)/) ?? [])[1];
        if (!id || seen.has(id)) continue;
        seen.add(id);
        let box = a;
        while (box.parentElement && box.parentElement.querySelectorAll(SEL).length === 1) box = box.parentElement;
        const lines = box.innerText.split('\n').filter((l) => l !== '');
        const at = lines.findIndex((l) => /^[\d,]+ impressions?$/.test(l.trim()));
        if (at < 4) continue;
        const [reactions, comments, reposts] = lines.slice(at - 4, at - 1).map(num);
        const texts = box.querySelectorAll('[data-testid="expandable-text-box"]');
        out.push({
          id,
          text: (texts[0]?.innerText ?? '').replace(/\n?…\s*more$/, '').trim(),
          kind: texts.length > 1 ? 'share' : 'native',
          // The shared post (a company page's) carries the voice, hashtags and link lines of a share.
          ...(texts.length > 1 ? { sharedText: (texts[1].innerText ?? '').replace(/\n?…\s*more$/, '').trim() } : {}),
          impressions: num(lines[at].split(' ')[0]),
          reactions,
          comments,
          reposts,
        });
      }
      return out;
    });
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Writes stats.json, stats.md (with the Score check lines), the history line; never touches LinkedIn. */
export function writeStats(posts, fetchedAt) {
  const DRAFTS = drafts();
  const DIR = join(DRAFTS, '.linkedin');
  const analysis = analyze(posts);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(join(DIR, 'stats.json'), JSON.stringify({ fetchedAt, posts, analysis }, null, 2));
  // The scorer's blind spots go into the harvest so the generator scores an over-rated pillar lower.
  writeFileSync(join(DIR, 'stats.md'), `${[toMarkdown(analysis, fetchedAt), ...scoreCheckLines(readScoreCheck(DRAFTS, posts))].join('\n')}\n`);
  appendFileSync(join(DIR, 'stats-history.jsonl'), `${JSON.stringify({ fetchedAt, ...analysis.summary })}\n`);
  rmSync(join(DIR, 'stats.err'), { force: true });
  return { analysis };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const raw = await scrape();
  if (!raw.length) fail('found 0 own posts with impressions on the activity page');
  const posts = raw.map(({ id, ...p }) => ({ urn: `urn:li:activity:${id}`, date: urnDate(id), ...p }));
  const { analysis } = writeStats(posts, new Date().toISOString());
  log(`stats: ${posts.length} posts. ${quickLine(analysis)}`);
}
