#!/usr/bin/env node
/**
 * make-cards.mjs - build the comment-card GIFs of config `commentCards` into <draftsDir>/.cards/<id>.gif.
 *
 * Usage (from app/): node scripts/make-cards.mjs [id ...]      (no id = every card with a source below)
 *
 * One ffmpeg palette pass per source: 10 fps, at most 6 s, 600 px wide (480 for a tall source), so
 * each GIF stays well under 3 MB (the last card LinkedIn took in a comment, 2026-10-23, was 1.2 MB).
 * A source is a GIF, a video slice, an existing GIF copied as is, or a page recorded in headless
 * Chromium (Playwright `recordVideo`, slow scroll, never a window). Re-runnable: it overwrites.
 * Sources live outside the repo (marketing-studio, the drafts folder); the output is never committed.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const cfg = JSON.parse(readFileSync(process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json'), 'utf8'));
const drafts = expandTilde(cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts');
const studio = expandTilde(cfg.video?.studioDir ?? '');
const OUT = join(drafts, '.cards');
const MAX_BYTES = 3 * 1024 * 1024;

const cards = Array.isArray(cfg.commentCards) ? cfg.commentCards : [];
const urlOf = (id) => cards.find((c) => c.id === id)?.url ?? '';

// Where each card's motion comes from. A card without an entry here gets its GIF by hand.
const SOURCES = {
  hakolkal: { copy: () => join(drafts, '.visuals', '2026-10-13_113122-o5-5cf027-card-post.gif') },
  snapstems: { input: () => join(studio, 'out', 'snapstems', 'og.gif'), start: 0, dur: 6, width: 600 },
  hostaluego: { input: () => join(studio, 'out', 'hostaluego', 'og.gif'), start: 0, dur: 6, width: 600 },
  // Brand cards in the same AnimatedOG style as the two above (Jordan, 2026-12-06: the ad slice and
  // the page recording were the wrong look). Rendered with `npx remotion render AnimatedOG` in each
  // studio (`--codec=gif --every-nth-frame=2`, heroImage/loopSequence null, loopFrames 1); Infinify's
  // brand lives in the sibling marketing-studio-infinify checkout. Props used:
  //   brollwise: tagline "Talk to the camera. Get a finished clip.", cta "12 free credits to start"
  //   infinify:  tagline "Find the hours your team loses to manual work.", cta "Book the AI diagnostic"
  brollwise: { input: () => join(studio, 'out', 'brollwise', 'og.gif'), start: 0, dur: 6, width: 600 },
  infinify: { input: () => join(studio, '..', 'marketing-studio-infinify', 'out', 'infinify', 'og.gif'), start: 0, dur: 6, width: 600 },
};

function ffmpegGif(input, out, { start = 0, dur = 6, width = 600, colors = 128, fps = 10 }) {
  const vf = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(start), '-t', String(dur), '-i', input, '-vf', vf, '-loop', '0', out], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`ffmpeg failed on ${input}`);
}

async function recordPage(url, seconds) {
  const { chromium } = await import('playwright');
  const dir = mkdtempSync(join(tmpdir(), 'shippost-card-'));
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 750 }, recordVideo: { dir, size: { width: 1200, height: 750 } } });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 }).catch(() => page.waitForTimeout(3_000));
    await page.waitForTimeout(1_500);
    // A slow scroll down the page, about 2 screens over the recording.
    const steps = seconds * 10;
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(0, 12);
      await page.waitForTimeout(100);
    }
    await ctx.close(); // flushes the video
  } finally {
    await browser.close();
  }
  const webm = readdirSync(dir).find((f) => f.endsWith('.webm'));
  if (!webm) throw new Error(`no recording of ${url}`);
  return join(dir, webm);
}

async function build(id) {
  const src = SOURCES[id];
  if (!src) return console.log(`${id}: no source configured here, skipped (put its GIF at ${join(OUT, `${id}.gif`)} by hand)`);
  const out = join(OUT, `${id}.gif`);
  const tmp = join(OUT, `${id}.tmp.gif`);
  if (src.copy) {
    const file = src.copy();
    if (!existsSync(file)) throw new Error(`${id}: source missing: ${file}`);
    copyFileSync(file, tmp);
  } else {
    // The recording's first 1.5 s is the page loading: skipped.
    const input = src.record ? await recordPage(src.record(), src.dur + 2) : src.input();
    if (!existsSync(input)) throw new Error(`${id}: source missing: ${input}`);
    const opts = { ...src, start: src.record ? 1.5 : src.start };
    ffmpegGif(input, tmp, opts);
    // Too big: fewer colours, then a narrower frame, then fewer frames too.
    for (const fix of [{ colors: 64 }, { colors: 64, width: Math.round(opts.width * 0.8) }, { colors: 64, width: Math.round(opts.width * 0.75), fps: 8 }]) {
      if (statSync(tmp).size <= MAX_BYTES) break;
      ffmpegGif(input, tmp, { ...opts, ...fix });
    }
  }
  const size = statSync(tmp).size;
  if (size > MAX_BYTES) throw new Error(`${id}: ${(size / 1048576).toFixed(1)} MB, over the 3 MB cap`);
  renameSync(tmp, out);
  console.log(`${id}: ${out} (${(size / 1048576).toFixed(2)} MB)`);
}

mkdirSync(OUT, { recursive: true });
const wanted = process.argv.slice(2);
const ids = wanted.length ? wanted : cards.map((c) => c.id);
let failed = false;
for (const id of ids) {
  if (!/^[a-z0-9-]+$/.test(id) || !cards.some((c) => c.id === id)) {
    console.error(`${id}: not in config commentCards`);
    failed = true;
    continue;
  }
  await build(id).catch((e) => {
    console.error(String((e && e.message) || e));
    failed = true;
  });
}
process.exit(failed ? 1 : 0);
