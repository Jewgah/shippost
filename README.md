# shippost

[![CI](https://github.com/Jewgah/shippost/actions/workflows/ci.yml/badge.svg)](https://github.com/Jewgah/shippost/actions/workflows/ci.yml)

**Turn your dev work into LinkedIn posts — drafted by Claude, in your voice, picked by you.**

shippost watches the repos *you* choose, and every couple of days drafts **5 ranked,
ready-to-post LinkedIn options** from what you actually shipped — plus your AI workflow,
lessons, and tools worth sharing. You open a clean local app, read the 5 cards, pick
one, and publish in ~2 minutes. Nothing posts automatically.

It runs on **your own Claude subscription** (via [Claude Code](https://claude.com/claude-code)),
entirely on your machine. No server, no accounts, nothing uploaded.

![The shippost app — one of 5 ranked drafts with a live LinkedIn-style preview, A/B copy, score, and "Edit with AI".](docs/screenshot.png)

```
   your git commits ─┐
   your AI workflow  ├─► Claude (headless) ─► 5 ranked drafts ─► the app ─► you publish
   your real voice  ─┘         every 2 days       (markdown)      (cards)   + "I posted this" ↺
```

---

## What makes the posts good

- **5 distinct options, ranked** — a multi-pass engine brainstorms ~10 angles, drafts
  the best 5 across five pillars, then critiques, **humanizes**, scores, and ranks them
  (⭐ = top pick).
- **Five pillars** rotate: *build-in-public* (a real shipped feature), *smart-AI-workflow*
  (how you actually use AI — your differentiator), *cool-repo*, *lesson*, and
  *client-outcome* (written for the buyer you describe in `brand.audience`: their manual
  process, the before/after in hours or money, no tool name in the hook, a link to
  `brand.landingUrl`). The two developer pillars are capped at 2 of the 5 options, and every
  option is scored on whether a non-technical owner would recognise their own week in line 1.
- **Quality mode on scheduled runs** - a run with no steering drafts at most 2 options, each one a reaction to
  something developers are arguing about right now (a screenshot you saved, or the most commented Hacker News
  and Ask HN stories the harvest pulls), or none at all: "no post today" beats a post that stays in your network.
  A steered run still gives 5.
- **Your voice** — it reads posts you've already published (via LinkedIn's data export)
  and matches them; a humanize pass strips the AI tells.
- **Scrubbed** — every client/customer name, secret, and internal URL is removed. It only
  ever mines repos you explicitly allowlist.
- **Each option ships complete**: a company-page post (**A**, kept under LinkedIn's 3000-char
  limit), a personal-repost caption (**B**), a one-line "why it works", and **3 image ideas** —
  with ready, natural-looking AI-image prompts where useful.

## The app

A local Next.js app shows the 5 options as cards with a live LinkedIn-style preview,
one-click copy for A and B, three themes, and a **"✓ I posted this"** button that adds
the published post to your voice corpus, so it gets more *you* over time.

You can **steer a batch** before generating (a direction, a specific project, or a pillar),
**edit any option with a follow-up prompt** ("make it punchier, drop the hashtags"), and a
**Settings** page lets you re-import your posts, upload a logo or photo, and switch between
**personal-only** (one first-person post per option, the default) and **company mode** (the
company-page post plus a repost caption, A and B).

On the board's top picks, the pencil on a post's preview lets you **edit the text by hand** where you
read it (Cmd/Ctrl+Enter saves, Esc cancels). Only that option's post (section A) changes in the draft
file. As with an AI rewrite, a queued copy of the post takes the new text and loses its approval.

The **Network** tab (the people icon in the top bar) helps your posts get past your own network. It lists
everyone who commented on your posts, with a drafted invite note that thanks them for what they actually
said, and drafts a comment in your voice for any bigger post whose link and text you paste. The app never
acts on LinkedIn there: "Copy + open" copies the text and opens the profile or post in your browser, and you
press Connect or paste the comment yourself (LinkedIn's User Agreement forbids tools that send invites or
comments for you). Done and skipped items are kept in `<draftsDir>/.linkedin/network.json`.

### Images (optional)

Every option comes with three visual ideas, and the first one carries a ready-to-render
`AI prompt`. If you run a local [ComfyUI](https://github.com/comfyanonymous/ComfyUI) with a
flux-schnell checkpoint, each card gets a **Render image** button that turns that prompt into a
1080x1350 PNG (LinkedIn's tallest in-feed size), and the top pick renders on its own at the end
of a scheduled batch.

The button starts ComfyUI itself when it isn't running (it says "Starting the image engine" while
it does, which takes a minute or two the first time), so you only need this if you'd rather bring
it up ahead of time:

```bash
bash engine/comfy-headless.sh        # start ComfyUI on 127.0.0.1:8188 (no GUI, no browser)
```

A scheduled batch never starts it, on purpose: loading a 17 GB checkpoint at 09:13 on a machine
that may be asleep or busy is a decision only a person clicking a button gets to make. So the top
pick renders on its own only when ComfyUI already happens to be up.

Nothing else changes if you skip all of this: with no ComfyUI installed the button says so, the
batch still generates, and the prompts are still there to paste into any image tool. The workflow
lives in `engine/workflows/linkedin-hero-flux.json` (edit `ckpt_name` if your checkpoint has a
different name); `SHIPPOST_COMFY_DIR`, `SHIPPOST_COMFY_URL` and `SHIPPOST_COMFY_PORT` override
where it looks, and a `SHIPPOST_COMFY_URL` on another machine is reported as unreachable rather
than started, since the button can only start one here. Renders
land in your drafts dir under `.visuals/`, and ComfyUI also keeps its own copy in its `output/`
folder. Text in a generated image will be gibberish, that is what diffusion models do: keep
words out of the prompt.

### Carousels (optional)

A LinkedIn "document post" is a PDF whose pages the feed shows as swipeable slides. One command
turns any option into one, using its own post text for the slides and its rendered image (if you
made one) behind the first:

```bash
cd app && npm run carousel -- 2026-09-06_145923 1   # <draft id> <option number>
```

It writes `<drafts dir>/.visuals/<draft id>-o<N>.pdf` at 1080x1350 per page, and the card in the
app then offers a **Carousel PDF** link next to the image. Beside the PDF it also writes each slide as a
1080x1350 PNG, `<draft id>-o<N>-1.png` to `-<pages>.png`, from the same render (a rebuild with fewer
slides removes the extra PNGs of that option, never another option's): an Instagram post takes them as a
carousel (see Instagram, "Slides as a carousel"). The draft id can be a LinkedIn draft's or, when there
is none of that id, an Instagram draft's of the main project (`<drafts dir>/instagram/<draft id>.md`).

Another project's Instagram slides (a project of `~/.shippost/brands.json` other than the main one):

```bash
cd app && npm run carousel -- 2026-09-06_145923 1 --project <project id>
```

It reads ONLY that project's Instagram draft, `<drafts dir>/brands/<project id>/instagram/<draft id>.md`
(never the main project's draft of the same id), puts the project's registry name where the main build puts
`brand.name` and its registry `siteUrl` as the closing link when the first comment has none (no landing link:
a project with no `siteUrl` gets no link), and writes everything to its own
`<drafts dir>/brands/<project id>/instagram/.visuals/`, where its queue finds them. Nothing of config.json
`brand` (name, site, landing link, logo) is on those slides. The closing slide is signed with the project's registry name (never config.json `author.name`) and, when the
first comment has no text, closes on "More at <the project's site host>" (https:// and a trailing slash dropped;
the link line under it is shown only when it is a different host), or on "More from <project name>" with no
link when the project has no `siteUrl`; a first comment with text stays the closing line as written. What stays
the same for every project: the colours follow config.json `app.theme`, and slide 1 has no image behind
it (images are only rendered for the main project's drafts). It builds Instagram drafts only, never a
project's LinkedIn draft. An id not in the registry, an invalid id or a draft missing from that project's
folder stops with a message and writes nothing; so does an unknown flag (`--brand`, `--project=...`) on any
build. The main project's id, or `main`, is the plain build. `SHIPPOST_VISUALS_DIR` only moves the main project's folder; `--out-dir` moves
either.

Slides come from the paragraphs of the
post, the closing slide carries the same link the option already puts in its first comment, and
every word is real text in the PDF, never baked into the picture. Needs Node 22.18+ and the
chromium Playwright installs (`npx playwright install chromium` if it is missing). Do not run it
while an image is rendering: it refuses, because the image model is already using the memory.

## Requirements

- [**Claude Code**](https://claude.com/claude-code), installed and signed in. The engine
  calls `claude -p` headless, billed to **your** Claude plan, with a model you can access.
- **Node 18+ LTS** (newer works too) and **npm**. The weekly cycle's other socials need Node 22.18+.
- **jq** (`brew install jq` on macOS).
- **git**.
- macOS (scheduling via launchd) or Linux (cron). Windows isn't supported in v1.

## Install

```bash
git clone https://github.com/Jewgah/shippost.git
cd shippost

# 1) install the engine as a Claude Code skill (/shippost)
bash scripts/install.sh

# 2) configure (config.json is gitignored — your private settings)
cp config.example.json config.json          # then edit: your name, brand, model, drafts dir
cp engine/postable-projects.txt.example engine/postable-projects.txt   # add YOUR repos

# 3) run the app
cd app && npm install && npm run dev          # → http://localhost:3030

# 4) sanity check anytime
bash scripts/doctor.sh
```

First launch walks you through importing your LinkedIn posts — see
[`docs/linkedin-export.md`](docs/linkedin-export.md).

## Smoke test the app

With the app running (`npm run dev`), run this after a UI change and before a push:

```bash
cd app && npm run smoke        # SMOKE_BASE=http://localhost:3030 by default
```

It opens a headless Chromium on /, /stats, /replies, /settings, /facebook, /instagram, /reddit and /tiktok
and checks that each page
answers 200 with no console or uncaught error, that the board has its "Which list" switch (two buttons, or the old dropdown), that
"Generate media" opens its 3 choices and the marketing-studio submenu lists every video type,
that "Viral next post idea" opens, and that "Show answered" adds the answered cards right under
its toggle. Add a screen or widget as one entry in the `PAGES` array of `app/scripts/smoke.mjs`.

It is **read-only**, because the app behind that port holds your real drafts and a LinkedIn
session: it uses a fresh browser (never your LinkedIn profile), only opens menus (it never clicks
a button that posts, renders or calls the AI), and aborts every request that is not GET or HEAD.
Any such request the pages attempt is a failure; the replies page's own on-load read
(`POST /api/replies` with `load`) is aborted too but only noted. An empty board ("Every pick is
posted") has no list switch and no "Generate media" button, so it fails those two checks by
design: refill the board with /shippost first. The only skips are /replies with no answered
comments (there is no toggle to test) and the three channel pages when the home page has no
channel switch; a switch that lacks one of their tabs is a failure.

Exit codes: `0` all checks passed ("smoke: N checks passed"), `1` at least one line starting with
`FAIL` (the run keeps going and prints every failure), `2` the app is not running at that address
(or Chromium is missing: `npx playwright install chromium`).

## Generate drafts

- **From the app (easiest):** click **Generate drafts** on the home screen. It runs the
  engine on your Claude subscription (~1–3 min, with a live progress view) and drops you
  straight into the 5 new cards.
- **By hand:** run `/shippost` inside Claude Code (optionally `/shippost smart-ai-workflow`
  to nudge a pillar), or `bash engine/generate.sh --force`.
- **On a schedule (optional, every 2 days):** the scheduler fires *daily*, and a ~46h guard
  makes it land every other morning. Prefer one batch a week? Add a `Weekday` key to the
  launchd interval (or `0` in the cron weekday field) and lower `engine.minGapHours` to 12:
  the guard also counts app-button runs, so a Friday click would otherwise skip Sunday. Every
  run leaves `.last_generate.json` in the drafts dir; failures also append to `.failures.log`,
  and when you have not posted for more than 5 days the success notification says how many
  drafts are waiting.
  > ⚠️ **macOS note:** a launchd agent can't read files in TCC-protected folders
  > (Desktop/Documents/Downloads). If your repos live there, grant **Full Disk Access** to
  > `/bin/bash` (System Settings → Privacy & Security), or just use the in-app button.
  - **macOS:** copy `engine/schedule/com.example.shippost.plist.example` to
    `~/Library/LaunchAgents/<your-label>.plist`, fill the `__PLACEHOLDERS__`
    (`__REPO_DIR__`, `__CLAUDE_BIN_DIR__` = `dirname "$(command -v claude)"`, `__HOME__`,
    `__DRAFTS_DIR__`, `__HOUR__`, `__MINUTE__`, `__LABEL__`), then
    `launchctl load -w ~/Library/LaunchAgents/<your-label>.plist`.
  - **Linux:** see `engine/schedule/crontab.example`.

## The weekly cycle: drafts on Sunday, posts on Tue + Thu

One approval session a week for every network, then automatic posting. Nothing goes out that you did
not approve.

1. **Sunday, the drafts** (on a weekly schedule; on the default one, every scheduled run). The plain run of
   `engine/generate.sh` (the scheduled one, or `bash engine/generate.sh` by hand without `--force`) writes the
   LinkedIn batch, then one batch for every connected social of every
   project: X, Facebook and Instagram, when the project's keys file exists (`~/.shippost/keys/<id>/<channel>.json`;
   the main project's X keys are `~/.shippost/x-keys.json`), the social is not marked not planned, and the
   project is not run by someone else (`managedBy`). X only for the main project: the X queue posts for no
   other yet. Each batch is a normal channel run (`SHIPPOST_CHANNEL`, `SHIPPOST_BRAND_DIR` and the channel's
   rules, exactly what the app's Generate button sets) with its own 2-day guard, and one that fails never
   stops the next. `node app/scripts/socials.mjs` prints the list. Then ONE notification: LinkedIn's usual
   line, plus "Other socials waiting for your OK: <project> Facebook 5, <project> Instagram failed, ..."
   (a failed one plays the failure sound and leaves `.failures.log` in that social's folder). The app's
   Generate button never fans out. Each connected social adds one model run to each scheduled run its
   own guard lets through (one a week on a weekly schedule).
2. **Your session.** On each tab, add the options you want to its queue, then approve them in the queue.
   On X, **Approve** keeps the image picked at that moment. Instagram refuses to approve a post without
   media it can take (see the table below); with an image host set (`instagram.imageBucket`, see
   Instagram), its **Approve** first puts a local image online, so the slot needs no hand step.
3. **Tue + Thu 9:00, the posts.** `app/scripts/post-next.mjs` posts LinkedIn's approved top pick first, as
   before, then, for each connected social, the oldest approved, queued post, through the same trigger as
   that queue's Post button (`/api/x-queue` for X, `/api/queue` for Facebook and Instagram): at most one
   post per social per slot. Nothing approved there: nothing posted there. A failed post is never retried
   on its own: look at the account first, then Back to the queue, which keeps it approved for the next
   slot. `node app/scripts/post-next.mjs --dry-run`
   lists what each queue would send and changes nothing.

## X (Twitter) drafts

The top bar has a `LinkedIn | X` switch. The X tab has its own Generate button, its own draft list and its own "I posted this" log, all stored in an `x/` folder inside your drafts folder, so the LinkedIn side is untouched. Each option is one post of at most 280 characters (counted the way X counts: a link is 23, an emoji or a CJK character is 2), an optional thread of 2 to 5 posts, and the link in a first reply. "Open in X" opens X's compose window with the post prefilled (text only, X's compose link takes no image). "Add to queue" puts the option in the X queue (the queue icon in the top bar, on the X tab): it renders three 16:9 images (1600x900) from the option's one `_Suggested visuals:_` prompt, plus the 4:5 clip when `video` is configured (the clip has no 16:9 layout yet), and the Post button there publishes the post, its thread and its link reply through the X API. With the main project's X keys set, the Sunday run drafts X too and an approved X post goes out at the next Tue or Thu slot (see "The weekly cycle"). Your LinkedIn posts seed the X voice until you have X posts of your own.

### X posting (optional, uses the X API)

Posting from the X queue goes through the official X API with your own developer app. X charges per post from prepaid credits, so nothing posts until you set this up. Every app created now uses **OAuth 2.0**: X's docs (read 2026-12-10) say "OAuth 1.0a is disabled for newly created apps and is scheduled to be retired on March 31, 2027".

**A new app (OAuth 2.0)**

1. Create an X developer account and an app at [console.x.com](https://console.x.com), using the X account you post from.
2. In the app's user authentication settings: turn on OAuth 2.0, pick the type **Web App** or **Automated App or Bot** (only those get a client secret; a Native App or Single page App has none and cannot be used here), set the permissions to **Read and Write**, and add the callback URL `http://127.0.0.1:8723/callback` exactly (X wants `127.0.0.1`, not `localhost`, and matches the URL exactly; with `--port <n>` below, register `http://127.0.0.1:<n>/callback` instead).
3. Buy credits in the developer console. The empty balance is your ceiling.
4. Copy the **Client ID** and **Client Secret** from the app's Keys and tokens page into `~/.shippost/x-keys.json` (outside this repo), then run `chmod 600 ~/.shippost/x-keys.json`:

   ```json
   { "clientId": "...", "clientSecret": "..." }
   ```

5. Run once, on the machine with your browser: `node app/scripts/x-auth.mjs` (options: `--port <n>`, `--no-browser` to print the address without opening it). It opens X's authorize page with the scopes `tweet.read tweet.write users.read media offline.access`, you sign in with the posting account and click Authorize, and it saves the refresh token into the same file. The token is never printed. For another project's keys file, run it with `SHIPPOST_X_KEYS=~/.shippost/keys/<id>/x.json`.
6. Click **Check X keys** in the X queue (or run `node app/scripts/x-post.mjs --check`): it gets an access token, reads your account once and prints your handle.
7. Post one queued option and check it on x.com.

Each run trades the refresh token for a two-hour access token at X's token endpoint. X hands back a new refresh token every time and accepts each one only once ("Refresh tokens are single-use", "Refresh tokens last about 6 months", X's OAuth 1.0a token exchange page), so the poster saves the new one into the keys file at once (written aside, then renamed, mode 600) and caches the access token beside it (`oauth2AccessToken`, `oauth2ExpiresAt`) until it expires. Two runs at the same moment (a manual post and the Check button) take turns on `x-keys.json.lock`: the second re-reads the file and uses the token the first just saved, so a spent refresh token is never sent again nor written over a newer one. If X answers that the refresh token is invalid (revoked, older than its lifetime, or lost because a run died between X's answer and the save), run `node app/scripts/x-auth.mjs` again.

Media with OAuth 2.0: an image is uploaded in one request (`POST /2/media/upload`, up to 5 MB, bigger files take the chunked path), a video through `initialize`, `append`, `finalize` and its processing status.

**An older app with the four OAuth 1.0a keys** (works until X retires OAuth 1.0a on March 31, 2027)

Generate the **API Key and Secret** (consumer keys) and the **Access Token and Secret** for your account AFTER setting Read and Write (or the token stays read-only), and save them as `{ "apiKey": "...", "apiSecret": "...", "accessToken": "...", "accessSecret": "..." }`. If the file holds both sets, OAuth 2.0 is used once its refresh token is there. Not verified before the first real post with these keys: that X's v2 media upload accepts them (if it answers 403 or 404 the poster tries the v1.1 upload endpoint once).

**What a post costs.** The queue card shows each item's price before you post, and the Activity page records it. From X's pricing page (read 2026-12-10): "Post: Create $0.015 per request", "Post: Create (with URL) $0.200 per request". Each post of the chain is counted (the post, each thread post, the link reply): 0.20 USD when its text holds an `http(s)://` address, 0.015 USD otherwise. Set `x.costPerPost` in `config.json` to replace this with your own flat price per post. X says prices can change; the console shows the current ones. A Check reads your account once, billed by X as one "User: Read" (0.010 USD, once per UTC day for the same account).

**Not confirmed** (nothing here was run against the real X yet; it follows X's docs as read on 2026-12-10): whether an attached image or video counts as "with URL"; whether a bare domain such as `example.com` (no `http`) counts as a link, in which case the shown price is too low; that the one-request image upload accepts the OAuth 2.0 token with a multipart body as documented; how X shows a 4:5 clip in the feed. The console steps above follow X's developer docs and may be worded differently in the console.

`node app/scripts/x-post.mjs --job <id> --dry-run` prints the chain a queued item would send, in order, without sending anything. Each post id is saved as soon as X returns it, so a chain that fails halfway keeps what went out: **Retry** in the queue puts it back, and Post continues after the last posted id. If X answers a post with a 5xx error or times out, the item ends **failed** with "check x.com before retrying", because that post may have gone out anyway: look on x.com before you click Retry.

## Projects (optional)

One install can draft for several projects: your own brand, a portfolio, a single product. With no
registry the app has one project, built from `config.json` `brand`, and works exactly as before.

- The registry is `~/.shippost/brands.json`: `{ "default": "<main id>", "brands": [ { "id", "name", "kind", "siteUrl", "repos", "accounts", "managedBy"?, "ads"?, "campaigns"?, "notPlanned"? } ] }`.
  Add, rename or remove projects in **Settings, Projects and accounts**; the file can also be edited by hand.
- `id` is 1 to 40 of `a-z`, `0-9` and `-`. `kind` is `portfolio` (drafts from every postable repo),
  `product` (drafts from its own `repos` only, each one also on the allowlist) or `personal`.
- The main project keeps today's folders. Any other project lives in `<draftsDir>/brands/<id>/<channel>/`
  (drafts, picks, rejects, corpus, `.queue/`). Removing a project keeps its folder and keys; adding the
  same id again brings them back. A project with posts still queued cannot be removed.
- `accounts` holds public identifiers only (`handle`, `pageId`, `instagramId`, `username`), plus `url`
  (the profile address, http(s) only), `loginEmail` (the address the account was opened with),
  `created` (true once the account exists, keys or not) and `sharedFrom` (the id of the project whose
  account this social uses, for example one personal Reddit account for every project). Type them in
  **Settings, Projects and accounts, Account details**, or `PATCH /api/brands {id, channel, account}`;
  an empty value clears a field. A password, a token or a recovery code is refused, never stored. The
  login email never leaves this machine: it is not in a log line, nor in a response to another site,
  and the file is written owner-only (`600`). **Settings, All accounts** (`/accounts`) lists every
  social of every project in one table: no account yet, created but not connected, or connected.
- **Projects** (`/projects`, first link in the top bar) is the dashboard: one card per project, the main
  one first and the ones someone else runs last ("run by <who>", read-only). Each social is a line of
  three read-only checks worked out from the registry, never typed: account created, keys connected
  (a passing Check after the keys last changed, or keys present on a social that has no Check yet, such
  as the main project's LinkedIn browser session), post sent (at least one line of that project and
  social in the post ledger, below; "no post yet" otherwise). A line with no account links to its form in Settings. The card counts "n of m plugged"
  (keys connected), the page totals them, and each card ends with one next step: create the first
  missing account, connect the first unconnected one, send a first post, start a paused campaign
  (on a project someone else runs, the step is said as theirs).
- A social a project will never have (no LinkedIn for a consumer app) is marked **not planned**: the
  card's small **not needed** button on a line with no account, or
  `PATCH /api/brands {id, channel, planned: false}` (`planned: true` brings it back). It is stored as
  `"notPlanned": ["linkedin"]` on the project. The card then shows one muted "not planned" line with a
  **plan it** button, leaves it out of "n of m plugged", of the page total and of the next step, and
  All accounts says "not planned". A social that already has an account or a keys file cannot be
  marked, and every queue refuses to add, approve or post on a not-planned social, saying why.
- Ad campaigns can also be typed by hand (the boosts read from Meta show on Activity, see Ads): the card's small form, or
  `PATCH /api/brands {id, campaign: {name, status, budget, currency, endsOn?, url?}}`. `status` is
  `draft`, `paused`, `running` or `ended`; `budget` a positive number; `endsOn` a `YYYY-MM-DD` day; `url`
  http(s) only. The same name (any case) updates that campaign in place; picking a campaign in the
  form fills it in, so a status change is one edit. A campaign holds no secret:
  a field named like one is refused. The card's Ads line shows "no ad account" or the project's
  `ads.ceiling`, then its campaigns.
- A project whose socials someone else runs gets `"managedBy": "<who>"` (Settings, **Managed by**): it
  is tracked in the accounts table, and every queue action for it (add, approve, trigger) is refused
  with a message naming who runs it. The main project cannot be marked managed. Keys live in
  `~/.shippost/keys/<id>/<channel>.json` (`chmod 600`); the main project's X keys stay in
  `~/.shippost/x-keys.json`. No route ever returns a key value. A write rewrites the file from what the
  app understands, so unknown fields are dropped; a file that does not parse is kept aside as
  `brands.json.corrupt-<time>` before the next write.
- **Do it with Claude** hands one setup job to an interactive Claude session. **A click opens a new
  terminal window on your own screen** (Warp by default), working in this repo, with `claude` already
  started on a first message the app builds from the registry: the project's name and site, the job,
  what the registry holds for that project (its handles, ids and its own login email, ads and
  campaigns) and the standing rules (never type a password or a code, never raise a spending limit,
  leave campaigns paused, write the result back with `PATCH /api/brands`). The button sits on each card
  you run (prepare a paused campaign), on each line with no account yet (create it) and on a line whose
  account has no keys yet (connect them); never on a card someone else runs or a not-planned line. One
  session per project: a second click answers "still open" until claude exits in that window. No key
  value, no other project's login email and nothing from `config.json` is in the message, which travels
  as a private temp file and reaches `claude` as its one argument, never inside a script, a URL or the
  launcher's command line. `config.json` `assist.terminal` picks the terminal:
  `warp` (a Warp Tab Config, written to `~/.warp/tab_configs/shippost-assist-<id>.toml` and removed as soon
  as the session starts), `terminal` (macOS Terminal.app) or `dry-run` (prints what it would do, opens
  nothing, and frees the project at once since no session runs). The route only answers a same-origin
  request on `localhost`; a program that forges those headers is not stopped, and `npm run dev`
  listens on every network interface, so keep port 3030 closed to other machines. The button says a window should open once the launcher
  has started; if none does (Warp not installed, for example), the reason is in `~/.shippost/assist/<id>.log`. Try the launcher on its own with
  `echo hello | node app/scripts/assist-launch.mjs --project <id> --lock /tmp/x.lock --token 1.2.a --dry-run`.
- Pick the project in the top bar (shown once there are two). Posting, rendering and stats for a project
  other than the main one arrive with its posters; the weekly cycle (above) drafts and posts every
  project's connected Facebook and Instagram, and X for the main project only. One generation runs at a
  time from the app, whatever the project.

## Activity: every post sent, and what it cost

Every post that goes out adds ONE line to `<draftsDir>/ledger.jsonl` (all projects, all socials):
`{at, brand, channel, account, postId, url, draft, option, kind, cost}`, where `kind` is `text`,
`image`, `video`, `carousel` or `thread` and `cost` is `{amount, currency, why}` or `null`.

- The X poster writes a line when a job ends posted: the main project, its X handle from the registry,
  the chain's first post id and address, and its price: X's two price classes per post sent (link
  reply included), 0.20 USD when the text holds an http(s) address and 0.015 USD otherwise (X posting,
  above), or a flat `config.json` `x.costPerPost` per post in `x.costCurrency` (default `USD`) when set.
  The queue card shows the same price before posting (one function, `xCost` in `app/lib/ledger.ts`).
- The LinkedIn poster writes a line when a run ends posted with no error (a half-posted item is rolled
  back, so it never counts). LinkedIn lines carry no cost.
- **I posted this** (any tab, Reddit included) writes a hand line: no post id, no link, no cost.
- **Mark as posted** on an approved TikTok item writes a hand line with the post's address and kind
  `video` (see the TikTok tab below). On an approved Reddit item it writes a line with the post's
  reddit.com address, the post id read from it, and kind `text` unless the item has its own file (see Reddit below).
- A failed post writes nothing, and a ledger that cannot be written never fails a post. The same post
  is never counted twice (same social and post id, or, for a hand mark, the same project, draft and option).
- Opening **Activity** copies the posted items of the LinkedIn and X queues that the ledger lacks (so
  the posts sent before the ledger existed are there too); opening it again adds nothing.

**Activity** (`/activity`, the pulse icon in the top bar) shows, for the selected project or for all
projects: one row per account (posts in the last 7 and 30 days, the last post and its link), the posts
newest first (filter by social), and a **Spend** block per project: posting costs this month and in
total, per currency (never added across currencies), ad spend (see Ads below; "no ad account
connected" when the project has none), the project's ad ceiling and what is left under it, the last
sync and the boosted posts. It reads posts from the ledger and ad spend from the last sync only, and
calls no network. Its limit: only posts sent through shippost, or marked as posted by hand, are counted. A post
written directly in the social app does not appear, and neither does a hand mark made before the ledger existed.

## Ads: boost a post, pause it, never pass the ceiling (optional)

One Meta ad account per project, read and written by ONE script, `app/scripts/ads.mjs` (the money
rules live in `app/lib/ads.ts`). Nothing runs on a timer: every action is a click or a command.

**Set it up** (in `~/.shippost/brands.json`, on the project; amounts in the currency's normal units):

```json
"ads": {
  "metaAdAccountId": "act_0000000001",
  "knownSpendCap": 200,
  "ceiling": { "amount": 150, "currency": "ILS" },
  "maxCpc": 2
}
```

- `metaAdAccountId`: with or without `act_`.
- `knownSpendCap`: the **account spending limit** exactly as you read it in Meta's billing page (you
  set it there by hand; shippost never changes it). It is how shippost works out Meta's money unit.
- `ceiling`: the most this project may ever spend on ads, in the ad account's currency. No ceiling, no
  Boost.
- `maxCpc` (optional): your cost-per-click limit, for the advice line.
- The token: `~/.shippost/keys/<id>/meta-ads.json` `{"accessToken": "..."}`, `chmod 600`, that
  project's own file. It is never printed, logged or written anywhere else. It needs `ads_read` and
  `ads_management` (standard access is enough when the app manages only your own ad account).

**Commands** (`--brand <id>` for a project other than the main one; the Settings **Ads** card and
the Activity page run the same script for the project picked in the top bar):

- `node app/scripts/ads.mjs --check`: reads the account once and prints its currency, the amount
  spent, the account spending limit and Meta's minimum daily budget. Meta's pages disagree on whether
  amounts come in minor units (cents, agorot) or normal units, so shippost compares the `spend_cap` Meta
  returns with `knownSpendCap`: 20000 against 200 means minor units, 200.00 against 200 normal units.
  Anything else, or no `knownSpendCap`, is refused. **Until a check has passed for the project's
  account, every other command stops before sending anything.**
- `--sync`: reads the spend per day and per campaign (`GET /act_<id>/insights`, `level=campaign`,
  `time_increment=1`) and each ad's `effective_status`, into `<draftsDir>/brands/<id>/ads.json`. It
  writes nothing to Meta (the campaigns are also read, for the name of a boost with no spend yet). Meta refreshes insights every 15 minutes and limits a development app, so
  sync when you want fresh numbers. **The project's ad spend is only its own campaigns, the ones named
  `sp:<id>:<postId>`**: other campaigns on the same account, and the account's total spent, are not counted.
- `--boost --post <postId> --daily <n> --days <n> --countries IL,FR --age-min 18 --age-max 65`: boosts
  a Facebook or Instagram post of this project that is in the ledger (Activity, **Boost** on its row,
  shows the most it can cost and what stays under the ceiling first). Refused, with nothing sent, when:
  the project has no ceiling; daily x days, plus the project's spend at the last sync, plus what its
  running boosts can still spend, passes the ceiling; the ceiling's currency is not the account's; the post is not a Facebook or Instagram post of this project; a
  Facebook id is not a Page post id (`<page id>_<post id>`: a Reel cannot be boosted from here). Ages
  start at 18 (Meta shows no ads to youth in the EU, EEA and Switzerland). A daily budget under Meta's
  minimum (shown by `--check`) is only noted: Meta itself refuses it. Otherwise it creates the
  campaign (`OUTCOME_ENGAGEMENT`, `special_ad_categories` empty), the ad set (the daily budget, the
  targeting, an end time `days` from now) and the ad from the existing post (Facebook
  `object_story_id`, Instagram `source_instagram_media_id` with the account's Instagram id), **all
  PAUSED** and all named `sp:<id>:<postId>`. Meta reviews a new ad before it runs.
- `--start --post <postId>` (**Start**): checks the ceiling again (the money moves now), then sets that
  boost's campaign, ad sets and ads ACTIVE, sending a status and nothing else. A campaign named for
  the post that shippost did not create is started only when every ad set has an end time ahead and a
  budget that fits under the ceiling.
- `--pause --post <postId>` (**Pause**): sets the campaign PAUSED (Meta pauses its ad sets and ads).

**Activity** shows, per project, the ad spend and what is left, the date of the last sync and a
**Sync** button, and per boosted post its spend, impressions, clicks, cost per click and review state
(in review, active, rejected, paused), with **Start** or **Pause**. A running boost gets a
**Recommendation** line from fixed thresholds on its own numbers: no advice until it has spent 3 times
`maxCpc`; then "pause it" when it has no click or its cost per click is over `maxCpc`, else "keep it
running". The advice never suggests a bigger budget, and shippost never raises one.

**What shippost never does:** write to the ad account itself, change its spending limit (Meta allows
10 changes a day; shippost makes none), add or touch a payment method, or turn on any automatic top-up.
Every write goes through one gate (`assertSafeWrite`) that refuses anything else, and every update is a
status. The account spending limit you set in Meta stays the hard backstop for every project on that
account.

**Not confirmed** (no real ad account, app or campaign was used; everything above is tested against a
fake Meta): the unit of insights `spend` (read as normal units, per Meta's insights reference example
"100.50"); that `OUTCOME_ENGAGEMENT` with `POST_ENGAGEMENT`, `IMPRESSIONS` and
`LOWEST_COST_WITHOUT_CAP` is a valid combination and needs no `destination_type`; that
`is_adset_budget_sharing_enabled: false` is accepted; the `end_time` format (ISO is sent); whether the
app must be in Live mode; which token can boost a Page post (one ads token is used for everything);
that `min_daily_budget` is the right minimum. **A daily budget is not a hard total:** Meta's budgets page
says a day may spend more than the daily budget (up to 25% there; other sources say more), so a boost
can go somewhat over daily x days before its end time. A lifetime budget would be a hard cap, and is a
possible follow-up. X and Reddit ads are not covered.

## Facebook, Instagram, Reddit and TikTok tabs

The top bar has one tab per channel: LinkedIn, X, Facebook, Instagram, Reddit and TikTok (a select on a phone).
The four newer tabs work like X: generate 5 drafts, edit them with AI, mark one posted or "Not for me",
and add an option to that channel's own queue (`<draftsDir>/<channel>/.queue/`, or the project's
`<draftsDir>/brands/<id>/<channel>/.queue/`). Queued posts are approved in the queue. Facebook and
Instagram post them to the project's Page or Instagram account on a click once their keys are set (see
"Facebook and Instagram posting" below); Reddit and TikTok are posted by hand. The Facebook and Instagram
tabs say whether the selected project has a keys file for it
(`~/.shippost/keys/<id>/<channel>.json`), with a link to Settings.

Each channel's text rules live in one table, `app/lib/channelRules.ts`, with the source of every value.
The queue refuses a post over the limit, and the generator is told the same rules:

| Channel | Max length | Hashtags | Links | Media |
|---|---|---|---|---|
| Facebook | 63,206 (assumed: Meta's docs print no limit) | no limit | clickable, or its own field | optional |
| Instagram | 2,200 | 30 at most | not clickable (assumed) | an image (JPEG, public URL) or a video (Reel, 3 s to 15 min) is required to approve |
| Reddit | 40,000, title 300 (assumed: from Reddit's archived open-source code) | none | clickable | optional |
| TikTok | 2,200, counted in UTF-16 units, so an emoji counts 2 (TikTok's Content Posting API reference, read 2026-12-11; creators report 4,000 in the app, which no TikTok page we could read confirms) | no limit printed | not clickable (assumed) | a video is required to approve (an image does not count) |

An Instagram post with no media Instagram takes can be queued but not approved, so it never fails at
posting for that: the approval says what is missing. Until in-app media arrives for Instagram, add a
`_Video:_ /absolute/path/to/clip.mp4` line to the option in its draft file, or write the image's public
https `.jpg` address as the post's `asset` in its queue file (see "Instagram" below), then click Approve.
A local image, the queue's candidate images included, does not count: Instagram is never sent one.

**Reddit is posted by hand, on purpose.** The app makes no call to Reddit at all: no API, no cookie,
no scraping, no keys. You post from your own browser, where you are signed in, and paste the address back.

1. On a Reddit option card, type the target **Subreddit** (`r/` optional, 3 to 21 letters, digits or
   underscores; it can stay empty) and the **Title** (prefilled with the option's topic, at most 300
   characters; left empty, the topic is used), then **Add to queue**. Add it again for each other subreddit.
2. In the queue, each item shows its subreddit and title, and above the text the project's **note**
   for that subreddit (its self promotion rule, the last time the project posted there). Notes are per
   project, at most 500 characters, saved in `<the project's reddit folder>/.subreddits.json`. A
   warning shows when the same project, or another project posting from the same Reddit account
   (the registry's Reddit username), posted in that subreddit in the last 7 days (read from the
   ledger, by the post's address). Reddit judges the account, so two projects sharing one account
   share the warning.
3. On an approved item, **Open in Reddit** opens `https://www.reddit.com/r/<sub>/submit` in a new tab
   with `title` and `text` in the address. That prefill is ASSUMED: no Reddit page we could read
   documents it and it was not tested, so **Copy title**, **Copy text** and a **Plain submit page**
   link are always there. A text too long for an address is left out of the prefill (Copy text instead).
4. Once posted, paste the post's address (`https://www.reddit.com/r/<sub>/comments/<id>/...`, also
   `old.` or `new.`) and click **Mark as posted**. Any other address is refused (a share link, a
   subreddit page, another subreddit than the item's). The item becomes posted, shows under **Sent**
   with its link, and the ledger gets one line (the project, the Reddit username from the registry,
   the address, the draft and option). Marking it again adds nothing.

**TikTok is posted by hand, on purpose.** TikTok's Content Posting API is not used yet, so the app
makes no call to TikTok at all: no API, no keys, no upload. Every project gets a TikTok line in
Settings > All accounts and on the Projects page (handle, profile address, login email, created), like
the other socials. In the TikTok queue:

1. A TikTok post needs a video: add a `_Video:_ /absolute/path/to/clip.mp4` line to the option in its
   draft (before or after queueing), then **Approve**. Without one, approval is refused.
2. On an approved post, **Post by hand** copies the caption to the clipboard and opens TikTok's upload
   page in a new tab. A web page cannot reveal a file in Finder, so the panel that opens shows the
   video's full path with a **Copy path** button (in the upload dialog, Cmd+Shift+G then paste).
   The upload page address, `https://www.tiktok.com/tiktokstudio/upload`, is ASSUMED: no TikTok help
   page we could read prints it (they render only with JavaScript); it served a page titled
   "TikTok Studio" when checked on 2026-12-11.
3. Once the video is live, paste the post's address and click **Mark as posted**. The item becomes
   posted and the ledger gets one line (the project, the TikTok handle from the registry, the address,
   the draft and option, kind `video`), so it shows on **Activity**. Marking it again adds nothing.

## Facebook and Instagram posting

**Facebook and Instagram both post from the queue, through the same Meta app.** Facebook first; the
Instagram part follows. An approved post
in the Facebook queue gets a **Post** button once the selected project has its own keys file. The click
starts `node app/scripts/fb-post.mjs --job <id> [--brand <project id>]`, which publishes that one post to
that project's Page with that project's token. A project with no keys file of its own posts nothing:
another project's token never stands in for it.

What goes out, decided by the post's file:

- no file: a text post (`POST /{page-id}/feed`, the text as `message`);
- an image (png, jpg, gif, webp): a photo post (`POST /{page-id}/photos`, the image and the text as `caption`);
- an `.mp4` (the option's `_Video:_` line): a Reel (`/{page-id}/video_reels`: start, the upload to
  `rupload.facebook.com`, finish with `video_state=PUBLISHED`). Meta's specs: mp4, 9:16, 3 to 90 seconds,
  at most 30 Reels published through the API per 24 hours.

Candidate images in the queue's `.visuals/` folder are not sent: only the post's own file is.

**Setup, once per project (about 15 minutes):**

1. **A Facebook Page** for the project, and a Facebook account with full control of it.
2. **A Meta developer app** at developers.facebook.com (My Apps > Create App), with Facebook Login.
   Standard access is enough for an app used only by its own developer.
3. **Put the app in Live mode** (App settings). Meta: "Any data generated while an app is in Development
   mode, such as test posts, can only be seen by role users." A post sent while the app is in Development
   mode is visible to you only.
4. **Get a user token with the three permissions** `pages_show_list`, `pages_read_engagement` and
   `pages_manage_posts` (Graph API Explorer: pick the app, add the permissions, Generate Access Token).
5. **Make it a Page token that does not expire.** Exchange the short-lived user token for a long-lived
   one (`GET /oauth/access_token?grant_type=fb_exchange_token&client_id=<app id>&client_secret=<app secret>&fb_exchange_token=<token>`),
   then read `GET /{your user id}/accounts` with it: the `access_token` beside your Page is the Page
   token. Meta: "Long-lived Page access token do not have an expiration date and only expire or are
   invalidated under certain conditions" (a password change, a removed app, a lost Page role).
6. **Write the keys file** `~/.shippost/keys/<project id>/facebook.json` (the main project too, under
   its own id) and make it private:

   ```bash
   printf 'project id (as on the Projects page): '; read -r PROJECT
   mkdir -p ~/.shippost/keys/"$PROJECT"
   # write {"pageId": "...", "pageToken": "..."} into that folder's facebook.json, then:
   chmod 600 ~/.shippost/keys/"$PROJECT"/facebook.json
   ```

7. **Check it:** `node app/scripts/fb-post.mjs --check --brand <project id>` reads the Page name once
   and prints it. (The Check button on the Projects page does not cover Facebook yet.)

**What happens when it goes wrong** (the same rules as the X poster):

- Facebook refuses the post (an HTTP 4xx, e.g. a missing permission, or a Reel start refused): the post
  goes back to the queue, still approved, with Facebook's message. Nothing was published; press Post again
  once fixed.
- Facebook answers 5xx, or no answer comes back (network error, timeout): the post is marked **failed**,
  "check the Page before retrying", and nothing is sent again on its own, since it may have gone out.
  Look at the Page, then **Back to the queue** (to retry) or **Remove**. A run that stopped half way
  (machine asleep, app restarted) shows the same way.
- A post that went out gets a link to it and one line on **Activity** (cost: none).

The Page token is never printed, logged, written into the queue or the ledger, nor returned by the app.

**ASSUMED, not checked against a real Page yet** (no Page, app or token existed when this was built):

- the post's address: `https://www.facebook.com/<post id>` for a text or photo post,
  `https://www.facebook.com/reel/<video id>` for a Reel (no Meta page read gives the format);
- that a photo file is taken under the multipart name `source` (Meta: "historically people have used
  `source`");
- that a Reel is visible right after `finish`: Meta processes the video afterwards and may still reject it
  (wrong ratio or length); shippost does not read its status afterwards;
- the Graph API version `v27.0`, the one in Meta's examples on 2026-12-11.

Sources (read 2026-12-11): developers.facebook.com/docs/pages-api/posts,
/docs/graph-api/reference/page/photos/, /docs/video-api/guides/reels-publishing,
/docs/facebook-login/guides/access-tokens/get-long-lived, /docs/development/build-and-test/app-modes,
/docs/graph-api/reference/page/, /docs/graph-api/guides/error-handling.

### Instagram

An approved post in the Instagram queue gets a **Post** button once the selected project has its own
`instagram.json` (its `facebook.json` does not count) and the post has a file Instagram can take. The
click starts `node app/scripts/ig-post.mjs --job <id> [--brand <project id>]`, which publishes that one
post to that project's Instagram account with that project's token.

What goes out, decided by the post's file (the `asset` of its queue item):

- one https address ending in `.jpg` or `.jpeg`: an image post;
- a list of such addresses (2 to 20, in order): a carousel;
- a local `.mp4` (the option's `_Video:_` line): a Reel, its bytes sent through Meta's resumable upload.

**Images need a public JPEG address.** Meta: "JPEG is the only image format supported" and "the media
must be hosted on a publicly accessible server". Instagram fetches the image itself; the poster never
uploads one. A local image (the queue's candidate images included), a `.png` address, or a local file
inside a list is refused before anything is sent, and the post stays queued with that message. Reels work
from the board as they are. Meta's specs: images JPEG, 8 MB, 4:5 to 1.91:1, scaled by Instagram to 1440 px wide at most; Reels mp4 or mov, 3 seconds to
15 minutes, 300 MB (shippost's own `_Video:_` cap is 200 MB). Two ways to give an image its address:

- **An image host (optional, set once per machine).** Set `instagram.imageBucket` in `config.json`
  (gitignored, never committed) to a Cloud Storage bucket that Firebase Storage serves, for example the
  default Storage bucket of one of your Firebase projects (Firebase console, Storage, the `gs://` name
  without `gs://`):

  ```json
  "instagram": { "imageBucket": "<your-bucket-name>" }
  ```

  Then **Approve** on an Instagram post whose image is local (the post's own file, an absolute path that
  exists, ending in `.png`, `.jpg`, `.jpeg`, `.webp`, `.heic` or `.heif` in any letter case, else its first
  candidate image) converts it to JPEG with macOS `sips` (see "Out-of-range images" below), uploads it to that bucket as
  `shippost/<project id>/<post id>.jpg` with a Firebase download token, and writes its public address
  (`https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<path>?alt=media&token=<token>`) as the post's
  file, so the Tue + Thu slot posts it with no hand step. Anyone holding that address can read the image
  (that is what makes it public for Instagram); a post that already has its address is not uploaded
  again, and a JPEG still over Instagram's 8 MB once padded and scaled is refused before the upload. The upload signs in with your Application Default Credentials: run
  `gcloud auth application-default login` once with an account that can write to the bucket (shippost
  reads `~/.config/gcloud/application_default_credentials.json`, a signed-in user's, and exchanges its
  refresh token at Google's token endpoint). No token is printed, logged or put in an error. When the
  conversion or the upload fails, the approval is refused with what failed (for a file `sips` cannot read,
  the file's name and `sips`' error), and the post stays queued and unapproved. With no bucket set, a
  local image is refused at approval as before.

  **Out-of-range images** are fixed at approval instead of refused when the slot posts them. An image
  taller than 4:5 gets white bars left and right, and one wider than 1.91:1 gets white bars top and
  bottom, just enough to reach that bound. Nothing is cropped. An image whose width would pass 1440 px
  (Meta's maximum width) is first scaled down, keeping its ratio: to 1440 px wide, or to 1800 px high
  when it is taller than 4:5 (so it is 1440x1800 once padded). A full-size phone photo goes online at
  1440 px wide instead of being refused for its size. A camera photo is judged the way it is shown:
  a portrait shot stored sideways with a rotation tag counts as portrait, and its JPEG is stored upright.
  An image already inside the range and no wider
  than 1440 px goes online as it is. The 8 MB check is on that final JPEG. A JPEG address you wrote
  yourself (below) is never fetched or changed.

  **A carousel of local images** goes online the same way. When the post's file is a list of up to 20
  entries (2 or more make a carousel, one is posted as a single image), each either a public JPEG address or an absolute path to a local image (same formats as above),
  **Approve** converts and uploads each local entry as `shippost/<project id>/<post id>-<n>.jpg`, n being its
  position in the list from 1, keeps each address as it is (never fetched), and writes the list back in the
  same order, so the slot posts it as a carousel. If any entry fails (a file that does not exist, one `sips`
  cannot read, an upload the bucket refuses), the whole approval is refused with that entry's file name, and
  the post stays queued and unapproved. With no bucket set, a list holding a local file is refused at
  approval as before. Meta (developers.facebook.com/docs/instagram-platform/content-publishing/, read
  2026-12-14): "Carousel images are all cropped based on the first image in the carousel, with the default
  being a 1:1 aspect ratio." shippost converts each entry exactly as a single image (white bars only for an
  image outside 4:5 to 1.91:1) and does not pad them to one shared ratio, so put first the image whose shape
  the others should follow, or use images of one shape. The slides below are all one shape, 4:5. That
  Instagram then keeps them at 4:5 rather than its 1:1 default is not written on that page: assumed until
  a real carousel of slides has been checked on the account.

  **Slides as a carousel.** When `npm run carousel -- <draft id> <N>` (see Carousels) has built the slides
  of an Instagram option, its post in the Instagram queue shows **Use the slides as a carousel** (only when 2
  to 20 slide PNGs exist). The click makes those PNGs, in slide order, the post's file, replacing any earlier
  one (an approved post goes back to not approved); nothing is converted or sent then. **Approve** then puts
  them online as above. The paths are built by the app from the post's own draft and option, never sent by
  the page. The slides carry the option's text as it was when they were built: after editing the option,
  build them again before using them. Each project's slides are looked up in its own folder, by the post's
  draft id: `<drafts dir>/.visuals/` for the main project, `<drafts dir>/brands/<project id>/instagram/.visuals/`
  for another one, which `npm run carousel -- <draft id> <N> --project <project id>` builds (see Carousels). A
  project's post never gets another project's slides, even for the same draft id.

  **Check it once** after setting the bucket: `node app/scripts/ig-image.mjs --check` converts and
  uploads a tiny test image as `shippost/_check/check.jpg`, reads it back from its public address with no
  credentials (as Instagram does), and prints `ok` (exit 0), or what failed (exit 1; exit 2 when no
  bucket is set).
- **By hand, with no host:** write the image's address into the post's queue file
  (`<draftsDir>/instagram/.queue/<id>.json`, or the project's `brands/<id>/instagram/.queue/`), as
  `"asset": "https://.../photo.jpg"` or a list for a carousel (with a bucket set, the list may also hold
  local image paths, put online at approval as above).

Each run, in order: read the day's quota (`GET /{ig-user-id}/content_publishing_limit`; when
`quota_usage` has reached `config.quota_total` nothing is sent and the post stays queued), create the
container (`POST /{ig-user-id}/media`), read its `status_code` until `FINISHED` (the first read at once,
then once a minute, at most 6 reads, as Meta recommends; `SHIPPOST_IG_POLL_MS` changes the delay), then
publish it once (`POST /{ig-user-id}/media_publish`) and read its `permalink` for the link. A caption
over 2,200 characters is cut to 2,200: its start is kept and the hashtags that closed it stay at the end.

**Setup, once per project:**

1. **A professional Instagram account** (business or creator) **linked to the project's Facebook
   Page** (Instagram settings, or the Page's linked accounts). The link is needed for this flavour of the
   API, and anyway to boost a post as an ad later (Meta's "Instagram Login" flavour cannot reach ads).
2. **The same Meta app as Facebook**, with the permissions `instagram_basic`,
   `instagram_content_publish` and `pages_read_engagement` added to the user token (Graph API Explorer).
3. **The Instagram account id:** `GET /{page-id}?fields=instagram_business_account` with that token.
4. **Write the keys file** `~/.shippost/keys/<project id>/instagram.json` (the main project too, under its
   own id), `{"igUserId": "...", "accessToken": "..."}`, then `chmod 600` it, as for Facebook.

**What happens when it goes wrong:**

- Before the publish step nothing can be public, so any refusal or error there (a bad file, the quota
  used up, an HTTP error on the quota, a container, the upload or a status read, or still processing after
  the last read) puts the post back in the queue, still approved, with the message. Press Post again.
  This differs from Facebook on one point: a 5xx while creating a container also goes back to the queue.
- A container that Instagram reports as `ERROR` or `EXPIRED`: the post is marked **failed**, "check the
  account before retrying", and it is not published.
- The publish step answers 5xx, or no answer comes back: **failed**, "check the account before
  retrying", and it is never sent again on its own. Look at the account, then **Back to the queue** or
  **Remove**. A run that stopped half way shows the same way.
- A post that went out gets its link and one line on **Activity** (kind image, carousel or video, the
  registry's Instagram handle, cost: none).

The token is never printed, logged, written into the queue or the ledger, nor returned by the app.

**ASSUMED, not checked against a real account yet** (no account, app or token existed when this was built):

- that a long-lived Page-scoped user token (or a Page token) works on these endpoints; whether a system
  user token works for publishing is not confirmed by any page read;
- step 3's field `instagram_business_account` (not on the pages read for this work);
- that a carousel's image items need no status read of their own (Meta's page does not say; only the
  carousel container is read), and that a list of one address is better sent as a plain image post;
- the fallback link when Meta returns no `permalink`: the account's profile address from the registry;
- the Graph API version `v27.0`, the one in Meta's examples on 2026-12-11. Meta's page gives both 100 and
  50 posts per 24 hours: the quota endpoint's own numbers are what shippost trusts;
- the image host's public address and its `firebaseStorageDownloadTokens` metadata key: they are what
  Firebase's own code uses (its JavaScript SDK builds the address, its Storage emulator reads the key), but
  no Firebase page read documents them; `--check` is what proves them on your bucket.

Sources (read 2026-12-11): developers.facebook.com/docs/instagram-platform/content-publishing/,
/docs/instagram-platform/instagram-graph-api/reference/ig-user/media,
/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit,
/docs/instagram-platform/instagram-graph-api/reference/ig-container,
/docs/instagram-platform/instagram-graph-api/reference/ig-media. The image host (read 2026-12-14):
docs.cloud.google.com/storage/docs/uploading-objects (the JSON API multipart upload),
docs.cloud.google.com/storage/docs/json_api/v1/objects (`metadata`),
developers.google.com/identity/protocols/oauth2/native-app (refreshing an access token).

## Publish ritual (~2 min)

1. Open the app, click today's draft.
2. Read the 5 cards; ⭐ is the recommended pick. Choose one.
3. **Copy A** → paste on your company page → attach the suggested visual → Post.
4. On that post: **Repost → Repost with your thoughts**, paste **B** → Post to your profile.
5. If the option has a **C** section, paste it as the post's **first comment** (links in
   comments don't hurt reach; links in the body do).
6. Hit **"✓ I posted this"** so shippost learns from what you actually shipped.

## Configuration

All settings live in `config.json` (copied from `config.example.json`). Highlights:

| Key | Meaning |
|-----|---------|
| `author.name`, `author.bio` | Who you are — grounds every post. |
| `brand.{name,tagline,offers,vibe,logoPath}` | The company page you post to (your own brand). |
| `brand.siteUrl` | Your site/portfolio URL — offered as each option's first-comment link (empty = no links, soft CTAs instead). |
| `brand.audience` | Who the *client-outcome* posts speak to (an owner, not a developer). Empty = that pillar is skipped. |
| `brand.landingUrl` | The page *client-outcome* posts link to in the first comment (an offer page, with prices). Empty = they use `siteUrl`. |
| `dayJob.name`, `scrub.clientNames` | Names to **redact** — never posted about. |
| `harvest.windowDays`, `recentPostsMax` | How far back to look; how many of your posts to feed the voice model. |
| `output.draftsDir` | Where the dated draft files (one per run, and the app's data) live. |
| `engine.{claudeBin,model,minGapHours,language}` | Claude binary/model, the every-2-days guard, output language. |
| `app.theme` | `neutral` (default), `midnight`, or `neon`. |
| `x.costPerPost`, `x.costCurrency` | A flat X price per post and its currency (default `USD`), for the X queue card and the Activity page. Unset = X's own prices, 0.20 USD a post with a link and 0.015 USD any other (X posting); `x.costCurrency` alone changes nothing. |
| `instagram.imageBucket` | Optional. The Cloud Storage bucket (one Firebase Storage serves) that Instagram **Approve** uploads a post's local image to, for the public JPEG address Instagram needs (see Instagram above; check it with `node app/scripts/ig-image.mjs --check`). Empty = a local image is refused at approval. |
| `assist.terminal` | Where **Do it with Claude** opens its Claude session: `warp` (default), `terminal` (macOS Terminal.app) or `dry-run` (prints, opens nothing). |
| `app.projectsRoot` | Where the in-app folder browser opens and "recent projects" are suggested from (default `~/Desktop/Projects`). |

`engine/postable-projects.txt` lists the **only** repos shippost may mine. Never add a
client/employer repo.

> The app reads `config.json` once at startup — if you edit it while the dev server is
> running, restart `npm run dev` for the change to take effect.

## Privacy

shippost is local-first: apart from what you post, the one upload is the optional Instagram image host
(`instagram.imageBucket`), which puts a post's image in your own bucket when you approve it. **Your `config.json`,
`postable-projects.txt`, `recent-posts.md`, and drafts are gitignored** — keep them that
way; they contain your bio, brand, client list, and unpublished posts. Run
`scripts/doctor.sh` to confirm nothing private is tracked. The repo you fork/clone ships
only `.example` templates.

## A note on prompt content

The harvest feeds **your commit messages, bio, and recent posts** into the prompt the
engine follows. That text isn't executed and the engine only reads your repos + writes
draft files locally — it can't run code or exfiltrate anything. But it *does* shape what
Claude writes, so:

- **Only allowlist repos whose history you trust.** If you point shippost at a repo that
  accepts outside contributions, a hostile commit message could try to steer a draft
  (classic prompt injection). Worst case is a weird or off-brand draft — not code
  execution.
- **You're the last gate.** shippost is semi-auto by design: it drafts, *you* review and
  publish. Read the post before you hit "I posted this" and nothing odd ever ships. For
  your own solo repos (the default), this is a non-issue.

## How it works

```
engine/harvest.sh   gathers a digest: who you are, your brand, allowlisted git commits,
                    your custom Claude skills, recent drafts (anti-repeat), your voice corpus.
engine/SKILL.md     the pipeline Claude follows: ideate → select 5 → scrub → draft →
                    humanize → score → rank → write a dated markdown file.
engine/generate.sh  the scheduler wrapper (guard + headless run + notify); its plain run also
                    drafts every connected social (app/scripts/socials.mjs lists them).
app/                reads the dated drafts, renders the cards, writes back your picks.
```

## License

MIT — see [LICENSE](LICENSE).
