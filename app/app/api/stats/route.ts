import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { blockCrossSite } from "@/lib/guard";
import { readStats, statsDir } from "@/lib/stats";

export const dynamic = "force-dynamic";

// GET: the last stats read. POST: read them again from LinkedIn (headless, ~15 s); the client polls
// GET until fetchedAt moves or an error appears.
export async function GET() {
  return NextResponse.json(readStats());
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const dir = statsDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, "stats.err"), { force: true });
  const out = fs.openSync(path.join(dir, "stats.log"), "a");
  spawn(process.execPath, [path.join(process.cwd(), "scripts", "linkedin-stats.mjs")], { cwd: process.cwd(), detached: true, stdio: ["ignore", out, out] }).unref();
  return NextResponse.json({ ok: true, started: true });
}
