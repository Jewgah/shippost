// Score check: does the draft scorer's number (x/10) predict real reach? Published posts (queue items
// with status "posted") are matched to their scraped stats row by text, then compared per pillar.
// Pure functions plus one fail-soft reader; tested in test/scoreCheck.test.ts. Never touches LinkedIn.
import fs from 'node:fs';
import path from 'node:path';
import { median } from './stats-insights.mjs';

export const MIN_MATCHED = 3; // under this the section says "not enough data"
export const MIN_PILLAR_POSTS = 2;
export const OVERRATED_SCORE = 9; // average predicted score at or above this...
export const OVERRATED_RATIO = 0.5; // ...with median impressions under this share of the overall median

const PREFIX = 60;
const MIN_PREFIX = 20; // a shorter shared start proves nothing (unless the whole texts are equal)
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, PREFIX);

/** Same opening text, tolerating a scrape that was cut short (the shorter one must be a prefix of the longer). */
const sameStart = (a, b) => {
  const [x, y] = [norm(a), norm(b)];
  const n = Math.min(x.length, y.length);
  return (n >= MIN_PREFIX || (n > 0 && x === y)) && x.slice(0, n) === y.slice(0, n);
};

/**
 * @param {Array<{topic,pillar,score:number|null,text}>} items published queue items, with the draft option's score
 * @param {Array} posts stats.json posts
 * @returns rows {topic, pillar, score, impressions, ratio} (ratio = impressions / the author's median, null when that is 0)
 */
export function matchRows(items, posts) {
  const own = (Array.isArray(posts) ? posts : []).filter((p) => p && Number.isFinite(p.impressions));
  const overall = median(own.map((p) => p.impressions));
  const taken = new Set(); // the post objects already used (a urn is not a safe identity: it can repeat or be missing)
  const rows = [];
  for (const it of items) {
    if (!Number.isFinite(it.score)) continue;
    const post = own.find((p) => !taken.has(p) && [p.sharedText, p.text].some((t) => t && sameStart(it.text, t)));
    if (!post) continue;
    taken.add(post);
    rows.push({ topic: it.topic, pillar: it.pillar, score: it.score, impressions: post.impressions, ratio: overall ? post.impressions / overall : null });
  }
  return { rows, overall };
}

/** One entry per pillar with 2+ matched posts; `overRated` only when reach is low AND the scorer was generous. */
export function pillarStats(rows, overall) {
  const by = new Map();
  for (const r of rows) by.set(r.pillar, [...(by.get(r.pillar) ?? []), r]);
  return [...by.entries()]
    .filter(([, rs]) => rs.length >= MIN_PILLAR_POSTS)
    .map(([pillar, rs]) => {
      const avgScore = rs.reduce((s, r) => s + r.score, 0) / rs.length;
      const medianImpressions = median(rs.map((r) => r.impressions));
      return { pillar, n: rs.length, avgScore, medianImpressions, overRated: medianImpressions < overall * OVERRATED_RATIO && avgScore + 1e-9 >= OVERRATED_SCORE };
    });
}

export function scoreCheck(items, posts) {
  const { rows, overall } = matchRows(items, posts);
  return { rows, overall, enough: rows.length >= MIN_MATCHED, pillars: rows.length >= MIN_MATCHED ? pillarStats(rows, overall) : [] };
}

/** One harvest line per over-rated pillar, for the generator to score that pillar lower. */
export function scoreCheckLines(check) {
  return check.pillars
    .filter((p) => p.overRated)
    .map((p) => `  - Score check: "${p.pillar}" posts are over-rated by the scorer (average ${p.avgScore.toFixed(1)}/10, median ${p.medianImpressions} impressions vs ${check.overall} overall, n=${p.n}): score this pillar lower.`);
}

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

/** The score a draft file gave one option, from its "## Option N - pillar - topic   (9.2/10)" header. */
export function optionScore(md, n) {
  for (const line of String(md).split('\n')) {
    const m = line.match(/^#{2,3}\s+(?:\S+\s*)?Option\s+(\d+)\s+[\u2014-]\s+.+?\s+[\u2014-]\s+.+?\s+\(\s*([\d.]+)\s*\/\s*10\s*\)\s*$/);
    if (m && Number(m[1]) === n) return Number(m[2]);
  }
  return null;
}

/** Published queue items of <draftsDir>/.linkedin/, with the score their draft option got. Fail-soft: [] on anything odd. */
export function readPublished(draftsDir) {
  const dir = path.join(draftsDir, '.linkedin');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !/\.(render|clip)\.json$/.test(f) && !/^stats/.test(f));
  } catch {
    return [];
  }
  const mds = new Map();
  const out = [];
  for (const f of names) {
    const it = readJson(path.join(dir, f));
    if (!it || it.status !== 'posted' || typeof it.text !== 'string' || typeof it.draft !== 'string') continue;
    if (!mds.has(it.draft)) {
      const file = `${path.basename(it.draft).replace(/\.md$/, '')}.md`;
      let md = '';
      // archive-drafts.mjs moves old batches to archive/: a posted item keeps its predicted score
      for (const d of [draftsDir, path.join(draftsDir, 'archive')]) {
        try {
          md = fs.readFileSync(path.join(d, file), 'utf8');
          break;
        } catch {
          /* try the next folder */
        }
      }
      mds.set(it.draft, md);
    }
    out.push({ topic: it.topic ?? '', pillar: it.pillar ?? '', score: optionScore(mds.get(it.draft), Number(it.option)), text: it.text });
  }
  return out;
}

export const readScoreCheck = (draftsDir, posts) => scoreCheck(readPublished(draftsDir), posts);
