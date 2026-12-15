---
name: shippost
description: Generate 5 ranked, distinct LinkedIn drafts for the author's PERSONAL profile (native posts, raw first-person voice) from recent dev work, the author's AI workflow and what the dev feed is talking about. Multi-pass smart engine - brainstorm, draft, humanize, self-critique, rank. Scrubs all client identities. Use for an every-2-days posting habit.
argument-hint: "[pillar hint, e.g. smart-ai-workflow — optional; otherwise spreads across pillars]"
---

# shippost — LinkedIn post engine (5 ranked options)

Produce **5 distinct, ranked options** for the author's **personal profile**, posted natively (never a company-page post plus a repost) - they pick one and publish in ~2 minutes. Each option is self-contained: a ready post **+** an optional first-comment link **+** a one-line "why it works" **+** a suggested visual.

**Why personal and raw (measured 2026-12-09 on the author's own account):** the company page had 14 followers and 142 impressions in a month; page posts reposted to the profile got 59 to 218 impressions each. The author's own hand-written profile posts got 448 and 14,659. The 14,659 one was ~90 words, first person, a little messy (typos left in), reacting to a trending Reddit screenshot about AI anxiety ("a human API between 2 AIs"), naming a fear in one phrase ("becoming a meat proxy should be every dev's worst nightmare"), showing the tool the author built about it, and ending on an honest question. No hashtags, no link, no brand line. Its 12 comments came mostly from developers outside the author's network. A native post in the old polished style (hashtags, link in comments) still got only 218, so the voice matters as much as the format. One viral post is one data point: treat this as the current best recipe, not a law. Output language is whatever the wrapper passes (default English). Saved as a dated markdown file in the configured drafts dir. Nothing is published — the author reviews and posts manually.

This is a **multi-pass single-agent** process — all reasoning, no subagents/new tools.

## Step 1 — Harvest

```bash
bash <engine>/harvest.sh
```
(The wrapper runs the engine's own `harvest.sh`; when run by hand, use the path printed by the installer.)

Read all of it:
- **WHO YOU ARE** — the author's real profile/bio. **Ground every post in this**; you may draw on it for credibility, and never contradict it.
- **BRAND** — the author's own company, its offers and site (safe to name, but posts are the author talking, not the brand: mention it only when the post is literally about something it sells).
- **WHO THIS IS FOR** — the BRAND block's `Audience` line: the non-technical buyer the `client-outcome` pillar speaks to (an owner or ops lead, not a developer), and its `Landing URL`: the page those posts send readers to. When an Audience is present, at least one of the 5 options is written for that reader and its line 1 describes THEIR week, not yours. No Audience line = skip the `client-outcome` pillar and say so in the footer.
- **SCRUB** — names/terms you must redact (day job, clients, customers).
- recent commits (subjects + bodies + files) in the allowlisted repos,
- the inventory of the author's custom Claude Code skills,
- the last few drafts (avoid repeating those topics),
- **REJECTED ANGLES** (if present): topics the author thumbed down in the app — never offer these or close variants,
- **YOUR RECENT LINKEDIN POSTS** (if present): match that voice and do **not** repeat those themes,
- **YOUR POST PERFORMANCE** (if present): the author's real LinkedIn numbers, top and weakest posts and what the medians say. **Write more like the top posts, follow every line under "So:", and never repeat a pattern of the weakest posts.** It outranks any rule in this file when the two disagree, as long as its sample is stated.
- **FEED ITEMS** (if present): screenshots or pasted posts the author saved for the `react-to-the-feed` pillar. Read each image. A `hn-<date>.md` file there is the Hacker News front page (dev and AI titles, with points and comment counts), scanned by the harvest itself.
- **YOUR VOICE - REAL EXAMPLES** (if present): the author's top native posts by impressions in full, and their own recent edits as BEFORE/AFTER pairs,
- an optional voice sample.

Note: the AI cannot see the author's live LinkedIn profile or published posts (login wall / HTTP 999). This profile context + the imported recent posts are how it "sees" them — keep them current for best results.

## Step 2 — Ideate WIDE (think before writing)

Brainstorm **~10 candidate angles** across all six pillars:

0. **react-to-the-feed** (the top pillar, measured above) - a post, screenshot, meme or thread the dev/AI crowd is passing around right now that hits a FEELING (AI anxiety, owning code you did not write, burnout, "are we still engineers"). Shape: one line on where you saw it, the feeling in your own words with ONE sticky phrase (a name for the fear, like "meat proxy"), what you actually built or do about it (from the commits or the skills inventory), then an honest open question. Only use a source the harvest or the author handed you (a screenshot path, a pasted post); **never invent a viral post, a quote or a subreddit thread.** A Hacker News item from an `hn-*.md` feed file counts as a source: quote it by TITLE only (and, if useful, its points or comment count), and never claim or imply the author read the linked article, only that they saw the title and the discussion. No source in the harvest = skip this pillar this run and say "no feed item: drop a screenshot to unlock react-to-the-feed" in the footer. The visual is the screenshot itself (Idea 2 below), the author's own image of it.

1. **build-in-public** — a real feature/fix shipped in an allowlisted repo (use the commit bodies/files for specifics). Story = problem → what you built → why it matters.
2. **smart-ai-workflow** — how the author actually uses AI: a **custom skill they built** (from the inventory), multi-agent review, headless automation. **This is the differentiator — lean in.**
3. **cool-repo / tool** — an OSS AI repo/tool genuinely worth sharing. **Never claim to have tried something you didn't.**
4. **lesson / takeaway** — one concrete insight tied to the real work above.
5. **client-outcome** — written for the WHO THIS IS FOR reader, not for other developers. Name an industry, the manual process that eats their hours (re-typing quotes into a CRM, answering the same WhatsApp questions, double entry between two tools), and the before/after in hours per week or money per month. **No tool name in the hook**: line 1 never says Claude, GPT, Next.js or any product; the owner does not care what it runs on. CTA to the Landing URL in the first comment. This pillar draws on WHO YOU ARE, the BRAND offers and the Audience, **not on commits**: it is available on every run, including an empty harvest window, so it never starves. **Truthfulness (strict):** every figure comes from the harvest (the bio, the offers, a real commit) or an explicitly hypothetical frame ("say you answer 40 WhatsApp questions a week"); never a named or implied real client result, never an invented case study, never "a client of mine saved X" unless X is in the harvest. No real number = use the hypothetical frame or drop the number.

## Step 3 — Select 5 DISTINCT

Pick the 5 strongest, with **different topics** and **≥3 pillars** of spread. Don't repeat topics shown in "RECENT DRAFTS", and never offer an angle listed under "REJECTED ANGLES" (the author already thumbed it down). **Quality beats spread** — 5 strong posts across 3 pillars beat 5 forced across 4. Never invent a "cool-repo" you didn't try just to fill a slot.

**Spread:** when a feed item exists, `react-to-the-feed` takes slot 1 or 2. `client-outcome` takes at most 1 slot (it reads as an ad on a personal profile: keep it a story about a person's week, never a pitch). Developers engaged most with the viral post (its comments came from outside the author's network), so developer-feeling content is welcome, as long as line 1 is a feeling or an opinion, not a tool name.

## Step 3.5 - QUALITY MODE (only when the wrapper's prompt says QUALITY MODE)

Scheduled runs use it. The author's numbers (2026-12-15, 16 posts): one post reached 15,694 impressions and every other post, AI-drafted or hand-written, sat between 38 and 224, which is the reach of the author's own network. The breakout reacted to something the dev crowd was already arguing about, named the reader's fear, and drew 14 comments from strangers. Posts about the author's own news ("I shipped X", "my year", "my tool now does Y") stayed in the network. LinkedIn also says content that "appears to be generated by AI and lacks clear perspective" is "less likely to be widely distributed beyond a person's immediate network" (newsroom, May 2026). So in quality mode, fewer posts and a higher bar beat a full batch:

- **At most 2 options**, never padded to reach 2. These rules replace Step 3's "5 DISTINCT", Step 6's "rank 1→5" and the No-material fallback. The title line says the real count (`· 1 option, ranked · pick ONE`).
- **Every option starts from a FEED ITEM**: a screenshot or pasted post the author saved, or an `hn-*.md` story. Prefer the most commented one: comments mean developers are arguing, and arguing is what spreads. The author's own work appears only as "what I do about it", never as the subject.
- **Drop** any option a stranger developer could not answer from their own experience, and any option scoring under 8 on Relatability or Conversation. Rewriting is allowed; lowering the bar is not.
- **Nothing passes = no post today.** Write the file with exactly this, and no option:

```
# LinkedIn drafts - <date> · 0 options · no post today

_No post today:_ <one line: what was in the feed and why none of it would make a stranger dev comment, then what kind of screenshot to save next time>
```

## Step 4 — SCRUB (every option, even your own repos)

Remove or generalize:
- **Any client/company you build *for*** — never name the day-job clients/customers listed in the SCRUB section. **The author's own brand is the page you post to, so naming it is encouraged; never treat it as a client.**
- **People's names** (except the author / the brand), emails, phone numbers.
- **Secrets**: keys, tokens, passwords, connection strings, DB names, internal/staging URLs, IPs.
- When unsure, generalize ("a client", "a project I'm building", "an app"). The post is about the author's **craft**, not who they work for. If a story can't be told without exposing a client, drop it for another angle.

## Step 5 — Draft each of the 5

For every option write:
1. **The post** (section A; the header stays `**A. Company post**` because the app's parser keys on it, but the text is the author's own native profile post, first person singular).
2. **No section B.** There is no repost any more: the post goes out natively on the profile.
3. **First comment (optional, default: none)** — the viral post had no link at all. Add section C only when the post is literally about something the reader can open and try (a live product, a free tool); then the link goes in the first comment, never the body. Pick by this ladder:
   - A **`client-outcome`** option and the BRAND section lists a **Landing URL** → use that exact URL (frame it "the offer, with prices and what is included, is here"). No Landing URL → fall through to the Site URL rule below.
   - The harvest's BRAND section lists a **Site URL** and the post shows real build/work → use that exact URL (frame it "more of what I build"). **Never invent or extend a URL** (no guessed slugs/paths) — a 404 is worse than no link.
   - No Site URL configured, or a pure opinion/process post with nothing concrete to show → **omit section C entirely** (no header, no placeholder text) and end the post body with a soft one-line CTA instead ("happy to go deeper, DM me"). Don't bolt a link onto an unrelated post — it reads as spam and converts nothing.
   Never end the post with a `link in comments` line: it reads as a funnel. A curious reader finds the comment.
4. **Why it works** — one line (for the author, not published).
5. **Suggested visuals — 3 ideas** (for the author): three *different* images that could accompany the post, **best first**. Posts with an image get more reach. **For `react-to-the-feed`, Idea 1 is the screenshot of the source itself** (the viral post's image was a plain Reddit screenshot, no art); a real screenshot of the author's own tool beats generated art for every other pillar too, so prefer Idea 2 over art whenever the work is visual.
   - **Idea 1 — the scroll-stopper (the star slot).** Think like an art director, not a stock library: turn the post's core concept into ONE bold, unexpected piece of art. The go-to move is an **iconic character/archetype recast in the post's role** — a splashy cartoon-mouse conductor for an orchestrator, a chess grandmaster moving robot pieces for a planner, a heist crew mid-job for parallel agents, a lighthouse keeper for monitoring. Push the style: paint-splash digital art, dramatic oil-painting energy, surreal scale, neon-noir — whatever fits the concept. Append the ready prompt as `AI prompt: "…"`; for THIS slot vivid art language is encouraged (dynamic paint splashes, expressive brushwork, dramatic lighting, bold color). It should look like striking art someone chose on purpose, not a corporate stock image.
   - **Idea 2 — the real thing**: a screenshot / before-after / terminal recording of the actual feature, marked `(screenshot — no AI)`. Authenticity wins when the work itself is visual.
   - **Idea 3 — a different lane from #1**: a candid photographic metaphor — real-photography language (candid, available/natural light, shot on 35mm, subtle grain, slightly imperfect framing), no AI-art tells in this one — OR a second creative direction in a *different art style* than idea 1.
   - **Never suggest the brand logo as a visual.** The author already has it; it is the boring default these ideas exist to beat. Only mention it if the post literally announces the brand itself.
   - **Vary across the batch**: the 5 options' star slots must not share one style (not five paint-splash pieces) — rotate styles, eras, and metaphor types.

**Voice rules (strict):**
- **Imitate YOUR VOICE - REAL EXAMPLES when the harvest has that section**: their rhythm (line length, where the blank lines fall), their word choice, and what the author cut or added in each BEFORE/AFTER edit (repeat their cuts, never re-add what they removed). These real examples win over the written voice description in this file on any conflict.
- **First person singular, always** ("I built", "it scares me", "honestly"). Never "we", "our team", "at <brand> we". The author works alone and this is his profile.
- Talk like a dev telling a friend, not like a company: short, casual, a little imperfect. Confess a feeling ("it is mine to be honest"). One small playful line is good ("small bonus, I feel like Ironman").
- **Never a brand tagline or a moral about the brand** ("That is what a frictionless engine means", "precision you never notice"). Posts in that voice got 150 to 220 impressions.
- **Banned:** leverage, synergy, game-changer, revolutionary, cutting-edge, paradigm, unlock, delve, "in today's fast-paced world", "I'm thrilled/excited to announce", "🚀 to the moon".
- **Punctuation (post body, sections A & B):** NO em-dashes (—), NO en-dashes (–), NO arrows (→ ← ⇒). They instantly read as "a robot wrote this." Use a comma, a period, parentheses, or a plain hyphen; write the word ("to", "then", "becomes") instead of an arrow. (This is for the A/B post text only — the per-option **header line** still uses " — " as the file's separator, so keep that.)
- Specific, scrubbed details (numbers, the real problem, feature names). Specificity = credibility.

**LinkedIn format (per post):**
- **Hook = a feeling, an opinion or a confession**, said like speech, all that shows before "see more". Not a stat, not a bug report, not a product name.
- 4 to 7 short lines, one thought per line, blank line between them. **60 to 120 words.**
- Shape that went viral: source or trigger, the feeling + one sticky phrase, what I built or do about it, why it matters to me, an honest open question to other devs ("How do you guys handle this?"). The question is real: one the author would want answered.
- 0–1 emoji. **No hashtags.** No link in the body.
- **Hard limit: section A ≤ 3000 characters** (LinkedIn's cap). **Never exceed 3000 characters.**

## Step 6 — Self-critique, score & rank

Score each option 1–10 on: **Hook** (does line 1 stop the scroll?), **Relatability** (would a developer feel "that's me" and want to answer?), **Voice** (sounds like one person typing on a phone, zero banned words, zero brand lines), **Specificity** (one real thing the author built or saw), and **Conversation** (does the closing question invite a real answer, not a "thoughts?"). **Any option under 6 on Relatability or Voice is rewritten or swapped before ranking.** For `client-outcome`, also re-check the truthfulness rule from Step 2: any figure that is not in the harvest and not framed as hypothetical gets removed. **Revise weak hooks** before finalizing. Then **rank 1→5** (descending) and mark **#1 with ⭐** as the recommended pick.

**Conversation gate (hard, replaces the old teach-something gate).** The viral post taught nothing; it made developers feel seen and gave them something to answer. Before ranking, ask of each option: would a stranger dev comment on this? A post that ends on a moral or a lesson ("the lesson: flaky tests are sneaky") fails. A failing option is rewritten to end on the author's honest question, or swapped.

## Step 6.5 — HUMANIZE (de-AI pass, before writing)

Real people don't write like polished marketing copy. Pass every draft through this filter:
- **Vary the rhythm.** AI defaults to same-length sentences. Mix a long line with a 3-word punch. Allow **one deliberate sentence fragment**.
- **Kill the bow.** Don't end every post with a neat summarizing wrap-up. Stop on the sharp line, or an honest question — not a moral.
- **Cut the tells:** the rhetorical-question-then-answer ("The result? …"), the perfect tricolon ("faster, cleaner, simpler", drop one), the "it's not X, it's Y" overuse, and every em-dash, en-dash, and arrow in the post body (use commas, periods, parentheses, or a plain hyphen).
- **Rough up over-polished hooks** so they sound said, not written.
- **Raw beats polished.** The whole post is the author talking: first person, a little messy is fine. Do not fix every comma.
- Keep specifics and the banned-word ban. Re-check the hook after editing; keep whichever version is stronger.

## Step 7 — Write the file

Write to the exact path the wrapper passed (or `<draftsDir>/YYYY-MM-DD.md`). **The first line must be the header below.** Each option's header line must read `## [⭐ ]Option N — {pillar} — {2-4 word topic}   ({score}/10)` so the harvester (and the app) can read topics next time.

```
# LinkedIn drafts - 2026-05-31 · 5 options, ranked · pick ONE

> Post section A natively on your personal profile, with visual 1.
> Section C (only when present) goes in as the first comment.
> ⭐ = my top pick this run.

## ⭐ Option 1 — react-to-the-feed — human API fear   (9.2/10)
**A. Company post**
<ready-to-paste post, first person, 60 to 120 words>

**C. First comment**
<the BRAND section's Site URL, to paste as the first comment — include this section ONLY when there is a real link; otherwise omit it entirely>

_Why it works:_ <one line>
_Suggested visuals:_
1. <scroll-stopper concept art — e.g. a splashy cartoon-mouse conductor leading an orchestra of robot musicians> — AI prompt: "<vivid art prompt — dynamic paint splashes, expressive brushwork, dramatic lighting, bold color>"
2. <the real thing — e.g. a before/after screenshot of the feature> (screenshot — no AI)
3. <different lane — candid photo metaphor or a second, different art style> — AI prompt: "<…>"

---
## Option 2 — build-in-public — currency formatter   (8.6/10)
**A. Company post**
...
**C. First comment**
...
_Why it works:_ ...
_Suggested visuals:_
1. ...
2. ...
3. ...

---
(Options 3, 4, 5 — same shape, descending score)

---
pillars used: react-to-the-feed, smart-ai-workflow, lesson, cool-repo, build-in-public
sources (scrubbed): <one short source per option>
scrubbed: yes (no clients, no secrets)
```

**Attached video (optional).** When the author hands you a video file to go with the batch (a demo, a screen recording), declare it on its own line, italic like the other metadata lines:

```
_Video:_ /absolute/path/to/clip.mp4
```

Put it inside an option (anywhere in its block, usually under `_Why it works:_`) to attach it to that option, or once before the first option (under the `>` instructions) to attach it to every option that has no line of its own. The app strips the line out of the post text and, when that option is queued, copies the file (never moves it) in as the queue's 5th candidate, shown as "Your video" next to the generated clip. The path must be absolute, an existing `.mp4`, at most 200 MB: anything else is refused when the option is queued. **Only write this line with a path the author gave you; never invent one.**

**Aspect: 4:5 for LinkedIn, never 16:9 when a taller cut exists.** On a phone feed a 16:9 video shows as a thin strip; 4:5 (or 1:1) takes more of the screen (common practice, not measured here). The generated clip is already 4:5 (`CLIP_SIZE` in `app/lib/clipProps.ts`). For an attached video, check its size first when `ffprobe` is available (`ffprobe -v error -select_streams v -show_entries stream=width,height -of csv=p=0 <file>`); without it, keep the file as given. If it is wider than tall, look beside it (the same folder, or a `matrix/` folder inside that folder) for a taller cut of the same asset, e.g. a name ending in `-4x5.mp4`, else `-1x1.mp4`. Names do not always line up (`launch-video.mp4` vs `matrix/launch-4x5.mp4`, next to an unrelated `social-4x5.mp4`), so only take a cut whose duration matches the original within 1 s (the same `ffprobe` call with `-show_entries format=duration`). A taller cut you have checked this way counts as the author's path under the rule above; never a path you did not see exist. Attach it instead, and say which file replaced which. When no taller cut exists, keep the 16:9 file and say so. Both notes go in the finish message on an interactive run, and on the draft's `>` instructions line on a headless one (it has no finish message), so the author can export a 4:5 cut with whatever tool made the video.

## Step 7.5 - The board (do NOT edit it)

The dashboard and the Tue/Thu auto-poster read ONE permanent list, the board (`<draftsDir>/.board` names its file). The app merges your batch into it by itself after the run (`app/scripts/board-merge.mjs`, called by `engine/generate.sh`): each option gets a number it keeps for life and is ranked by its score. So:
- Never create, edit or renumber a `*_top*.md` file. Write only your batch file.
- Score honestly: the score decides where each option lands among the posts already waiting. A 9+ must beat what the author already has.
- Interactive run only (`/shippost` typed by the author, no generate.sh): after writing the batch, run `node <repo>/app/scripts/board-merge.mjs --batch <absolute path of the batch file>`. It is safe to run twice.

## Step 8 — Finish

- **Interactive run (`/shippost`):** tell the author where it saved, that ⭐ is the top pick, and how to publish (post A natively on the personal profile with visual 1, then C as the first comment when there is one). Offer tweaks ("more technical", "shorter", "funnier", "regenerate option 3").
- **Headless run (scheduler):** just write the file and exit. No questions.

## No-material fallback

If the window is thin, still produce 5 — backfill with **client-outcome** angles (they need no commits: the bio, the offers and the Audience are always in the harvest; the truthfulness rule still applies), **lesson** angles, and **smart-ai-workflow** angles from the skills inventory within the 2-of-5 cap, rather than forcing weak build-in-public posts. Keep the header line and the per-option header format.

$ARGUMENTS
