#!/usr/bin/env node
/**
 * The comments of one of the author's posts, and a reply under one of them. Headless, with the
 * poster's logged-in profile (~/.shippost/linkedin-profile).
 *
 *   node linkedin-comments.mjs read <urn>     prints { post, comments } as JSON
 *   node linkedin-comments.mjs reply < job    job = JSON { urn, profile, snippet, text, dryRun? }
 *
 * DOM measured 2026-12-09 on the live post page (obfuscated build, no stable ids):
 * - every comment AND every reply has exactly one button[aria-label="Reply"]; the largest block
 *   around it that holds no other Reply button is that comment. Its first a[href*="/in/"] is the
 *   author, its first [data-testid="expandable-text-box"] the text.
 * - only ~5 comments render under "Most relevant"; scrolling to the end loads them all (12 of 12).
 * - Reply opens a second "Text editor for creating comment" prefilled with "<Name> " (a mention);
 *   its form's submit button is labelled "Reply".
 * - a reply by the author starts with the replied person's name (the mention), which is how a
 *   comment is known to be answered.
 * Exit 0 ok, 1 failed, 3 logged out.
 */
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PROFILE_DIR = join(homedir(), '.shippost', 'linkedin-profile');
const UNITS = `(() => {
  const R = 'button[aria-label="Reply"]';
  return [...document.querySelectorAll(R)].map((b) => {
    let el = b;
    while (el.parentElement && el.parentElement.querySelectorAll(R).length === 1) el = el.parentElement;
    return el;
  }).filter((u) => !u.innerText.startsWith('Feed post'));
})()`;
const die = (msg, code = 1) => {
  console.error(msg);
  process.exit(code);
};

/** A comment's identity across reads: who wrote it and how it starts (no stable id on the page). */
export const commentKey = (profile, text) => `${profile}:${text.replace(/\s+/g, ' ').trim().slice(0, 60)}`;

/** Answered = one of the author's own comments opens with this commenter's name (LinkedIn's mention). */
export function markAnswered(comments) {
  const mine = comments.filter((c) => c.mine);
  return comments.map((c) => ({ ...c, answered: !c.mine && mine.some((m) => c.author && m.text.startsWith(c.author)) }));
}

async function open() {
  const { chromium } = await import('playwright').catch(() => die('playwright is not installed: run npm install in app/'));
  mkdirSync(PROFILE_DIR, { recursive: true });
  const ctx = await chromium
    .launchPersistentContext(PROFILE_DIR, { headless: true, channel: 'chromium', viewport: { width: 1280, height: 900 } })
    .catch((e) => die(`could not start chromium (a post going out right now holds the profile?): ${String(e?.message ?? e).split('\n')[0]}`));
  ctx.setDefaultNavigationTimeout(90_000);
  return ctx;
}

async function loadPost(ctx, urn) {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(`https://www.linkedin.com/feed/update/${urn}/`, { waitUntil: 'domcontentloaded' });
  if (/\/(login|checkpoint|uas|authwall|signup)(\/|\?|#|$)/.test(page.url())) die('logged out of LinkedIn: run `npm run linkedin -- --login` in app/ once', 3);
  await page.waitForSelector('[data-testid="expandable-text-box"]', { timeout: 45_000 }).catch(() => die('the post did not load'));
  // "Most relevant" hides comments: switch to "Most recent" (best effort, the menu is unlabelled).
  const sort = page.getByRole('button', { name: /^most relevant$/i }).first();
  if (await sort.isVisible().catch(() => false)) {
    await sort.click().catch(() => {});
    await page.getByText(/^most recent$/i).last().click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(2000);
  }
  // Lazy list: bring the last comment into view until the Reply count stops growing.
  let last = -1;
  for (let i = 0; i < 15; i++) {
    const n = await page.locator('button[aria-label="Reply"]').count();
    if (n === last && i > 3) break;
    last = n;
    await page.locator('button[aria-label="Reply"]').last().scrollIntoViewIfNeeded().catch(() => {});
    await page.evaluate(() => window.scrollBy(0, 3000));
    await page.waitForTimeout(1500);
  }
  return page;
}

async function read(urn) {
  const ctx = await open();
  try {
    const page = await loadPost(ctx, urn);
    const data = await page.evaluate((UNITS) => {
      const units = eval(UNITS);
      const post = document.querySelector('[data-testid="expandable-text-box"]')?.innerText ?? '';
      const comments = units.map((u) => {
        const a = u.querySelector('a[href*="/in/"]');
        const lines = u.innerText.split('\n').map((l) => l.trim()).filter(Boolean);
        return {
          profile: (a?.href.split('/in/')[1] ?? '').replace(/[/?#].*/, ''),
          author: lines[0]?.replace(/\s+(Verified|Premium) Profile.*$/, '').replace(/\s+•.*$/, '').replace(/\s+(1st|2nd|3rd\+?)$/, '').trim() ?? '',
          headline: lines.find((l, i) => i > 0 && !/^•|^(Author|Follow|\d+[hdwmoy]+|[\d,]+ reactions?)$/.test(l) && l.length > 15 && !l.startsWith(lines[0].split(' ')[0])) ?? '',
          mine: lines.includes('Author'),
          text: (u.querySelector('[data-testid="expandable-text-box"]')?.innerText ?? '').replace(/\n?…\s*more$/, '').trim(),
        };
      });
      return { post: post.replace(/\n?…\s*more$/, '').trim(), comments };
    }, UNITS);
    const comments = markAnswered(data.comments).map((c) => ({ key: commentKey(c.profile, c.text), ...c }));
    process.stdout.write(JSON.stringify({ urn, post: data.post, comments, readAt: new Date().toISOString() }));
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function reply(job) {
  if (!job.urn || !job.profile || !job.text?.trim()) die('reply needs urn, profile and text');
  const ctx = await open();
  try {
    const page = await loadPost(ctx, job.urn);
    // The target: by its author's profile, and its opening words when that author commented twice.
    const index = await page.evaluate(
      ([UNITS, profile, snippet]) => {
        const units = eval(UNITS);
        const norm = (s) => s.replace(/\s+/g, ' ').trim();
        const hits = units
          .map((u, i) => ({ i, u }))
          .filter(({ u }) => u.querySelector(`a[href*="/in/${profile}"]`))
          .filter(({ u }) => !snippet || norm(u.querySelector('[data-testid="expandable-text-box"]')?.innerText ?? '').startsWith(norm(snippet).slice(0, 40)));
        return hits.length ? hits[0].i : -1;
      },
      [UNITS, job.profile, job.snippet ?? ''],
    );
    if (index < 0) die(`the comment by ${job.profile} was not found on the post (deleted, or edited since it was read)`);
    const editors = page.getByRole('textbox', { name: /text editor for creating comment/i });
    const before = await editors.count();
    // Click through the same unit list the index came from.
    await page.evaluate(([UNITS, i]) => eval(UNITS)[i].querySelector('button[aria-label="Reply"]').click(), [UNITS, index]);
    await page.waitForFunction((n) => document.querySelectorAll('[role="textbox"][aria-label="Text editor for creating comment"]').length > n, before, { timeout: 15_000 });
    const box = editors.nth(before);
    // LinkedIn focuses the reply box itself and an overlay then swallows clicks on it (2026-12-09): focus, never click.
    await box.focus();
    await page.keyboard.press('End');
    // The editor ignores synthetic paste; insertText per line with Shift+Enter between (as the poster does).
    const lines = job.text.trim().split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i) await page.keyboard.press('Shift+Enter');
      if (lines[i]) await page.keyboard.insertText(lines[i]);
    }
    const form = box.locator('xpath=ancestor::*[.//button[@aria-label="Share photo"]][1]');
    const submit = form.getByRole('button', { name: /^reply$/i }).last();
    await submit.waitFor({ timeout: 15_000 });
    if (job.dryRun) {
      const shot = join(homedir(), '.shippost', 'reply-dry-run.png');
      await page.screenshot({ path: shot });
      process.stdout.write(JSON.stringify({ ok: true, dryRun: true, typed: await box.innerText(), screenshot: shot }));
      return;
    }
    await submit.click();
    // Sent once the box empties or goes away; then the reply must be on the page after a reload.
    const deadline = Date.now() + 30_000;
    for (;;) {
      const left = await box.innerText({ timeout: 1000 }).catch(() => '');
      if (!left.trim()) break;
      if (Date.now() > deadline) die('the reply was not sent (still in the box after 30 s)');
      await page.waitForTimeout(500);
    }
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const snippet = job.text.trim().split('\n')[0].slice(0, 40);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const shown = await page.getByText(snippet, { exact: false }).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (!shown) die('the reply is not on the post after a reload: LinkedIn dropped it');
    process.stdout.write(JSON.stringify({ ok: true, postedAt: new Date().toISOString() }));
  } finally {
    await ctx.close().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'read' && /^urn:li:activity:\d+$/.test(arg ?? '')) await read(arg);
  else if (cmd === 'reply') {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    await reply(JSON.parse(input));
  } else die('usage: linkedin-comments.mjs read <urn:li:activity:N> | reply < job.json');
}
