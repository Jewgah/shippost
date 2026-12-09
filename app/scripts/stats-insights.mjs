// Pure analysis of scraped LinkedIn post stats: a quick summary, data-backed insights, and the
// suggestions the drafting engine reads (via stats.md in the harvest). No I/O here: tested in
// test/statsInsights.test.ts. Post shape: { urn, date (ISO), text, sharedText?, kind: 'native'|'share',
// impressions, reactions, comments, reposts }.

const DAY = 86_400_000;

export const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

export const compact = (n) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** What a post looks like, as yes/no traits the insights compare. */
export function features(p) {
  const t = [p.text, p.sharedText].filter(Boolean).join('\n\n'); // a share is judged on what the reader saw
  const words = (p.kind === 'share' ? p.sharedText ?? '' : t).split(/\s+/).filter(Boolean).length;
  return {
    native: p.kind === 'native',
    short: words > 0 && words <= 120,
    noHashtags: !/(^|\s)#\w/.test(t),
    noLinkLine: !/link in (the )?comments?/i.test(t),
    firstPersonOnly: !/\b(we|our|us)\b/i.test(t),
    // Last 3 lines, so a question followed by hashtags or "link in comments" still counts.
    endsOnQuestion: t.trim().split('\n').filter((l) => l.trim()).slice(-3).some((l) => l.includes('?')),
  };
}

// The trait in its "good" form, as the engine should read it.
const TRAITS = {
  native: ['Native posts on your profile', 'shares of a page post', 'Post natively on your profile, never share a page post.'],
  short: ['Posts of 120 words or less', 'longer posts', 'Keep posts under 120 words.'],
  noHashtags: ['Posts without hashtags', 'posts with hashtags', 'Drop hashtags.'],
  noLinkLine: ['Posts without a "link in comments" line', 'posts with one', 'Do not end on "link in comments".'],
  firstPersonOnly: ['Posts in "I" voice only', 'posts saying we/our/us', 'Write as "I", never "we" or "our".'],
  endsOnQuestion: ['Posts ending on a question', 'posts that do not', 'End on an honest question to the reader.'],
};

/**
 * @param {Array} posts newest first or any order
 * @param {number} now ms epoch
 */
export function analyze(posts, now = Date.now()) {
  const own = posts.filter((p) => Number.isFinite(p.impressions));
  const age = (p) => (now - Date.parse(p.date)) / DAY;
  const last30 = own.filter((p) => age(p) <= 30);
  const prev30 = own.filter((p) => age(p) > 30 && age(p) <= 60);
  const best = [...own].sort((a, b) => b.impressions - a.impressions)[0] ?? null;
  const er = (ps) => {
    const imp = ps.reduce((s, p) => s + p.impressions, 0);
    const eng = ps.reduce((s, p) => s + p.reactions + p.comments + p.reposts, 0);
    return imp ? Math.round((eng / imp) * 1000) / 10 : 0;
  };
  const summary = {
    posts: own.length,
    last30: { posts: last30.length, impressions: last30.reduce((s, p) => s + p.impressions, 0), median: median(last30.map((p) => p.impressions)), engagementRate: er(last30) },
    prev30: { posts: prev30.length, median: median(prev30.map((p) => p.impressions)) },
    best: best && { urn: best.urn, date: best.date, impressions: best.impressions, snippet: (best.text ?? '').split('\n')[0].slice(0, 90) },
  };

  // A trait counts only with 2+ posts on each side and a 1.5x gap in median impressions.
  // ponytail: medians on a dozen posts, no regression; one viral post can swing a group, so every line carries its n.
  const insights = [];
  const suggestions = [];
  // Style traits are compared among native posts only: shares lose on reach whatever their style,
  // so mixing them in blames the style for the format (seen 2026-12-09: "questions did worse").
  const natives = own.filter((p) => p.kind === 'native');
  for (const [key, [good, bad, advice]] of Object.entries(TRAITS)) {
    if (key !== 'native' && natives.length < 6) continue;
    const pool = key === 'native' ? own : natives;
    const yes = pool.filter((p) => features(p)[key]).map((p) => p.impressions);
    const no = pool.filter((p) => !features(p)[key]).map((p) => p.impressions);
    if (yes.length < 2 || no.length < 2) continue;
    const [my, mn] = [median(yes), median(no)];
    const ratio = mn ? my / mn : my ? Infinity : 1;
    if (ratio >= 1.5) {
      insights.push(`${good}: median ${compact(my)} impressions vs ${compact(mn)} for ${bad} (n=${yes.length} vs ${no.length}).`);
      suggestions.push(advice);
    } else if (ratio <= 1 / 1.5) {
      insights.push(`${good} did WORSE here: median ${compact(my)} vs ${compact(mn)} for ${bad} (n=${yes.length} vs ${no.length}).`);
    }
  }
  if (natives.length < 6) insights.push(`Only ${natives.length} native posts so far: too few to judge style (length, hashtags, questions) yet.`);
  const top = [...own].sort((a, b) => b.impressions - a.impressions);
  return { summary, insights, suggestions, top: top.slice(0, 3), bottom: top.slice(-3).reverse() };
}

/** One line for a notification or a header. */
export function quickLine(a) {
  const s = a.summary;
  if (!s.posts) return 'No post stats yet.';
  const trend = s.prev30.posts ? ` (prev 30 days: ${compact(s.prev30.median)})` : '';
  return `Last 30 days: ${s.last30.posts} posts, median ${compact(s.last30.median)} impressions${trend}. Best ever: ${compact(s.best.impressions)}.`;
}

/** The harvest section: what worked, what did not, what to do. */
export function toMarkdown(a, fetchedAt) {
  const row = (p) => `  - ${compact(p.impressions)} impressions, ${p.reactions} reactions, ${p.comments} comments (${p.kind}, ${p.date.slice(0, 10)}): "${(p.text ?? '').replace(/\s+/g, ' ').slice(0, 140)}"`;
  return [
    `### YOUR POST PERFORMANCE (LinkedIn, read ${fetchedAt.slice(0, 10)}) - write more like the top, less like the bottom`,
    `  ${quickLine(a)}`,
    '  Top posts:',
    ...a.top.map(row),
    '  Weakest posts:',
    ...a.bottom.map(row),
    ...(a.insights.length ? ['  What the numbers say (small sample, medians):', ...a.insights.map((l) => `  - ${l}`)] : []),
    ...(a.suggestions.length ? ['  So:', ...a.suggestions.map((l) => `  - ${l}`)] : []),
  ].join('\n');
}
