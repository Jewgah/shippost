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
# Shippost already open in Chrome: bring THAT tab's window forward, which makes macOS switch to its
# desktop (Jordan, 09-Dec-2026: a new window every click, on a Mac with many desktops). The URL is
# only changed when it differs, so an open page is not reloaded for nothing. First run: macOS asks
# once to let terminal-notifier control Chrome.
if pgrep -xq "Google Chrome"; then
  found="$(osascript - "$url" <<'OSA' 2>/dev/null
on run argv
  set target to item 1 of argv
  tell application "Google Chrome"
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        if (URL of t) starts with "http://localhost:3030" then
          if (URL of t) is not target then set URL of t to target
          set active tab index of w to i
          set index of w to 1
          activate
          return "found"
        end if
      end repeat
    end repeat
  end tell
  return "none"
end run
OSA
)"
  [ "$found" = "found" ] && exit 0
fi
# None open: a NEW window lands on the current desktop; plain `open` reused a Chrome window elsewhere.
open -na "Google Chrome" --args --new-window "$url" 2>/dev/null || open "$url"
