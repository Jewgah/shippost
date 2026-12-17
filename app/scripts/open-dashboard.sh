#!/bin/bash
# Notification click target: start the shippost dashboard if it is down, then show $1.
# A plain `terminal-notifier -open` landed on a dead localhost:3030 when the 9:00 job's
# dev server had died by the time the notification was clicked (Jordan, 09-Dec-2026).
url="${1:-http://localhost:3030/}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" # notifier clicks run with a bare PATH
app="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
up() { curl -s -o /dev/null --max-time 3 http://localhost:3030/; }
if ! up; then
  cd "$app" && nohup npm run dev >>"$app/.dashboard.log" 2>&1 &
  for _ in $(seq 60); do up && break; sleep 1; done
fi
# Always Firefox (Jordan, 17-Dec-2026: "open shippost on firefox always. even from mac notifs").
# ponytail: Firefox has no AppleScript tab API, so an open shippost tab cannot be found and reused
# like the old Chrome version did: each click opens a new tab in Firefox's last window (macOS
# switches to its desktop). Plain `open` (default browser) only if Firefox is not installed.
open -a Firefox "$url" 2>/dev/null || open "$url"
