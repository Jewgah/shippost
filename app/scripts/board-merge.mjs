#!/usr/bin/env node
/**
 * board-merge.mjs - merge one generated batch into the board (the permanent list of posts to publish).
 *
 * Usage: node app/scripts/board-merge.mjs --batch <absolute path to a batch .md>
 * Run by engine/generate.sh after every successful batch. With no board yet, the batch becomes it
 * (<batch date>_top.md). Safe to run twice on the same batch. Rules in board.mjs.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { boardId, mergeBatch } from './board.mjs';

const i = process.argv.indexOf('--batch');
const batch = i >= 0 ? process.argv[i + 1] : '';
if (!batch || !existsSync(batch) || !/^\d{4}-\d{2}-\d{2}(_\d{6})?\.md$/.test(basename(batch))) {
  console.error('usage: board-merge.mjs --batch <path to a YYYY-MM-DD[_HHMMSS].md batch>');
  process.exit(2);
}
const dir = dirname(batch);
const id = boardId(dir) ?? `${basename(batch).slice(0, 10)}_top`;
const file = join(dir, `${id}.md`);
const { md, added } = mergeBatch(existsSync(file) ? readFileSync(file, 'utf8') : '', readFileSync(batch, 'utf8'), basename(batch));
if (added) {
  writeFileSync(file + '.tmp', md);
  renameSync(file + '.tmp', file);
}
boardId(dir); // a board created just now gets its pointer
console.log(`${new Date().toISOString()} board: ${added} option(s) from ${basename(batch)} merged into ${id}.md`);
