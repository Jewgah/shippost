import "server-only";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "@/lib/config";

export interface StatPost {
  urn: string;
  date: string;
  text: string;
  sharedText?: string;
  kind: "native" | "share";
  impressions: number;
  reactions: number;
  comments: number;
  reposts: number;
}
export interface Stats {
  fetchedAt: string;
  posts: StatPost[];
  analysis: {
    summary: {
      posts: number;
      last30: { posts: number; impressions: number; median: number; engagementRate: number };
      prev30: { posts: number; median: number };
      best: { urn: string; date: string; impressions: number; snippet: string } | null;
    };
    insights: string[];
    suggestions: string[];
  };
}

export const statsDir = () => path.join(loadConfig().resolved.draftsDir, ".linkedin");

/** stats.json written by scripts/linkedin-stats.mjs, plus the last error if it is newer. */
export function readStats(): { stats: Stats | null; error: string | null } {
  const dir = statsDir();
  let stats: Stats | null = null;
  try {
    stats = JSON.parse(fs.readFileSync(path.join(dir, "stats.json"), "utf8")) as Stats;
  } catch {
    /* never fetched */
  }
  let error: string | null = null;
  try {
    error = fs.readFileSync(path.join(dir, "stats.err"), "utf8").trim();
  } catch {
    /* none */
  }
  return { stats, error };
}
