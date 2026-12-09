import "server-only";
import fs from "node:fs";
import { boardId } from "@/scripts/board.mjs";
import path from "node:path";
import { loadConfig } from "@/lib/config";
import { askClaude, firstJson } from "@/lib/claude";
import { readTopNative } from "@/scripts/voice-examples.mjs";

export interface Idea {
  topic: string;
  post: string;
  why: string;
  visual: string;
}

export const feedDir = () => path.join(loadConfig().resolved.draftsDir, "feed");
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Keep a pasted screenshot in <draftsDir>/feed/ (the engine's react-to-the-feed source too). */
export function saveFeedImage(bytes: Buffer, mime: string): string {
  const ext = IMAGE_EXT[mime];
  if (!ext) throw new Error(`not an image this tool reads: ${mime}`);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("an image is over 10 MB");
  fs.mkdirSync(feedDir(), { recursive: true });
  const p = path.join(feedDir(), `idea-${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
  fs.writeFileSync(p, bytes);
  return p;
}

const read = (p: string) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
};

/** Three viral-recipe post ideas from the author's prompt and screenshots, grounded in their real stats. */
export async function viralIdeas(note: string, images: string[]): Promise<Idea[]> {
  const c = loadConfig();
  const scrub = [...c.scrub.clientNames, ...c.scrub.extraTerms].filter(Boolean);
  const stats = read(path.join(c.resolved.draftsDir, ".linkedin", "stats.md"));
  const top = readTopNative(c.resolved.draftsDir, 1)[0];
  const prompt = [
    `You draft the author's NEXT LinkedIn post for their personal profile. The author: ${c.author.name}. ${c.author.bio}`,
    `The recipe that went viral for them (14,659 impressions vs ~150 for everything else): ~60 to 120 words, first person singular, a little raw (typos are fine), reacting to something the dev/AI crowd is passing around, naming a feeling in one sticky phrase (theirs was "becoming a meat proxy"), showing what they actually built or do about it, ending on an honest question to other devs. LAYOUT: one or two short sentences per line and a blank line between lines (write \\n\\n in the JSON string), the way LinkedIn posts that travel look; never one block of text. No hashtags, no links, no brand tagline, no "we". No em dashes, en dashes or arrows.`,
    top ? `\nTheir best post, in their own words (imitate its rhythm and word choice, do not copy its content):\n${top.text.slice(0, 1500)}` : "",
    stats ? `\nTheir real numbers:\n${stats}` : "",
    scrub.length ? `\nNever mention: ${scrub.join(", ")}.` : "",
    images.length ? `\nScreenshots the author pasted (Read each one, it is what they are reacting to):\n${images.map((p) => `- ${p}`).join("\n")}` : "",
    note.trim() ? `\nThe author's note: ${note.trim()}` : "",
    `\nNever invent a viral post, a quote, a number or a tool the author did not give you or that is not in their numbers. Never invent something the author DID ("this week I tested", "I deleted two features", "I made a rule"): only what their note or screenshots say they did. To bring a practice in, frame it as an intention or a question ("I'm going to try...", "would you..."). A comment draft or unsent text in a screenshot is not a real reply. If a detail is missing, write around it.`,
    `Give 3 DIFFERENT angles. Answer with JSON only: [{"topic": "2 to 4 words", "post": "the ready post", "why": "one line, why it should travel", "visual": "what image to attach (prefer the screenshot itself)"}]`,
  ].join("\n");
  const out = firstJson<Idea[]>(await askClaude(prompt, { readDirs: images.length ? [feedDir()] : [] }));
  return out
    .filter((i) => i && typeof i.post === "string" && i.post.trim())
    .slice(0, 3)
    .map((i) => ({ ...i, post: airy(i.post) }));
}

/** LinkedIn layout: short lines, a blank line between thoughts. A post that came back as one block
 *  is broken after each sentence; one that already has line breaks is left as written. */
export function airy(post: string): string {
  const t = post.trim();
  if (t.includes("\n")) return t;
  // ponytail: sentence split on . ! ? (plus one closing quote or bracket) followed by a space; "e.g. x" would split, rare in a post.
  return t.split(/(?<=[.!?]['"’”)]?)\s+(?=\S)/).join("\n\n");
}

/** Append an idea to the board as its last option, so the board and the auto-poster see it. */
export function addIdeaToBoard(idea: Idea): { file: string; option: number } {
  const dir = loadConfig().resolved.draftsDir;
  const id = boardId(dir);
  const top = id && `${id}.md`;
  if (!top) throw new Error("no top list yet: generate drafts first");
  const p = path.join(dir, top);
  const md = fs.readFileSync(p, "utf8");
  const n = Math.max(0, ...[...md.matchAll(/^## (?:⭐ )?Option (\d+) /gm)].map((m) => Number(m[1]))) + 1;
  const clean = (s: string) => s.replace(/[—–]/g, ",").replace(/[→⇒]/g, "to").trim();
  const block = [
    `## Option ${n} - react-to-the-feed - ${clean(idea.topic).slice(0, 40)}   (9.0/10)`,
    `**A. Company post**`,
    clean(idea.post),
    ``,
    `_Why it works:_ ${clean(idea.why)}`,
    `_Suggested visuals:_`,
    `1. ${clean(idea.visual)} (screenshot - no AI)`,
    ``,
    `_Source:_ viral idea button, ${new Date().toISOString().slice(0, 10)}`,
  ].join("\n");
  fs.writeFileSync(p, `${md.trimEnd()}\n\n---\n${block}\n`);
  return { file: top, option: n };
}
