import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import path from "node:path";
import { blockCrossSite, refuseManaged } from "@/lib/guard";
import { brandFromRequest } from "@/lib/brands";
import { loadConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The selected project's Meta ads (app/scripts/ads.mjs, which holds every money rule with lib/ads.ts).
// POST {action: "check" | "sync"} or {action: "boost", post, daily, days, countries, ageMin, ageMax}
// or {action: "start" | "pause", post}. The project is the `shippost-brand` cookie's, never the body's.
// A project run by someone else is refused (409). The script runs with an argument list (no shell);
// its last line is the answer. It never prints the token.

const ACTIONS = new Set(["check", "sync", "boost", "start", "pause"]);
const POST_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

function argsOf(b: Record<string, unknown>): string[] | string {
  const action = String(b.action);
  const args = [`--${action}`];
  if (action === "check" || action === "sync") return args;
  if (typeof b.post !== "string" || !POST_RE.test(b.post)) return "post must be the post id from the ledger";
  args.push("--post", b.post);
  if (action !== "boost") return args;
  const n = (k: string) => (typeof b[k] === "number" && Number.isFinite(b[k]) ? String(b[k]) : null);
  const countries = typeof b.countries === "string" ? b.countries.toUpperCase().replace(/\s+/g, "") : "";
  if (!/^[A-Z]{2}(,[A-Z]{2}){0,24}$/.test(countries)) return "countries must be two-letter codes separated by commas, such as IL,FR";
  const daily = n("daily"), days = n("days"), ageMin = n("ageMin"), ageMax = n("ageMax");
  if (!daily || !days || !ageMin || !ageMax) return "daily, days, ageMin and ageMax must be numbers";
  return [...args, "--daily", daily, "--days", days, "--countries", countries, "--age-min", ageMin, "--age-max", ageMax];
}

function runAds(args: string[]): Promise<{ code: number | null; out: string }> {
  const { repoRoot } = loadConfig().resolved;
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(repoRoot, "app", "scripts", "ads.mjs"), ...args], {
      cwd: repoRoot,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const add = (c: Buffer) => (out = (out + c.toString()).slice(-8000));
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    let settled = false;
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res({ code, out });
    };
    child.on("error", () => done(1));
    child.on("close", done);
  });
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req) ?? refuseManaged(req);
  if (blocked) return blocked;
  let b: Record<string, unknown>;
  try {
    b = await req.json();
  } catch {
    return bad("invalid JSON body");
  }
  if (!b || typeof b !== "object" || !ACTIONS.has(String(b.action))) return bad("unknown action");
  const args = argsOf(b);
  if (typeof args === "string") return bad(args);
  const { code, out } = await runAds([...args, "--brand", brandFromRequest(req)]);
  const lines = out.trim().split("\n").filter((l) => l.trim() && !/^warning: no Instagram/.test(l));
  const message = lines.pop() ?? (code === null ? "the ads run timed out" : `the ads run exited ${code}`);
  const status = code === 0 ? 200 : code === 3 ? 409 : code === 2 ? 412 : 422;
  return NextResponse.json({ ok: code === 0, message, ...(code === 0 && lines.length ? { detail: lines.join("\n") } : {}) }, { status });
}
