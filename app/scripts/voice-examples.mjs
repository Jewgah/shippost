// The author's real voice, as examples the drafting engine imitates: their top native posts by
// impressions (.linkedin/stats.json) and their own edits before publishing (.linkedin/voice-edits.jsonl,
// one {at, draft, option, before, after} per line). Used by harvest.sh (CLI below), the viral idea
// prompt and both edit paths. Everything here is fail-soft: a missing or corrupt file is just absent.
// Tested in test/voiceExamples.test.ts. Files live under drafts/ (gitignored): never commit them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_TEXT = 1500;
export const MAX_EDITS = 5;
export const TOP_POSTS = 2;

const cut = (s) => (String(s).length > MAX_TEXT ? `${String(s).slice(0, MAX_TEXT)}...` : String(s));
const linkedinDir = (draftsDir) => path.join(draftsDir, '.linkedin');

/** The author's own posts only (a share is someone else's words), best impressions first. */
export function topNative(posts, n = TOP_POSTS) {
  return (Array.isArray(posts) ? posts : [])
    .filter((p) => p && p.kind === 'native' && typeof p.text === 'string' && p.text.trim())
    .sort((a, b) => (Number(b.impressions) || 0) - (Number(a.impressions) || 0))
    .slice(0, n);
}

/** The last n valid edits of a jsonl text, chronological; corrupt lines are skipped. */
export function lastEdits(jsonl, n = MAX_EDITS) {
  const out = [];
  for (const line of String(jsonl || '').split('\n')) {
    try {
      const e = JSON.parse(line);
      if (e && typeof e.before === 'string' && typeof e.after === 'string') out.push(e);
    } catch {
      /* blank or corrupt line */
    }
  }
  return out.slice(-n);
}

/** The harvest section; '' when there is nothing to show. */
export function formatVoiceSection(posts, edits) {
  const lines = [];
  posts.forEach((p, i) => lines.push(`--- Your post #${i + 1} (${Number(p.impressions) || 0} impressions) ---`, cut(p.text), ''));
  edits.forEach((e, i) => lines.push(`--- Your edit #${i + 1} ---`, 'BEFORE:', cut(e.before), 'AFTER:', cut(e.after), ''));
  if (!lines.length) return '';
  return ['### YOUR VOICE - REAL EXAMPLES (imitate these; they win over the written voice description)', ...lines].join('\n').trimEnd();
}

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

/** Top native posts from <draftsDir>/.linkedin/stats.json ([] when absent or corrupt). */
export function readTopNative(draftsDir, n = TOP_POSTS) {
  return topNative(readJson(path.join(linkedinDir(draftsDir), 'stats.json'))?.posts, n);
}

export function readVoiceSection(draftsDir) {
  let edits = [];
  try {
    edits = lastEdits(fs.readFileSync(path.join(linkedinDir(draftsDir), 'voice-edits.jsonl'), 'utf8'));
  } catch {
    /* no edits yet */
  }
  return formatVoiceSection(readTopNative(draftsDir), edits);
}

/** Append one edit line, only when the text really changed. Never throws: logging must not break a save. */
export function appendVoiceEdit(draftsDir, { draft, option, before, after }) {
  if (typeof before !== 'string' || typeof after !== 'string' || before.trim() === after.trim()) return false;
  try {
    fs.mkdirSync(linkedinDir(draftsDir), { recursive: true });
    fs.appendFileSync(
      path.join(linkedinDir(draftsDir), 'voice-edits.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), draft, option, before, after })}\n`
    );
    return true;
  } catch {
    return false;
  }
}

// CLI: node voice-examples.mjs <draftsDir> prints the section (nothing when there is none).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const s = process.argv[2] ? readVoiceSection(process.argv[2]) : '';
    if (s) process.stdout.write(`${s}\n`);
  } catch {
    /* fail-soft */
  }
}
