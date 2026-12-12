// Parses the exact draft markdown shippost's engine writes, into typed options.
// DEFENSIVE: if a block deviates from the format, it's returned with parsed=false
// and its raw markdown, so the UI can show it rather than crash.

export interface DraftOption {
  n: number;
  star: boolean;
  pillar: string;
  topic: string;
  score: number | null;
  companyPost: string;
  repostCaption: string;
  firstComment: string;
  /** Section D: a company-page version of a personal-mode option, made on demand ("Generate for company"). */
  companyPage: string;
  why: string;
  visual: string;
  /** A video the author supplies (`_Video:_ <absolute path>`): the option's own line, else the batch's. "" when none. */
  video: string;
  raw: string;
  parsed: boolean;
}

export interface Draft {
  date: string | null;
  title: string;
  instruction: string;
  /** The batch-wide `_Video:_` line (before the first option), "" when none. Every option without its own inherits it. */
  video: string;
  options: DraftOption[];
  footer: string;
}

// Header-only view of an option — everything that lives on the `## Option N — pillar — topic (score)`
// line, without parsing the post bodies. Used by the drafts list, which never needs the post text.
export interface DraftOptionMeta {
  n: number;
  star: boolean;
  pillar: string;
  topic: string;
  score: number | null;
  parsedHeader: boolean;
}

export interface DraftMeta {
  date: string | null;
  options: DraftOptionMeta[];
}

const EMDASH = "—";
// Separators are " — " (space-dash-space). Requiring surrounding whitespace is
// essential so the internal hyphens in pillar names (smart-ai-workflow,
// build-in-public, cool-repo) are NOT treated as separators.
const SEP = `\\s+[${EMDASH}-]\\s+`;
// ## [⭐ ]Option N — pillar — topic   (score/10)   (tolerate 2+ spaces before score)
const HEADER_RE = new RegExp(
  `^#{2,3}\\s+(⭐\\s*)?Option\\s+(\\d+)${SEP}(.+?)${SEP}(.+?)\\s{2,}\\(\\s*([\\d.]+)\\s*\\/\\s*10\\s*\\)\\s*$`
);
// Same, but no score (fallback)
const HEADER_RE_NOSCORE = new RegExp(
  `^#{2,3}\\s+(⭐\\s*)?Option\\s+(\\d+)${SEP}(.+?)${SEP}(.+?)\\s*$`
);
// Tolerant fallback: the engine is told to write "## Option N — pillar — topic   (score/10)",
// but a model-driven generation can slip and label the header differently (e.g. "## The post — …").
// As long as the line keeps the "— pillar — topic   (score/10)" shape, treat it as an option; its
// number is then assigned by position (see assignNumbers). Requires a score so a stray
// "## a — b — c" heading can't be mistaken for an option.
const HEADER_RE_GENERIC = new RegExp(
  `^#{2,3}\\s+(⭐\\s*)?(?:.+?)${SEP}(.+?)${SEP}(.+?)\\s{2,}\\(\\s*([\\d.]+)\\s*\\/\\s*10\\s*\\)\\s*$`
);

// Footer keys. Tolerate the singular forms a slipped generation may emit (pillar/source) alongside
// the canonical plural ones, so the footer is never swept into the last option's body.
const FOOTER_RE = /^(pillars?(\s+used)?|sources?(\s*\(scrubbed\))?|scrubbed)\s*:/i;

/**
 * Strip "AI tells" from POST BODY text (sections A & B) so a pasted post reads human:
 * em/en dashes become a spaced hyphen, fancy arrows become the word "to". NEVER run this
 * on the header/title/footer — the option header uses " — " (em-dash) as the parser
 * separator (see SEP above). Idempotent; only touches em/en dashes + arrow glyphs, never
 * ASCII hyphens, and never collapses newlines (only runs of spaces/tabs).
 */
export function humanizeText(s: string): string {
  return s
    .replace(/[ \t]*[—–][ \t]*/g, " - ")
    .replace(/[ \t]*[→←⇒⟶➜➔➙➔]+[ \t]*/g, " to ")
    .replace(/[ \t]{2,}/g, " ");
}

// The single source of truth for reading an option's header line. Both the full parse
// and the lightweight meta parse go through here so they can never disagree on which
// `##` lines are options or on their pillar/topic/score/star.
function parseHeader(headerLine: string): DraftOptionMeta {
  let m = HEADER_RE.exec(headerLine);
  if (m) {
    return { star: Boolean(m[1]), n: parseInt(m[2], 10), pillar: m[3].trim(), topic: m[4].trim(), score: parseFloat(m[5]), parsedHeader: true };
  }
  if ((m = HEADER_RE_NOSCORE.exec(headerLine))) {
    return { star: Boolean(m[1]), n: parseInt(m[2], 10), pillar: m[3].trim(), topic: m[4].trim(), score: null, parsedHeader: true };
  }
  if ((m = HEADER_RE_GENERIC.exec(headerLine))) {
    // No explicit "Option N" — n=0 here; the caller numbers it by position.
    return { star: Boolean(m[1]), n: 0, pillar: m[2].trim(), topic: m[3].trim(), score: parseFloat(m[4]), parsedHeader: true };
  }
  return { n: 0, star: false, pillar: "", topic: "", score: null, parsedHeader: false };
}

// A parsed header normally keeps its own "Option N" number. If ANY block has a tolerated generic
// header (n=0), ALL blocks are numbered by 1-based position instead — mixing "Option 3" with a
// position-derived number could collide (two blocks both labelled 3) and make delete hit the wrong
// block. parseDraft, parseDraftMeta and removeOptionFromMarkdown all number through here on the
// same block order, so they always agree on an option's displayed number.
function assignNumbers(headers: DraftOptionMeta[]): number[] {
  const anyGeneric = headers.some((h) => h.parsedHeader && !h.n);
  return headers.map((h, i) => (h.parsedHeader ? (anyGeneric ? i + 1 : h.n) : 0));
}

// The C header, tolerant of slipped punctuation ("**C. First comment**", "**C — First comment**",
// "**C: First comment**") — if a slip weren't matched, the link block would be swept into the
// repost caption the user copies.
const C_HEADER = `\\*\\*C\\b\\W{0,3}First comment[^\\n]*\\*\\*`;
// Same slip tolerance as C: section D is model-written too.
const D_HEADER = `\\*\\*D\\b\\W{0,3}Company page post[^\\n]*\\*\\*`;
// End of the A section: the B header normally — but in personal-only mode the engine omits B
// entirely, so also stop at C / the why-line / the visuals block. Without these fallbacks the
// pasteable post would swallow everything to the end of the option.
const A_END_RE = new RegExp(
  `\\*\\*B\\.\\s*(?:Repost caption|Thread)[^\\n]*\\*\\*|${C_HEADER}|${D_HEADER}|^_(Why it works|Suggested visuals?):_`,
  "im"
);
// End of the B section: the C section when present, else the why-line (pre-C drafts).
const B_END_RE = new RegExp(`${C_HEADER}|${D_HEADER}|^_Why it works:_`, "im");
const C_START_RE = new RegExp(C_HEADER, "i");

// The attached-video declaration: one `_Video:_ <path>` line, italic like the other metadata lines
// (`_Why it works:_`) so a post sentence that starts with "Video:" is never mistaken for it. The
// path is taken as written; whether it is usable (absolute, .mp4, exists, size) is decided where it
// is copied, in lib/linkedinQueue.ts.
const VIDEO_LINE_RE = /^_Video:_[ \t]*(.*?)[ \t]*$/i;

/** Pull every `_Video:_` line out of `lines`: the last declared path wins, and none stays in the text. */
function takeVideoLine(lines: string[]): { video: string; rest: string[] } {
  let video = "";
  const rest: string[] = [];
  for (const line of lines) {
    const m = VIDEO_LINE_RE.exec(line);
    if (m) video = m[1];
    else rest.push(line);
  }
  return { video, rest };
}

function parseOptionBlock(headerLine: string, rawBody: string[], n: number, batchVideo = ""): DraftOption {
  const raw = [headerLine, ...rawBody].join("\n").trim();
  const h = parseHeader(headerLine);
  // The video line is removed before the sections are cut, wherever it sits, so it never ends up in
  // a post, a comment or the visuals the user copies.
  const { video: ownVideo, rest: body } = takeVideoLine(rawBody);

  // Sub-section extraction. Humanize ONLY the published post text (A & B).
  const text = body.join("\n");
  const companyPost = humanizeText(
    extractBetween(text, /\*\*A\.\s*Company post\*\*/i, A_END_RE)
  );
  const repostCaption = humanizeText(
    extractBetween(text, /\*\*B\.\s*(?:Repost caption|Thread)[^\n]*\*\*/i, B_END_RE)
  );
  // Not humanized: it's a URL (or a soft-CTA note), never published prose. Ends at the
  // why-line, or at the visuals block if a slipped generation omitted the why-line — the
  // visuals must never be swallowed into what the user pastes as a comment.
  const firstComment = extractBetween(text, C_START_RE, new RegExp(`${D_HEADER}|^_(Why it works|Suggested visuals?):_`, "im"));
  const companyPage = humanizeText(
    extractBetween(text, new RegExp(D_HEADER, "i"), /^_(Why it works|Suggested visuals?):_/im)
  );
  const why = extractLine(text, /^_Why it works:_\s*(.*)$/im);
  const visual = extractVisuals(text);

  const parsed = h.parsedHeader && companyPost.length > 0;

  const video = ownVideo || batchVideo;
  return { n, star: h.star, pillar: h.pillar, topic: h.topic, score: h.score, companyPost, repostCaption, firstComment, companyPage, why, visual, video, raw, parsed };
}

function stripTrailingRule(s: string): string {
  return s.replace(/\n?-{3,}\s*$/m, "").trim();
}

function extractBetween(text: string, start: RegExp, end: RegExp): string {
  const s = start.exec(text);
  if (!s) return "";
  const from = s.index + s[0].length;
  const rest = text.slice(from);
  const e = end.exec(rest);
  const chunk = e ? rest.slice(0, e.index) : rest;
  return stripTrailingRule(chunk);
}

function extractLine(text: string, re: RegExp): string {
  const m = re.exec(text);
  return m ? m[1].trim() : "";
}

// Captures the whole "Suggested visuals" block (3 ideas, possibly multi-line),
// or the old single-line "_Suggested visual:_ …" form.
function extractVisuals(text: string): string {
  const m = /_Suggested visuals?:_[ \t]*(.*)$/im.exec(text);
  if (!m) return "";
  const inline = m[1].trim();
  const after = text.slice(m.index + m[0].length);
  return stripTrailingRule((inline ? inline + "\n" : "") + after).trim();
}

/** One numbered idea from the "Suggested visuals" block. */
export interface VisualIdea {
  n: number;
  /** The idea in words, without the trailing `AI prompt: "…"` clause. */
  text: string;
  /** The ready-to-render prompt, or null when the idea isn't an AI image. */
  prompt: string | null;
  /** True for the screenshot idea, which is marked "(screenshot - no AI)". */
  noAi: boolean;
}

// Strips the `- AI prompt: "…"` clause (and the separator before it) off an idea's text.
const AI_PROMPT_RE = /AI prompt:\s*"([^"]+)"/i;

/**
 * Split a "Suggested visuals" block into its numbered ideas. The engine writes three per option
 * (SKILL.md step 5): a scroll-stopper with a prompt, a screenshot marked "(screenshot - no AI)",
 * and a third in a different lane, usually with a prompt too.
 *
 * Tolerant on purpose - the separator before the prompt is an em-dash in the SKILL template but
 * comes out as a plain hyphen once the engine has humanized the file, so nothing here depends on it.
 * Returns [] for an empty or unparseable block; the caller then just offers no render.
 */
export function parseVisualIdeas(visual: string): VisualIdea[] {
  if (!visual) return [];
  // split() with one capture group yields [pre, "1", body, "2", body, …]
  const parts = visual.split(/^\s*(\d)\.\s/m);
  const ideas: VisualIdea[] = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const n = parseInt(parts[i], 10);
    const body = parts[i + 1].trim();
    if (!body) continue;
    const m = AI_PROMPT_RE.exec(body);
    const text = body
      .replace(AI_PROMPT_RE, "")
      .replace(/[\s]*[\u2014\u2013-]\s*$/, "")
      .trim();
    // An idea that carries a prompt is renderable by definition, so it is never "no AI" -
    // guarding on `!m` also stops the SKILL's own idea-3 wording ("no AI-art tells", which the
    // model does echo into idea text) from marking a perfectly renderable idea as a screenshot.
    ideas.push({ n, text, prompt: m ? m[1].trim() : null, noAi: !m && /\bno ai\b/i.test(body) });
  }
  return ideas;
}

/** The prompt the "Render image" button uses: the first idea that has one (idea 1, the star slot). */
export function firstRenderablePrompt(visual: string): string | null {
  return parseVisualIdeas(visual).find((v) => v.prompt)?.prompt ?? null;
}

/** How many candidate images a queued post gets. */
export const VARIANT_COUNT = 3;

// FNV-1a, 32 bit: a stable number from a prompt, so a seed is reproducible from its inputs.
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * The renders behind a queued post's 3 candidate images: every AI prompt in idea order (idea 1
 * is the star slot, so best first), then extra seeds of the FIRST prompt until there are 3.
 * Options carry 1 to 2 AI prompts in practice (the third idea is usually a screenshot), so 2
 * prompts give [p1, p2, p1] and 1 gives [p1, p1, p1]. No AI prompt gives [] (a text-only post).
 *
 * Pure: the seed is derived from the prompt, the variant's position and `salt`, never from
 * Math.random, so a test can pin it. Entries sharing a prompt sit at different positions and so
 * get different seeds; the caller passes a per-item `salt` so re-queueing the same option does
 * not re-render the identical three images.
 */
export function variantPrompts(visual: string, salt = 0): { prompt: string; seed: number }[] {
  const prompts = parseVisualIdeas(visual)
    .map((v) => v.prompt)
    .filter((p): p is string => Boolean(p))
    .slice(0, VARIANT_COUNT);
  if (!prompts.length) return [];
  while (prompts.length < VARIANT_COUNT) prompts.push(prompts[0]);
  const base = (hash32(prompts[0]) + (Math.abs(Math.trunc(salt)) % 2 ** 30)) % 2 ** 30;
  // base < 2^30 and the step keeps every position distinct and inside ComfyUI's 31-bit seed range.
  return prompts.map((prompt, i) => ({ prompt, seed: base + i * 1_000_003 }));
}

interface RawBlock {
  header: string;
  body: string[];
}

// Splits raw draft markdown into its structural parts (title/date, instruction, the raw
// option blocks, footer). This is the ONE place that decides where options begin/end and
// where the footer starts — shared by parseDraft and parseDraftMeta so they never diverge.
function splitDraft(md: string): {
  title: string;
  date: string | null;
  instruction: string;
  video: string;
  blocks: RawBlock[];
  footer: string;
} {
  const lines = md.split(/\r?\n/);
  let title = "";
  let date: string | null = null;
  const instruction: string[] = [];
  const blocks: RawBlock[] = [];
  const footerLines: string[] = [];

  let inFooter = false;
  let curHeader: string | null = null;
  let curBody: string[] = [];
  let seenFirstOption = false;

  const flush = () => {
    if (curHeader !== null) blocks.push({ header: curHeader, body: curBody });
    curHeader = null;
    curBody = [];
  };

  for (const line of lines) {
    if (!title && /^#\s+/.test(line)) {
      title = line.replace(/^#\s+/, "").trim();
      const dm = /(\d{4}-\d{2}-\d{2})/.exec(title);
      date = dm ? dm[1] : null;
      continue;
    }
    if (FOOTER_RE.test(line)) {
      inFooter = true;
      flush();
    }
    if (inFooter) {
      footerLines.push(line);
      continue;
    }
    if (/^#{2,3}\s+/.test(line)) {
      // start of a new option
      flush();
      curHeader = line;
      seenFirstOption = true;
      continue;
    }
    if (!seenFirstOption) {
      if (line.trim().startsWith(">") || line.trim().length > 0) {
        instruction.push(line.replace(/^>\s?/, ""));
      }
      continue;
    }
    curBody.push(line);
  }
  flush();

  const preamble = takeVideoLine(instruction);
  return { title, date, instruction: preamble.rest.join("\n").trim(), video: preamble.video, blocks, footer: footerLines.join("\n").trim() };
}

export function parseDraft(md: string): Draft {
  const { title, date, instruction, video, blocks, footer } = splitDraft(md);
  const numbers = assignNumbers(blocks.map((b) => parseHeader(b.header)));
  return {
    date,
    title,
    instruction,
    video,
    options: blocks.map((b, i) => parseOptionBlock(b.header, b.body, numbers[i], video)),
    footer,
  };
}

// Lightweight parse for the drafts list: option headers only, no post-body extraction or
// humanizing. Same option boundaries and header regexes as parseDraft (via splitDraft/parseHeader).
export function parseDraftMeta(md: string): DraftMeta {
  const { date, blocks } = splitDraft(md);
  const headers = blocks.map((b) => parseHeader(b.header));
  const numbers = assignNumbers(headers);
  return {
    date,
    options: headers.map((h, i) => ({ ...h, n: numbers[i] })),
  };
}

/**
 * Rewrite tolerated generic option headers as explicit `## Option N` headers, freezing the
 * position-derived numbers the UI displays into the file itself. Called on read (readDraft)
 * BEFORE any pick/reject/edit/delete records an option number, so the number is a stable
 * identity from the first time the user can act on it: a later delete no longer shifts the
 * survivors' numbers, and edit.sh's literal "Option N" header match targets the same block
 * the UI labelled N. Idempotent — returns changed=false when no generic header exists.
 */
export function normalizeDraftMarkdown(md: string): { md: string; changed: boolean } {
  const lines = md.split(/\r?\n/);
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (FOOTER_RE.test(lines[i])) break;
    if (/^#{2,3}\s+/.test(lines[i])) starts.push(i);
  }
  const headers = starts.map((s) => parseHeader(lines[s]));
  if (!headers.some((h) => h.parsedHeader && !h.n)) return { md, changed: false };

  // Any generic header ⇒ assignNumbers is in position mode for the whole draft, so ALL
  // headers are rewritten to their displayed number (explicit ones included — their raw
  // label may differ from the position the UI shows).
  const numbers = assignNumbers(headers);
  starts.forEach((s, i) => {
    const h = headers[i];
    if (!h.parsedHeader) return;
    const hashes = /^#{2,3}/.exec(lines[s])![0];
    const score = h.score != null ? `   (${h.score}/10)` : "";
    lines[s] = `${hashes} ${h.star ? "⭐ " : ""}Option ${numbers[i]} — ${h.pillar} — ${h.topic}${score}`;
  });
  return { md: lines.join("\n"), changed: true };
}

/**
 * Remove one option block (by its Option number) from raw draft markdown, leaving the title,
 * instruction, the other option blocks, and footer intact. Block boundaries use the SAME rules
 * as splitDraft (a `## `/`### ` line starts an option; the first FOOTER_RE line starts the
 * footer) so the two can never disagree about where an option begins or ends. Every option block
 * carries its own trailing `---` rule, so removing the line span [start, nextStart) also takes
 * that block's separator and never orphans one. Returns the rewritten markdown, how many option
 * blocks remain, and whether a block was actually removed (false ⇒ no such option, md unchanged).
 */
export function removeOptionFromMarkdown(
  md: string,
  n: number
): { md: string; remaining: number; removed: boolean } {
  const lines = md.split(/\r?\n/);
  const optionStarts: number[] = [];
  let footerStart = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (FOOTER_RE.test(lines[i])) {
      footerStart = i; // the footer claims the rest of the file — options never follow it
      break;
    }
    if (/^#{2,3}\s+/.test(lines[i])) optionStarts.push(i);
  }

  // Match the target on the same header parse + numbering the rest of the app uses, so
  // "delete Option 3" hits exactly the block the UI labelled Option 3 (incl. generic headers
  // numbered by position).
  const headers = optionStarts.map((start) => parseHeader(lines[start]));
  const numbers = assignNumbers(headers);
  const target = numbers.findIndex((num, i) => headers[i].parsedHeader && num === n);
  if (target === -1) return { md, remaining: optionStarts.length, removed: false };

  const start = optionStarts[target];
  const end = target + 1 < optionStarts.length ? optionStarts[target + 1] : footerStart;
  const kept = [...lines.slice(0, start), ...lines.slice(end)];
  return { md: kept.join("\n"), remaining: optionStarts.length - 1, removed: true };
}

// A post line the draft format would read as structure, with the reason. Saved into section A,
// such a line would start another option, end the post early, or move into the footer.
const STRUCTURE_LINES: [RegExp, string][] = [
  [/^#{2,3}\s+/, "it starts with ## or ###, which begins a new option in the draft file"],
  [FOOTER_RE, "it starts like the draft's footer (Pillars:, Sources:)"],
  [A_END_RE, "it is one of the draft's section labels (B, C, D, Why it works, Suggested visuals)"],
  [VIDEO_LINE_RE, "it is a _Video:_ line, which the draft reads as the post's video"],
  [/-{3,}\s*$/, "it ends with ---, which the draft reads as a separator"],
];

/** Why `text` cannot be saved as a post (section A) by hand, naming the line, or null when it can. */
export function postTextProblem(text: string): string | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const hit = STRUCTURE_LINES.find(([re]) => re.test(lines[i]));
    if (hit) return `line ${i + 1} ("${lines[i].trim().slice(0, 40)}") cannot be saved: ${hit[1]}. Change that line.`;
  }
  return null;
}

/**
 * Replace section A (the post) of option `option` with `text`: the board's hand edit. Only the
 * post's own characters change. The A label, the blank lines around the post, a trailing `---`,
 * every other section and option, and the line endings (CRLF kept) stay byte for byte. A `_Video:_`
 * line found inside the old post is kept, after the new one. Option boundaries and numbering are
 * parseDraft's. Null when the draft has no such option; throws when the option has no section A or
 * when the result would not read back as `text` (check postTextProblem first).
 */
export function setCompanyPost(md: string, option: number, text: string): string | null {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const post = text.replace(/\r\n?/g, "\n").trim();
  const lines = md.split(/\r?\n/);
  const offs: number[] = [];
  for (let i = 0, p = 0; i < lines.length; i++) {
    offs.push(p);
    p += lines[i].length;
    p += md.startsWith("\r\n", p) ? 2 : md[p] === "\n" ? 1 : 0;
  }
  const starts: number[] = [];
  let footer = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (FOOTER_RE.test(lines[i])) {
      footer = i;
      break;
    }
    if (/^#{2,3}\s+/.test(lines[i])) starts.push(i);
  }
  const headers = starts.map((s) => parseHeader(lines[s]));
  const numbers = assignNumbers(headers);
  const t = numbers.findIndex((num, i) => headers[i].parsedHeader && num === option);
  if (t === -1) return null;
  const bodyFrom = starts[t] + 1 < lines.length ? offs[starts[t] + 1] : md.length;
  const endLine = t + 1 < starts.length ? starts[t + 1] : footer;
  const bodyTo = endLine < lines.length ? offs[endLine] : md.length;
  const body = md.slice(bodyFrom, bodyTo);

  const a = /\*\*A\.\s*Company post\*\*/i.exec(body);
  if (!a) throw new Error(`option ${option} has no "A. Company post" section to edit`);
  const from = a.index + a[0].length;
  const rest = body.slice(from);
  const end = A_END_RE.exec(rest);
  const region = end ? rest.slice(0, end.index) : rest;
  // The post itself: the region without its surrounding whitespace and a trailing `---` rule.
  const lead = region.length - region.trimStart().length;
  let tail = region.trimEnd().length;
  const rule = /(^|\n)-{3,}$/.exec(region.slice(0, tail));
  if (rule) tail = region.slice(0, rule.index).trimEnd().length;
  const old = region.slice(lead, Math.max(lead, tail));
  const videos = old.split(/\r?\n/).filter((l) => VIDEO_LINE_RE.test(l));
  const core = [post.split("\n").join(eol), ...videos].join(eol + eol);
  // An empty section A has no post to stand in for: the new one gets its own lines.
  const next = old ? region.slice(0, lead) + core + region.slice(tail) : `${eol}${core}${eol}${eol}${region.slice(Math.max(lead, tail))}`;
  const at = bodyFrom + from;
  const out = md.slice(0, at) + next + md.slice(at + region.length);

  // Read back: the post is the new text, and nothing else of the draft moved.
  const was = parseDraft(md);
  const now = parseDraft(out);
  const rest0 = (o: DraftOption) => JSON.stringify({ ...o, companyPost: "", raw: "", parsed: true });
  const same =
    now.options.length === was.options.length &&
    [now.title, now.instruction, now.video, now.footer].join("\0") === [was.title, was.instruction, was.video, was.footer].join("\0") &&
    now.options.every((o, i) =>
      o.n !== option ? o.raw === was.options[i].raw : o.n === was.options[i].n && o.companyPost === humanizeText(post) && rest0(o) === rest0(was.options[i])
    );
  if (!same) throw new Error("this text would not read back as the post in the draft file: check its lines for draft headings or labels");
  return out;
}

/**
 * Point option `option` at `videoPath`: its `_Video:_` line is inserted right under the option
 * header, or replaced when the block already has one (extra ones are dropped, so exactly one
 * stays). Option boundaries and numbering are the ones parseDraft uses. Nothing else in the file
 * moves; another option's or the batch's `_Video:_` line is left alone. Same path twice gives the
 * same string. Throws when the draft has no such option.
 */
export function setVideoLine(md: string, option: number, videoPath: string): string {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const lines = md.split(/\r?\n/);
  const starts: number[] = [];
  let footer = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (FOOTER_RE.test(lines[i])) {
      footer = i;
      break;
    }
    if (/^#{2,3}\s+/.test(lines[i])) starts.push(i);
  }
  const headers = starts.map((s) => parseHeader(lines[s]));
  const numbers = assignNumbers(headers);
  const t = numbers.findIndex((num, i) => headers[i].parsedHeader && num === option);
  if (t === -1) throw new Error(`no option ${option} in this draft`);
  const start = starts[t];
  const end = t + 1 < starts.length ? starts[t + 1] : footer;
  const body = lines.slice(start + 1, end).filter((l) => !VIDEO_LINE_RE.test(l));
  return [...lines.slice(0, start + 1), `_Video:_ ${videoPath}`, ...body, ...lines.slice(end)].join(eol);
}
