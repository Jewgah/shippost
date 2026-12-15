#!/bin/bash
# generate.sh — scheduler wrapper for the shippost content engine.
#  - enforces the minGapHours gap (so daily firing => every other day; a weekly schedule
#    wants a lower gap, see engine/schedule/)
#  - runs the engine headless on the user's own Claude subscription
#  - notifies on success AND failure so silent breakage surfaces, writes the run's outcome
#    to .last_generate.json, and appends failures to .failures.log
#
# Config-driven (sources lib/config.sh). Safe to run by hand or from launchd/cron.

SELF_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/config.sh
source "$SELF_DIR/lib/config.sh"
set +e  # we handle errors explicitly below

# --force (or SHIPPOST_FORCE=1) skips the 2-day guard — used by on-demand runs
# (the app's "Generate" button, or a manual `generate.sh --force`).
FORCE=0
case "${1:-}" in --force|-f) FORCE=1 ;; esac
[ "${SHIPPOST_FORCE:-0}" = "1" ] && FORCE=1

# SHIPPOST_CHANNEL=x (or facebook, instagram, reddit, tiktok): everything this run owns (drafts, picks, run
# log, result) lives in that channel's subfolder of the drafts dir, so the LinkedIn side never sees
# it. Unset = LinkedIn, as ever. Any other value is LinkedIn, as before.
CHANNEL="${SHIPPOST_CHANNEL:-linkedin}"
BOOST_DIR="$CFG_OUTPUT_DIR"
case "$CHANNEL" in
  x|facebook|instagram|reddit|tiktok) BOOST_DIR="$CFG_OUTPUT_DIR/$CHANNEL" ;;
  *) CHANNEL=linkedin ;;
esac
# SHIPPOST_BRAND_DIR: a project other than the main one (app/lib/brands.ts) owns this run's folder,
# <draftsDir>/brands/<id>/<channel>/. Unset = the main project, as ever.
[ -n "${SHIPPOST_BRAND_DIR:-}" ] && BOOST_DIR="$SHIPPOST_BRAND_DIR"
LAST_RUN="$BOOST_DIR/.last_run"
LOG="$BOOST_DIR/.run.log"
MIN_GAP=$(( CFG_MIN_GAP_HOURS * 3600 ))

mkdir -p "$BOOST_DIR"

notify() { # $1 = message, $2 = sound (macOS only)
  [ "${SHIPPOST_NO_NOTIFY:-0}" = "1" ] && return 0 # tests/CI: no desktop notifications
  if [ "$(uname)" = "Darwin" ]; then
    local url="http://localhost:${CFG_APP_PORT:-3030}/"
    # Resolve terminal-notifier even under a minimal launchd PATH: try PATH first,
    # then the usual Homebrew locations (arm64 + Intel).
    local tn
    tn="$(command -v terminal-notifier 2>/dev/null)"
    if [ -z "$tn" ]; then
      for c in /opt/homebrew/bin/terminal-notifier /usr/local/bin/terminal-notifier; do
        [ -x "$c" ] && { tn="$c"; break; }
      done
    fi
    if [ -n "$tn" ]; then
      # terminal-notifier lets the notification's CLICK open the app.
      "$tn" -title "shippost" -message "$1" -execute "'$SELF_DIR/../app/scripts/open-dashboard.sh' '$url'" ${2:+-sound "$2"} >/dev/null 2>&1
    else
      # Fallback: a plain notification. NOTE: clicking an osascript notification
      # opens Script Editor (a macOS quirk — osascript "owns" the notification).
      # Install terminal-notifier for a clickable "open shippost" action:
      #   brew install terminal-notifier
      /usr/bin/osascript -e "display notification \"$1\" with title \"shippost\" sound name \"$2\"" 2>/dev/null
    fi
  elif command -v notify-send >/dev/null 2>&1; then
    notify-send "shippost" "$1" 2>/dev/null
  else
    echo "shippost: $1" >&2
  fi
}

# --- the weekly fan-out (the Sunday run) ---
# The plain run (launchd, or by hand without --force: LinkedIn of the main project, no stamp) also drafts
# every connected social of every project. app/scripts/socials.mjs prints one line per (project, channel)
# pair (lib/brands.ts weeklyPairs: x, facebook or instagram, keys file present, not notPlanned) with the
# env the app's Generate button would set (SHIPPOST_CHANNEL, the channel's rules, SHIPPOST_BRAND_DIR...).
# Each pair is one run of this script in its own subshell, with its own 2-day guard: one failing never
# stops the next. announce() then sends ONE notification for the whole run.
FANOUT=0
[ "$CHANNEL" = "linkedin" ] && [ -z "${SHIPPOST_BRAND_DIR:-}" ] && [ -z "${SHIPPOST_STAMP:-}" ] && [ "$FORCE" -ne 1 ] && FANOUT=1

find_node() { # node, even under a minimal launchd/cron PATH
  local c
  c="$(command -v node 2>/dev/null)"
  if [ -z "$c" ]; then
    for c in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$c" ] && break; c=""; done
  fi
  printf '%s' "$c"
}

# Sets FANOUT_SUMMARY ("acme Facebook 5, acme Instagram failed", "" when no pair) and FANOUT_FAILED.
fan_out() {
  FANOUT_SUMMARY="" FANOUT_FAILED=0
  local node_bin line label dir pstamp n
  node_bin="$(find_node)"
  if [ -z "$node_bin" ]; then
    echo "$(date '+%F %T') fan-out: node not found, the other socials are not drafted" >> "$LOG"
    return 0
  fi
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    label="$(jq -r '.label' <<< "$line")"
    dir="$(jq -r '.dir' <<< "$line")"
    pstamp="$(date +%F_%H%M%S)"
    echo "$(date '+%F %T') fan-out: drafting $label" >> "$LOG"
    (
      while IFS= read -r -d '' kv; do export "${kv?}"; done < <(jq -j '.env | to_entries[] | select(.key | test("^SHIPPOST_[A-Z_]+$")) | "\(.key)=\(.value)\u0000"' <<< "$line")
      # stdin from /dev/null: the run must never read the rest of the pair list.
      SHIPPOST_STAMP="$pstamp" SHIPPOST_NO_NOTIFY=1 bash "$SELF_DIR/generate.sh" < /dev/null
    ) >> "$LOG" 2>&1
    # The pair's own result file: written by this run (its stamp) or left from an older one (guard skip).
    # No result file at all is a failure too: only an older result means the guard skipped it.
    case "$(jq -r --arg s "$pstamp" 'if .date != $s then "skipped" elif .ok then "ok" else "failed" end' "$dir/.last_generate.json" 2>/dev/null)" in
      ok) n="$(grep -cE '^## .*Option [0-9]+' "$dir/$pstamp.md")" ;;
      skipped) n="skipped (drafted in the last ${CFG_MIN_GAP_HOURS}h)" ;;
      *) n="failed"; FANOUT_FAILED=1 ;;
    esac
    echo "$(date '+%F %T') fan-out: $label $n" >> "$LOG"
    FANOUT_SUMMARY="${FANOUT_SUMMARY:+$FANOUT_SUMMARY, }$label $n"
  done < <(SHIPPOST_CONFIG="$CONFIG" "$node_bin" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$SELF_DIR/../app/scripts/socials.mjs" 2>> "$LOG")
}

# The run's one notification. On the plain run the connected socials are drafted first and the message
# adds how many drafts wait on each; any other run notifies its own message, as before.
announce() { # $1 = this run's message ("" when it has none: skipped by the guard), $2 = its sound
  local msg="$1" sound="$2"
  if [ "$FANOUT" -eq 1 ]; then
    fan_out
    if [ -n "$FANOUT_SUMMARY" ]; then
      msg="${msg:+$msg. }Other socials waiting for your OK: $FANOUT_SUMMARY"
      [ "$FANOUT_FAILED" -eq 1 ] && sound="Basso"
    fi
  fi
  [ -n "$msg" ] || return 0
  echo "$(date '+%F %T') notify: $msg" >> "$LOG"
  notify "$msg" "$sound"
}

# --- 2-day guard (skipped when --force / on-demand) ---
now=$(date +%s)
if [ "$FORCE" -ne 1 ] && [ -f "$LAST_RUN" ]; then
  last=$(cat "$LAST_RUN" 2>/dev/null || echo 0)
  case "$last" in ''|*[!0-9]*) last=0 ;; esac # a corrupt .last_run must not break the arithmetic
  if [ $((now - last)) -lt "$MIN_GAP" ]; then
    echo "$(date '+%F %T') guard: only $((now - last))s since last run (< ${MIN_GAP}s), skipping" >> "$LOG"
    announce "" "Glass" # the other socials keep their own guard
    exit 0
  fi
fi

today=$(date +%F)
# Each run gets its own timestamped file so multiple generations on the same day
# don't overwrite each other. The app passes SHIPPOST_STAMP so it can predict the
# output path; scheduled/manual runs fall back to computing their own.
stamp="${SHIPPOST_STAMP:-$(date +%F_%H%M%S)}"
draft="$BOOST_DIR/$stamp.md"
echo "$(date '+%F %T') starting generation -> $draft" >> "$LOG"

SKILL_MD="$CFG_SKILL_MD"
[ "$CHANNEL" = "x" ] && SKILL_MD="$CFG_ENGINE_DIR/SKILL-x.md"
PROMPT="Run the shippost post pipeline now. Read and follow $SKILL_MD exactly, start to finish. Language: $CFG_LANGUAGE. Today is $today. Produce 5 ranked, distinct options and save them to this exact path: $draft . Do not ask any questions — make the best editorial choices and write the file."

# Optional per-run steering passed from the app via env vars. Appended to the prompt;
# SHIPPOST_PROJECT additionally scopes the harvest (see harvest.sh).
FOCUS=""
[ -n "${SHIPPOST_PROJECT:-}" ]  && FOCUS="$FOCUS Scope this run to the project '${SHIPPOST_PROJECT}' only — base every option on that project's recent work."
if [ -n "${SHIPPOST_BRAND_NAME:-}" ]; then
  _site="${SHIPPOST_BRAND_SITE:+ (site: ${SHIPPOST_BRAND_SITE})}"
  case "${SHIPPOST_BRAND_KIND:-portfolio}" in
    product)  FOCUS="$FOCUS Write for the project '${SHIPPOST_BRAND_NAME}'${_site}, a single product: every option is about this product only, from its own repos." ;;
    personal) FOCUS="$FOCUS Write for the project '${SHIPPOST_BRAND_NAME}'${_site}, a personal account: first-person posts by the author." ;;
    *)        FOCUS="$FOCUS Write for the project '${SHIPPOST_BRAND_NAME}'${_site}, a portfolio: what was built across all the postable repos." ;;
  esac
fi
[ -n "${SHIPPOST_CATEGORY:-}" ] && FOCUS="$FOCUS Bias the 5 options toward the '${SHIPPOST_CATEGORY}' pillar."
[ -n "${SHIPPOST_FOCUS:-}" ]    && FOCUS="$FOCUS Direction from the user — honor it above generic editorial choices: \"${SHIPPOST_FOCUS}\"."
if [ -n "$FOCUS" ]; then
  PROMPT="$PROMPT  Additional steering for THIS run:$FOCUS"
  echo "$(date '+%F %T') steering:$FOCUS" >> "$LOG"
fi
# Quality mode: an unsteered LinkedIn run drafts at most 2 options, each reacting to a feed item, or
# none at all (SKILL.md Step 3.5). A steered run is the author asking for options, so it keeps 5.
QUALITY=0
if [ -z "$FOCUS" ] && [ "$CHANNEL" = "linkedin" ]; then
  QUALITY=1
  PROMPT="$PROMPT  QUALITY MODE: follow Step 3.5 of the SKILL. It overrides the 5 above: at most 2 options, zero when nothing in the feed passes its bar."
fi

# Posting mode (personal-only is the default; company mode is opt-in in Settings).
if [ "$CHANNEL" = "x" ]; then
  : # X has no company/personal split: SKILL-x.md fully specifies the format
elif [ "$CHANNEL" = "facebook" ] || [ "$CHANNEL" = "instagram" ] || [ "$CHANNEL" = "reddit" ] || [ "$CHANNEL" = "tiktok" ]; then
  # The LinkedIn pipeline's format, one post per option, written to the channel's own rules
  # (SHIPPOST_CHANNEL_RULES: the app's text-rules table, app/lib/channelRules.ts).
  PROMPT="$PROMPT  Channel: $CHANNEL, NOT LinkedIn. Write each option as ONE post for $CHANNEL, in that platform's native style. Put that single post under '**A. Company post**' and OMIT section B entirely. Everything else (header, '**C. First comment**' when the option has a link, _Why it works:_, _Suggested visuals:_) stays as specified. Rules: ${SHIPPOST_CHANNEL_RULES:-keep it short}"
elif [ "${SHIPPOST_COMPANY_MODE:-0}" = "1" ]; then
  PROMPT="$PROMPT  Mode: COMPANY — each option keeps a company-page post (section A) AND a short first-person repost caption (section B), exactly as the SKILL specifies."
else
  PROMPT="$PROMPT  Mode: PERSONAL-ONLY — write each option as ONE first-person post for the author's OWN LinkedIn profile (not a company page). Put that single post under '**A. Company post**' and OMIT section B entirely (no repost caption). Everything else (header, '**C. First comment**' when the option has a link, _Why it works:_, _Suggested visuals:_) stays as specified."
fi

# shellcheck disable=SC2086 # CFG_ALLOWED_TOOLS is a deliberate space-separated arg list
"$CFG_CLAUDE_BIN" -p "$PROMPT" \
  --allowed-tools $CFG_ALLOWED_TOOLS \
  --model "$CFG_MODEL" \
  >> "$LOG" 2>&1
rc=$?

RESULT="$BOOST_DIR/.last_generate.json"
FAILURES="$BOOST_DIR/.failures.log"
PICKS="$BOOST_DIR/$CFG_PICKS_LOG_FILE"

# Machine-readable outcome of THIS run, in the shape the app writes after a button run
# ({ok, date, finishedAt, code}; see app/app/api/generate/route.ts), so a scheduled run
# leaves the same trace instead of a file only the app ever refreshed.
write_result() { # $1 = ok (true|false), $2 = exit code
  jq -nc --argjson ok "$1" --arg date "$stamp" --argjson finishedAt "$(( $(date +%s) * 1000 ))" --argjson code "$2" \
    '{ok: $ok, date: $date, finishedAt: $finishedAt, code: $code}' > "$RESULT.tmp" 2>/dev/null \
    && mv -f "$RESULT.tmp" "$RESULT"
}

# Unpicked drafts newer than the newest pick: draft ids sort lexically (YYYY-MM-DD_HHMMSS),
# so "newer" is a string compare against the picked draft's id. $1 = that id.
count_waiting() {
  local picked n=0 f id
  local LC_ALL=C # deterministic string compare whatever locale the caller runs under
  picked="$(jq -R 'fromjson? | .date? // empty | select(type=="string")' "$PICKS" 2>/dev/null | jq -rs 'unique[]' 2>/dev/null)"
  for f in "$BOOST_DIR"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*.md; do
    [ -f "$f" ] || continue
    id="$(basename "$f" .md)"
    [[ "$id" > "$1" ]] || continue
    grep -qxF "$id" <<< "$picked" && continue
    grep -q '^_No post today:_' "$f" 2>/dev/null && continue # a quality-mode run with nothing to pick
    n=$((n + 1))
  done
  printf '%s' "$n"
}

# The success notification: the plain "drafts ready" line, unless the author has gone quiet
# (newest pick older than 5 days). Then it says for how long and how many drafts are waiting,
# so a batch nobody reads stops looking like success. jq's fromdateiso8601 rejects the
# fractional seconds every app-written ts carries, hence the sub() before parsing.
success_message() {
  local msg="5 drafts ready, open the shippost app and pick one"
  if [ "${QUALITY:-0}" = "1" ]; then
    if grep -q '^_No post today:_' "$draft" 2>/dev/null; then
      printf '%s' "no post today: nothing in the feed was worth reacting to"; return
    fi
    local n
    n="$(grep -cE '^## (⭐ )?Option [0-9]+' "$draft" 2>/dev/null)"
    case "${n:-0}" in
      0) ;; # no option header it can count: keep the default line
      1) msg="1 draft ready, open the shippost app" ;;
      *) msg="$n drafts ready, open the shippost app and pick one" ;;
    esac
  fi
  [ "$CHANNEL" = "x" ] && msg="5 X drafts ready, open the shippost app and pick one"
  case "$CHANNEL" in facebook|instagram|reddit|tiktok) msg="5 $CHANNEL drafts ready, open the shippost app and pick one" ;; esac
  [ -f "$PICKS" ] || { printf '%s' "$msg"; return; }
  local newest last_epoch last_date days waiting
  newest="$(jq -R 'fromjson? | select(type == "object" and (.ts | type) == "string" and (.date | type) == "string")
                   | {date: .date, epoch: (.ts | sub("\\.[0-9]+"; "") | try fromdateiso8601 catch empty)}' "$PICKS" 2>/dev/null \
            | jq -rs 'max_by(.epoch) // empty | "\(.epoch) \(.date)"' 2>/dev/null)"
  [ -n "$newest" ] || { printf '%s' "$msg"; return; }
  last_epoch="${newest%% *}"
  last_date="${newest#* }"
  days=$(( ($(date +%s) - last_epoch) / 86400 ))
  if [ "$days" -gt 5 ]; then
    waiting="$(count_waiting "$last_date")"
    local unit="drafts"
    [ "$waiting" -eq 1 ] && unit="draft"
    msg="you have not posted in $days days, $waiting $unit waiting"
  fi
  printf '%s' "$msg"
}

# Render the ⭐ option's image with the local ComfyUI, if one is already running. BEST EFFORT
# ONLY: ComfyUI is optional, the renderer exits 2 (in about a second) when it isn't reachable,
# and this function always returns 0 - a batch of drafts is the product, an image is a bonus.
# This deliberately does NOT start ComfyUI: loading a 17 GB checkpoint from a background job on
# a machine that may be asleep or busy is not something a scheduled run should decide to do.
# The asymmetry is on purpose: the app's /api/render IS allowed to start it, because clicking
# "Render image" is a human making that decision on a machine they are sitting at.
#
# Only the top pick is rendered, one image at a time - the checkpoint needs ~20-24 GB of unified
# memory. Every other option gets a "Render image" button in the app.
#
# Called AFTER notify() on purpose: the author hears about the drafts first (on the plain run, once
# the other socials are drafted too, see announce), and the render (~80 s warm) happens behind that. It takes the SAME `.rendering` lock the app's /api/render
# route uses, so a scheduled render and a button click can never load the model twice at once.
render_star_visual() {
  [ "$CHANNEL" != "linkedin" ] && return 0 # LinkedIn only: X and the newer channels have no star render
  [ -f "$CFG_ENGINE_DIR/render-visual.mjs" ] || return 0

  # Resolve node under a minimal launchd/cron PATH, exactly as notify() resolves
  # terminal-notifier: engine/schedule/crontab.example ships a PATH without /opt/homebrew/bin.
  local node_bin
  node_bin="$(command -v node 2>/dev/null)"
  if [ -z "$node_bin" ]; then
    for c in /opt/homebrew/bin/node /usr/local/bin/node; do
      [ -x "$c" ] && { node_bin="$c"; break; }
    done
  fi
  if [ -z "$node_bin" ]; then
    echo "$(date '+%F %T') render: node not found on PATH, skipping" >> "$LOG"
    return 0
  fi

  local pair n prompt
  # One awk pass: inside the ⭐ option's block, take its number and its FIRST AI prompt.
  pair="$(awk '
    /^##/ {
      instar = ($0 ~ /⭐/)
      if (instar && match($0, /Option[ ]+[0-9]+/)) {
        n = substr($0, RSTART, RLENGTH); sub(/Option[ ]+/, "", n)
      }
    }
    instar && !found && /AI prompt:[ ]*"/ {
      rest = substr($0, index($0, "AI prompt:"))
      rest = substr(rest, index(rest, "\"") + 1)
      q = index(rest, "\"")
      if (q > 1 && n != "") { printf "%s\t%s\n", n, substr(rest, 1, q - 1); found = 1 }
    }
  ' "$draft")"

  if [ -z "$pair" ]; then
    echo "$(date '+%F %T') render: no ⭐ option with an AI prompt, skipping" >> "$LOG"
    return 0
  fi
  n="${pair%%$'\t'*}"
  prompt="${pair#*$'\t'}"

  # Same lock file as the app's /api/render (drafts/.rendering). noclobber makes the create
  # atomic, and a lock older than 15 minutes is treated as a dead run - the same staleness window
  # the app's runLock uses. The app additionally refreshes the lock's mtime while it is alive
  # (its run can span a 3 min engine start plus a 12 min render), so a fresh lock here always
  # means a LIVE app render, never merely a long one.
  local lock="$BOOST_DIR/.rendering" lock_token
  lock_token="generate.sh $$"
  if [ -f "$lock" ] && [ -z "$(find "$lock" -mmin +15 2>/dev/null)" ]; then
    echo "$(date '+%F %T') render: another render is in progress, skipping" >> "$LOG"
    return 0
  fi
  rm -f "$lock"
  if ! (set -o noclobber; echo "$lock_token" > "$lock") 2>/dev/null; then
    echo "$(date '+%F %T') render: could not take the render lock, skipping" >> "$LOG"
    return 0
  fi

  local rrc
  {
    echo "$(date '+%F %T') render: option $n of $stamp"
    SHIPPOST_RENDER_PROMPT="$prompt" "$node_bin" "$CFG_ENGINE_DIR/render-visual.mjs" \
      --draft "$stamp" --option "$n" --out-dir "$BOOST_DIR/.visuals" 2>&1
    # Captured on its own line: the $(date) substitution in the echo below runs first and
    # would reset $? to date's own status, logging every render as "exit 0".
    rrc=$?
    echo "$(date '+%F %T') render: exit $rrc (2 = ComfyUI not running, not an error)"
  } >> "$LOG"
  # Compare-and-delete, matching the app's releaseRunLock: if this render overran the staleness
  # window the app may already have taken the lock over and started its own, and an unconditional
  # rm would hand a third caller the go-ahead to load the checkpoint alongside it.
  if [ "$(cat "$lock" 2>/dev/null)" = "$lock_token" ]; then
    rm -f "$lock"
  fi
  return 0
}

# Every batch joins the board (the one permanent list the dashboard and the auto-poster read), ranked
# by score, each option under a number it keeps for life. Rules in app/scripts/board.mjs. A failed
# merge only means the batch shows under "recent runs" instead: it never fails the run.
merge_into_board() {
  [ "$CHANNEL" != "linkedin" ] && return 0 # the board is LinkedIn's: no other channel merges into it
  local node_bin
  node_bin="$(command -v node 2>/dev/null)"
  if [ -z "$node_bin" ]; then
    for c in /opt/homebrew/bin/node /usr/local/bin/node; do [ -x "$c" ] && node_bin="$c" && break; done
  fi
  if [ -z "$node_bin" ]; then
    echo "$(date '+%F %T') board: node not found, batch not merged" >> "$LOG"
    return 0
  fi
  "$node_bin" "$CFG_ENGINE_DIR/../app/scripts/board-merge.mjs" --batch "$draft" >> "$LOG" 2>&1 || true
  # Batches older than 30 days move to <draftsDir>/archive/ (never deleted, queued posts keep theirs).
  # Fail-soft like the merge: a failure only leaves the old files where they are.
  "$node_bin" "$CFG_ENGINE_DIR/../app/scripts/archive-drafts.mjs" >> "$LOG" 2>&1 || true
}

if [ "$rc" -eq 0 ] && [ -f "$draft" ]; then
  date +%s > "$LAST_RUN"
  write_result true "$rc"
  echo "$(date '+%F %T') SUCCESS: $draft" >> "$LOG"
  # The board is the main project's: another project's drafts stay a plain list (app/page.tsx).
  if [ -z "${SHIPPOST_BRAND_DIR:-}" ]; then merge_into_board; fi
  announce "$(success_message)" "Glass"
  render_star_visual
else
  exists="$([ -f "$draft" ] && echo yes || echo no)"
  # One entry per failure in its own file (the run log buries them under the engine's own
  # output), with the tail of this run's output for a first diagnosis.
  {
    echo "$(date '+%F %T') FAILED rc=$rc draft_exists=$exists stamp=$stamp"
    tail -n 5 "$LOG" 2>/dev/null | sed 's/^/    /'
  } >> "$FAILURES"
  write_result false "$rc"
  echo "$(date '+%F %T') FAILED rc=$rc draft_exists=$exists" >> "$LOG"
  announce "draft generation FAILED (rc=$rc), see .failures.log in your drafts dir" "Basso"
fi
