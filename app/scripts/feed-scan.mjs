// Fills the react-to-the-feed pillar by itself: the Hacker News front page, filtered to software
// development and AI, written as <draftsDir>/feed/hn-<YYYY-MM-DD>.md. Run by engine/harvest.sh before
// the FEED ITEMS section; fully fail-soft (offline, API down or slow: write nothing, exit 0).
// Public API only: no key, no cookie, a generic User-Agent, nothing about the author in any request.
// Reddit is out of scope (anonymous JSON is 403). Tested in test/feedScan.test.ts (no network).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FRONT_PAGE = 30; // the front page is the first 30 ids of topstories, not all 500
export const TOP_N = 5;
export const TIMEOUT_MS = 10000; // ONE budget for the whole scan, shared by every request
export const DEFAULT_KEYWORDS = [
  'AI', 'LLM', 'LLMs', 'GPT', 'ChatGPT', 'OpenAI', 'Anthropic', 'Claude', 'Gemini', 'agent', 'agents', 'agentic',
  'machine learning', 'neural', 'software', 'programming', 'programmer', 'programmers', 'developer', 'developers',
  'coding', 'code', 'compiler', 'API', 'open source', 'GitHub', 'Rust', 'Python', 'JavaScript', 'TypeScript',
  'Linux', 'database', 'engineer', 'engineers', 'engineering', 'devops',
];

const expandTilde = (p) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-word, case-insensitive match: "AI" matches "AI-powered" but not "maintain" or "said". */
export function matchesKeywords(title, keywords) {
  const words = (Array.isArray(keywords) ? keywords : []).map((k) => String(k).trim()).filter(Boolean);
  if (!words.length) return false;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(escapeRe).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  return re.test(String(title || ''));
}

/** On-topic stories only, most points first, at most n. Items are raw HN item objects. */
export function pickTop(items, keywords, n = TOP_N) {
  return (Array.isArray(items) ? items : [])
    .filter((s) => s && s.type === 'story' && !s.dead && !s.deleted && typeof s.title === 'string' && Number.isFinite(Number(s.id)))
    .filter((s) => matchesKeywords(s.title, keywords))
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    .slice(0, n);
}

// A title is data: newlines or control characters must not break the line it sits on.
const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();

export function renderMarkdown(stories, date) {
  const lines = [
    `# Hacker News front page, ${date}`,
    '',
    'These are Hacker News front-page titles about software development and AI. The author has not read the linked articles: react to the title and the discussion, never to claims about what the article says.',
    '',
  ];
  stories.forEach((s, i) => {
    lines.push(
      `## ${i + 1}. ${oneLine(s.title)}`,
      `- Points: ${Number(s.score) || 0}`,
      `- Comments: ${Number(s.descendants) || 0}`,
      `- Story: ${s.url ? oneLine(s.url) : '(none, a discussion-only post)'}`,
      `- Discussion: https://news.ycombinator.com/item?id=${Number(s.id)}`,
      ''
    );
  });
  return lines.join('\n');
}

/** Fetch the front page. `signal` is shared by every request, so the whole scan has one budget. */
export async function fetchFront(base, signal, fetchImpl = fetch) {
  const headers = { 'User-Agent': 'shippost-feed-scan' };
  const getJson = async (url) => {
    const res = await fetchImpl(url, { signal, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const ids = await getJson(`${base}/topstories.json`);
  if (!Array.isArray(ids)) throw new Error('unexpected topstories shape');
  const items = await Promise.all(ids.slice(0, FRONT_PAGE).map((id) => getJson(`${base}/item/${encodeURIComponent(id)}.json`).catch(() => null)));
  return items.filter(Boolean);
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function main() {
  let cfg = {};
  try {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    cfg = JSON.parse(fs.readFileSync(process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : path.join(root, 'config.json'), 'utf8'));
  } catch {
    /* defaults */
  }
  const draftsDir = expandTilde(cfg.output?.draftsDir ?? '~/Downloads/shippost-drafts');
  // feed.keywords REPLACES the default list; an empty or invalid value falls back to the default.
  const kw = Array.isArray(cfg.feed?.keywords) && cfg.feed.keywords.length ? cfg.feed.keywords : DEFAULT_KEYWORDS;
  const base = (process.env.SHIPPOST_HN_API || 'https://hacker-news.firebaseio.com/v0').replace(/\/+$/, '');
  const items = await fetchFront(base, AbortSignal.timeout(TIMEOUT_MS));
  const top = pickTop(items, kw);
  if (!top.length) return;
  const date = localDate();
  const dir = path.join(draftsDir, 'feed');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `hn-${date}.md`), renderMarkdown(top, date));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Fail-soft: any error writes nothing. process.exit also drops sockets left open by an aborted fetch.
  main().then(() => process.exit(0), () => process.exit(0));
}
