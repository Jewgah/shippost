import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { blockCrossSite, refuseManagedBrand, refuseNotPlannedBrand } from "@/lib/guard";
import { accountsView, getBrand, isAccountChannel, isBrandId, keysPresent, type AccountChannel } from "@/lib/brands";
import { CHANNEL_LABEL, isHandPosted } from "@/lib/channelMeta";
import { assistMessage, isAssistJob, jobNeedsChannel, ASSIST_JOBS } from "@/lib/assist";
import { acquireAssistLock, assistDir, assistLockFile, releaseAssistLock } from "@/lib/assistLock";
import { loadConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// "Do it with Claude" (components/AssistButton.tsx on the Projects page). POST {id, job, channel?}
// opens ONE interactive `claude` session in a new terminal window on the author's screen, working
// folder the repo, with a first message built from the registry (lib/assist.ts). `job` is
// "create-account" or "connect-keys" (with `channel`), or "campaign".
//  - Only a same-origin request from the app's own page starts anything: cross-site and same-site
//    answer 403 first, and a request with no Sec-Fetch-Site (curl, another local program) 403 last,
//    as does one whose Host is not localhost (DNS rebinding). A program that forges both headers is
//    not stopped here: the dev server listens on every interface (README, "Do it with Claude").
//  - A project someone else runs (managedBy) and a social marked not planned answer 409 saying why.
//  - One session per project (lib/assistLock.ts): the lock is taken BEFORE the launcher starts and
//    the session drops it when claude exits, so a second click answers 409 while the window is open.
//  - The message goes to the launcher's stdin, never on a command line. This route never writes
//    brands.json and never looks for Warp or claude itself: app/scripts/assist-launch.mjs does.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** The request's host when it names this machine (Host header, else the URL), with its port; null otherwise. */
function localHost(req: Request): { port?: number } | null {
  let u: URL;
  try {
    const h = req.headers.get("host");
    u = h ? new URL(`http://${h}`) : new URL(req.url);
  } catch {
    return null;
  }
  if (!LOOPBACK.has(u.hostname)) return null;
  const port = Number(u.port);
  return Number.isInteger(port) && port > 0 ? { port } : {};
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  let b: Record<string, unknown>;
  try {
    const raw = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("invalid JSON body");
    b = raw as Record<string, unknown>;
  } catch {
    return bad("invalid JSON body");
  }
  if (!isBrandId(b.id)) return bad("invalid id");
  const brand = getBrand(b.id);
  if (!brand) return bad("no such project", 404);
  const managed = refuseManagedBrand(brand);
  if (managed) return managed;
  if (!isAssistJob(b.job)) return bad(`job must be one of ${ASSIST_JOBS.join(", ")}`);
  const job = b.job;
  let channel: AccountChannel | undefined;
  // A social the project will never have is refused for every job that names it.
  if (isAccountChannel(b.channel)) {
    const notPlanned = refuseNotPlannedBrand(brand, b.channel);
    if (notPlanned) return notPlanned;
  }
  if (jobNeedsChannel(job)) {
    if (!isAccountChannel(b.channel)) return bad("channel must name the social for this job");
    const ch = b.channel;
    const view = accountsView(brand)[ch];
    const label = CHANNEL_LABEL[ch];
    // Same rule as the card (lib/dashboard.ts lineOf): any status but missing is an account.
    if (job === "create-account" && (view.status !== "missing" || view.sharedFrom)) return bad(`${label} already has an account for ${brand.name}`, 409);
    if (job === "connect-keys" && isHandPosted(ch)) return bad(`${label} is posted by hand: there are no keys to connect`, 409);
    if (job === "connect-keys" && view.status === "missing") return bad(`${label} has no account yet for ${brand.name}: create it first`, 409);
    if (job === "connect-keys" && keysPresent(view.status)) return bad(`${label} already has a keys file for ${brand.name}`, 409);
    channel = ch;
  } else if (b.channel !== undefined) return bad("a campaign takes no channel");
  // Last of the checks, so a refusal above still says why: only the app's own page opens a window.
  if (req.headers.get("sec-fetch-site") !== "same-origin") return bad("forbidden (only the app's own page can open a Claude session)", 403);
  // A browser cannot forge Host: a page reached through another name (DNS rebinding) is refused.
  const host = localHost(req);
  if (!host) return bad("forbidden (open the app as localhost to use this button)", 403);

  const token = acquireAssistLock(brand.id);
  if (!token) return bad(`a Claude session for ${brand.name} is still open: finish it (or close its window) first`, 409);

  const cfg = loadConfig();
  const message = assistMessage(brand, job, channel, host.port ?? cfg.app.port);
  const script = path.join(cfg.resolved.repoRoot, "app", "scripts", "assist-launch.mjs");
  let out: number | undefined;
  try {
    out = fs.openSync(path.join(assistDir(), `${brand.id}.log`), "a", 0o600);
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, "--project", brand.id, "--lock", assistLockFile(brand.id), "--token", token], {
      cwd: cfg.resolved.repoRoot,
      detached: true,
      stdio: ["pipe", out, out],
    });
    // No window opened (Warp missing, a refused path): the lock goes, so the next click can retry.
    child.on?.("exit", (code: number | null) => {
      if (code !== 0) releaseAssistLock(brand.id, token);
    });
    child.on?.("error", () => releaseAssistLock(brand.id, token));
    child.stdin?.on?.("error", () => {});
    child.stdin?.end(message);
    child.unref?.();
  } catch (e) {
    releaseAssistLock(brand.id, token);
    return bad(`could not start the launcher: ${(e as Error).message}`, 500);
  } finally {
    if (out !== undefined) fs.closeSync(out);
  }
  return NextResponse.json({ ok: true, project: brand.id, job, ...(channel ? { channel } : {}) });
}
