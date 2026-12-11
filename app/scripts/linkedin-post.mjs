#!/usr/bin/env node
/**
 * linkedin-post.mjs - publish ONE queued post to LinkedIn by driving a real (headed) browser.
 *
 * Usage (from app/):
 *   npm run linkedin -- --login                  one-time: log in to LinkedIn in the window that opens
 *   npm run linkedin -- --job <id> [--dry-run]   post one queued item now
 *   npm run linkedin -- --comment-test <urn> <gif>   type a comment + attach the GIF on a post, NEVER send it
 *
 * Nothing is scheduled. POST /api/linkedin {action: "trigger"} (the "Trigger next post" button in the
 * queue dropdown in the top bar) spawns this for the oldest queued item, after setting its chosen image as `asset`.
 * Items are one JSON file each in <draftsDir>/.linkedin/<id>.json (see app/lib/linkedinQueue.ts):
 *   { id, draft, option, topic, mode: "personal"|"company", text, repost,
 *     status: "queued"|"posting"|"posted"|"failed", asset: abs png or mp4 path|null, error?, createdAt }
 *
 * Company mode publishes on the page, then finds that post and "Repost with your thoughts" as
 * the author, in the same run. The item is marked "posted" BEFORE the repost, so a repost failure
 * can never cause a retry that posts twice. The app records the pick (cadence bar, voice corpus)
 * the next time it lists the queue.
 *
 * The browser profile (LinkedIn session cookies) lives in ~/.shippost/linkedin-profile. Credentials
 * are never stored: --login opens the real login page and you type them yourself.
 *
 * SELECTORS ARE BEST-EFFORT. LinkedIn's DOM changes without notice; everything here targets roles
 * and visible labels rather than class names. On any failure the item is marked "failed" with the
 * message and a screenshot lands at <draftsDir>/.linkedin/<id>.error.png. --dry-run fills the
 * composer and stops before the Post click (screenshot at <id>.dry-run.png).
 *
 * Exit codes: 0 ok · 1 the post failed or bad input · 2 chromium missing · 3 another run holds the lock.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STALE_MS = 15 * 60 * 1000;
const PROFILE_DIR = join(homedir(), '.shippost', 'linkedin-profile');

const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
function loadConfig() {
  const file = process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}
const cfg = loadConfig();
const JOBS_DIR = join(expandTilde(cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts'), '.linkedin');
const PAGE_URL = (cfg.brand?.linkedinPageUrl ?? '').replace(/\/?$/, '/');
const BRAND_NAME = cfg.brand?.name ?? '';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const dryRun = args.includes('--dry-run');
const HEADED = args.includes('--login') || process.env.SHIPPOST_LINKEDIN_HEADED === '1';
const log = (...m) => console.log(new Date().toISOString(), ...m);

const jobPath = (id) => join(JOBS_DIR, `${id}.json`);
const readJob = (id) => JSON.parse(readFileSync(jobPath(id), 'utf8'));
function saveJob(job) {
  writeFileSync(jobPath(job.id) + '.tmp', JSON.stringify(job, null, 2));
  renameSync(jobPath(job.id) + '.tmp', jobPath(job.id));
}

// One browser at a time: two processes cannot share a Chrome profile. O_EXCL create, stale after 15 min.
const LOCK = join(JOBS_DIR, '.lock');
let beat;
function lock() {
  mkdirSync(JOBS_DIR, { recursive: true });
  try {
    if (Date.now() - statSync(LOCK).mtimeMs > STALE_MS) unlinkSync(LOCK);
  } catch {
    /* no lock */
  }
  try {
    writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
    // Refreshed for as long as the run lasts: a slow run (login wait, every fallback) can pass 15 min,
    // and a stale lock would let a second runner into the same Chrome profile.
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
const unlock = () => {
  clearInterval(beat);
  try {
    // Only our own: after a stale takeover the file belongs to another run.
    if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK);
  } catch {
    /* already gone */
  }
};

async function openBrowser() {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('playwright is not installed: run npm install in app/');
    unlock(); // every caller holds the lock by now: never leave it behind for 15 minutes
    process.exit(2);
  }
  mkdirSync(PROFILE_DIR, { recursive: true });
  try {
    // Jordan, 2026-12-06: posting must never take over the screen while he works (a visible window
    // got closed or typed into, twice). So posting runs in Chromium's new headless mode (the full
    // browser, no window); only --login opens a window, since a person types into it.
    // SHIPPOST_LINKEDIN_HEADED=1 brings the window back for debugging.
    const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: !HEADED,
      channel: HEADED ? undefined : 'chromium',
      viewport: { width: 1280, height: 900 },
    });
    // LinkedIn pages keep loading trackers long after they are usable: 30 s to "load" was missed on
    // a real post (2026-10-19, the page admin dashboard), so navigation gets 90 s everywhere.
    ctx.setDefaultNavigationTimeout(90_000);
    return ctx;
  } catch (e) {
    console.error(`could not start chromium: ${(e && e.message) || e}\nrun: npx playwright install chromium`);
    unlock();
    process.exit(2);
  }
}

// A LinkedIn page sometimes never finishes loading in the automated window (2026-12-06: it spun until
// Jordan refreshed by hand). Give it 30 s, then reload once with the full 90 s.
async function gotoSafe(page, url) {
  try {
    return await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  } catch (e) {
    log(`navigation to ${url} stalled (${String((e && e.message) || e).split('\n')[0]}): reloading once`);
    return page.goto(url, { waitUntil: 'domcontentloaded' });
  }
}

// Anchored on a path segment, so a page slug that merely starts with "login" or "uas" is not a login wall.
const loggedOut = (url) => /\/(login|checkpoint|uas|authwall|signup)(\/|\?|#|$)/.test(url);

/**
 * Type text into LinkedIn's editor. Measured 2026-10-14: the editor IGNORES a synthetic paste event
 * (it stays empty), but takes keyboard.insertText and real Enter presses. One insertText per line,
 * Enter between lines, so paragraphs and blank lines survive. The OS clipboard is never touched.
 */
async function pasteInto(editor, text, newline = 'Enter') {
  const page = editor.page();
  // A popup over the editor (the identity picker stuck on "Loading", 2026-10-23) blocks a plain click.
  await clickUnstable(page, editor);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) await page.keyboard.insertText(lines[i]);
    if (i < lines.length - 1) await page.keyboard.press(newline);
  }
  const got = (await editor.innerText()).replace(/\s+/g, '');
  const want = text.replace(/\s+/g, '');
  if (got.length < want.length * 0.9) throw new Error(`the text did not land in the LinkedIn editor (${got.length} of ${want.length} characters)`);
}

const isVideo = (file) => /\.mp4$/i.test(file ?? '');
const VIDEO_TIMEOUT = 5 * 60_000;

async function attach(page, dialog, file) {
  const chooser = page.waitForEvent('filechooser');
  // "Add a photo" / "Add media" in the dialog composer; "Media" (aria-label) on /sharing/compose.
  await dialog.getByRole('button', { name: /^media$|add (a )?(photo|media)/i }).first().click();
  await (await chooser).setFiles(file);
  // The dialog composer's editor step ("Next" or "Done") returns to the text; the full-page composer
  // attaches inline instead (ASSUMED: a <video> or a blob: thumbnail shows up, no button). A video
  // uploads first, so either may take minutes (ASSUMED: not yet measured on a real video post).
  const timeout = isVideo(file) ? VIDEO_TIMEOUT : 30_000;
  const next = page.getByRole('button', { name: /^(next|done)$/i }).first();
  const inline = dialog.locator('video, img[src^="blob:"]').first();
  const got = await Promise.race([
    next.waitFor({ timeout }).then(() => 'next'),
    inline.waitFor({ timeout }).then(() => 'inline'),
  ]).catch(() => null);
  if (got === 'next') await next.click({ timeout });
  else if (!got) throw new Error(`the media did not attach within ${Math.round(timeout / 1000)} s (${basename(file)})`);
}

const DIALOGS = '[role="dialog"], dialog[open]';

/**
 * LinkedIn opens upsell / onboarding popups (e.g. "Reactivate Premium") over the page. They are
 * dialogs too, so they must be closed first, or they get mistaken for the post composer and
 * block every click. Only dialogs WITHOUT a text box are closed: the composer is never touched.
 */
async function dismissPopups(page) {
  // Explicit role, or a native <dialog open> (the Premium upsell of 2026-10-22 had no role attribute,
  // so it intercepted every click on the feed unseen).
  const popups = page.locator(DIALOGS).filter({ hasNot: page.locator('[contenteditable="true"]') });
  for (let i = 0; i < 3; i++) {
    // Every visible one, not just the first: the messaging overlay is a role="dialog" that sits in
    // front of the list and never closes, which left the stuck identity picker behind it untouched (2026-10-23).
    const open = [];
    for (const popup of await popups.all()) if (await popup.isVisible().catch(() => false)) open.push(popup);
    if (!open.length) return;
    for (const popup of open) {
      const close = popup.getByRole('button', { name: /^(dismiss|close)|^not now$|^skip$/i }).first();
      if (await close.isVisible().catch(() => false)) await close.click({ timeout: 2000 }).catch(() => {});
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      // Still there: a native dialog closes itself when asked.
      if (await popup.isVisible().catch(() => false)) await popup.evaluate((el) => el.close?.()).catch(() => {});
    }
  }
}

/**
 * The post composer: the dialog that holds a text box (never just "the last dialog"), or, since
 * LinkedIn's full-page composer (measured 2026-10-22: "Start a post" navigates to /sharing/compose,
 * a ProseMirror textbox with no dialog role, the feed still in the DOM behind it), the editor's
 * nearest container that holds the Post button. The scope matters: the feed has its own buttons.
 */
const ON_COMPOSE_PAGE = /\/sharing\/compose/;
const composerOf = (page) =>
  ON_COMPOSE_PAGE.test(page.url())
    ? page.locator('[contenteditable="true"]').first().locator('xpath=ancestor::*[.//button[normalize-space()="Post"]][1]')
    : page.locator(DIALOGS).filter({ has: page.locator('[contenteditable="true"]') }).last();

/**
 * Open the composer. Measured on the HakolKal admin (2026-10-14): "Create" is a <button role="link">,
 * and it opens a "Create" dialog where "Start a post" is plain text, not a button. On the personal
 * feed, "Start a post" is the button itself. Roles are not trusted: buttons and links both count.
 */
async function openComposer(page) {
  await dismissPopups(page);
  const composer = composerOf(page);
  const opener = page
    .getByRole('button', { name: /^start a post$|^create$/i })
    .or(page.getByRole('link', { name: /^create$/i }))
    .first();
  try {
    await opener.click({ timeout: 20_000 });
  } catch (e) {
    // A popup that came up after the first sweep (or one the sweep could not close) intercepts the
    // click: sweep again and retry once before giving up.
    log(`the "Start a post" click was blocked (${String((e && e.message) || e).split('\n')[0]}): closing popups and retrying`);
    await dismissPopups(page);
    await opener.click({ timeout: 15_000 });
  }
  // The page admin's "Create" opens a chooser dialog first, where "Start a post" is plain text.
  // isVisible() never waits, so WAIT for whichever shows up first: the composer, the chooser, or
  // the navigation to the full-page composer.
  const startPost = page.locator(DIALOGS).getByText('Start a post', { exact: true }).first();
  await Promise.race([
    composer.waitFor({ timeout: 15_000 }).catch(() => {}),
    startPost.waitFor({ timeout: 15_000 }).catch(() => {}),
    page.waitForURL(ON_COMPOSE_PAGE, { timeout: 15_000 }).catch(() => {}),
  ]);
  if (!ON_COMPOSE_PAGE.test(page.url()) && !(await composer.isVisible()) && (await startPost.isVisible())) await startPost.click();
  // Resolved again: the URL may have changed since the locator above was built.
  const found = composerOf(page);
  try {
    await found.waitFor({ timeout: 20_000 });
  } catch {
    throw new Error(`the post composer did not open on ${page.url()} (a LinkedIn popup or a changed page): see the screenshot`);
  }
  return found;
}

// Set the moment the Post button is clicked. Before it, nothing can have gone out, so a failure
// puts the item back in the queue (keeping its images) instead of marking it failed.
let postClicked = false;

/** Open the composer, fill it, and click Post. Returns once LinkedIn closes the dialog. */
async function publish(page, job) {
  if (job.mode === 'company' && (!PAGE_URL || PAGE_URL === '/')) throw new Error('brand.linkedinPageUrl is not set in config.json');
  // The admin dashboard is the page address Jordan uses; `admin/page-posts/published/` redirected to
  // the personal feed (2026-10-14), and posting from there would post as the person, not the page.
  const start = job.mode === 'company' ? new URL('admin/dashboard/', PAGE_URL).href : 'https://www.linkedin.com/feed/';
  await gotoSafe(page, start);
  if (loggedOut(page.url())) {
    // First run (or an expired session): keep this window open on the login page, wait for the
    // user to log in by hand, then carry on with the post. Nothing is posted before that.
    if (!HEADED) throw new Error('not logged in to LinkedIn: click "Log in to LinkedIn" in the dashboard queue panel, then post again');
    log('not logged in: waiting up to 5 min for you to log in in the browser window');
    await page.goto('https://www.linkedin.com/login');
    await page.waitForURL((u) => !loggedOut(u.href) && /linkedin\.com\//.test(u.href), { timeout: 5 * 60_000 }).catch((e) => {
      throw new Error(
        /timeout/i.test(String(e))
          ? 'not logged in to LinkedIn (the login window waited 5 min): trigger again and log in when the window opens'
          : `not logged in to LinkedIn: the login window closed before the login finished (${(e && e.message) || e})`
      );
    });
    await gotoSafe(page, start);
    if (loggedOut(page.url())) throw new Error('still not logged in to LinkedIn after the login window');
  }
  if (job.mode === 'company' && !/\/company\/[^/]+\/admin/.test(page.url()))
    throw new Error(`LinkedIn did not open the company page admin (it went to ${page.url()}): check brand.linkedinPageUrl and that this account is a page admin`);
  // The posts already listed with the same first line (an earlier attempt at this draft): the
  // fallback confirmation below only accepts a NEW one. `admin/page-posts/published/` redirected to
  // the personal feed (2026-10-14), so the page's list is its dashboard, like the dry run's.
  const listUrl = job.mode === 'company' ? start : MY_ACTIVITY;
  const before = dryRun ? [] : await urnsOn(page, listUrl, snippetOf(job.text));
  if (listUrl !== start) await gotoSafe(page, start);
  const dialog = await openComposer(page);
  // Image FIRST: attaching it after the text wiped the text (measured 2026-10-14, 0 characters left).
  if (job.asset) await attach(page, dialog, job.asset);
  await pasteInto(composerOf(page).locator('[contenteditable="true"]').first(), job.text);
  const post = composerOf(page).getByRole('button', { name: /^post$/i });
  await post.waitFor();
  if (dryRun) return null;
  // A video keeps Post disabled while it uploads; click() waits for it to enable. ASSUMED, not yet
  // measured on a real video post: 5 min covers a 20 s clip of a few MB. A click that times out
  // never happened, so postClicked stays false and the item goes back to the queue.
  // The text is read again once Post is clickable: a 26 MB video went out as the page with NO text
  // (2026-10-29), though pasteInto had seen it land. trial waits for Post to enable without clicking.
  await post.click({ trial: true, timeout: isVideo(job.asset) ? VIDEO_TIMEOUT : 30_000 });
  const editor = composerOf(page).locator('[contenteditable="true"]').first();
  const left = (await editor.innerText().catch(() => '')).replace(/\s+/g, '').length;
  if (left < job.text.replace(/\s+/g, '').length * 0.9) throw new Error(`the post text was wiped from the LinkedIn editor before Post (${left} characters left): nothing was posted`);
  await post.click();
  postClicked = true;
  // "The Post button disappeared" is NOT proof (2026-10-14: the composer closed, the runner moved on
  // to the repost at once, and the post never appeared; leaving the page mid-publish is the likely
  // cause). Confirm before anything navigates away, and get the post's urn while at it.
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(JOBS_DIR, `${job.id}.after-post.png`) }).catch(() => {});
  const urn = await confirmPublished(page, job.text, listUrl, before);
  if (!urn) throw new Error('Post was clicked but LinkedIn did not confirm it (no confirmation, and not on the page after about 2 minutes): check LinkedIn before posting it again');
  // LinkedIn says "Please remain on this page until your upload finishes" (after-post screenshot,
  // 2026-10-29): the repost and comments must not navigate away before it is gone.
  if (isVideo(job.asset)) await page.getByText(/remain on this page/i).first().waitFor({ state: 'hidden', timeout: VIDEO_TIMEOUT }).catch(() => log(`job ${job.id}: the video upload notice was still up after ${VIDEO_TIMEOUT / 60_000} min`));
  return urn;
}

// "shares", not "all": on Jordan's account `all` shows "Nothing to see for now" while `shares` lists
// every post and repost with its data-urn (measured 2026-10-15, after a real repost).
const MY_ACTIVITY = 'https://www.linkedin.com/in/me/recent-activity/shares/';
const URN_RE = /urn:li:(?:activity|share|ugcPost):\d+/;
const snippetOf = (text) => (text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 50);

/**
 * Wait for LinkedIn to confirm a post or repost, and return its urn (null = not confirmed).
 * First its own toast, which usually carries a "View post" link with the urn (up to 60 s; the page
 * is left alone meanwhile, so an upload in flight is never cut). Then, as a fallback, the list it
 * should now be in, matched on its first line, reloaded a few times.
 */
async function confirmPublished(page, text, listUrl, before = []) {
  const viewPost = page.getByRole('link', { name: /view post/i }).first();
  const toast = page.getByText(/post successful|repost successful|successfully (posted|shared|reposted)|your post (is|was) (live|shared|posted)/i).first();
  await Promise.race([viewPost.waitFor({ timeout: 60_000 }).catch(() => {}), toast.waitFor({ timeout: 60_000 }).catch(() => {})]);
  const href = await viewPost.getAttribute('href', { timeout: 2000 }).catch(() => null);
  const m = href && decodeURIComponent(href).match(URN_RE);
  if (m) return m[0];
  return findUrn(page, listUrl, snippetOf(text), 5, before);
}

/** The urns of the post cards on `listUrl` containing `snippet` (all of them when it is empty), top first. */
async function urnsOn(page, listUrl, snippet) {
  await gotoSafe(page, listUrl);
  await dismissPopups(page);
  const cards = page.locator('[data-urn*="urn:li:activity"]');
  const analytics = 'a[href*="/analytics/post-summary/urn:li:activity:"]';
  await page.locator(`[data-urn*="urn:li:activity"], ${analytics}`).first().waitFor({ timeout: 15_000 }).catch(() => {});
  if (await cards.count()) return (snippet ? cards.filter({ hasText: snippet }) : cards).evaluateAll((els) => els.map((e) => e.getAttribute('data-urn')));
  // Measured 2026-12-06: the member's activity page has no data-urn any more; a post's id is only in
  // its "View analytics" link. A card = the widest ancestor holding that one analytics link.
  return page.evaluate(
    ([sel, snip]) => {
      const out = [];
      for (const a of document.querySelectorAll(sel)) {
        let card = a;
        while (card.parentElement && card.parentElement.querySelectorAll(sel).length === 1) card = card.parentElement;
        const urn = a.href.match(/urn:li:activity:\d+/)?.[0];
        if (urn && (!snip || card.innerText.includes(snip)) && !out.includes(urn)) out.push(urn);
      }
      return out;
    },
    [analytics, snippet]
  );
}

/** The first of those urns that is not in `before` (null = none after `tries`). */
async function findUrn(page, listUrl, snippet, tries, before = []) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const urn = (await urnsOn(page, listUrl, snippet)).find((u) => !before.includes(u));
    if (urn) return urn;
    if (attempt < tries - 1) await page.waitForTimeout(15_000);
  }
  return null;
}

/**
 * Choose who comments, reacts and reposts on the open post page. Measured 2026-10-14: the avatar
 * next to Like is [aria-label="Switch to different account"]; it opens "Comment, react, and repost
 * as" with one radio per identity (the member first, then each page) and Save. name = null picks
 * the member (the first one). A dry run looks, then cancels.
 */
async function actAs(page, name) {
  const sw = page.locator('[aria-label="Switch to different account"]').first();
  // No switch at all means no page to act as: the member is the only identity.
  if (!name && !(await sw.waitFor({ timeout: 5000 }).then(() => true, () => false))) return;
  // Like the repost editor, this modal has no dialog role: find it by its title, then its box.
  const dlg = page.getByText(/^comment, react, and repost as$/i).first().locator('xpath=ancestor::*[.//button[normalize-space()="Save"]][1]');
  // Measured 2026-12-06 on a video post: a click before the page settles opens nothing (the picker
  // never showed in 15 s; the same click a minute later opened it at once). Click, look, retry.
  for (let attempt = 1; ; attempt++) {
    // Measured 2026-12-06 in the headed window: the mouse click often opens nothing (like Repost);
    // Enter on the focused switch is tried first, then the click.
    if (attempt % 2) await sw.focus().then(() => page.keyboard.press('Enter')).catch(() => clickUnstable(page, sw));
    else await clickUnstable(page, sw);
    if (await dlg.waitFor({ timeout: 6_000 }).then(() => true, () => false)) break;
    if (attempt >= 4) throw new Error('the "Comment, react, and repost as" picker did not open after 4 clicks');
    log(`identity picker did not open (try ${attempt}), retrying`);
    if (attempt >= 2) await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await dismissPopups(page);
    await page.waitForTimeout(2_000 * attempt);
  }
  const option = name
    ? dlg.getByText(new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i')).first()
    : dlg.locator('li, [role="radio"], label').first();
  await option.click();
  const save = dlg.getByRole('button', { name: /^save$/i });
  if (!dryRun && (await save.isEnabled().catch(() => false))) await save.click();
  else await dlg.getByRole('button', { name: /^cancel$/i }).click().catch(() => page.keyboard.press('Escape'));
  if (await dlg.waitFor({ state: 'hidden', timeout: 10_000 }).then(() => true, () => false)) return;
  // Measured 2026-10-23: Save can sit on "Loading" for good while the choice is applied underneath.
  // Left open, it swallows every later click (the repost timed out on it twice). Close it ourselves.
  log(`identity picker still open after ${name ? name : 'your own profile'} was chosen: closing it`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  if (await dlg.isVisible().catch(() => false)) await dlg.evaluate((el) => (el.closest('dialog') ?? el).close?.()).catch(() => {});
  await dlg.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
}

/**
 * Attach `image` to the comment form `form`. The form's own file input first (no chooser event
 * needed: all 3 comments of 2026-12-06 timed out waiting for one); the "Share photo" click and its
 * chooser stay as the fallback. Resolves once the preview shows (ASSUMED shape: an <img> with a
 * blob: src until sent), throws when neither path attaches anything.
 */
async function attachCard(page, form, image) {
  if (!existsSync(image)) throw new Error(`no such card file: ${image}`);
  const input = form.locator('input[type="file"]').first();
  if ((await input.count()) > 0) {
    await input.setInputFiles(image);
  } else {
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await form.locator('button[aria-label="Share photo"]').first().click();
    // The click may only render the input (LinkedIn has moved the upload behind it before).
    const viaInput = form.locator('input[type="file"]').first().waitFor({ state: 'attached', timeout: 10_000 }).then(() => 'input');
    // Promise.any, not race: on the repost comment of 2026-12-07 the chooser timeout rejected the race
    // first and the input path never got its chance.
    const how = await Promise.any([chooser, viaInput]).catch(() => {
      throw new Error('"Share photo" opened neither a file chooser nor a file input in 10 s');
    });
    if (how === 'input') await form.locator('input[type="file"]').first().setInputFiles(image);
    else await how.setFiles(image);
    chooser.catch(() => {});
  }
  if (!(await form.locator('img[src^="blob:"]').first().waitFor({ timeout: 15_000 }).then(() => true, () => false)))
    throw new Error('the file was handed over but no preview showed in the comment form');
}

/**
 * `--comment-test <urn> <gif>` (Jordan approved one run, 2026-12-06): opens the post headless as the
 * member, types a test line, attaches the GIF, screenshots `comment-test.png` and leaves. It NEVER
 * clicks Comment and never opens the identity picker (saving an identity is a real change). On a
 * failed attach it also saves the form's HTML and its file-input count, to see what LinkedIn changed.
 */
async function commentTest(page, urn, image) {
  await gotoSafe(page, `https://www.linkedin.com/feed/update/${urn}/`);
  await dismissPopups(page);
  if (loggedOut(page.url())) throw new Error(`logged out (${page.url()}): run --login first`);
  const box = page.getByRole('textbox', { name: /text editor for creating comment/i }).first();
  await box.waitFor({ timeout: 20_000 });
  await box.click();
  await page.keyboard.type('comment-test (never sent)');
  const form = box.locator('xpath=ancestor::*[.//button[@aria-label="Share photo"]][1]');
  const shot = join(JOBS_DIR, 'comment-test.png');
  try {
    await attachCard(page, form, image);
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: shot });
    log(`comment test: card attached (${basename(image)}), NOT sent; screenshot ${shot}`);
  } catch (e) {
    await page.screenshot({ path: shot }).catch(() => {});
    const html = await form.evaluate((el) => el.outerHTML).catch(() => '(form not found)');
    writeFileSync(join(JOBS_DIR, 'comment-test.form.html'), html);
    const inputs = await page.locator('input[type="file"]').count().catch(() => -1);
    throw new Error(`comment test: card not attached (${(e && e.message) || e}); file inputs on the page: ${inputs}; form saved to comment-test.form.html`);
  }
}

/**
 * Comment on the post `urn`, as the page `asPage` (its display name) or as the member (null).
 * Measured: the box is the textbox "Text editor for creating comment"; once it holds text, its
 * submit is a "Comment" button next to "Share photo". Enter would submit, so new lines are Shift+Enter.
 */
async function commentOn(page, urn, text, asPage, label, image = null) {
  await gotoSafe(page, `https://www.linkedin.com/feed/update/${urn}/`);
  await dismissPopups(page);
  // Always set, never assumed: LinkedIn remembers the last identity chosen on a post.
  await actAs(page, asPage);
  try {
    const box = page.getByRole('textbox', { name: /text editor for creating comment/i }).first();
    await box.waitFor({ timeout: 15_000 });
    await pasteInto(box, text, 'Shift+Enter');
    const form = box.locator('xpath=ancestor::*[.//button[@aria-label="Share photo"]][1]');
    // The comment card (a frame of the post's clip), through the form's own "Share photo" button.
    // Best effort: a comment without its card is better than no comment (ASSUMED shape of the
    // attached thumbnail: an <img> with a blob: src until it is sent).
    if (image && !dryRun) {
      try {
        await attachCard(page, form, image);
        log(`comment on ${urn}: card attached (${basename(image)})`);
      } catch (e) {
        log(`comment on ${urn}: card not attached (${(e && e.message) || e}), sending the text alone`);
      }
    }
    const submit = form.getByRole('button', { name: /^comment$/i }).last();
    await submit.waitFor({ timeout: 15_000 });
    // A link gets its preview card only if LinkedIn has fetched it BEFORE Comment is clicked: the
    // first video post's comment (2026-10-19) went out as bare text. The card is looked for in the
    // comment form (ASSUMED shape: it carries an image or a "preview" class), else a few seconds.
    if (/https?:\/\//.test(text)) {
      await form
        .locator('img, [class*="preview"], [class*="article"]')
        .first()
        .waitFor({ timeout: 10_000 })
        .then(() => page.waitForTimeout(1500))
        .catch(() => page.waitForTimeout(5_000));
    }
    if (dryRun) {
      await page.screenshot({ path: join(JOBS_DIR, `${label}.dry-run-comment.png`) });
      log(`dry run: comment typed on ${urn}${asPage ? ` (as ${asPage}, switch cancelled)` : ''}, NOT sent`);
      return;
    }
    await submit.click(); // waits for it to be enabled (it greys out while a link preview loads)
    // Confirmed when LinkedIn empties the box, which it only does once the comment is sent. ("The
    // text shows on the page" would pass at once: it is still showing in the box itself.) A box
    // that cannot be read is "not confirmed", never "sent".
    const deadline = Date.now() + 30_000;
    for (;;) {
      const left = await box.innerText().catch(() => null);
      if (left !== null && !left.trim()) break;
      if (Date.now() > deadline) throw new Error(`the comment on ${urn} was not confirmed (still in the box, or no box, after 30 s)`);
      await page.waitForTimeout(500);
    }
    // The box empties BEFORE the comment is saved: with a card, the upload runs on for seconds, and
    // leaving the page (the next step's goto, or the browser closing) cut it short (2026-10-23
    // 08:01: both comments logged as posted, neither on LinkedIn). So wait for the comment to show
    // on the page, for the network to settle, then reload and find it again: only then is it posted.
    const snippet = (text.replace(/https?:\/\/\S+/g, '').split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 40);
    const shown = () => (snippet ? page.getByText(snippet).first() : page.locator('article, [data-id]').getByText(/\bnow\b/).first());
    await shown().waitFor({ timeout: 30_000 }).catch(() => { throw new Error(`the comment on ${urn} did not show on the page within 30 s`); });
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(2_000);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissPopups(page);
    if (!(await shown().waitFor({ timeout: 20_000 }).then(() => true, () => false))) throw new Error(`the comment on ${urn} is not on the post after a reload: LinkedIn dropped it`);
  } finally {
    // Back to the member even when the comment failed: the repost and its comment must never go out as the page.
    if (asPage) await actAs(page, null).catch((e) => log(`could not switch back to the member on ${urn}: ${(e && e.message) || e}`));
  }
}

/**
 * Repost the company post `urn` on the author's own profile, "with thoughts" (the caption). Measured
 * on the HakolKal page (2026-10-14): on /feed/update/<urn>/ you act as yourself; "Repost" opens a
 * menu of "Repost with thoughts" and "Repost instantly", and only the first is ever clicked (the
 * regex cannot match "instantly"); the "with thoughts" editor is a native <dialog> since 2026-10-23
 * (a modal with no dialog role before), its textbox has no aria-label, and its button is "Repost". Returns the repost's own urn (null if it could not be confirmed).
 * Dry run (urn = null): rehearses on the latest page post and stops before the final click.
 */
/**
 * Click an element LinkedIn keeps re-rendering: a card with a playing video redraws its action
 * bar and menu every tick, so Playwright's "stable" wait never ends (measured 2026-10-19: "Repost
 * with thoughts" detached for 30 s). After a short try, the mouse is aimed at where it is instead.
 */
async function clickUnstable(page, locator) {
  try {
    await locator.click({ timeout: 5_000 });
  } catch {
    // A popup that came up meanwhile is the usual blocker (an upsell <dialog> over the post, 2026-10-22).
    await dismissPopups(page);
    const box = await locator.boundingBox();
    if (!box) throw new Error(`${locator} is not on screen`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}

async function repost(page, job, urn) {
  if (!urn) urn = await findUrn(page, new URL('admin/dashboard/', PAGE_URL).href, null, 1);
  if (!urn) throw new Error('found no page post to repost');
  // Earlier reposts with the same caption: the confirmation below only accepts a new one.
  const before = dryRun ? [] : await urnsOn(page, MY_ACTIVITY, snippetOf(job.repost));
  await gotoSafe(page, `https://www.linkedin.com/feed/update/${urn}/`);
  await dismissPopups(page);
  await actAs(page, null); // the repost is the member's, whatever identity was last used on this post
  const withThoughts = page.getByText(/^repost with (your )?thoughts$/i).first();
  // Measured 2026-10-23 06:38: 40 s after a video post went out, the Repost menu never showed the
  // entry (ASSUMED: LinkedIn still processing the video; the same step passes on older posts).
  // Look at what the menu holds, then reload and try again, up to ~2 min in all.
  // The modal's editor renders a moment after the menu click, while the post's own comment box
  // ("Text editor for creating comment") is there all along: "the last visible textbox" picked that
  // one whenever the modal was slow (measured 2026-10-23, 0 of 175 characters landed). Wait for a
  // textbox that is not the comment box.
  const editor = page.locator('[contenteditable="true"]:not([aria-label*="comment" i])').filter({ visible: true }).last();
  const waits = [5_000, 10_000, 20_000, 30_000, 45_000];
  for (let attempt = 0; ; attempt++) {
    // Measured 2026-12-06: a mouse click on Repost no longer opens its menu (it only focuses the
    // button); Enter on the focused button does. Enter first, the click as a fallback.
    const repostBtn = page.getByRole('button', { name: /^repost$/i }).first();
    await repostBtn.focus().then(() => page.keyboard.press('Enter')).catch(() => clickUnstable(page, repostBtn));
    if (await withThoughts.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
      // A normal click first (it waits for the menu to finish sliding in: a coordinate click taken
      // too early misses), then its coordinates: on a video post the entry re-renders every tick, so
      // the normal click never gets "stable". No popup sweep here: its Escape closed the menu (07:37, 2026-10-23).
      try {
        await withThoughts.click({ timeout: 3_000 });
      } catch {
        const box = await withThoughts.boundingBox().catch(() => null);
        if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      if (await editor.waitFor({ timeout: 10_000 }).then(() => true, () => false)) break;
      log(`repost: the "Repost with thoughts" modal did not open (try ${attempt + 1})`);
    } else {
      const items = await page.locator('[role="menu"], [role="menuitem"], [role="listbox"], [role="option"]').allInnerTexts().catch(() => []);
      const menu = items.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ') || 'no menu open';
      log(`repost: the menu did not show "Repost with thoughts" (try ${attempt + 1}; seen: ${menu})`);
    }
    await page.screenshot({ path: join(JOBS_DIR, `${job.id}.repost-menu.png`) }).catch(() => {});
    if (attempt >= waits.length) throw new Error(`could not open "Repost with thoughts" on the post (${waits.length + 1} tries); see ${job.id}.repost-menu.png and the log`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(waits[attempt]);
    await page.reload(); // the identity chosen on this post is remembered across a reload
    await dismissPopups(page);
  }
  if (process.env.SHIPPOST_LINKEDIN_DEBUG) {
    const boxes = await page.locator('[contenteditable="true"]').evaluateAll((els) => els.map((el) => ({ label: el.getAttribute('aria-label'), dialog: el.closest('dialog, [role="dialog"]')?.tagName ?? null, visible: el.getClientRects().length > 0 })));
    log(`repost: text boxes ${JSON.stringify(boxes)}`);
  }
  await pasteInto(editor, job.repost);
  // The modal's own Repost button: the nearest ancestor of the editor that holds one (the post's
  // action-bar "Repost" sits outside the modal).
  const go = editor.locator('xpath=ancestor::*[.//button[normalize-space()="Repost"]][1]').getByRole('button', { name: /^repost$/i }).last();
  await go.waitFor({ timeout: 15_000 });
  if (dryRun) {
    await page.screenshot({ path: join(JOBS_DIR, `${job.id}.dry-run-repost.png`) });
    log(`dry run: repost editor filled on ${urn}, Repost NOT clicked`);
    return urn;
  }
  await go.click();
  await page.waitForTimeout(3000);
  return confirmPublished(page, job.repost, MY_ACTIVITY, before);
}

/**
 * The follow-ups of a posted item: the repost, the first comment (as the page in company mode),
 * the comment on the repost. Each runs even when another failed (the page comment does not need
 * the repost), and each is skipped when the item already records it done, so `--followups <id>`
 * can finish an item whose run stopped halfway. Returns the failures, step by step.
 */
async function followUps(page, job, urn) {
  const company = job.mode === 'company';
  const failures = [];
  const step = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      failures.push(`${what}: ${(e && e.message) || e}`);
      log(`job ${job.id}: ${what} failed: ${(e && e.message) || e}`);
    }
  };
  const wantRepost = company && Boolean(job.repost?.trim());
  let repostUrn = job.repostUrn ?? null;
  if (wantRepost && !job.reposted)
    await step('repost', async () => {
      repostUrn = await repost(page, job, urn);
      saveJob({ ...readJob(job.id), reposted: true, repostUrn });
      log(`job ${job.id}: reposted${repostUrn ? ` ${repostUrn}` : ' (not confirmed)'}`);
    });
  // On the post: the page's own comment in company mode (its voice, its site), else the author's.
  const onPost = company ? job.pageComment : job.comment;
  if (onPost?.trim() && !job.commented)
    await step(company ? 'comment on the page post' : 'first comment', async () => {
      await commentOn(page, urn, onPost, company ? BRAND_NAME : null, job.id, job.postCard ?? null);
      saveJob({ ...readJob(job.id), commented: true });
      log(`job ${job.id}: first comment posted${company ? ` as ${BRAND_NAME}` : ''}`);
    });
  if (job.comment?.trim()) {
    if (wantRepost && !job.repostCommented)
      await step('comment on the repost', async () => {
        if (!repostUrn) throw new Error('the repost was not found on your profile, so it was not commented: add the comment by hand');
        await commentOn(page, repostUrn, job.comment, null, job.id, job.repostCard ?? null);
        saveJob({ ...readJob(job.id), repostCommented: true });
        log(`job ${job.id}: comment posted on the repost`);
      });
  }
  return failures;
}

/** `--followups <id>`: only the follow-ups still missing on a posted item. Never posts again. */
async function finishJob(ctx, job) {
  const done = ['reposted', 'commented', 'repostCommented'].filter((k) => job[k]);
  log(`job ${job.id}: follow-ups only (already done: ${done.join(', ') || 'none'})`);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  try {
    const failures = await followUps(page, job, job.urn);
    saveJob({ ...readJob(job.id), error: failures.length ? failures.join(' | ') : undefined });
    if (failures.length) throw new Error(failures.join(' | '));
    log(`job ${job.id}: done`);
  } catch (e) {
    await page.screenshot({ path: join(JOBS_DIR, `${job.id}.error.png`) }).catch(() => {});
    throw e;
  }
}

async function runJob(ctx, job) {
  log(`job ${job.id}: ${job.mode} post${job.asset ? ' + ' + basename(job.asset) : ''}${dryRun ? ' (dry run)' : ''}`);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  try {
    if (!dryRun) {
      // Re-read right before claiming it: "Remove" may have deleted the item (or a second trigger
      // changed it) while the browser was starting. Writing "posting" from the in-memory copy
      // would recreate a removed item and post it anyway.
      if (!existsSync(jobPath(job.id))) {
        log(`item ${job.id} was removed before posting started: not posting it`);
        return;
      }
      const fresh = readJob(job.id);
      if (fresh.status !== 'queued') {
        log(`item ${job.id} is ${fresh.status} now, not queued: not posting it`);
        return;
      }
      saveJob({ ...fresh, status: 'posting', startedAt: new Date().toISOString() });
    }
    // Inside the try, so a missing image is recorded on the item (and it goes back to the queue).
    if (job.asset && !existsSync(job.asset)) throw new Error(`asset is gone: ${job.asset}`);
    // Without a name the page comment would go out as the member while the log said the page.
    if (job.mode === 'company' && job.pageComment?.trim() && !BRAND_NAME) throw new Error('brand.name is not set in config.json: the first comment cannot go out as the page');
    const urn = await publish(page, job);
    const company = job.mode === 'company';
    if (dryRun) {
      const typed = (await composerOf(page).locator('[contenteditable="true"]').first().innerText().catch(() => '')).trim();
      log(`dry run: ${typed.length} characters in the editor (the post has ${job.text.trim().length})`);
      await page.screenshot({ path: join(JOBS_DIR, `${job.id}.dry-run.png`) });
      log('dry run: composer filled, Post NOT clicked');
      const rehearsal = company && job.repost?.trim() ? await repost(page, job, null) : null;
      if (job.comment?.trim()) {
        // On the latest post of the right list, so personal mode rehearses its comment too.
        const target = rehearsal ?? (await findUrn(page, company ? new URL('admin/dashboard/', PAGE_URL).href : MY_ACTIVITY, null, 1));
        if (target) await commentOn(page, target, job.comment, company ? BRAND_NAME : null, job.id);
        else log('dry run: found no post to rehearse the comment on');
      }
      return;
    }
    // Marked posted (confirmed) BEFORE the follow-ups: a later failure must never cause a retry
    // that posts twice. Each follow-up records its own flag, so the item shows what got done.
    saveJob({ ...readJob(job.id), status: 'posted', postedAt: new Date().toISOString(), urn });
    log(`job ${job.id}: posted ${urn}`);
    // Measured 2026-12-06: on a video post 30-60 s old, the identity picker and the Repost menu
    // never opened; ~5 min later both worked. ponytail: a fixed wait, poll the post page if 3 min ever falls short.
    if (/\.mp4$/i.test(job.asset ?? '')) {
      log('video post: waiting 3 min for LinkedIn to finish processing it before the repost and comments');
      await page.waitForTimeout(180_000);
    }
    const failures = await followUps(page, readJob(job.id), urn);
    if (failures.length) {
      // Jordan, 2026-12-06: "i dont want a half posted post to remain". A post whose repost or
      // comments failed is taken down whole (repost first, then the page post, which takes its
      // comments with it) and goes back to the queue for the next slot.
      await page.screenshot({ path: join(JOBS_DIR, `${job.id}.error.png`) }).catch(() => {});
      await rollBack(page, job.id, failures.join(' | '));
      return;
    }
    log(`job ${job.id}: done`);
  } catch (e) {
    await page.screenshot({ path: join(JOBS_DIR, `${job.id}.error.png`) }).catch(() => {});
    if (dryRun) throw e; // a rehearsal never touches the item
    const posted = readJob(job.id).status === 'posted';
    const status = posted ? 'posted' : postClicked ? 'failed' : 'queued';
    saveJob({ ...readJob(job.id), status, error: String((e && e.message) || e) });
    throw e;
  }
}

/**
 * Take a half-posted item down whole (its repost first, then the page post, which takes its
 * comments with it) and put it back in the queue. Throws, leaving it "posted" with a loud error,
 * when a delete fails: a post must never be silently left half done.
 */
async function rollBack(page, id, why) {
  const done = readJob(id);
  const left = [];
  const failed = [];
  for (const u of [done.repostUrn, done.urn].filter(Boolean)) {
    await deletePost(page, u).catch((err) => failed.push([u, (err && err.message) || err]));
  }
  // Measured 2026-12-06: the repost's own delete failed, yet deleting the page post took the repost
  // with it. A failed delete counts only if the post is still there now.
  for (const [u, why] of failed) {
    await gotoSafe(page, `https://www.linkedin.com/feed/update/${u}/`).catch(() => {});
    const gone = await page.getByText(/post not found|deleted or removed/i).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    if (gone) log(`${u} is gone (removed with the page post)`);
    else left.push(`${u}: ${why}`);
  }
  if (left.length) {
    saveJob({ ...done, status: 'posted', error: `${why} || ROLLBACK FAILED, delete by hand: ${left.join(' | ')}` });
    throw new Error(`ROLLBACK FAILED, delete by hand || ${left.join(' | ')}`);
  }
  const { urn: _u, postedAt: _p, reposted: _r, repostUrn: _ru, commented: _c, repostCommented: _rc, startedAt: _s, picked: _pk, ...rest } = done;
  saveJob({ ...rest, status: 'queued', error: `rolled back (deleted) after: ${why}` });
  log(`job ${id}: rolled back, post deleted and put back in the queue`);
}

/**
 * Delete one of our posts (the page post as its admin, or the member's repost). Measured 2026-12-06:
 * "Open control menu for post by <name>" opens a menu with "Delete post", then a confirm "Delete".
 * Confirmed by reloading the post page: LinkedIn shows "Post not found".
 */
async function deletePost(page, urn) {
  const url = `https://www.linkedin.com/feed/update/${urn}/`;
  await gotoSafe(page, url);
  await dismissPopups(page);
  await clickUnstable(page, page.locator('button[aria-label^="Open control menu for post" i]').first());
  await clickUnstable(page, page.getByText(/^\s*delete( post| repost)?\s*$/i).first());
  await page.locator('[role="alertdialog"], [role="dialog"], dialog').getByRole('button', { name: /^delete$/i }).first().click({ timeout: 15_000 });
  await page.waitForTimeout(3_000);
  await gotoSafe(page, url);
  if (!(await page.getByText(/post not found|deleted or removed/i).first().waitFor({ timeout: 15_000 }).then(() => true, () => false)))
    throw new Error(`still on LinkedIn after Delete (${url})`);
  log(`deleted ${urn}`);
}

async function main() {
  if (args.includes('--login')) {
    if (!lock()) return process.exit(3);
    const ctx = await openBrowser();
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto('https://www.linkedin.com/login');
      log('log in in the browser window (5 min)...');
      await page.waitForURL(/linkedin\.com\/feed/, { timeout: 5 * 60_000 });
      log('logged in; the session is saved for the next posts');
    } catch (e) {
      log(`login not finished: ${(e && e.message) || e}`);
      process.exitCode = 1;
    } finally {
      await ctx.close();
      unlock();
    }
    return;
  }

  if (args.includes('--comment-test')) {
    const i = args.indexOf('--comment-test');
    const [urn, gif] = [args[i + 1], args[i + 2]];
    if (!/^urn:li:(activity|ugcPost|share):\d+$/.test(urn ?? '') || !gif || !existsSync(gif)) {
      console.error('usage: linkedin-post.mjs --comment-test <urn:li:activity:N> <absolute gif path>');
      return process.exit(1);
    }
    if (!lock()) {
      log('another LinkedIn run is in progress');
      return process.exit(3);
    }
    const ctx = await openBrowser();
    try {
      await commentTest(ctx.pages()[0] ?? (await ctx.newPage()), urn, gif);
    } catch (e) {
      log(String((e && e.message) || e));
      process.exitCode = 1;
    } finally {
      // Closing the browser drops the typed text: nothing was sent.
      await ctx.close();
      unlock();
    }
    return;
  }

  const followOnly = args.includes('--followups');
  const rollbackOnly = args.includes('--rollback');
  const id = flag(rollbackOnly ? '--rollback' : followOnly ? '--followups' : '--job');
  if (!id || !/^[\w-]+$/.test(id) || !existsSync(jobPath(id))) {
    console.error(id ? `no such queue item: ${id}` : 'usage: linkedin-post.mjs --login | --job <id> [--dry-run] | --followups <id> | --rollback <id>');
    return process.exit(1);
  }
  // Lock BEFORE reading the item: two runs must never both see it "queued".
  if (!lock()) {
    log('another LinkedIn run is in progress');
    return process.exit(3);
  }
  const job = readJob(id);
  if ((followOnly || rollbackOnly) && (job.status !== 'posted' || !job.urn)) {
    log(`item ${id} is ${job.status}${job.urn ? '' : ' with no post urn'}: nothing to follow up`);
    unlock();
    return process.exit(1);
  }
  if (job.status !== 'queued' && !dryRun && !followOnly && !rollbackOnly) {
    log(`item ${id} is ${job.status}, not queued: not posting it again`);
    unlock();
    return process.exit(1);
  }

  const ctx = await openBrowser();
  let failed = false;
  try {
    if (rollbackOnly) await rollBack(ctx.pages()[0] ?? (await ctx.newPage()), id, job.error || 'rollback requested');
    else if (followOnly) await finishJob(ctx, job);
    else await runJob(ctx, job);
  } catch (e) {
    failed = true;
    log(`item ${id} failed: ${(e && e.message) || e}`);
  } finally {
    await ctx.close();
    unlock();
  }
  // A post or follow-up run that ends posted with no error is a finished post: one ledger line.
  if (!dryRun && !rollbackOnly) await recordLedger(id);
  if (!dryRun) notifyOutcome(id);
  process.exit(failed ? 1 : 0);
}

/**
 * The ledger line of a finished post (app/lib/ledger.ts linkedinLine: posted, an urn, no error; a
 * half-posted item is rolled back, so it is never counted). Never throws: the post is out.
 */
async function recordLedger(id) {
  try {
    const ledger = await import(pathToFileURL(join(ROOT, 'app', 'lib', 'ledger.ts')).href);
    const project = ledger.readPostingProject(cfg.brand?.name);
    const line = ledger.linkedinLine(readJob(id), { brand: project.id, accounts: project.accounts, cfg });
    if (line && ledger.appendLedger(dirname(JOBS_DIR), line) === 'added') log(`ledger: recorded ${line.postId}`);
  } catch (e) {
    log(`ledger: could not record the post (${(e && e.message) || e})`);
  }
}

// The outcome as a macOS notification (terminal-notifier); clicking opens the post in shippost.
// Best effort: no notifier installed = no notification, the item and the log still say it all.
function notifyOutcome(id) {
  let j;
  try {
    j = readJob(id);
  } catch {
    return;
  }
  const first = (s) => String(s ?? '').split('\n')[0].slice(0, 160);
  const [subtitle, message] =
    j.status === 'posted' && !j.error ? [`Posted: ${j.topic}`, 'Page post, your repost and both comments are live.']
    : j.status === 'posted' && /ROLLBACK FAILED/.test(j.error) ? ['HALF POSTED, delete it by hand', first(j.error.split('||')[1])]
    : j.status === 'posted' ? [`Posted, follow-ups missing: ${j.topic}`, first(j.error)]
    : /^rolled back/.test(j.error ?? '') ? [`Did not go out: ${j.topic}`, `Deleted and back in the queue. ${first(j.error)}`]
    : [`Post failed: ${j.topic}`, first(j.error)];
  const url = `http://localhost:3030/draft/${j.draft}?option=${j.option}`;
  spawnSync('terminal-notifier', ['-title', 'shippost', '-subtitle', subtitle, '-message', message, '-execute', `'${join(ROOT, 'app', 'scripts', 'open-dashboard.sh')}' '${url}'`, '-group', `shippost-${id}`], { stdio: 'ignore' });
}

await main();
