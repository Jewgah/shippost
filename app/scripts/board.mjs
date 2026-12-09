// The board: ONE permanent list of posts to publish, shared by the dashboard (app/page.tsx), the
// auto-poster (post-next.mjs), the idea button (lib/ideas.ts) and the batch merge (board-merge.mjs).
//
// It used to be "the newest *_top<N>.md", so any newer top file silently replaced the board and hid
// every post on the old one (09-Dec-2026: 14 posts with ready videos). Now <draftsDir>/.board names
// the list and nothing else can take its place. Rules that keep it safe to grow forever:
//  - an option's NUMBER never changes (queue items, images and videos are keyed on it);
//  - its RANK is its position in the file, #1 first;
//  - a new option gets the next free number and is inserted at its rank by score.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HEADER = /^## (?:⭐ )?Option (\d+) /;
const isTop = (f) => /_top\d*\.md$/.test(f);

/** The board's draft id (file name without .md), or null when no list exists yet. */
export function boardId(draftsDir, { writePointer = true } = {}) {
  const pointer = join(draftsDir, '.board');
  try {
    const id = readFileSync(pointer, 'utf8').trim();
    if (/^[\w-]+$/.test(id) && isTop(`${id}.md`) && existsSync(join(draftsDir, `${id}.md`))) return id; // a plain file name only
  } catch {
    /* no pointer yet */
  }
  let files = [];
  try {
    files = readdirSync(draftsDir);
  } catch {
    return null;
  }
  const id = files.filter(isTop).sort().pop()?.slice(0, -3) ?? null; // first run: adopt the newest list
  if (id && writePointer) {
    try {
      writeFileSync(pointer, id + '\n');
    } catch {
      /* read-only drafts dir: resolved again next time */
    }
  }
  return id;
}

/** Split a draft into what precedes the first option and one block per option (separators and footer dropped). */
export function splitOptions(md) {
  const parts = md.split(/\n(?=## (?:⭐ )?Option \d+ )/);
  const head = HEADER.test(parts[0]) ? '' : parts.shift();
  // ponytail: a block ends at its trailing `---` line; a `---` line inside a post would cut it there (posts carry no dash lines).
  const blocks = parts.map((b) => b.replace(/\n-{3,}[ \t]*(\n(?!## )[\s\S]*)?$/, '').trimEnd());
  return { head: head ?? '', blocks };
}

const num = (b) => Number(b.match(HEADER)?.[1] ?? 0);
const score = (b) => Number(b.split('\n')[0].match(/\((\d+(?:\.\d+)?)\/10\)/)?.[1] ?? 0);
const isIdea = (b) => b.includes('_Source:_ viral idea button');

/**
 * Merge a batch's options into the board. Returns the new board text and how many were added.
 * Idempotent: an option whose `_Source:_ <source> option <n>` line is already there is skipped.
 */
export function mergeBatch(boardMd, batchMd, source) {
  const board = splitOptions(boardMd);
  let next = Math.max(0, ...board.blocks.map(num)) + 1;
  let added = 0;
  for (const raw of splitOptions(batchMd).blocks) {
    const tag = `_Source:_ ${source} option ${num(raw)}`;
    if (boardMd.split('\n').some((l) => l === tag || l.startsWith(`${tag} `))) continue; // exact: option 1 is not option 10
    const block = `${raw.replace(HEADER, `## Option ${next++} `)}\n\n${tag}`;
    // Above the first generated post that does not beat it (a tie goes to the newer one); ideas keep their own list.
    const at = board.blocks.findIndex((b) => !isIdea(b) && score(b) <= score(block));
    board.blocks.splice(at < 0 ? board.blocks.length : at, 0, block);
    added++;
  }
  // The star marks the first generated post, wherever the merge left it.
  const first = board.blocks.findIndex((b) => !isIdea(b));
  const blocks = board.blocks.map((b, i) => b.replace(/^## (?:⭐ )?Option /, i === first ? '## ⭐ Option ' : '## Option '));
  const head = board.head.trimEnd() || `# LinkedIn board · ranked · post from the top\n\n> One permanent list: every new batch is merged in by score. An option keeps its number for life.`;
  return { md: `${head}\n\n${blocks.join('\n\n---\n')}\n`, added };
}
