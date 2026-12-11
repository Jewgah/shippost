// The X keys file (~/.shippost/x-keys.json, or SHIPPOST_X_KEYS): which auth it holds, how it is
// rewritten, and the OAuth 2.0 token request. Shared by app/scripts/x-post.mjs, app/scripts/x-auth.mjs
// (both through Node's type stripping, like lib/xOauth.ts) and GET /api/x-queue (`hasKeys`).
// Erasable TypeScript only, node built-ins only, no relative import.
//
// Two shapes, both accepted (X docs read 2026-12-10, copies of docs.x.com):
//  - OAuth 2.0 (every app created now: "OAuth 1.0a is disabled for newly created apps and is
//    scheduled to be retired on March 31, 2027", fundamentals/authentication/oauth-2-0/authorization-code):
//    {clientId, clientSecret, refreshToken}. `refreshToken` is written by x-auth.mjs, then replaced by
//    each rotated one. The current access token is cached beside it as `oauth2AccessToken` and
//    `oauth2ExpiresAt` (ms since epoch), never under `accessToken`, which is an OAuth 1.0a key.
//  - OAuth 1.0a (older apps): {apiKey, apiSecret, accessToken, accessSecret}, signed by lib/xOauth.ts.
// When both are complete, OAuth 2.0 is used.
//
// No function here prints or returns a secret in an error message.
import fs from "node:fs";

export type XAuth =
  | { kind: "oauth2"; clientId: string; clientSecret: string; refreshToken: string }
  | { kind: "oauth1"; apiKey: string; apiSecret: string; accessToken: string; accessSecret: string };

const filled = (raw: Record<string, unknown>, keys: string[]) => keys.every((k) => typeof raw[k] === "string" && (raw[k] as string).trim() !== "");
const trimmed = (raw: Record<string, unknown>, k: string) => (raw[k] as string).trim();

/** PURE. The auth a keys file holds: OAuth 2.0 when its three values are set, else OAuth 1.0a's four, else null. */
export function xAuthOf(raw: unknown): XAuth | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (filled(r, ["clientId", "clientSecret", "refreshToken"]))
    return { kind: "oauth2", clientId: trimmed(r, "clientId"), clientSecret: trimmed(r, "clientSecret"), refreshToken: trimmed(r, "refreshToken") };
  if (filled(r, ["apiKey", "apiSecret", "accessToken", "accessSecret"]))
    return { kind: "oauth1", apiKey: trimmed(r, "apiKey"), apiSecret: trimmed(r, "apiSecret"), accessToken: trimmed(r, "accessToken"), accessSecret: trimmed(r, "accessSecret") };
  return null;
}

/** The parsed keys file, or null when it is missing or not a JSON object. */
export function readKeysFile(file: string): Record<string, unknown> | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Rewrite the keys file atomically: written aside (mode 600), then renamed over it. No temp file is
 * left. `keepMtime`: a token rotation is not a key change, so the file keeps its modification time
 * (lib/brands.ts statusOf calls an account "connected" only while its last Check is newer than the
 * keys file; a rotation every two hours would otherwise undo every Check).
 */
export function writeKeysFile(file: string, obj: Record<string, unknown>, { keepMtime = false } = {}): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    let before: fs.Stats | null = null;
    if (keepMtime) {
      try {
        before = fs.statSync(file);
      } catch {
        before = null;
      }
    }
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    // A Date holds whole milliseconds: the kept time is never later than the original one.
    if (before) fs.utimesSync(tmp, before.atime, before.mtime);
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* never written */
    }
    throw new Error(`could not save the X keys file (${(e as NodeJS.ErrnoException)?.code ?? "write failed"})`);
  }
}

const LOCK_STALE_MS = 2 * 60 * 1000;
// Lock wait + token request stay under the 30 s after which the Check button and the Projects check
// kill `x-post.mjs --check` (route.ts check(), lib/accountCheck.ts): a run never dies mid-refresh there.
const LOCK_WAIT_MS = 10 * 1000;
const TOKEN_TIMEOUT_MS = 15 * 1000;

/** The lock's owner is gone (its pid no longer runs) or it is older than 2 minutes. */
function staleLock(lock: string): boolean {
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) return true;
    const pid = Number(fs.readFileSync(lock, "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException)?.code === "ESRCH";
    }
  } catch {
    return false;
  }
}

/**
 * Run `fn` holding `<file>.lock` (O_EXCL create, pid inside): the scheduled poster, a manual run and
 * the Check button may refresh at the same moment, and X accepts each refresh token once. Waits up to
 * 10 s, breaks a lock whose process is gone or older than 2 minutes, always removes its own lock.
 */
export async function withKeysLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch {
      try {
        if (staleLock(lock)) fs.unlinkSync(lock);
      } catch {
        /* released meanwhile */
      }
      if (Date.now() > until) throw new Error("another run is refreshing the X token: try again in a minute");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      if (fs.readFileSync(lock, "utf8") === String(process.pid)) fs.unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

// tokenUrl of the OAuth2UserToken scheme in the X API v2 OpenAPI (docs.x.com x-api/media/upload-media,
// read 2026-12-10); the refresh example is on fundamentals/authentication/oauth-2-0/authorization-code.
export const TOKEN_URL = "https://api.x.com/2/oauth2/token";

export interface TokenAnswer {
  accessToken: string;
  /** X rotates it on every refresh; absent means keep the one just used. */
  refreshToken: string | null;
  /** ms since epoch, 0 when X gave no lifetime (then the token is never reused from the file). */
  expiresAt: number;
}

/** X refused or never answered a token request. Carries the HTTP status and X's error code only. */
export class XTokenError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

/**
 * One token request, form-encoded, the client authenticated by a Basic `clientId:clientSecret` header
 * (a confidential client: "You don't need client id for confidential clients with a valid
 * Authorization Header", authorization-code page). The answer, as shown on
 * fundamentals/authentication/oauth-2-0/oauth-1-0a-token-exchange: {token_type, expires_in: 7200,
 * access_token, refresh_token, scope}; "Refresh tokens are single-use" and "last about 6 months".
 */
export async function tokenRequest(clientId: string, clientSecret: string, params: Record<string, string>): Promise<TokenAnswer> {
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch {
    throw new XTokenError("no answer from X to the token request");
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await res.text());
    if (parsed && typeof parsed === "object") body = parsed;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    // Only X's short error code: a description could quote what was sent.
    const code = typeof body.error === "string" && /^[a-z_]{1,40}$/.test(body.error) ? `: ${body.error}` : "";
    throw new XTokenError(`X refused the token request with HTTP ${res.status}${code}`, res.status);
  }
  const accessToken = typeof body.access_token === "string" ? body.access_token : "";
  if (!accessToken) throw new XTokenError("X answered the token request without an access token");
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null;
  const secs = Number(body.expires_in);
  return { accessToken, refreshToken, expiresAt: Number.isFinite(secs) && secs > 0 ? Date.now() + secs * 1000 : 0 };
}

/** Replaces each registered secret in a message with "[redacted]", before it is printed or saved. */
export function redactor() {
  const secrets = new Set<string>();
  return {
    add(...values: unknown[]) {
      for (const v of values) if (typeof v === "string" && v.length >= 4) secrets.add(v);
    },
    scrub(msg: string): string {
      let out = msg;
      for (const s of secrets) out = out.split(s).join("[redacted]");
      return out;
    },
  };
}
