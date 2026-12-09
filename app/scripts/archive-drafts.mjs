#!/usr/bin/env node
/**
 * archive-drafts.mjs - move batch files older than 30 days into <draftsDir>/archive/ so the list stops growing forever.
 *
 * Usage: node app/scripts/archive-drafts.mjs [--dry-run]
 * Run by the engine after every successful batch (fail-soft). Reads the drafts folder from the config
 * file named by SHIPPOST_CONFIG (else <repo>/config.json), output.draftsDir, which must be an absolute path.
 * Moves only (fs.renameSync, never onto an existing file); nothing is ever deleted or rewritten.
 * Age comes from the date in the file name, not from mtime (a merge or an edit touches mtime).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardId } from './board.mjs';

export const MAX_AGE_DAYS = 30;
const PROTECTED_STATUS = new Set(['queued', 'posting', 'failed']); // a posted item does not hold its batch
// Same shape as lib/draftId.ts (YYYY-MM-DD, _HHMMSS or _<slug>); kept here because that file is TypeScript.
const BATCH = /^(\d{4})-(\d{2})-(\d{2})(_(\d{6}|(?=.{1,40}$)(?=.*[a-z])[a-z0-9]+(-[a-z0-9]+)*))?\.md$/;
const expandTilde = (p) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

/**
 * Pure: which files to move.
 * @param {string[]} files top-level names in the drafts folder
 * @param {Array<{draft?:string,status?:string}>} items queue items
 * @param {string|null} board the board's draft id (no .md)
 * @param {Date} now
 */
export function selectArchivable(files, items, board, now = new Date()) {
  const held = new Set(
    items.filter((it) => PROTECTED_STATUS.has(it?.status) && typeof it?.draft === 'string').map((it) => path.basename(it.draft).replace(/\.md$/, '')),
  );
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return files.filter((f) => {
    const m = f.match(BATCH);
    if (!m || /_top\d*\.md$/.test(f)) return false; // not a batch, or a top list
    const id = f.slice(0, -3);
    if (id === board || held.has(id)) return false;
    const days = (today - Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) / 864e5;
    return days > MAX_AGE_DAYS;
  });
}

/** Queue items from <draftsDir>/.linkedin/*.json. Throws on an unreadable item: better to skip the run than move a protected batch. */
export function readQueueItems(draftsDir) {
  const dir = path.join(draftsDir, '.linkedin');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !/\.(render|clip)\.json$/.test(f) && !/^stats/.test(f));
  } catch {
    return []; // no queue folder yet
  }
  return names.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

/** Move the selected files. Returns { moved, kept }: a name that already exists in archive/ stays where it is. */
export function archiveFiles(draftsDir, names) {
  const target = path.join(draftsDir, 'archive');
  fs.mkdirSync(target, { recursive: true });
  const moved = [];
  const kept = [];
  for (const f of names) {
    const to = path.join(target, f);
    if (fs.existsSync(to)) kept.push(f);
    else {
      fs.renameSync(path.join(draftsDir, f), to);
      moved.push(f);
    }
  }
  return { moved, kept };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
    console.error('usage: archive-drafts.mjs [--dry-run]');
    process.exit(2);
  }
  const dry = args[0] === '--dry-run';
  let draftsDir;
  try {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const cfg = JSON.parse(fs.readFileSync(process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : path.join(root, 'config.json'), 'utf8'));
    draftsDir = expandTilde(String(cfg.output?.draftsDir ?? ''));
  } catch (e) {
    console.error(`archive: cannot read the config: ${e.message}`);
    process.exit(1);
  }
  if (!path.isAbsolute(draftsDir) || !fs.existsSync(draftsDir) || !fs.statSync(draftsDir).isDirectory()) {
    console.error(`archive: output.draftsDir must be an absolute path to an existing folder (got "${draftsDir}")`);
    process.exit(1);
  }
  let files;
  try {
    files = selectArchivable(
      fs.readdirSync(draftsDir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name),
      readQueueItems(draftsDir),
      boardId(draftsDir, { writePointer: false }), // read-only: this script never creates files except archive/
    );
  } catch (e) {
    console.error(`archive: nothing moved, ${e.message}`);
    process.exit(1);
  }
  if (dry) {
    for (const f of files) console.log(`would move ${f}`);
    console.log(`archive: ${files.length} file(s) would move (dry run)`);
    return;
  }
  const { moved, kept } = archiveFiles(draftsDir, files);
  for (const f of moved) console.log(`moved ${f}`);
  for (const f of kept) console.log(`kept ${f}: archive/${f} already exists, left in place`);
  console.log(`archive: ${moved.length} file(s) moved to archive/`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
