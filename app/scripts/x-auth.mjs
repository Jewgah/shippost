#!/usr/bin/env node
/**
 * x-auth.mjs - connect shippost to an X app that uses OAuth 2.0 (every app created now), ONCE.
 *
 * Usage (from the repo root), after writing {clientId, clientSecret} into ~/.shippost/x-keys.json:
 *   node app/scripts/x-auth.mjs [--port 8723] [--no-browser]
 *
 * The Authorization Code flow with PKCE (docs.x.com fundamentals/authentication/oauth-2-0/authorization-code,
 * read 2026-12-10):
 *  1. listens on http://127.0.0.1:<port> (the docs: "For local development, use http://127.0.0.1
 *     (not localhost)", fundamentals/developer-apps), so the app's callback URL must be
 *     http://127.0.0.1:<port>/callback exactly;
 *  2. prints the authorize URL https://x.com/i/oauth2/authorize?... with the scopes
 *     `tweet.read tweet.write users.read media offline.access` (`media` replaces the deprecated
 *     alias `media.write`; `offline.access` is what makes X issue a refresh token), a random `state`
 *     and an S256 `code_challenge`; it opens the browser on it unless --no-browser is given;
 *  3. on a callback whose `state` matches, exchanges the code at POST https://api.x.com/2/oauth2/token
 *     (grant_type=authorization_code, the code, the same redirect_uri, the code_verifier, Basic client
 *     auth) within X's 30 seconds;
 *  4. writes `refreshToken` (and the access token with its expiry) into the keys file, every other key
 *     kept (OAuth 1.0a keys included), written aside then renamed, mode 600; exits 0.
 * A callback with a wrong state is refused and nothing is sent or written; the script keeps waiting.
 * No token and no client secret is ever printed. Gives up after 10 minutes.
 *
 * Exit codes: 0 saved · 1 refused, timed out or failed · 2 no clientId/clientSecret in the keys file.
 */
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
export const SCOPES = 'tweet.read tweet.write users.read media offline.access';
const DEFAULT_PORT = 8723;
const GIVE_UP_MS = 10 * 60 * 1000;

const keysPath = () => process.env.SHIPPOST_X_KEYS || join(homedir(), '.shippost', 'x-keys.json');
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** PKCE (RFC 7636): a 43-character verifier and its S256 challenge. */
export function pkce() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
}

/** PURE. The authorize URL for these values. */
export function authorizeUrl({ clientId, redirectUri, state, challenge }) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  // %20 rather than "+" between the scopes, as in X's example URL.
  return `${AUTHORIZE_URL}?${q.toString().replace(/\+/g, '%20')}`;
}

const page = (title, text) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="background:#0b0b0f;color:#e5e5e5;font:16px system-ui;padding:3rem"><h1 style="font-size:1.2rem">${title}</h1><p>${text}</p></body>`;

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => console.log('Could not open a browser: open the address above yourself.'));
    child.unref();
  } catch {
    console.log('Could not open a browser: open the address above yourself.');
  }
}

export async function main(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--port');
  const port = i >= 0 ? Number(argv[i + 1]) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('usage: x-auth.mjs [--port <1-65535>] [--no-browser]');
    return 1;
  }
  const lib = await import(pathToFileURL(join(ROOT, 'app', 'lib', 'xKeys.ts')).href);
  const redact = lib.redactor();
  const file = keysPath();
  const raw = lib.readKeysFile(file) ?? {};
  const clientId = typeof raw.clientId === 'string' ? raw.clientId.trim() : '';
  const clientSecret = typeof raw.clientSecret === 'string' ? raw.clientSecret.trim() : '';
  if (!clientId || !clientSecret) {
    console.error(`${file} has no clientId and clientSecret: copy them from your X app's "Keys and tokens" page first (see README, X posting)`);
    return 2;
  }
  redact.add(clientSecret);

  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const state = b64url(crypto.randomBytes(16));
  const { verifier, challenge } = pkce();

  return new Promise((done) => {
    let finished = false;
    let busy = false;
    const server = createServer(async (req, res) => {
      const u = new URL(req.url ?? '/', redirectUri);
      if (u.pathname !== '/callback') {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      const send = (status, title, text) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(page(title, text));
      if (finished || busy) return send(409, 'Already handled', 'This sign-in is already being handled: close this tab.');
      // CSRF (the docs' `state`): a callback that is not ours never reaches X and changes nothing.
      if (u.searchParams.get('state') !== state) {
        console.error('A callback arrived with a state that does not match: ignored, still waiting.');
        return send(400, 'Refused', 'This sign-in link is not the one shippost started. Nothing was saved.');
      }
      if (u.searchParams.get('error')) {
        const why = String(u.searchParams.get('error')).replace(/[^a-z_]/gi, '').slice(0, 40);
        send(400, 'Not connected', 'X did not authorize the app. Nothing was saved.');
        return finish(1, `X did not authorize the app (${why || 'no reason given'}): nothing saved`);
      }
      const code = u.searchParams.get('code');
      if (!code) return send(400, 'Refused', 'X sent no code. Nothing was saved.');
      busy = true;
      try {
        const t = await lib.tokenRequest(clientId, clientSecret, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
        redact.add(t.accessToken, t.refreshToken);
        if (!t.refreshToken) throw new Error('X gave no refresh token: the app must allow the offline.access scope');
        await lib.withKeysLock(file, async () => {
          // Re-read under the lock: keep every key as it is now, replace only the OAuth 2.0 tokens.
          const now = lib.readKeysFile(file) ?? raw;
          lib.writeKeysFile(file, { ...now, refreshToken: t.refreshToken, oauth2AccessToken: t.accessToken, oauth2ExpiresAt: t.expiresAt });
        });
        send(200, 'Connected', 'shippost can post to X now. You can close this tab.');
        finish(0, `Saved the refresh token in ${file} (the token itself is not shown). Next: node app/scripts/x-post.mjs --check`);
      } catch (e) {
        send(500, 'Not connected', 'Something went wrong: see the terminal. Nothing was saved.');
        finish(1, redact.scrub(`could not connect: ${(e && e.message) || e}`));
      }
    });

    const timer = setTimeout(() => finish(1, 'no answer from X after 10 minutes: run it again'), GIVE_UP_MS);
    timer.unref();
    function finish(codeOut, msg) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      (codeOut === 0 ? console.log : console.error)(msg);
      server.close();
      server.closeAllConnections?.();
      done(codeOut);
    }

    server.on('error', (e) => finish(1, `could not listen on ${redirectUri} (${e.code || e.message}): pick another --port and add that callback URL to the app`));
    server.listen(port, '127.0.0.1', () => {
      const url = authorizeUrl({ clientId, redirectUri, state, challenge });
      console.log(`Callback: ${redirectUri} (it must be listed exactly in your X app's callback URLs)`);
      console.log(`Open this address, sign in with the X account that posts, and authorize the app:\n${url}`);
      if (!argv.includes('--no-browser')) openBrowser(url);
    });
  });
}

// Run only as a script: importing it (the tests) must not start a server.
const realPath = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) process.exit(await main());
