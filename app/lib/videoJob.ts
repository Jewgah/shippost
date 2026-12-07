// The one-button video: pure helpers shared by /api/video and scripts/make-video.mjs (which
// imports draftParser.ts directly for setVideoLine, since Node cannot resolve this file's
// extensionless import). No server-only import: keep it unit-testable.
import { setVideoLine } from "./draftParser";

export { setVideoLine };

/** Where a draft option's video job keeps its files, under `<draftsDir>/.videos/`. */
export function videoFiles(videosDir: string, draft: string, option: number) {
  const base = `${videosDir}/${draft}-o${option}`;
  return { job: `${base}.job.json`, chat: `${base}.chat.json`, brief: `${base}.brief.json`, log: `${base}.log`, mp4: `${base}.mp4`, lock: `${videosDir}/.lock` };
}

/**
 * The agreed brief in a chat reply: the JSON of the LAST ```brief fenced block, or null when there
 * is none or it is not a JSON object. Other fences (```json, ```ts) are ignored.
 */
export function extractBrief(reply: string): object | null {
  const blocks = [...(reply || "").matchAll(/```brief[ \t]*\r?\n([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  try {
    const v = JSON.parse(blocks[blocks.length - 1][1]);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// The author's global Claude Code rules still load in the chat (hooks and CLAUDE.md stay on), and
// some ask for terminal-only endings. The panel drops those and the dash/arrow glyphs it bans.
const TAIL_SECTION_RE = /(^|\n)[ \t]*(?:#{1,6}[ \t]*)?\*{0,2}(?:Your move|\u00c0 toi)\*{0,2}[ \t]*:?[ \t]*(?:\n[\s\S]*)?$/i;
const TAIL_DISPATCH_RE = /(^|\n)[ \t]*_Handled directly[^\n]*dispatched\._[ \t]*$/i;
// The same line anywhere else (seen just above the brief fence), with the blank lines after it.
const DISPATCH_LINE_RE = /^[ \t]*_Handled directly[^\n]*dispatched\._[ \t]*\r?\n(?:[ \t]*\r?\n)*/gim;

/** A chat reply as the panel shows it: no trailing "Your move"/"À toi" section, no dispatch line, no em/en dash or arrow. */
export function cleanChatReply(reply: string): string {
  let s = (reply ?? "").replace(DISPATCH_LINE_RE, "");
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(TAIL_SECTION_RE, "").replace(TAIL_DISPATCH_RE, "").replace(/\n[ \t]*-{3,}[ \t]*$/, "").trimEnd();
  }
  return s
    .replace(/[ \t]*[\u2014\u2013][ \t]*/g, " - ")
    .replace(/[ \t]*[\u2192\u21d2\u27f6\u279c\u2794][ \t]*/g, " to ");
}

/** The video chat's system prompt: it knows the post and steers toward one agreed brief. */
export function chatSystemPrompt(post: { topic: string; text: string; why: string; visual: string }, brand: { brandId: string; cta: string }): string {
  return [
    "You are the video director inside shippost, a LinkedIn drafting app. You run inside the marketing-studio repo (Remotion studio, brand kits under brands/ and studio/public/). Read it when it helps, never edit anything.",
    `The author picked this LinkedIn post and wants ONE marketing-quality video for it (brand "${brand.brandId || "default"}", CTA "${brand.cta || "none"}"), rendered later by the /marketing pipeline: real scenes, product screens, kinetic type and pacing, not basic motion design. Format 1080x1350 (4:5), 20 to 60 s, hook in the first 2.5 s. No paid voiceover in this version: music and on-screen text only.`,
    `POST TOPIC: ${post.topic}`,
    `POST:\n${post.text}`,
    post.why ? `WHY IT WORKS: ${post.why}` : "",
    post.visual ? `SUGGESTED VISUALS:\n${post.visual}` : "",
    "This is an in-app chat panel the author reads, not a terminal session: no dispatch report or agent line, no \"Your move\" or \"\u00c0 toi\" block, no assumption audit, no em or en dashes, no arrow characters. Short plain markdown, and end on one question.",
    "How to talk: short replies. Offer 2 or 3 concrete video concepts with your recommended pick and why, ask at most one question at a time, and suggest improvements the author did not think of (hook, pacing, proof shot, CTA).",
    'Whenever a concept is agreed (or the author says "go"), end your reply with a fenced block tagged brief holding ONE JSON object: {"concept","durationSec","hook","beats":[...],"style","music","onScreenText":[...],"cta"}. Re-emit the full block whenever it changes.',
  ]
    .filter(Boolean)
    .join("\n\n");
}

export { limitRetryAt, oldestQueued } from "./videoQueue";
