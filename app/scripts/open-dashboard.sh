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
# Several Chromes can run at once (a test browser, a second profile started with its own
# --user-data-dir). Asked by NAME, the wrong one answered, had no shippost tab, and a new window
# opened anyway (Jordan, 10-Dec-2026). So the everyday Chrome is addressed by process id.
main="$(ps -axo pid=,args= | awk '/\/Google Chrome\.app\/Contents\/MacOS\/Google Chrome( |$)/ && !/--user-data-dir/ {print $1; exit}')"
if [ -n "$main" ]; then
  found="$(osascript -l JavaScript - "$main" "$url" <<'JXA' 2>>"$app/.dashboard.log"
function run(argv) {
  const chrome = Application(Number(argv[0]));
  const target = argv[1];
  for (const w of chrome.windows()) {
    const tabs = w.tabs();
    for (let i = 0; i < tabs.length; i++) {
      if (!tabs[i].url().startsWith("http://localhost:3030")) continue;
      if (tabs[i].url() !== target) tabs[i].url = target;
      w.activeTabIndex = i + 1;
      w.index = 1;
      chrome.activate();
      return "found";
    }
  }
  return "none";
}
JXA
)"
  [ "$found" = "found" ] && exit 0
fi
# None open: a NEW window lands on the current desktop; plain `open` reused a Chrome window elsewhere.
open -na "Google Chrome" --args --new-window "$url" 2>/dev/null || open "$url"
