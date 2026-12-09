import "server-only";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "@/lib/config";
import { askClaude, firstJson } from "@/lib/claude";

export interface ThreadComment {
  key: string;
  profile: string;
  author: string;
  headline: string;
  text: string;
  mine: boolean;
  answered: boolean;
  draft?: string;
  postedReply?: string;
  postedAt?: string;
}
export interface Thread {
  urn: string;
  post: string;
  readAt: string;
  comments: ThreadComment[];
}

export const isUrn = (u: unknown): u is string => typeof u === "string" && /^urn:li:activity:\d{10,25}$/.test(u);
const dir = () => path.join(loadConfig().resolved.draftsDir, ".linkedin", "replies");
const file = (urn: string) => path.join(dir(), `${urn.split(":").pop()}.json`);

export function readThread(urn: string): Thread | null {
  try {
    return JSON.parse(fs.readFileSync(file(urn), "utf8")) as Thread;
  } catch {
    return null;
  }
}
export function saveThread(t: Thread) {
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = `${file(t.urn)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(t, null, 2));
  fs.renameSync(tmp, file(t.urn));
}

/** Run scripts/linkedin-comments.mjs; resolves its stdout JSON, rejects with its stderr. */
function runComments(args: string[], stdin?: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), "scripts", "linkedin-comments.mjs"), ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill("SIGTERM"), 180_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(err.trim() || `exit ${code}`));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error("unreadable answer from the LinkedIn reader"));
      }
    });
    child.stdin.end(stdin ?? "");
  });
}

/** Re-read the post's comments from LinkedIn, keeping drafts and posted replies already made. */
export async function refreshThread(urn: string): Promise<Thread> {
  const fresh = (await runComments(["read", urn])) as unknown as Thread;
  const old = new Map((readThread(urn)?.comments ?? []).map((c) => [c.key, c]));
  const t: Thread = {
    ...fresh,
    comments: fresh.comments.map((c) => {
      const o = old.get(c.key);
      return { ...c, draft: o?.draft, postedReply: o?.postedReply, postedAt: o?.postedAt, answered: c.answered || Boolean(o?.postedAt) };
    }),
  };
  saveThread(t);
  return t;
}

const VOICE = `You write LinkedIn comment replies as the post's author, a solo full-stack developer and founder, in first person singular.
Each reply is SHARP: 1 to 3 short sentences, under 280 characters. Pick the register from the comment:
- a playful or one-liner comment gets a funny comeback (wordplay on their words, a light self-roast), never mean;
- a substantive comment gets a smart reply: add one concrete thing (a number, a real practice, a counterpoint), or answer their question directly;
- when it fits, do both: the smart point delivered with a grin.
Answer any question they ask. Sometimes end with a short question back, to keep the thread going (not every time).
Never: "Great point", "Thanks for sharing", "Absolutely", flattery, hashtags, links, em dashes, en dashes, arrows, corporate "we".
Never claim something the author did or built beyond what the post says; no invented numbers or anecdotes.
Do not start with their name: LinkedIn already adds the mention. Write in the language of their comment.
Example of the author's real voice (reply to "Human adapter :)" on a post about becoming a "meat proxy" between AIs): "more convenient than meat I'd say 😝"`;

/** Draft (or redraft) replies. `only` limits it to some comment keys; `instruction` is the author's change request. */
export async function draftReplies(t: Thread, only?: string[], instruction?: string): Promise<Thread> {
  const c = loadConfig();
  const targets = t.comments.filter((x) => !x.mine && (only ? only.includes(x.key) : !x.answered && !x.draft));
  if (!targets.length) return t;
  const scrub = [...c.scrub.clientNames, ...c.scrub.extraTerms].filter(Boolean);
  const prompt = [
    VOICE,
    scrub.length ? `Never mention: ${scrub.join(", ")}.` : "",
    `\nTHE POST:\n${t.post}`,
    `\nOTHER COMMENTS ON IT (context only):\n${t.comments.map((x) => `- ${x.mine ? "(the author)" : x.author}: ${x.text.slice(0, 200)}`).join("\n")}`,
    `\nWRITE ONE REPLY FOR EACH OF THESE COMMENTS:\n${targets.map((x, i) => `[${i}] ${x.author} (${x.headline.slice(0, 80)}): ${x.text}${x.draft && instruction ? `\n    current draft: ${x.draft}` : ""}`).join("\n")}`,
    instruction ? `\nTHE AUTHOR WANTS THIS CHANGED: ${instruction}` : "",
    `\nAnswer with JSON only: {"0": "reply", "1": "reply", ...}, one entry per comment above.`,
  ].join("\n");
  const out = firstJson<Record<string, string>>(await askClaude(prompt));
  const byKey = new Map(targets.map((x, i) => [x.key, String(out[String(i)] ?? "").trim()]));
  // Re-read before writing: a reply may have been posted while the model thought.
  const cur = readThread(t.urn) ?? t;
  const next = { ...cur, comments: cur.comments.map((x) => (byKey.get(x.key) ? { ...x, draft: byKey.get(x.key) } : x)) };
  saveThread(next);
  return next;
}

/** Post `text` as a reply under the comment `key`, then record it. */
export async function postReply(urn: string, key: string, text: string): Promise<Thread> {
  const t = readThread(urn);
  const target = t?.comments.find((x) => x.key === key);
  if (!t || !target) throw new Error("that comment is not in the thread anymore: reload the comments");
  await runComments(["reply"], JSON.stringify({ urn, profile: target.profile, snippet: target.text.slice(0, 60), text }));
  const cur = readThread(urn) ?? t;
  const next = { ...cur, comments: cur.comments.map((x) => (x.key === key ? { ...x, answered: true, postedReply: text, postedAt: new Date().toISOString() } : x)) };
  saveThread(next);
  return next;
}
