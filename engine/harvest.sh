#!/bin/bash
# harvest.sh — gather raw material for the shippost content engine.
# Prints a plain-text digest to stdout. Side effect: ensures the drafts dir exists.
# Usage: harvest.sh [DAYS]   (default = config harvest.windowDays)
#
# Config-driven (sources lib/config.sh). Never aborts on a missing/non-git repo.

SELF_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/config.sh
source "$SELF_DIR/lib/config.sh"

DAYS="${1:-$CFG_HARVEST_DAYS}"
BOOST_DIR="$CFG_OUTPUT_DIR"
RECENT_POSTS="$BOOST_DIR/$CFG_RECENT_POSTS_FILE"
# SHIPPOST_CHANNEL=x: X has its own drafts, rejects and voice corpus in the x/ subfolder.
CHANNEL="${SHIPPOST_CHANNEL:-linkedin}"
X_DIR="$BOOST_DIR/x"
# The folder whose drafts and rejects this run reads instead of LinkedIn's: another project's
# (SHIPPOST_BRAND_DIR, app/lib/brands.ts), or the own subfolder of Facebook, Instagram, Reddit or TikTok.
OWN_DIR="${SHIPPOST_BRAND_DIR:-}"
case "$CHANNEL" in facebook|instagram|reddit|tiktok) [ -z "$OWN_DIR" ] && OWN_DIR="$BOOST_DIR/$CHANNEL" ;; esac
VOICE_SAMPLE="$BOOST_DIR/$CFG_VOICE_SAMPLE_FILE"

mkdir -p "$BOOST_DIR"

# Optional project scope from the app (env). Matched against the allowlist ONLY — the
# allowlist stays the sole set of repos ever mined. A scope matching no allowlisted repo
# falls back to the full allowlist (never an empty harvest). Notes go to stderr so they
# don't pollute the stdout digest.
SCOPE="${SHIPPOST_PROJECT:-}"
if [ -n "$SCOPE" ] && [ -f "$CFG_REPO_ALLOWLIST" ]; then
  _match=0
  while IFS= read -r _l; do
    case "$_l" in ''|\#*) continue ;; esac
    case "$_l" in "~"|"~/"*) _r="${HOME}${_l#\~}" ;; *) _r="$_l" ;; esac
    [ "$(basename "$_r")" = "$SCOPE" ] && { _match=1; break; }
  done < "$CFG_REPO_ALLOWLIST"
  if [ "$_match" -eq 0 ]; then
    echo "shippost: scope '$SCOPE' not in allowlist — using full allowlist (prompt-level focus only)" >&2
    SCOPE=""
  fi
fi

echo "=================================================================="
echo "SHIPPOST HARVEST   (window: last ${DAYS} days)"
echo "=================================================================="

# ---------- WHO YOU ARE (profile context) ----------
echo
echo "### WHO YOU ARE — profile context (ground every post in this; never contradict it)"
if [ -n "$CFG_PORTFOLIO_DATA_DIR" ] && [ -f "$CFG_PORTFOLIO_DATA_DIR/personal-data.js" ]; then
  # Optional: extract bio from a portfolio data file (filters out contact fields).
  sed -n '/personalData = {/,/^}/p' "$CFG_PORTFOLIO_DATA_DIR/personal-data.js" \
    | grep -vE "email:|phone:|address:|github:|linkedIn:|resume:|profile:" | sed 's/^/  /'
  if [ -f "$CFG_PORTFOLIO_DATA_DIR/experience.js" ]; then
    echo "  -- experience --"
    grep -E "title:|company:|duration:" "$CFG_PORTFOLIO_DATA_DIR/experience.js" | sed 's/^ *//; s/^/    /'
  fi
else
  echo "  Name: $CFG_AUTHOR_NAME"
  [ -n "$CFG_AUTHOR_BIO" ] && echo "  $CFG_AUTHOR_BIO" | fold -s -w 80 | sed 's/^/  /'
fi

# ---------- BRAND (the page you post to) ----------
# Another project (app/lib/brands.ts, SHIPPOST_BRAND_NAME): its own name and site, never the main
# brand's offers or landing URL.
if [ -n "${SHIPPOST_BRAND_NAME:-}" ]; then
  echo
  echo "### BRAND - the project these posts are for"
  echo "  Name: $SHIPPOST_BRAND_NAME   (kind: ${SHIPPOST_BRAND_KIND:-portfolio})"
  [ -n "${SHIPPOST_BRAND_SITE:-}" ] && echo "  Site URL: $SHIPPOST_BRAND_SITE   (the first-comment link; never invent other links)"
  echo "  Write in the author's real, human first-person voice, no marketing adjectives."
else
echo
echo "### BRAND — the company page these posts go on (the author's own brand)"
echo "  Name: $CFG_BRAND_NAME"
[ -n "$CFG_BRAND_TAGLINE" ] && echo "  Tagline: \"$CFG_BRAND_TAGLINE\""
[ -n "$CFG_BRAND_OFFERS" ]  && echo "  Offers: $CFG_BRAND_OFFERS"
[ -n "$CFG_BRAND_VIBE" ]    && echo "  Vibe: $CFG_BRAND_VIBE"
[ -n "$CFG_BRAND_SITE_URL" ] && echo "  Site URL: $CFG_BRAND_SITE_URL   (the first-comment link for every pillar except client-outcome; never invent other links)"
[ -n "$CFG_BRAND_AUDIENCE" ] && echo "  Audience (WHO THIS IS FOR): $CFG_BRAND_AUDIENCE"
[ -n "$CFG_BRAND_LANDING_URL" ] && echo "  Landing URL: $CFG_BRAND_LANDING_URL   (the first-comment link for client-outcome posts ONLY; this exact URL, never extended)"
echo "  IMPORTANT: you may name the brand and frame posts around it, but write in"
echo "  the author's real, human first-person voice — do NOT copy marketing adjectives."
[ -n "$CFG_LOGO_PATH" ] && [ -f "$CFG_LOGO_PATH" ] && echo "  (A brand logo exists; the author attaches it manually when they want it — NEVER suggest the logo as one of the 3 suggested visuals.)"
fi

# ---------- SCRUB hints ----------
echo
echo "### SCRUB — names/terms to redact or generalize in EVERY option"
[ -n "$CFG_DAYJOB_NAME" ] && echo "  Day job (background only, never the subject): $CFG_DAYJOB_NAME"
if [ -n "$CFG_SCRUB_LIST" ]; then
  echo "  Never name these clients/customers: $CFG_SCRUB_LIST"
fi
echo "  Also strip: people's names (except the author/brand), emails, phones,"
echo "  secrets, tokens, DB names, internal/staging URLs, IPs."

# ---------- PILLAR 1: BUILD-IN-PUBLIC (git activity, allowlist only) ----------
echo
echo "### PILLAR build-in-public  — recent commits in allowlisted repos"
[ -n "$SCOPE" ] && echo "  (scoped to project: $SCOPE)"
# A "product" project (app/lib/brands.ts) is mined from its own repos only (SHIPPOST_BRAND_REPOS,
# one absolute path per line, each also on the allowlist). Any other kind mines the whole allowlist.
PRODUCT_ONLY=0
[ "${SHIPPOST_BRAND_KIND:-}" = "product" ] && PRODUCT_ONLY=1
[ "$PRODUCT_ONLY" -eq 1 ] && echo "  (product project: only its own repos)"
in_brand_repos() { # $1 = repo path
  local want="${1%/}" b
  while IFS= read -r b; do
    [ -n "$b" ] && [ "${b%/}" = "$want" ] && return 0
  done <<< "${SHIPPOST_BRAND_REPOS:-}"
  return 1
}
if [ -f "$CFG_REPO_ALLOWLIST" ]; then
  while IFS= read -r line; do
    case "$line" in ''|\#*) continue ;; esac
    # expand a leading ~ in the allowlist path
    case "$line" in "~"|"~/"*) repo="${HOME}${line#\~}" ;; *) repo="$line" ;; esac
    # honor an optional single-project scope (allowlist-bounded)
    if [ -n "$SCOPE" ] && [ "$(basename "$repo")" != "$SCOPE" ]; then
      continue
    fi
    if [ "$PRODUCT_ONLY" -eq 1 ] && ! in_brand_repos "$repo"; then
      continue
    fi
    if [ ! -d "$repo/.git" ]; then
      echo "  [skip] not a git repo / missing: $repo"
      continue
    fi
    name="$(basename "$repo")"
    subjects="$(git -C "$repo" log --since="${DAYS} days ago" --pretty=format:'  - %s' 2>/dev/null)"
    if [ -z "$subjects" ]; then
      echo "  ($name) no commits in window"
      continue
    fi
    total="$(printf '%s\n' "$subjects" | grep -c .)"
    echo
    echo "  PROJECT: $name   ($repo)   ($total commits in window)"
    printf '%s\n' "$subjects" | head -12
    [ "$total" -gt 12 ] && echo "  … +$((total - 12)) more"
    echo "  --- detail: up to 3 most recent commits (subject + body) ---"
    git -C "$repo" log -3 --since="${DAYS} days ago" --pretty=format:'  • %s%n%w(72,4,4)%b' 2>/dev/null
    echo
    echo "  --- files touched ---"
    git -C "$repo" log --since="${DAYS} days ago" --stat --pretty=format:'' 2>/dev/null \
      | grep '|' | sed 's/^/   /' | sort -u | head -25
  done < "$CFG_REPO_ALLOWLIST"
else
  echo "  [warn] allowlist not found: $CFG_REPO_ALLOWLIST"
  echo "         Copy engine/postable-projects.txt.example and add your repos."
fi

# ---------- PILLAR 2: SMART AI WORKFLOW (your custom skills) ----------
echo
echo "### PILLAR smart-ai-workflow  — custom Claude Code skills you built"
echo "  (each is a candidate 'here is a smart way I use AI' post)"
if [ -d "$CFG_SKILLS_ROOT" ]; then
  for f in "$CFG_SKILLS_ROOT"/*/SKILL.md; do
    [ -f "$f" ] || continue
    case "$f" in *"/linkedin-post/"*|*"/shippost/"*) continue ;; esac
    n="$(grep -m1 '^name:' "$f" | sed 's/name: *//')"
    d="$(grep -m1 '^description:' "$f" | sed 's/description: *//' | tr -d '"' | cut -c1-100)"
    [ -n "$n" ] && printf '  - %s: %s\n' "$n" "$d"
  done
fi

# ---------- PILLAR 3 + 4 hints ----------
echo
echo "### PILLAR cool-repo  — only if you genuinely tried something. NEVER claim to"
echo "    have tried what you didn't."
echo "### PILLAR lesson  — a concrete takeaway tied to real work above (a tradeoff, gotcha, mindset)."
echo "### PILLAR client-outcome  - written for the Audience in the BRAND block: a named industry, the"
echo "    manual process eating their hours, the before/after in hours or money, no tool name in the"
echo "    hook, CTA to the Landing URL. It draws on WHO YOU ARE, the BRAND offers and the Audience,"
echo "    NOT on commits: it is available every run, even when the commit window above is empty."
echo "    Figures come from the harvest or an explicitly hypothetical frame; never an implied real"
echo "    client result, never an invented case study."

# ---------- ANTI-REPETITION: recent drafts ----------
echo
echo "### RECENT DRAFTS — option topics already offered (do NOT repeat these)"
# Draft files whose option topics are listed below. On the X channel: the X drafts, then the latest
# LinkedIn ones, so X does not re-post the same week topic verbatim. (A function, not an inline
# block in the process substitution: bash 3.2 on macOS mis-parses quotes inside <( ... ).)
recent_draft_files() {
  if [ -n "$OWN_DIR" ]; then
    ls -1t "$OWN_DIR"/*.md 2>/dev/null | head -"$CFG_RECENT_DRAFTS" # another project's, or the channel's, own drafts
  elif [ "$CHANNEL" = "x" ]; then
    ls -1t "$X_DIR"/*.md 2>/dev/null | head -"$CFG_RECENT_DRAFTS"
    ls -1t "$BOOST_DIR"/*.md 2>/dev/null | head -3
  else
    ls -1t "$BOOST_DIR"/*.md 2>/dev/null | head -"$CFG_RECENT_DRAFTS"
  fi
}
found=0
while IFS= read -r d; do
  [ -n "$d" ] || continue
  echo "  --- $(basename "$d") ---"
  grep '^## ' "$d" 2>/dev/null | sed 's/^## /    /'
  found=1
done < <(recent_draft_files)
[ "$found" -eq 0 ] && echo "  (none yet — this is the first run)"

# ---------- REJECTED ANGLES: options the author thumbed down in the app ----------
# Written by the app's "Not for me" button to .rejects.jsonl (one JSON object per line).
# We surface the recent rejected topics so the model avoids them and close variants.
REJECTS_LOG="$BOOST_DIR/.rejects.jsonl"
[ "$CHANNEL" = "x" ] && REJECTS_LOG="$X_DIR/.rejects.jsonl"
[ -n "$OWN_DIR" ] && REJECTS_LOG="$OWN_DIR/.rejects.jsonl"
if [ -f "$REJECTS_LOG" ]; then
  # length<=120 guards against a pathological topic bloating (or injecting structure into) the prompt
  rejected="$(tail -n 60 "$REJECTS_LOG" 2>/dev/null | jq -r '.topic // empty' 2>/dev/null | awk 'NF && length<=120' | sort -u)"
  if [ -n "$rejected" ]; then
    echo
    echo "### REJECTED ANGLES — the author thumbed these down; do NOT offer them again or close variants"
    printf '%s\n' "$rejected" | sed 's/^/  - /'
  fi
fi

# ---------- YOUR RECENT POSTS (capped) ----------
# FIX: only inject the last N posts so this can't grow unbounded and flood the prompt.
print_corpus() { # $1 = file, $2 = heading
  [ -f "$1" ] || return 0
  echo
  echo "### $2"
  echo "    (most recent $CFG_RECENT_POSTS_MAX shown)"
  awk -v max="$CFG_RECENT_POSTS_MAX" '
    function flush() { if (cur ~ /[^[:space:]]/) blocks[++n]=cur; cur="" }
    /^---[[:space:]]*$/ { flush(); next }
    { cur = cur $0 "\n" }
    END {
      flush()
      start = (n > max) ? n - max + 1 : 1
      for (i = start; i <= n; i++) printf "%s\n---\n", blocks[i]
    }
  ' "$1" | sed 's/^/  /'
}
if [ "$CHANNEL" = "x" ]; then
  # The X corpus first (the short-form voice), then the LinkedIn one as a voice seed only.
  print_corpus "$X_DIR/$CFG_RECENT_POSTS_FILE" "YOUR RECENT X POSTS - match this voice AND do not repeat these themes"
  print_corpus "$RECENT_POSTS" "YOUR RECENT LINKEDIN POSTS - long-form, match the voice, not the length"
else
  print_corpus "$RECENT_POSTS" "YOUR RECENT LINKEDIN POSTS — match this voice AND do not repeat these themes"
fi

# ---------- FEED ITEMS: screenshots/text the author dropped for react-to-the-feed ----------
# ponytail: the newest hn digest plus the newest 5 other files in <draftsDir>/feed/ (the author curates), so a
# daily hn-<date>.md never pushes a saved screenshot out; no scraping (Reddit anon JSON is 403).
FEED_DIR="$BOOST_DIR/feed"
# Today's Hacker News front page (dev/AI titles) lands in feed/hn-<date>.md. Fail-soft: offline, API
# down or slow (the script gives up after 10 s) just leaves the existing feed files as they are.
if command -v node >/dev/null 2>&1; then
  node "$SELF_DIR/../app/scripts/feed-scan.mjs" >/dev/null 2>&1 || true
fi
if [ -d "$FEED_DIR" ] && [ -n "$(ls -A "$FEED_DIR" 2>/dev/null)" ]; then
  echo
  echo "### FEED ITEMS - trending posts the author saved for the react-to-the-feed pillar (Read each image; .txt/.md are pasted posts)"
  ls -t "$FEED_DIR" | awk '/^hn-/ { if (!h++) print; next } o++ < 5' | while IFS= read -r f; do echo "  $FEED_DIR/$f"; done
fi

# ---------- POST PERFORMANCE: real LinkedIn numbers (app/scripts/linkedin-stats.mjs) ----------
if [ -f "$BOOST_DIR/.linkedin/stats.md" ]; then
  echo
  cat "$BOOST_DIR/.linkedin/stats.md"
fi

# ---------- YOUR VOICE - REAL EXAMPLES: top native posts + the author's own edits ----------
# Fail-soft: no node, no files or a corrupt file prints nothing and never aborts the harvest.
# LinkedIn voice only: the X channel has its own corpus.
if [ "$CHANNEL" != "x" ] && command -v node >/dev/null 2>&1; then
  VOICE_EX="$(node "$SELF_DIR/../app/scripts/voice-examples.mjs" "$BOOST_DIR" 2>/dev/null || true)"
  if [ -n "$VOICE_EX" ]; then
    echo
    echo "$VOICE_EX"
  fi
fi

# ---------- VOICE SAMPLE (optional) ----------
if [ -f "$VOICE_SAMPLE" ]; then
  echo
  echo "### VOICE SAMPLE (match this tone — a real past post you wrote)"
  sed 's/^/  /' "$VOICE_SAMPLE"
fi

echo
echo "=================================================================="
