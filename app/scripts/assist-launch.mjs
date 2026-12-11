#!/usr/bin/env node
// "Do it with Claude" launcher (started by app/app/api/assist/route.ts, one run per click).
//
// Reads the session's first message on STDIN and opens ONE interactive `claude` session in a new
// terminal window whose working folder is this repo. The terminal comes from config.json
// `assist.terminal`: "warp" (default), "terminal" (macOS Terminal.app) or "dry-run".
//
//   node app/scripts/assist-launch.mjs --project <id> --lock <file> --token <t> [--dry-run] < message.txt
//
// --dry-run (or SHIPPOST_ASSIST_DRY_RUN=1, or assist.terminal "dry-run") prints what it would write
// and run, writes nothing and opens nothing.
//
// How a window gets a command, from the vendors' own documentation (read 2026-12-11):
//  - Warp: https://docs.warp.dev/terminal/more-features/uri-scheme/ says the warp:// scheme itself
//    "does not run a shell command" and that a layout with startup commands is a Tab Config opened
//    with warp://tab_config/<name>. https://docs.warp.dev/terminal/windows/tab-configs/ : Tab Configs
//    live in ~/.warp/tab_configs/<name>.toml, `directory` is the working folder, `commands` run in
//    sequence when the tab opens, and `?new_window=true` opens it in a new window
//    (`open "warp://tab_config/my_tab?new_window=true"`). `directory` and `commands` expand {{param}}.
//  - Terminal.app: `man open` (macOS): "-a application  Specifies the application to use for opening
//    the file". That Terminal runs an executable .command file it is handed is NOT from a vendor page
//    (none found on support.apple.com that day): it is the fallback, unproven until first used.
//  - claude: https://code.claude.com/docs/en/cli-reference : `claude "query"` = "Start interactive
//    session with initial prompt".
//
// Safety: the message is DATA. It goes to a file (mode 600, in a mkdtemp folder of mode 700) that
// the session reads into a variable and deletes, then hands to claude as ONE quoted argument. It is
// never written into the session script, the Tab Config, a URL or a command line. Every path that
// IS written into those is checked against a plain charset first and single-quoted.
//
// The session drops the route's lock (line 1 = its token) when claude exits, and appends its own
// pid as line 2 when it starts, so the app knows a closed window from a live one.

import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TERMINALS = ['warp', 'terminal', 'dry-run'];
const SAFE_PATH = /^[A-Za-z0-9 /._~+-]+$/;
const ID_RE = /^[a-z0-9-]{1,40}$/;

const expandTilde = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
const die = (msg) => {
  process.stderr.write(`assist-launch: ${msg}\n`);
  process.exit(1);
};

/** POSIX single quotes: nothing inside is ever interpreted. */
const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
/** A TOML basic string. Only ever given checked paths, but escaped anyway. */
const tomlStr = (s) => JSON.stringify(String(s));

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function readConfig() {
  const file = process.env.SHIPPOST_CONFIG ? expandTilde(process.env.SHIPPOST_CONFIG) : join(ROOT, 'config.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function checkedPath(label, p) {
  if (!SAFE_PATH.test(p) || p.includes('{{')) die(`${label} has characters the launcher will not put in a command: ${JSON.stringify(p)}`);
  return p;
}

const id = arg('--project');
const lock = arg('--lock');
const token = arg('--token');
if (!id || !ID_RE.test(id)) die('--project must be a project id (a-z, 0-9, -)');
if (!lock) die('--lock is required');
if (!token || !/^[A-Za-z0-9.]{1,80}$/.test(token)) die('--token is required');

const cfg = readConfig();
const configured = typeof cfg.assist?.terminal === 'string' && cfg.assist.terminal ? cfg.assist.terminal : 'warp';
if (!TERMINALS.includes(configured)) die(`assist.terminal must be one of ${TERMINALS.join(', ')} (got ${JSON.stringify(configured)})`);
const dryRun = process.argv.includes('--dry-run') || process.env.SHIPPOST_ASSIST_DRY_RUN === '1' || configured === 'dry-run';
const terminal = configured === 'dry-run' ? 'warp' : configured;
const claudeBin = typeof cfg.engine?.claudeBin === 'string' && cfg.engine.claudeBin ? expandTilde(cfg.engine.claudeBin) : 'claude';

const message = readFileSync(0, 'utf8');
if (!message.trim()) die('no message on stdin');
if (message.startsWith('-')) die('the message must not start with "-" (claude would read it as a flag)');

checkedPath('the repo folder', ROOT);
checkedPath('the lock file', lock);
checkedPath('the claude binary', claudeBin);

const name = `shippost-assist-${id}`;
const tabConfig = join(homedir(), '.warp', 'tab_configs', `${name}.toml`);
const dir = dryRun ? join(tmpdir(), `${name}-XXXXXX`) : mkdtempSync(join(tmpdir(), `${name}-`));
checkedPath('the temp folder', dir);
const msgFile = join(dir, 'message.txt');
const session = join(dir, terminal === 'terminal' ? 'session.command' : 'session.sh');

// Paths only, each single-quoted: the message itself is read from msgFile at run time.
const sessionScript = `#!/bin/bash
# shippost "Do it with Claude" session for project ${id} (generated by app/scripts/assist-launch.mjs).
LOCK=${shQuote(lock)}
TOKEN=${shQuote(token)}
DIR=${shQuote(dir)}
TABCFG=${shQuote(terminal === 'warp' ? tabConfig : '')}
release() {
  [ "$(head -n 1 "$LOCK" 2>/dev/null)" = "$TOKEN" ] && rm -f "$LOCK"
  [ -n "$TABCFG" ] && rm -f "$TABCFG"
  rm -rf "$DIR"
}
# Opened a second time (Warp's menu, a stale copy): this session already ran, touch nothing of it.
[ -f "$DIR/message.txt" ] || exit 0
trap release EXIT
trap 'exit 129' HUP INT TERM
# Warp has read its Tab Config: it leaves the menu now, not when the session ends.
[ -n "$TABCFG" ] && rm -f "$TABCFG"
[ "$(head -n 1 "$LOCK" 2>/dev/null)" = "$TOKEN" ] && printf '%s\\n' "$$" >> "$LOCK"
cd ${shQuote(ROOT)} || exit 1
PROMPT="$(cat "$DIR/message.txt")"
rm -f "$DIR/message.txt"
${shQuote(claudeBin)} "$PROMPT"
`;

const toml = `name = ${tomlStr(`shippost: ${id}`)}

[[panes]]
id = "main"
type = "terminal"
directory = ${tomlStr(ROOT)}
commands = [${tomlStr(`/bin/bash ${shQuote(session)}`)}]
`;

const openCmd = terminal === 'warp' ? ['open', `warp://tab_config/${name}?new_window=true`] : ['open', '-a', 'Terminal', session];

if (dryRun) {
  process.stdout.write(
    [
      `dry-run: nothing written, nothing opened`,
      `terminal: ${terminal}${configured === 'dry-run' ? ' (assist.terminal is "dry-run")' : ''}`,
      `working folder: ${ROOT}`,
      `message: ${message.length} characters, would go to ${msgFile} (mode 600)`,
      `session script: ${session}`,
      '----- session script -----',
      sessionScript.trimEnd(),
      ...(terminal === 'warp' ? [`----- ${tabConfig} -----`, toml.trimEnd()] : []),
      '-----',
      `would run: ${openCmd.map((a) => (/^[A-Za-z0-9/._:?=-]+$/.test(a) ? a : shQuote(a))).join(' ')}`,
      '',
    ].join('\n')
  );
  // No session will run, so none will drop the route's lock: drop it here (only if still ours).
  try {
    if (readFileSync(lock, 'utf8').split('\n')[0] === token) rmSync(lock, { force: true });
  } catch {
    /* no lock */
  }
  process.exit(0);
}

chmodSync(dir, 0o700);
writeFileSync(msgFile, message, { mode: 0o600 });
writeFileSync(session, sessionScript, { mode: 0o700 });
if (terminal === 'warp') {
  mkdirSync(dirname(tabConfig), { recursive: true });
  writeFileSync(tabConfig, toml, { mode: 0o600 });
}
const r = spawnSync(openCmd[0], openCmd.slice(1), { stdio: 'inherit' });
if (r.status !== 0) {
  // No window: nothing will read the message, so it does not stay on disk.
  rmSync(dir, { recursive: true, force: true });
  if (terminal === 'warp') rmSync(tabConfig, { force: true });
  die(`${openCmd[0]} failed (exit ${r.status ?? r.signal ?? r.error?.message}): is ${terminal === 'warp' ? 'Warp' : 'Terminal'} installed?`);
}
process.stdout.write(`assist-launch: opened ${terminal} for ${id}\n`);
