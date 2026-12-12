// Reddit, posted by hand (SP-RD). PURE and client-safe: no import, no network. shippost sends
// nothing to Reddit: the board builds a submit link for the author's own browser, and the author
// pastes the post's address back so the ledger can count it.
//
// ASSUMED: the prefilled submit address (`/r/<sub>/submit?title=...&text=...`) is not printed in any
// Reddit document we could read, and reddit.com was not fetched to test it. The board always offers
// Copy title, Copy text and a plain link to the submit page beside it.

/** A note per subreddit stays short: the self promotion rule and when the project last posted. */
export const NOTE_MAX = 500;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const HOSTS = new Set(["reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com"]);

/** A subreddit's name without its "r/", or null when it is not 3 to 21 letters, digits or underscores. */
export function subredditName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.trim().replace(/^\/?r\//i, "");
  return /^[A-Za-z0-9_]{3,21}$/.test(name) ? name : null;
}

/** Reddit's submit page for that subreddit with the title and text prefilled, or null for a bad name. */
export function redditSubmitUrl(subreddit: string, title: string, text: string): string | null {
  const sub = subredditName(subreddit);
  if (!sub) return null;
  return `https://www.reddit.com/r/${sub}/submit?title=${encodeURIComponent(title)}&text=${encodeURIComponent(text)}`;
}

/** The submit page with nothing prefilled: the plain link, whatever Reddit does with the parameters. */
export function redditSubmitPage(subreddit: string): string | null {
  const sub = subredditName(subreddit);
  return sub ? `https://www.reddit.com/r/${sub}/submit` : null;
}

/**
 * A Reddit post's address: https on reddit.com (www., old., new.), no user:password, shaped
 * /r/<sub>/comments/<id>/... Returns its subreddit and post id, or null for anything else.
 */
export function redditPostOf(url: unknown): { subreddit: string; id: string } | null {
  if (typeof url !== "string" || !url.trim()) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port || !HOSTS.has(u.hostname.toLowerCase())) return null;
  const m = /^\/r\/([A-Za-z0-9_]{3,21})\/comments\/([a-z0-9]{1,16})(?:\/|$)/i.exec(u.pathname);
  return m ? { subreddit: m[1], id: m[2].toLowerCase() } : null;
}

type LineLike = { at: string; brand: string; channel: string; url: string; account?: string };

/**
 * That project's latest Reddit post in that subreddit (by its address), or null. A hand mark with no address never counts.
 * With `account` (the project's Reddit username), another project's post from that same account counts too:
 * Reddit judges the account, not the project.
 */
export function lastRedditPostAt(ledgerLines: LineLike[], brand: string, subreddit: string, account = ""): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const l of postsIn(ledgerLines, brand, subreddit, account)) {
    const ms = Date.parse(l.at);
    if (ms > bestMs) {
      bestMs = ms;
      best = l.at;
    }
  }
  return best;
}

/** That project, or its Reddit account under another project, posted in that subreddit within the 7 days before `now`. */
export function postedRecently(ledgerLines: LineLike[], brand: string, subreddit: string, now: Date, account = ""): boolean {
  return postsIn(ledgerLines, brand, subreddit, account).some((l) => {
    const age = now.getTime() - Date.parse(l.at);
    return age >= 0 && age <= WEEK_MS;
  });
}

/**
 * The Reddit lines of that project, or of that account (case-insensitive; an empty account matches no other
 * project), whose address is a post in that subreddit (case-insensitive), with a readable time.
 */
function postsIn(ledgerLines: LineLike[], brand: string, subreddit: string, account: string): LineLike[] {
  const sub = subredditName(subreddit)?.toLowerCase();
  if (!sub || !Array.isArray(ledgerLines)) return [];
  const acct = account.trim().replace(/^u\//i, "").toLowerCase();
  const sameAccount = (l: LineLike) => acct !== "" && (l.account ?? "").trim().replace(/^u\//i, "").toLowerCase() === acct;
  return ledgerLines.filter(
    (l) => l && (l.brand === brand || sameAccount(l)) && l.channel === "reddit" && redditPostOf(l.url)?.subreddit.toLowerCase() === sub && Number.isFinite(Date.parse(l.at))
  );
}
