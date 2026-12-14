# Roadmap

A running log of notable changes, most recent first.

## feat(instagram): a project's slides close with its own name and "More at <its site>" (2026-12-14)

**Problem:** on a `npm run carousel -- <draft> <N> --project <id>` build the closing slide was still signed with config.json `author.name`, and an option whose first comment has no text closed on "More of what I build" (first person), wrong for a product account.

**Solution:** `app/lib/carousel.ts` takes an optional `DeckMeta.project` (set by `build-carousel.mjs` on another project's build only). Its closing slide is signed with the project's registry name; with no first-comment text it closes on "More at <site host>" (https:// and a trailing slash dropped, the link line under it shown only for a different host), or "More from <name>" with no link when the project has no `siteUrl`. A first comment with text stays the closing line. The main project's slides are byte for byte unchanged (checked against 5ff08e1's build). README: the `--project` paragraph.

**Not built:** a link to the same site written with `www.` or a path still shows under "More at <site>".

## feat(instagram): npm run carousel builds any project's Instagram slides with that project's own name and site (2026-12-14)

**Problem:** `npm run carousel` built only the main project's slides: the draft came from the drafts root or `instagram/`, the name, site and landing link from config.json `brand`, the PNGs went to `<draftsDir>/.visuals`, and the queue's carousel action looked in that one folder for every project by draft id, so two projects with the same draft id would have shared slides.

**Solution:** `npm run carousel -- <draft id> <N> --project <id>` (`app/scripts/build-carousel.mjs`) resolves the id with the posters' own `resolveProject` (fb-post.mjs: the main id or `main` is today's build), reads the project's name and site with a new pure `projectProfile` in `app/lib/ledger.ts` (parseBrand's rules, cross-checked against it by a test), reads ONLY `<draftsDir>/brands/<id>/instagram/<draft id>.md`, puts the registry name where the main build puts `brand.name` and the registry `siteUrl` as the only fallback link (no landing link), and writes to `<draftsDir>/brands/<id>/instagram/.visuals/` (lib/linkedinQueue.ts `visualsDir`). An id not in the registry, an invalid or empty id, a draft missing from the project's folder, and any unknown flag (`--brand`, `--project=...`, which used to be skipped silently into the main build) exit 1 before the first write. `slidesOf` in `app/app/api/queue/route.ts` now takes the selected project: `<draftsDir>/.visuals` for the main one, `visualsDir("instagram", id)` for another, so GET `slides` and the "Use the slides as a carousel" action see only that project's PNGs; the refusal's build hint names `--project <id>`. Without `--project` the build is unchanged: e3fd6b3's script and this one, run from throwaway copies on the same fixtures (4 builds: an Instagram-only draft with a hero, a draft in the root and in `instagram/`), wrote the same 30 files with byte-identical `.slides.html` and slide PNGs (scratch compare, 2026-12-14). README: Carousels and "Slides as a carousel".

**Not built:** the closing slide of every project is still signed with config.json `author.name`, and an option whose first comment has no text still closes on "More of what I build" (first person): a product account may want neither, a wording decision left open. A project's slide 1 never has a hero (heroes are rendered for the main project's drafts only), `--project` builds Instagram drafts only, and the palette stays `app.theme`. A project's item that already took root-folder slides as its asset before this change keeps those absolute paths.

## feat(instagram): a carousel of local images goes online at approval, and an option's slides can be posted as one (2026-12-14)

**Problem:** an Instagram carousel was only a list of public JPEG addresses written by hand into the queue file. A list holding a local image could not be approved, and no screen made a carousel: `npm run carousel` wrote only a LinkedIn PDF, from LinkedIn drafts only.

**Solution:** with an image bucket set, **Approve** on an Instagram post whose file is a list of 1 to 20 entries, each a public JPEG address or an absolute path to a local image, puts each local entry online through the existing `hostImage` (same conversion as a single image) as `shippost/<project>/<item id>-<n>.jpg`, n its position from 1, keeps each address unchanged and unfetched, and writes the list back in order (`localListOf` and `hostList` in `app/app/api/queue/route.ts`). A missing file, a file `sips` cannot read or a refused upload refuses the whole approval with that entry's file name, nothing written. No bucket: today's refusal, word for word. `app/scripts/build-carousel.mjs` also screenshots each `.slide` of the same page as `<draft id>-o<N>-<k>.png` (1080x1350) beside the PDF, removes that option's extra PNGs on a shorter rebuild, and finds a main-project Instagram draft when no LinkedIn draft has that id. `POST /api/queue {action: "carousel", id}` sets a queued Instagram item's file to its option's slide PNGs (2 to 20, slide order), paths built from the item's own draft and option, never from the body; an approved item goes back to unapproved. The Instagram queue card shows **Use the slides as a carousel** when GET reports `slides` (2 to 20). Meta's content publishing page (read 2026-12-14): "Carousel images are all cropped based on the first image in the carousel, with the default being a 1:1 aspect ratio"; the slides are all 4:5, and the README says to put first the image whose shape the others follow. That Instagram keeps a 4:5 first image at 4:5 rather than its 1:1 default is not on that page: ASSUMED until a real carousel is checked. `slidePngName` and `staleSlidePngs` in `app/lib/carousel.ts` hold the slide file name for the script and the route, with a unit test.

**Not built:** no real upload was made (mocked `fetch`, a `sips` stub). Entries of a mixed list are not padded to one shared ratio (Instagram crops them to the first). `npm run carousel` cannot build another project's Instagram slides (it reads the main project's drafts and puts the main brand's name on them); every project's slides are looked up in `<draftsDir>/.visuals` by draft id. Slides older than an edited option are not detected (the card and the README say to rebuild after an edit). Uploaded objects of an approval refused halfway stay in the bucket until the next approval overwrites them.

## feat(instagram): an image outside 4:5 to 1.91:1 is padded into range before it goes online (2026-12-14)

**Problem:** approval put a local image online at its own size and ratio. Instagram takes only 4:5 to 1.91:1 (Meta's IG User Media reference, read 2026-12-14), so a tall phone screenshot or a wide banner was approved, then refused when the slot posted it. A full-size phone photo could also pass Instagram's 8 MB once converted and be refused at approval.

**Solution:** `toJpeg` in `app/scripts/ig-image.mjs` reads the size of the JPEG `sips` writes (its frame header). If the image is outside the range or wider than Meta's 1440 px maximum, it converts again from the original with `fitArgs`: scaled first when its width once padded would pass 1440 (to 1440 wide, or 1800 high when taller than 4:5, through `-z` with our own rounding), then padded with `--padToHeightWidth` and `--padColor FFFFFF` to exactly the bound. A tall image gets white left and right, a wide one top and bottom, and nothing is cropped. The image is encoded once from the original. An image inside the range, exact bounds included, keeps today's single conversion. The 8 MB check now measures that final JPEG. A hand-written JPEG address never reaches this code. A camera JPEG stores a portrait photo as a landscape grid with EXIF Orientation 6 (or 8, or 3), and `sips` keeps that grid and that tag when it converts or rotates. So the ratio is judged on the picture as shown. When the image is converted again, `-r` turns it upright and the tag in the output is set back to 1. sips scales the stored grid, then turns it, then pads, so the `-z` size is given as stored and the pad as shown (a stored 400x300 tagged 6 with `-r 90 -z 150 200` came out an upright 150x200). Measured with `sips` on macOS 27.0.1: it resamples before it pads whatever the argument order, a pad smaller than the image crops it, its own `--resampleWidth` rounds either way (480.64 gave 480, 481.44 gave 481), and `sips -g orientation` reports `<nil>` on a JPEG that carries Orientation 6.

**Not built:** a mirrored orientation (2, 4, 5 or 7, which cameras do not write) keeps today's single conversion. An image inside the range and no wider than 1440 px keeps its rotation tag and its pixels as before. Whether Instagram reads the tag is not documented on Meta's page; an upright grid tagged 1 is right either way. Images narrower than Meta's 320 px minimum are left for Instagram to scale up. Carousels of local images are still not handled. The proof uses a tagged JPEG built in the test, not a real camera file.

## feat(instagram): a local .webp, .heic or .heif image is put online like a .png (2026-12-14)

**Problem:** with an image bucket set, approval put a post's own local image online only when it was a `.png`, `.jpg` or `.jpeg`. A phone photo (`.heic`) or a web image (`.webp`) was neither counted as media by the queue listing nor converted, so the post was refused as having no image.

**Solution:** `localImageOf` in `app/app/api/queue/route.ts` takes `.webp`, `.heic` and `.heif` too, in any letter case, still only as an absolute path that exists. The listing and the approval both read it, so such an item is listed as media and its approval goes through the same `hostImage` path in `app/scripts/ig-image.mjs` (`sips -s format jpeg`, one upload, the Firebase download address as the asset). A file `sips` cannot read refuses the approval with its name and `sips`' first error line, nothing sent or written; a path that does not exist is never media, and the post's own file is never swapped for a candidate. No bucket set: today's refusal, word for word. README lists the accepted local formats. `sips --formats` on macOS 27.0.1 reads webp, heic and heif; a real 64x48 HEIC and a lossy-with-alpha and a lossless 64x64 WebP converted to JPEG at their own size (2026-12-14).

**Not built:** candidates stay `.png`; a carousel of local images, resizing, and the 8 MB cap a full-size phone HEIC may exceed once converted (refused with the existing message) are unchanged. The HEIC proven was generated by `sips`, so a camera photo's rotation and colour profile after conversion are not proven.

## feat(instagram): approving a post with a local image puts it online as a public JPEG (2026-12-14)

**Problem:** Instagram only takes an image from a public JPEG address, and shippost had no image host. An Instagram post whose image was a local candidate could not be approved, so it needed its address written by hand into its queue file before the Tue + Thu slot could post it.

**Solution:** an optional, machine-local `instagram.imageBucket` in `config.json` (gitignored), read by `loadConfig`. With it set, **Approve** on an Instagram post that has no media Instagram takes but a local image (its own `.png`/`.jpg`/`.jpeg`, else its first candidate) calls `hostImage` in the new `app/scripts/ig-image.mjs`: macOS `sips` converts it to JPEG, the Application Default Credentials' refresh token (authorized_user) is exchanged at Google's token endpoint with plain `fetch`, one Cloud Storage JSON API multipart upload writes `shippost/<project>/<item id>.jpg` with a new `firebaseStorageDownloadTokens` value, and the Firebase download address becomes the item's asset, which `instagramCanPost` and the poster already take. A JPEG over Instagram's 8 MB is refused before the upload. A failed conversion, credential exchange or upload refuses the approval (502) with what failed, nothing written; a post removed or sent during the upload is not written back (409). No token is logged or put in an error. With a bucket set, the queue listing counts such a local image as media, so the board stops asking for a `_Video:_` line. No bucket set: today's refusal, word for word. `node app/scripts/ig-image.mjs --check` converts and uploads a 1x1 test image as `shippost/_check/check.jpg` and reads it back from its public address with no credentials. No new dependency.

**Not built:** no real upload was made (mocked `fetch`, a `sips` stub, temp HOME): the public address format and the metadata key come from Firebase's own code, not a documented API, so `--check` on the real bucket is the proof. A carousel of local images, a local `.webp`/`.heic`, and resizing to Instagram's 4:5 to 1.91:1 are not handled. An approved post later unapproved keeps its hosted address; the object stays in the bucket.

## feat(weekly): Sunday drafts for every connected social, Tue + Thu posts what was approved (2026-12-14)

**Problem:** only LinkedIn had a weekly rhythm. The Sunday run drafted LinkedIn alone and the Tue + Thu slot posted LinkedIn alone, so X, Facebook and Instagram needed a click per draft batch and per post, for every project. X items could not be approved at all, and an Instagram post could pass approval with a local candidate image that its poster then refused.

**Solution:** one list of connected socials, `weeklyPairs` in `app/lib/brands.ts`: X, Facebook or Instagram whose keys file exists (`keysFileFor`), not marked not planned, on a project the author runs (no `managedBy`); X on the main project only, since the X queue posts for no other. `app/scripts/socials.mjs` imports the app's own lib (a small resolve hook for `server-only` and extensionless imports, so Node 22.18+) and serves both scheduled scripts; post-next.mjs loads it only after LinkedIn, so an older Node keeps the LinkedIn slot. The plain run of `engine/generate.sh` (no `--force`, no stamp, LinkedIn of the main project) runs itself once per pair with the env the Generate button sets (`SHIPPOST_CHANNEL`, the channel's rules, `SHIPPOST_BRAND_DIR` and the project's name, kind, site, repos), each in its own subshell with its own guard, stdin closed; a failing pair stops none of the others. One notification follows: LinkedIn's line plus "Other socials waiting for your OK: <project> <channel> <count | failed | skipped>". `app/scripts/post-next.mjs`, after LinkedIn (whose failure no longer stops the rest), triggers the oldest approved, queued item of each pair through the queue's own route (`/api/x-queue`, `/api/queue` with the project's cookie), one per social per slot; failed items are never retried on their own; `--dry-run` lists each queue's next post and sends nothing. It reads `SHIPPOST_CONFIG` and the config's `app.port`. The X queue gets **Approve** (`POST /api/x-queue {action: "approve", id, image, approved?}`), which keeps the picked candidate as `image` for the slot. Instagram approval now counts only what `ig-post.mjs` can send (`instagramCanPost`, moved to `app/lib/channelRules.ts` from the queue board): a public https JPEG address, a list of them, or an .mp4; the refusal names the fix. The test that approved Instagram with a local candidate now asserts the refusal.

**Not built:** no notification when a slot finds nothing approved on a social (the log says so). Another project's X keys draft nothing until the X queue serves other projects. No real post or model run was made: stub model, mocked HTTP, temp HOME.

## fix(board): a failed post approved again goes out with the draft's current text (2026-12-13)

**Problem:** a failed LinkedIn item kept the text it was queued with. Approving it again from Top picks, after a hand edit or an AI rewrite, let the scheduler requeue it and post the old wording; an AI rewrite did not even take a failed item's approval off.

**Solution:** the `text` action of `/api/linkedin` re-reads a failed profile post from its draft as it does a queued one; the board's Approve refreshes a failed profile post before approving it; the AI rewrite unapproves a failed item and refreshes it; the hand edit writes the new text into a failed profile post too.

**Not built:** a failed company-mode item (queued before 2026-12-09) is unapproved but keeps its text, as a queued one already did.

## feat(board): edit a post's text by hand from Top picks (2026-12-12)

**Problem:** the only way to change a post's wording from the board was the AI rewrite; fixing one word meant a prompt and a model run.

**Solution:** a pencil on the post preview opens the text in place (Cmd/Ctrl+Enter saves, Esc cancels, a counter against LinkedIn's 3000). `PATCH /api/drafts/[date]` `{option, text}` replaces only that option's section A (`setCompanyPost`, read back to prove nothing else moved; `postTextProblem` refuses a line the draft would read as structure), written atomically (`writeDraftFile`). It takes the `.generating` lock, refuses while the post is going out, and applies the AI rewrite's rule: the queued item takes the new text and loses its approval (an approved failed item loses it too). A hand edit is logged as a voice example for the main project.

**Not built:** a video job writing its `_Video:_` line can still race a save by milliseconds.

## feat(reddit): the 7-day warning follows the Reddit account across projects (2026-12-12)

**Problem:** the subreddit warning counted only the project's own posts, but Reddit judges the account: two projects posting from one Reddit username in the same subreddit got no warning.

**Solution:** `lastRedditPostAt` and `postedRecently` take the project's Reddit account name (the registry's, through `accountName`), and a ledger line from another project counts when its `account` matches (case-insensitive, `u/` ignored). A project with no Reddit account keeps the per-project rule; two empty accounts never match. The board says "This project or its Reddit account already posted". The SP-RD acceptance test that asserted the old rule now asserts the new one.

**Not built:** a line written while the registry held only the profile address (no username) keeps that address as its account, so it stops matching once a username is added.

## feat(ads): ad budget per project: read the spend, boost a published post, pause it, never pass the ceiling (2026-12-12)

**Problem:** a project's ad account and ceiling sat in the registry but nothing read the spend, and a published Facebook or Instagram post could not be boosted from shippost. The Activity page said "its spend is not read yet".

**Solution:** one script, `app/scripts/ads.mjs`, with the money rules in `app/lib/ads.ts` (erasable TypeScript, imported through type stripping like `ledger.ts`). `--check` reads the project's ad account (`ads.metaAdAccountId`, with or without `act_`, token in `~/.shippost/keys/<id>/meta-ads.json`) and prints currency, amount spent, spending limit and minimum daily budget in normal units; it works out Meta's money unit by comparing `spend_cap` with the new `ads.knownSpendCap` (the limit as the author read it), refuses when neither unit matches, and records the pass in `~/.shippost/ads-checks.json`; until then every other action sends nothing. `--sync` reads insights (`level=campaign`, `time_increment=1`, every page), the ads' `effective_status` (mapped to their campaign by id, or by the ad's own `sp:` name) and the campaigns' names into `<draftsDir>/brands/<id>/ads.json`, GETs only. `--boost` refuses before any write with no ceiling (a daily budget under Meta's minimum is only noted), over the ceiling (daily x days + the project's synced spend + what its running boosts can still spend), in another currency, for a post that is not a Facebook or Instagram line of this project, or a Facebook id that is not `<page>_<post>`; otherwise it creates campaign, ad set (daily budget in the account's unit, targeting, end time) and ad from the existing post, all PAUSED and named `sp:<id>:<postId>`, recording ids after each create. `--start` re-checks the ceiling and sets campaign, ad sets and ads ACTIVE with a status only; a synced campaign it did not create is started only when every ad set shows an end time ahead and a budget. `--pause` sets the campaign PAUSED. One lock per project around every writing run. Every POST goes through `assertSafeWrite`: never the ad account node, never a spending-limit, payment, funding or top-up field, creates always PAUSED, ad sets always with an end time, updates status-only. A project run by someone else is refused, in the script and in the new `POST /api/ads` route (`refuseManaged`). Activity's Spend block now shows the project's ad spend (its `sp:<id>:` campaigns only), what is left under the ceiling, the last sync with a **Sync** button, and one line per boosted post (spend, impressions, clicks, cost per click, review state from the ad's `effective_status`, a Recommendation from fixed thresholds with Pause, or Start); Facebook and Instagram post rows get **Boost** (daily, days, countries, ages 18 to 65, the maximum cost and what stays under the ceiling; disabled with no ceiling). Settings gains an **Ads** card with **Check**. `parseAds` keeps `knownSpendCap` and `maxCpc`, and an ad account with no ceiling still parses (the dashboard says "ad account, no ceiling").

**Not confirmed:** no real ad account, app or campaign was used (fake Meta only). The unit of insights spend, the objective, optimization goal and billing event combination, `destination_type`, the `end_time` format, Live mode, which token boosts a Page post and `min_daily_budget` are ASSUMED (README, Ads). A daily budget can spend more than itself on a given day (Meta's budgets page), so daily x days is not a hard total; a lifetime budget would be. The Projects dashboard still lists hand-typed campaigns only.

## feat(reddit): drafts per subreddit, sent by hand in one click, counted in the ledger (2026-12-11)

**Problem:** a Reddit draft had no target subreddit, its title was always the option's topic, nothing helped send it, and a Reddit post only reached the ledger as an "I posted this" mark with no address.

**Solution:** the Reddit option card takes a **Subreddit** (optional, `r/` stripped, 3 to 21 letters, digits or underscores) and a **Title** (an empty one falls back to the topic), stored on the queue item; one option can be queued once per subreddit. In the queue, an approved Reddit item gets **Open in Reddit** (the subreddit's submit page, title and text in the address, opened in the author's own browser), **Copy title**, **Copy text**, a **Plain submit page** link, and **Mark as posted**, which takes only an https `reddit.com` (www., old., new.) `/r/<sub>/comments/<id>/` address in the item's own subreddit and writes one ledger line through `appendLedger` (post id = `<id>`). Each subreddit has a per-project note (`POST /api/queue {channel: "reddit", action: "note"}`, kept in the project's reddit folder as `.subreddits.json`) shown above the draft, and the board warns when the same project posted there in the last 7 days. `GET /api/queue?channel=reddit` returns the notes and last posts as `subreddits`. Posted Reddit items show under **Sent**. The pure helpers live in `app/lib/reddit.ts`. No Reddit API call, no cookie, no scraping: shippost sends nothing to Reddit.

**Not built:** posting through Reddit's API (its current terms could not be read on 2026-12-10). The prefilled submit address is ASSUMED (never tested against reddit.com). A queued item's subreddit or title cannot be edited: remove it and add it again. The 7-day warning is per project, not per shared Reddit account.

## feat(instagram): approved posts publish to the project's Instagram account (2026-12-11)

**Problem:** the Instagram queue could approve a post but never send it: the trigger answered 409 "not built yet".

**Solution:** a new poster, `app/scripts/ig-post.mjs --job <id> [--brand <project id>]`, publishes one queued Instagram item through the Graph API with that project's own `~/.shippost/keys/<project>/instagram.json` `{igUserId, accessToken}` (never `facebook.json`). It reads `content_publishing_limit` first and stops when the day's quota is used, makes the container (an image from one public https JPEG address, a carousel from a list of them, a Reel from a local `.mp4` sent through the resumable upload to rupload.facebook.com), reads `status_code` until FINISHED (a bounded number of reads, `SHIPPOST_IG_POLL_MS` between them), publishes once with `media_publish`, and reads the post's `permalink`. A local or non-JPEG image is refused before any request. A caption over 2,200 characters is cut with its closing hashtags kept at the end. Before the publish step every error sends the item back to the queue (nothing can be public yet); ERROR or EXPIRED, or a 5xx or timeout on the publish, marks it failed with "check the account before retrying". A posted item gets its link and one ledger line (kind image, carousel or video). POST /api/queue `trigger` and `requeue`, and the dead-run settle, now cover Instagram with its own lock; the board shows the Post button (only when the post has a file Instagram can take) and the Sent list on the Instagram tab. README: the Instagram part of "Facebook and Instagram posting".

**Not built:** an image host (images need a public JPEG address written into the queue item by hand until one exists), a Check button for Instagram on the Projects page. `fb-post.mjs` only gained an `export` on its lock helper, shared with the new poster.

## feat(facebook): approved posts publish to the project's Facebook Page (2026-12-11)

**Problem:** the Facebook queue could approve a post but never send it: the trigger always answered 409.

**Solution:** a new poster, `app/scripts/fb-post.mjs --job <id> [--brand <project id>]`, publishes one queued Facebook item through the Graph API with the Page token of that project's own keys file, `~/.shippost/keys/<project>/facebook.json` `{pageId, pageToken}` (the main project included): a text post to `/{page}/feed`, an image to `/{page}/photos`, an `.mp4` as a Reel (`/{page}/video_reels` start, the bytes to rupload.facebook.com, finish PUBLISHED). A posted item gets its `url` and one ledger line (kind text, image or video, cost null). A 4xx sends the item back to the queue with Facebook's message; a 5xx, a timeout or a network error marks it failed with "check the Page before retrying", never retried on its own. `--check` reads the Page name once. POST /api/queue `{channel: "facebook", action: "trigger"}` starts the poster for an approved, queued item when the selected project has its own keys file, refuses while a Facebook run of that project holds its lock, and a new `requeue` action puts a failed item back. A "posting" item whose run died is listed failed. The Facebook board shows a Post button, and the posts going out, posted (with a link) and failed (with the error, Back to the queue and Remove). The token never reaches stdout, a log, an item, the ledger or an API answer. README: "Facebook and Instagram posting".

**Changed from the task line:** the keys live in the per-project layout (`keys/<project>/facebook.json`), not `~/.shippost/meta-keys.json`; the Facebook tab stays listed without keys (the always-listed tabs of the channel-tabs work are pinned by their checks). Not built: the Check button for Facebook on the Projects page (it would change how an unchecked Facebook account counts on the dashboard), Instagram posting, and anything on the generator side.

**Not confirmed:** nothing was sent to a real Page (no Page, app or token yet); the post address formats and that a Reel is visible right after finish are ASSUMED (README).

**Files changed:** `app/scripts/fb-post.mjs`, `app/app/api/queue/route.ts`, `app/components/ChannelQueueBoard.tsx`, `app/lib/{ledger,channelMeta}.ts`, `app/test/{fbPost,channelQueue}.test.ts`, `README.md`.

## feat(x): post with a new X app (OAuth 2.0), the old keys keep working, and the price on the queue card (2026-12-11)

**Problem:** X disables OAuth 1.0a for every newly created app (docs read 2026-12-10: "scheduled to be retired on March 31, 2027"), and shippost could only sign OAuth 1.0a: a brand-new X account could not post. The queue also showed nothing about what a post costs, and the ledger counted X posts as 0 unless a price was typed in the config.

**Solution:** `~/.shippost/x-keys.json` may hold `{clientId, clientSecret, refreshToken}` or the four OAuth 1.0a keys; the new `app/lib/xKeys.ts` (shared by the scripts and the route) picks the method, OAuth 2.0 first, and an incomplete set is "no keys" (exit 2, no request). A one-time `node app/scripts/x-auth.mjs [--port <n>] [--no-browser]` runs the Authorization Code flow with PKCE (S256) on `http://127.0.0.1:<port>/callback` with the scopes `tweet.read tweet.write users.read media offline.access`, refuses a callback whose state does not match (nothing sent, nothing written), and saves the refresh token into the keys file, every other key kept, never printed. `x-post.mjs` trades the refresh token for an access token at `POST /2/oauth2/token` (Basic client auth), sends `Authorization: Bearer` on every call, saves each rotated refresh token at once (written aside, renamed, mode 600, the file's time kept so a rotation does not undo the last Check on the Projects page), caches the access token until its expiry, refreshes once on a 401, and takes `x-keys.json.lock` so two runs never spend the same refresh token (the second re-reads the file and uses the saved token). With OAuth 2.0 an image goes up in one `POST /2/media/upload` (over 5 MB: the chunked path), a video through initialize, append, finalize and STATUS; the v1.1 upload is never called. The OAuth 1.0a path is unchanged. Every message printed or saved into an item is scrubbed of the client secret and the tokens. Price: ONE function, `xCost` in `app/lib/ledger.ts`, for the ledger line and the queue card: 0.20 USD for a post whose text holds an http(s) address, 0.015 USD for any other, summed over the post, its thread and its link reply (X pricing page, read 2026-12-10); config `x.costPerPost` still overrides with a flat price. GET /api/x-queue gives each item `price: {amount, currency}` and `hasKeys` is true for either complete set; the card shows the price beside the post count. The "price not set" state is gone (Activity says where the X prices come from instead). The Settings hint for X now teaches the OAuth 2.0 setup.

**Not confirmed:** nothing was run against the real X (no app yet); whether attached media or a bare domain counts as "with URL".

**Files changed:** `app/lib/{xKeys,ledger,activity,config}.ts`, `app/scripts/{x-post,x-auth}.mjs`, `app/app/api/x-queue/route.ts`, `app/app/activity/page.tsx`, `app/components/{XQueueBoard,BrandsPanel}.tsx`, `app/test/{xPostOauth2,xAuth,xQueueRoute,ledger,activityPage}.test.ts`, `README.md`.

## feat(tiktok): a TikTok tab and an account line per project, posted by hand (2026-12-11)

**Problem:** Every project the author runs is getting a TikTok account, but shippost knew five socials only: no TikTok drafts, queue, account line, Projects line or ledger line.

**Solution:** `tiktok` joins the channel lists (`CHANNELS`, `QUEUE_CHANNELS`, `ACCOUNT_CHANNELS`, the All accounts and project forms, the assist order, the engine's channel cases, the smoke tab list), so drafts, generate, edit, the generic queue, the registry, the Projects page ("n of 6") and Activity pick it up. Its text rules row: 2,200 characters counted in UTF-16 units (TikTok's Content Posting API reference, read 2026-12-11), a video required (an image does not count). It is posted by hand: an approved TikTok item gets **Post by hand** (copies the caption, opens TikTok's upload page in a new tab, shows the video's path with a copy button) and **Mark as posted**, a new `posted` action on `/api/queue` that takes the post's http(s) address, marks the item posted and writes one ledger line (kind `video`). The app makes no request to TikTok and starts no process. The upload page address is ASSUMED (no readable TikTok help page prints it).

**Files changed:** `app/lib/{channelMeta,channelRules,brands,assist,channel,ledger,linkedinQueue}.ts`, `app/app/api/queue/route.ts`, `app/app/api/generate/route.ts`, `app/app/tiktok/`, `app/components/{ChannelQueueBoard,AccountsTable,BrandsPanel,TopBar}.tsx`, `app/scripts/smoke.mjs`, `engine/{generate,edit,harvest}.sh`, tests, `README.md`.

## feat(activity): a ledger of every post sent, and an Activity page with what each project spent (2026-12-11)

**Problem:** Nothing recorded which posts went out, from which project and account, or what they cost: the Projects page's "post sent" check could never be ticked, and X's pay-per-post spend was invisible.

**Solution:** One ledger for every project, `<draftsDir>/ledger.jsonl`, one JSON line per post `{at, brand, channel, account, postId, url, draft, option, kind, cost}`, written through ONE shared writer, `app/lib/ledger.ts` (erasable TypeScript with no relative import, so the `.mjs` posters import it through Node's type stripping, like `xOauth.ts`; the Facebook and Instagram posters call it when they land). `x-post.mjs` appends a line when a job ends posted: the registry's default project, its X handle (a leading @ dropped), the chain's first id and address, `kind` "thread" when the item has thread posts (a link reply alone stays a single post), and a cost from the new config keys `x.costPerPost` and `x.costCurrency` (one post the price, n posts n times the price; unset, amount 0 with a `why` that says the price is not set, and the Spend block says so). The poster prints no X price and none is hardcoded: X's real price was not checked in this session. A refused or half-sent chain writes nothing; its retry, once complete, writes one line with the chain's first id. `linkedin-post.mjs` appends after a `--job` or `--followups` run that ends posted with an urn and no error (posted with an error is half posted and rolled back, the rule GET /api/linkedin already used). `POST /api/pick` ("I posted this", every tab) appends a hand line for the cookie's project, no id, cost null. The writer never throws (a ledger it cannot write is logged, the post stands) and never doubles a post: same social and id, or for a line without id the same project, draft and option; a later line with an id replaces a hand mark of the same draft and option when read. A new server page, **Activity** (`/activity`, a pulse icon in the top bar), first copies the posted LinkedIn and X queue items the ledger lacks (idempotent: opening it again adds nothing), then reads only the ledger: one row per account with posts in the last 7 and 30 days and the newest post's link, the posts newest first with a social filter, and per project a Spend block (posting costs this month and in total per currency, never added across currencies; ad spend "no ad account connected" until SP-ADS, the ad ceiling with "left: unknown until the ad spend is read"). `?project=all` shows every project. It states its limit: only posts sent through shippost or marked as posted by hand are counted. The Projects page's "post sent" now counts the ledger's lines (read only; no ledger is still "no post yet"). `slugId` moved to `ledger.ts` (re-exported from `brands.ts`) so the posters resolve the default project with the same rule.

**Files changed:** `app/lib/{ledger,activity,brands,config,dashboard}.ts`, `app/app/activity/page.tsx`, `app/app/api/pick/route.ts`, `app/app/projects/page.tsx`, `app/components/TopBar.tsx`, `app/scripts/{x-post,linkedin-post}.mjs`, `app/test/{ledger,ledgerXPost,activityPage}.test.ts`, `README.md`, `ROADMAP.md`

## feat(projects): "Do it with Claude" hands a setup job to an interactive Claude session in a terminal (2026-12-11)

**Problem:** Creating a project's missing social account, connecting its keys or preparing an ad campaign meant opening a terminal, starting Claude in the repo and retyping what the registry already knew about the project.

**Solution:** Every card on the Projects page that the author runs gets a **Do it with Claude** button (prepare a paused campaign), every line with no account yet gets one (create that account), and a line whose account exists with no keys gets one (connect its keys). A click is a same-origin `POST /api/assist {id, job, channel?}`; the route answers 403 to a cross-site, same-site or header-less request, 409 to a project someone else runs (naming them) and to a not-planned social, then takes a per-project lock (`~/.shippost/assist/<id>.lock`) and starts ONE launcher, `app/scripts/assist-launch.mjs`, with the first message on its stdin. The message is built by a pure function (`app/lib/assist.ts`) from that project's own registry entry through an explicit field list: name, site, job, its handles, ids and its own login email, ads and campaigns, and the standing rules (never type a password or a code, never enter a payment detail, never raise a spending limit, campaigns stay paused, write the result back with `PATCH /api/brands`). No key value, no field named like a secret, no other project's login email, nothing from `config.json`. The launcher reads `assist.terminal` (`warp` by default, `terminal`, or `dry-run`), writes the message to a 600 file in a 700 temp folder, and opens a new Warp window through a Tab Config (`~/.warp/tab_configs/shippost-assist-<id>.toml`, `open warp://tab_config/<name>?new_window=true`, per Warp's docs read 2026-12-11), or Terminal.app through `open -a Terminal` on a `.command` file. The session works in the repo, deletes the Tab Config, reads and deletes the message file, runs `claude "<message>"` (the message as its one quoted argument), and drops the lock and its files when claude exits; opened a second time it does nothing. The message is never put in a script, a URL or the launcher's command line, and every path that is gets a charset check and single quotes. Registry values sit in one fenced block introduced as data, never instructions (the fence is longer than any backtick run inside), and the site is quoted only when it is an http(s) address of at most 200 characters. The route also refuses a Host that is not localhost (DNS rebinding) and points the write-back at the port the page was opened on. A second click on the same project answers 409 while its session runs (even though the launcher itself has returned); a lock whose session's shell is gone, one never claimed within 2 minutes, or one older than 24 hours is taken back; a launcher that fails drops it at once. Not run for real by the loop: the first real window is the author's own click.

**Files changed:** `app/lib/{assist,assistLock,guard}.ts`, `app/app/api/assist/route.ts`, `app/scripts/assist-launch.mjs`, `app/components/{AssistButton,ProjectsDashboard}.tsx`, `app/test/{assist,assistRoute}.test.ts`, `config.example.json`, `README.md`, `ROADMAP.md`

## feat(projects): a social a project will never have is "not planned", not a gap (2026-12-11)

**Problem:** Several products will never have a LinkedIn account, yet every card counted five socials and told them "Next: create the LinkedIn account", and nothing stopped a post being queued for a social that will never exist.

**Solution:** A project now keeps a list of the socials it will never have, `notPlanned` in `brands.json` (absent when empty, so a registry with nothing marked is written exactly as before). `PATCH /api/brands {id, channel, planned: false}` marks one, `{planned: true}` brings it back; any other flag of that project, and the same social of another project, are left alone. A social that has an account (marked created, borrowed through `sharedFrom`, or a keys file: `keys/<id>/<channel>.json`, the main project's `x-keys.json` or its LinkedIn session) is refused with a 409 and nothing written, and an account PATCH that marks a not-planned social created or borrowed is refused too ("plan it first"). The flag lives in the parser, so it survives every other registry write. On the Projects card a not-planned social is one muted "not planned" line with no checks and no link, and a small **plan it** button; a line with no account gets a small **not needed** button; neither button is ever on a card someone else runs. Not-planned socials are left out of "n of m plugged", of the page total and of the next step. All accounts and Settings say "not planned" instead of "no account yet". The queues refuse it with a 409 naming the reason (`refuseNotPlanned` in `app/lib/guard.ts`): every POST of `/api/queue` for that social, every POST of `/api/linkedin` but the login, every POST of `/api/x-queue` but the check. Removing a queued item still works.

**Files changed:** `app/lib/{brands,dashboard,guard}.ts`, `app/app/api/{brands,queue,x-queue,linkedin}/route.ts`, `app/components/{ProjectsDashboard,AccountsTable,PlanToggle}.tsx`, `app/test/{brands,dashboard}.test.ts`, `README.md`, `ROADMAP.md`

## feat(projects): a Projects dashboard, one card per project with what is plugged and what is running (2026-12-11)

**Problem:** Following which socials of which project were plugged, and which ad campaign was running, meant opening Settings project by project; campaigns were written down nowhere.

**Solution:** A new **Projects** page (`/projects`, first link in the top bar) renders one card per project on the server, straight from the registry: the main project first, projects run by someone else last, marked "run by <who>" with no form or button. Each social is a line of three read-only checks computed from `accountsView` (never from a hand-typed flag): account created (any status but missing), keys connected (status connected, or keys present on a social with no Check, such as the main project's LinkedIn session; X needs its Check), post sent (unchecked, "no post yet", until SP-LEDGER exists: the page will pass its counts to `cardOf`). A borrowed account (`sharedFrom`) reads the owning project's status. A line with no account links to `/settings#acc-<project>-<social>`, which now opens that account form. Each card shows "n of m plugged" (keys connected, over the five socials), the Ads line (no ad account, or `ads.ceiling`), the campaigns and one next step (create, connect, post, start the paused campaign, in that order; a managed card says it as "Next, for <who>:"); the page header totals every card, managed ones included. The form's campaign picker fills it with a stored campaign; a hand-edited campaign keeps its valid fields through the next write. The top bar's LinkedIn tab no longer reads as current on /projects. Campaigns are stored under the project in `brands.json` through `PATCH /api/brands {id, campaign}` or the card's form: a status outside draft/paused/running/ended, a budget that is not a positive number, an empty name, a field named like a secret, a non-http(s) url or a date that is not a real day are refused with nothing written; the same name updates in place; they survive every other registry write. One card per row on a phone, a three-column grid on a wide screen.

**Files changed:** `app/lib/{brands,dashboard}.ts`, `app/app/api/brands/route.ts`, `app/app/projects/page.tsx`, `app/components/{ProjectsDashboard,CampaignForm,TopBar,BrandsPanel}.tsx`, `app/test/dashboard.test.ts`, `README.md`, `ROADMAP.md`

## feat(accounts): every social account of every project in one table, editable in Settings (2026-12-11)

**Problem:** The accounts of each project were kept by hand in `brands.json`: the registry dropped anything but five fields on the next write, no screen could set them, an account that existed without keys read "missing", and nothing stopped a post being queued for a project whose socials someone else runs.

**Solution:** An account entry keeps `url` (http(s) only, no user:password), `loginEmail` (must hold an `@`), `created` (a boolean) and `sharedFrom` (another project's id, for a borrowed account such as one personal Reddit). `PATCH /api/brands {id, channel, account}` sets or clears them: an unknown project is 404, an unknown social 400, `keysFile` and any field named like a secret are refused by name, and every refused call leaves the file untouched. The status tells "no account yet" (`missing`), "created, not connected" (`created`, new) and "connected" apart; `unchecked` is unchanged. The registry is written owner-only (600), and a GET from another site gets the list without login emails. Settings gains an **Account details** form per social and a **Managed by** button; the new **All accounts** page (`/accounts`) shows one row group per project. The Settings projects card no longer runs wider than a phone screen (long repo paths now wrap). A project with `managedBy` is refused by every queue POST (`/api/queue`, `/api/x-queue`, `/api/linkedin`) with a 409 naming who runs it; removing a queued item still works. The future "boost" action (SP-ADS) must call the same guard, `refuseManaged` in `app/lib/guard.ts`.

**Files changed:** `app/lib/{brands,guard}.ts`, `app/app/api/{brands,queue,x-queue,linkedin}/route.ts`, `app/app/{accounts,settings}/page.tsx`, `app/components/{AccountsTable,BrandsPanel,ChannelHome}.tsx`, `app/test/accounts.test.ts`, `README.md`, `ROADMAP.md`

## feat(board): two buttons instead of the list dropdown (2026-12-10)

**Problem:** Switching between the generated posts and the viral ideas took a dropdown, one click more than needed and with the other list hidden.

**Solution:** The board header shows two pill buttons side by side, "Top N to post" and "Top M viral ideas", in one group named "Which list". The open list is filled and carries `aria-pressed="true"`; a click switches the list and puts the selection back on the first post, as the dropdown did. With no viral idea the second button is disabled. Both fit on one line at 375 px; the "posted, on the bench" hint wraps under them. The smoke test's "Which list" check accepts the button group as well as the old dropdown.

**Files changed:** `app/components/TopPicks.tsx`, `app/scripts/smoke.mjs`, `app/test/loopit-sp07-board-personal.test.ts`, `README.md`, `ROADMAP.md`

## feat(channels): Facebook, Instagram and Reddit tabs beside LinkedIn and X, with their own queue (2026-12-10)

**Problem:** shippost only knew LinkedIn and X. The next posters (Facebook, Instagram, Reddit) had no channel, no folder, no drafts page and no queue to land in, and every non-LinkedIn channel of the main project was hard-wired to the `x/` folder.

**Solution:** `Channel` has five values, listed once in `app/lib/channelMeta.ts` (client-safe); the top bar's switch is built from that list (a select under the `sm` breakpoint, and the header wraps to two rows on a phone instead of running off the screen). The main project keeps each channel in `<draftsDir>/<channel>/`. `/facebook`, `/instagram` and `/reddit` follow `/x`: generate, cadence, drafts, a draft page. One generic route, `/api/queue`, serves the three new channels (the channel as `?channel=` or in the body): add from that channel's own draft, approve, remove; posting is refused with or without keys, and no process is started. Each channel's text rules sit in one table, `app/lib/channelRules.ts`, enforced by the queue and handed to the generator: Instagram refuses a post with no image or video at approval. `generate.sh` writes a new channel's drafts to its folder, never merges them into the LinkedIn board, and `harvest.sh` reads that channel's own recent drafts and rejects. The smoke test gains the three pages, checked when the home page shows the channel switch. CI installs Chromium before the tests (the smoke test's suite needs it; CI was red on every run since that suite landed).

**Files changed:** `app/lib/{channelMeta,channelRules,channel,linkedinQueue,voice}.ts`, `app/app/api/queue/route.ts`, `app/app/api/{generate,edit}/route.ts`, `app/app/{facebook,instagram,reddit}/page.tsx`, `app/app/{facebook,instagram,reddit}/draft/[date]/page.tsx`, `app/components/{TopBar,ChannelHome,ChannelDraftPage,ChannelQueueBoard,XOptionCard,DraftCarousel,DraftList,GeneratePanel}.tsx`, `app/scripts/smoke.mjs`, `engine/{generate,harvest,edit}.sh`, `.github/workflows/ci.yml`, `README.md`, `app/test/{channelQueue,channelRules,smokeTabs,topBarTabs}.test.ts`

## feat(brands): projects, each with its own drafts and social accounts, picked in the top bar (2026-12-10)

**Problem:** shippost drafted for one brand only (`config.brand`). Posting for a product, a portfolio and a personal account meant one install each, and nothing said which social accounts were set up.

**Solution:** An optional registry, `~/.shippost/brands.json`, lists projects (`brand` in code: "project" already means a mined repo). With no registry there is one project from `config.brand` and nothing moves. `channelPaths(channel, brandId)` is the single place that knows the layout: the main project keeps the drafts root and `x/`, any other lives in `<draftsDir>/brands/<id>/<channel>/` with its own picks, rejects, corpus and queue. `/api/brands` lists, adds, renames and removes projects (ids validated, never slugified; a project with queued posts stays) and reports each social as connected, keys present or not connected, never a key value. Settings gains "Projects and accounts" with connect steps and a Check button that runs the X poster's `--check` on that project's keys file. A "Project" picker in the top bar (shown with two or more) sets a cookie read by every page and route: the boards, draft pages and queues show that project only, stats and replies say they belong to the main project, and routes that only know the main project's files (posting, render, media, ideas, video) answer 409 instead of acting on the wrong project. The generator gets the project's folder, name, kind, site and repos: a product project is mined from its own repos only, with its own recent drafts and rejects.

**Files changed:** `app/lib/brands.ts`, `app/lib/currentBrand.ts`, `app/lib/accountCheck.ts`, `app/lib/channel.ts`, `app/lib/linkedinQueue.ts`, `app/lib/drafts.ts`, `app/lib/voice.ts`, `app/lib/guard.ts`, `app/lib/projects.ts`, `app/app/api/brands/route.ts`, `app/app/api/{generate,pick,reject,edit,drafts,drafts/[date],linkedin,x-queue,render,idea,video,media-about}/route.ts`, `app/app/{layout,page}.tsx`, `app/app/{x,draft/[date],x/draft/[date],stats,replies,settings}/page.tsx`, `app/components/{TopBar,BrandsPanel}.tsx`, `app/scripts/x-post.mjs`, `engine/generate.sh`, `engine/harvest.sh`, `README.md`, `app/test/brands.test.ts`, `app/test/engine.test.ts`, `app/test/xQueueRoute.test.ts`

## fix(notify): a notification click brings the open shippost tab forward even when several Chromes run (2026-12-10)

**Problem:** Clicking a shippost notification still opened a new Chrome window. The click script asked "Google Chrome" by name; with a second Chrome running (a test browser, or one started with its own `--user-data-dir`) the wrong one answered, had no shippost tab, and the script fell back to a new window.

**Solution:** The script now finds the everyday Chrome by process id (the one started without `--user-data-dir`) and talks to that one only. It looks for the tab on `localhost:3030`, points it at the page the notification is about, and brings its window forward. Errors from that step are written to `app/.dashboard.log`. With no such Chrome or no such tab, it still opens a new window as before.

**Files changed:** `app/scripts/open-dashboard.sh`

## feat(board): one Edit button, an instruction for the text or for the media (2026-12-10)

**Problem:** The board had "Edit" (a link to the draft page) and "Edit with AI" (text only) side by side, and changing the media by instruction was hidden in the "About this media" panel, which only exists once a post has media.

**Solution:** One "Edit" button opens a single instruction box with two actions: "Update the text" (the AI rewrite) and "Update the media" (the Media box takes the instruction and starts the render). On a post with no media yet the second action reads "Make the media": the media API now accepts an instruction there and shapes the first image from the post's own base prompt. "Edit by hand" in the box still opens the draft page. A media change on an approved post takes the approval off, like a text rewrite.

**Files changed:** `app/components/TopPicks.tsx`, `app/components/VideoStudio.tsx`, `app/app/api/media-about/route.ts`, `app/test/mediaAboutFirstImage.test.ts`

## feat(board): "Edit with AI" on the board, and a queued post always carries the draft's current text (2026-12-10)

**Problem:** The board had no AI edit: its "Edit" button opened the draft page, where the AI edit sits one more click away. And the queue kept the text a post was approved with, so a post edited after "Approve" would have gone out with its old wording. Separately, Chrome 158 threw "useEffect must not return anything besides a function" when the media chat was open.

**Solution:** An "Edit with AI" button next to "Edit" opens a one-line instruction box; "Rewrite" runs the same engine as the draft page's edit and reloads the post. A new queue action re-reads a queued profile post's text from its draft; the board calls it after an AI edit and before every Approve / Post now. A post that was already approved loses its approval when the AI rewrites it, so the scheduler never posts wording the author has not read. The media chat's scroll effect no longer returns the Promise that Chrome 158 gives back from `scrollIntoView`.

**Files changed:** `app/components/TopPicks.tsx`, `app/app/api/linkedin/route.ts`, `app/components/VideoStudio.tsx`, `app/test/commentCards.test.ts`, `app/test/loopit-sp07-board-personal.test.ts`

## fix(board): the first-comment card can be picked on any post, and taken off again (2026-12-10)

**Problem:** A board post with no link showed "None: posted on its own" and no card picker at all, so the author could not add a first comment to it (a viral idea, for example). The line could also be wrong: an item queued earlier with a card still showed "None".

**Solution:** The "Your comment" picker now shows on every board post. A post with no link starts with nothing picked and still goes out with no comment; picking a card adds that card's GIF and line, and a second click on it takes it off again. A post with a link keeps its default card and cannot lose it by a second click. The queue API accepts an empty card id for a slot, which removes that slot's GIF and comment line.

**Files changed:** `app/components/TopPicks.tsx`, `app/app/api/linkedin/route.ts`, `app/test/loopit-sp07-board-personal.test.ts`, `app/test/commentCards.test.ts`

## test(smoke): add a read-only browser smoke test of the main screens, `npm run smoke` (2026-12-10)

**Problem:** A UI change could break a screen (a menu that no longer opens, a toggle that adds cards at the bottom, a console error) and nobody would know until the author clicked through the live app by hand.

**Solution:** New app/scripts/smoke.mjs drives a headless Chromium (fresh context, never the LinkedIn profile) against SMOKE_BASE (default http://localhost:3030). A data array of pages and widgets checks that /, /stats, /replies and /settings answer 200 with no console or uncaught error, the board has "Which list", "Generate media" opens 3 choices and the marketing-studio submenu lists every type in lib/videoKinds.ts, "Viral next post idea" opens, and "Show answered" inserts the answered cards at the top of the list. It never clicks anything that posts, renders or asks the AI. A route handler on the context, installed before the first navigation, aborts every non-GET/HEAD request and reports it as a FAIL (the replies board's own on-load POST /api/replies load is aborted and only noted). Every failure is one FAIL line, the run keeps going; exit 0 "smoke: N checks passed", 1 on failures, 2 when the app is not running. An all-posted board prints skip lines instead of failing.

**Files changed:** app/scripts/smoke.mjs (new), app/package.json, README.md, ROADMAP.md

## feat(drafts): archive batches older than 30 days instead of letting the list grow forever (2026-12-10)

**Problem:** Every generation adds a batch file to the drafts folder and nothing ever leaves it, so the dashboard's "Older drafts" list grows without end.

**Solution:** New app/scripts/archive-drafts.mjs moves (renameSync, never delete, never onto an existing file) top-level batch files whose NAME date is more than 30 days old into <draftsDir>/archive/. Never moved: the board, any *_top*.md list, recent-posts.md, non-batch names, subfolders, and a batch named by a queue item that is queued, posting or failed (a posted item does not hold its batch). `--dry-run` only lists; an unknown flag prints usage and exits non-zero; a relative or missing draftsDir, or an unreadable queue item, moves nothing. A name already in archive/ is left in place with one line saying so. The engine's generate script runs it after the board merge, fail-soft. The dashboard counts only batches still in the folder under "Older drafts" and shows "N archived"; readDraft falls back to archive/ (read-only) so a posted item's draft link still opens; readPublished in score-check.mjs does the same so a posted item keeps its predicted score. boardId takes an optional writePointer flag so the archive script never creates the .board file.

**Files changed:** app/scripts/archive-drafts.mjs (new), app/test/archiveDrafts.test.ts (new), app/scripts/board.mjs, app/scripts/score-check.mjs, app/lib/drafts.ts, app/app/page.tsx, engine/generate.sh, ROADMAP.md

## feat(feed): scan the Hacker News front page for the react-to-the-feed pillar (2026-12-10)

**Problem:** The react-to-the-feed pillar was the top performer but only had material when the author pasted a screenshot by hand, so most runs skipped it.

**Solution:** New app/scripts/feed-scan.mjs reads the first 30 ids of the Hacker News public API front page, fetches those items concurrently under ONE 10 s budget (a single AbortSignal shared by every request), keeps stories whose title matches a whole-word, case-insensitive dev/AI keyword list (config feed.keywords replaces the built-in list), takes the 5 with the most points and writes <draftsDir>/feed/hn-<date>.md (rewritten if run twice the same day). Titles are flattened to one line and the file says the author has not read the articles. engine/harvest.sh runs it before the FEED ITEMS section, fail-soft: offline, API down or slow leaves the existing feed files alone. SKILL.md lets a react-to-the-feed post react to an HN item by title only, never claiming the article was read. The API base can be overridden with SHIPPOST_HN_API (used by tests).

**Files changed:** app/scripts/feed-scan.mjs (new), app/test/feedScan.test.ts (new), app/test/loopit-sp03-feed-scan.test.ts (new), app/test/loopit-sp03-harvest-feed.test.ts (new), engine/harvest.sh, engine/SKILL.md, config.example.json, ROADMAP.md

## feat(stats): score check, compare each post's predicted score with its real impressions (2026-12-10)

**Problem:** The drafting engine ranks options with a score out of 10, but nothing checked whether a high score really meant more reach, so a pillar the scorer loves but readers ignore kept being rated high.

**Solution:** Published queue items are matched to their stats row by the first 60 normalized characters of the text (the stats post's text, or its sharedText for a repost; a cut-short scrape still matches on its shared prefix of at least 20 characters; each stats post is used once, tracked by object since urns can repeat). The /stats page gets a "Score check" section: one row per matched post (topic, pillar, predicted score, impressions, ratio to the median) and one line per pillar with 2+ matched posts, flagged "over-rated" when its median impressions are under half the overall median and its average score is 9 or more. With fewer than 3 matched posts it says there is not enough data yet. `writeStats(posts, fetchedAt)` is now exported from linkedin-stats.mjs (the main run uses it, nothing new touches LinkedIn) and adds one "Score check" line per over-rated pillar to stats.md, which the harvest reads so the generator scores that pillar lower.

**Files changed:** app/scripts/score-check.mjs (new), app/scripts/linkedin-stats.mjs, app/app/stats/page.tsx, app/test/scoreCheck.test.ts (new), app/test/loopit-sp05-score-check-page.test.ts (new), app/test/loopit-sp05-stats-md.test.ts (new), ROADMAP.md

## feat(media): check a generated image before showing it and regenerate once if needed (2026-12-10)

**Problem:** "Generate image" showed whatever the render produced, even when the image was garbled or missed the post's point, and the author had to notice and ask for a change by hand.

**Solution:** When the render finishes, the app asks the art-director check (the same judgment as "AI suggest": Claude reads the post and looks at the image file) for a verdict {ok, change}. When it is not ok, the prompt is rewritten with that change and the image is rendered ONE more time; there is never a loop, and a regenerate asked for through "About this media" is not checked again. The media box says what is happening ("Checking the image...", "Improving the image: <change>"). A failed or unparsable check keeps the first image and shows no error. The verdict parser is a pure function, tolerant of prose or a code fence around the JSON, and anything unusable counts as ok.

**Files changed:** app/lib/mediaPrompt.ts, app/app/api/media-about/route.ts, app/components/VideoStudio.tsx, app/test/mediaPromptVerdict.test.ts (new), app/test/loopit-sp04-verdict.test.ts (new), app/test/loopit-sp04-check-route.test.ts (new), app/test/loopit-sp04-image-autocheck.test.ts (new), ROADMAP.md

## feat(voice): learn the author's voice from the viral post and their own edits (2026-12-10)

**Problem:** The engine only had a written voice description, so drafts drifted from how the author really writes, and nothing recorded what the author cuts or adds before publishing.

**Solution:** Every hand edit sent through the add-to-queue request (personal mode, text different from the draft) and every kept AI edit appends one {at, draft, option, before, after} line to `<draftsDir>/.linkedin/voice-edits.jsonl`. `engine/harvest.sh` prints a "YOUR VOICE - REAL EXAMPLES" section with the full text (cut at 1500 characters) of the top 2 native posts by impressions from stats.json, shares excluded, and the last 5 edits as BEFORE/AFTER pairs; it prints nothing when neither exists and never aborts. `engine/SKILL.md` tells the engine to imitate them and that they win over the written voice rules. The viral idea prompt now carries the top native post as the voice example. The logic lives in one module shared by the scripts, routes and tests.

**Files changed:** app/scripts/voice-examples.mjs (new), app/test/voiceExamples.test.ts (new), app/test/loopit-sp02-voice-edits.test.ts (new), app/test/loopit-sp02-harvest-voice.test.ts (new), app/test/loopit-sp02-viral-voice.test.ts (new), app/app/api/linkedin/route.ts, app/app/api/edit/route.ts, app/lib/ideas.ts, engine/harvest.sh, engine/SKILL.md, ROADMAP.md

## feat(board): the board is personal-only, no page comment or repost leftovers (2026-12-09)

**Problem:** Posts now go out natively on the personal profile, but the dashboard board still showed a "Page comment" card picker above "Your comment" (even for a post with no first comment) and a "Your repost" caption, both company-page leftovers.

**Solution:** The board shows one "Your comment" picker, only when the selected post has a first comment (section C); otherwise the existing "None: posted on its own" line. The repost section, the page card state and the unused companyUrl prop are gone. CommentCards takes an optional `slots` prop (default both rows) so the queue panel and the X channel keep working. New queue items are always mode "personal"; an existing company-mode item is switched to personal before posting, as before. The draft file format and drafts/ are untouched.

**Files changed:** app/components/TopPicks.tsx, app/components/CommentCards.tsx, app/app/page.tsx, app/test/loopit-sp07-board-personal.test.ts (new), ROADMAP.md

## feat(board+replies): one permanent board, and a watcher that drafts replies to new comments (2026-12-09)

**Problem:** (1) The board was "the newest `*_top<N>.md`", so a newer top file silently replaced it and hid every post on the old one (14 posts with ready videos, 09-Dec). New batches reached it only when the model chose to copy options over, renumbering as it went, while queue items, images and videos are keyed on option numbers. (2) New comments on a fresh post were only seen when the author opened the Replies page and clicked Reload, long after the hours where a reply helps reach.

**Solution:** (1) `<draftsDir>/.board` names THE list (`app/scripts/board.mjs`, used by the dashboard, the auto-poster and the idea button). Every successful batch is merged into it by `app/scripts/board-merge.mjs` (called by `engine/generate.sh`): each option gets the next free number, kept for life, and is inserted at its rank by score; idempotent. The skill no longer edits top lists. A merged batch is no longer listed twice on the dashboard. (2) `app/scripts/replies-watch.mjs`, every 30 min by launchd (example plist in `engine/schedule/`): for native posts younger than 48 h it re-reads the comments through the app, drafts replies for the new ones and sends one notification that opens that post's Replies page. It refreshes the stats when they are older than 6 h or than the last published post, so new posts get watched. Quiet 23:00 to 08:00. It never posts.

Also: "Generate image" passed its click event as the prompt (a JSON error in the media box), fixed and guarded; the fallback image prompt no longer quotes the title (it was painted as garbled text).

**Files changed:** app/scripts/board.mjs (new), app/scripts/board-merge.mjs (new), app/scripts/replies-watch.mjs (new), app/test/board.test.ts (new), app/test/repliesWatch.test.ts (new), engine/schedule/com.example.shippost-replies.plist.example (new), app/app/page.tsx, app/lib/ideas.ts, app/lib/mediaPrompt.ts, app/components/VideoStudio.tsx, app/scripts/post-next.mjs, engine/generate.sh, engine/SKILL.md, ROADMAP.md

## fix(replies): "Show answered" puts the answered comments where you can see them (2026-12-09)

**Problem:** The toggle appended the answered comments below every open one, off screen, so it looked dead; and a comment answered on LinkedIn directly showed no reply.

**Solution:** Answered comments now list first, right under the toggle, each with the reply: the one posted from shippost, else your own LinkedIn comment that opens with their name.

**Files changed:** app/components/RepliesBoard.tsx, ROADMAP.md

## fix(replies): comments whose key ends on a space could not be answered (2026-12-09)

**Problem:** "no such comment: reload the comments" on some comments, even after a reload. A comment key is "profile:" plus the first 60 characters of the comment; when the 60th was a space, the route trimmed it off the key it received, so it never matched.

**Solution:** The route no longer trims the key. All 11 comments of the test post now resolve.

**Files changed:** app/app/api/replies/route.ts, ROADMAP.md

## feat(replies): say when a reply is being posted, and confirm with a toast (2026-12-09)

**Problem:** "Post this answer" showed "Working…" for about a minute (a hidden browser posts it), then the comment silently moved to the hidden answered list: no sign it had worked.

**Solution:** The button says "Posting on LinkedIn… ~1 min", and a success toast names the commenter, says where the comment went, and links to the post.

**Files changed:** app/components/RepliesBoard.tsx, ROADMAP.md

## feat(media): "AI suggest" fills the change request for a generated image or video (2026-12-09)

**Problem:** Regenerating a media meant knowing what to ask for.

**Solution:** An "✨ AI suggest" button in About this media: Claude looks at the post and the image itself (Read on .visuals only; a video through its brief) and writes the change request, free to replace the concept entirely when it is weak. It fills the field; Regenerate stays the author's click.

**Files changed:** app/app/api/media-about/route.ts, app/components/VideoStudio.tsx, ROADMAP.md

## fix(preview): the post preview shows the whole text (2026-12-09)

**Problem:** The preview copied LinkedIn's fold and showed only line 1 plus "...see more", which hid almost all of a short-line post while reviewing it.

**Solution:** The preview opens expanded.

**Files changed:** app/components/LinkedInPreview.tsx, app/components/TopPicks.tsx (comment), ROADMAP.md

## feat(media): "Generate media" menu: image, motion design video, or a marketing-studio video type (2026-12-09)

**Problem:** One "Make video" button, no way to ask for an image or a specific kind of video.

**Solution:** "Make video" became "Generate media ▾" with 3 choices: an image (local ComfyUI, the post's AI prompt or a photo prompt from its topic), the motion design video (unchanged), or a marketing-studio video whose type is picked from a submenu (social clip, scenario ad, app moment, product demo, launch video, logo reveal). The type rides in the job's job.json, survives the queue, and points the render at that skill's SKILL.md; the no-paid-API rule still wins.

**Files changed:** app/components/VideoStudio.tsx, app/components/TopPicks.tsx, app/lib/videoKinds.ts, app/lib/videoStart.ts, app/app/api/video/route.ts, app/scripts/make-video.mjs, app/test/videoKinds.test.ts, ROADMAP.md

## fix(ideas): viral ideas come out with LinkedIn line breaks (2026-12-09)

**Problem:** A post from the 💡 button came back as one block of text.

**Solution:** The prompt asks for short lines with a blank line between them, and `airy()` breaks a one-block answer after each sentence (tested).

**Files changed:** app/lib/ideas.ts, app/test/ideasAiry.test.ts, ROADMAP.md

## feat(board): a dropdown to switch between the Top 10 and the viral ideas (2026-12-09)

**Problem:** An idea added from the 💡 button was appended as "option 25", at the bottom of the bench, out of sight.

**Solution:** The board title is now a dropdown: "Top 10 to post" (generated posts) or "Top N viral ideas" (posts added from the 💡 button, recognised by their source line). A list that empties switches to the other one.

**Files changed:** app/components/TopPicks.tsx, app/components/IdeaButton.tsx, ROADMAP.md

## feat(drafts): an "Answer comments" button next to "Viral next post idea" (2026-12-09)

**Problem:** The comment-reply page was only reachable from a top-bar icon and the stats page.

**Solution:** A button beside the idea and Generate buttons on the drafts panel opens it (LinkedIn channel only).

**Files changed:** app/components/GeneratePanel.tsx, ROADMAP.md

## feat(linkedin): answer comments with drafted replies, a viral-idea button, and a notification click that finds the open tab (2026-12-09)

**Problem:** Replying to comments on a post that took off meant answering a dozen people by hand. There was no quick way to turn a screenshot of something trending into a post in the viral recipe. A notification click opened yet another Chrome window instead of the shippost tab already open on another desktop. The board previewed posts as the company page and attached a link card as the first comment to every post.

**Solution:** A new Answer comments page (chat icon, and "Answer comments" on /stats) lists the author's native posts, reads a post's comments headless (`scripts/linkedin-comments.mjs`, sorted Most recent, scrolled until all load), and drafts one sharp reply per unanswered comment with Claude (funny, smart or both, by context). Each draft can be edited, regenerated through a popup with a free-text change and quick presets, and posted under its comment with a two-click "Post this answer" (the reply is confirmed on the page after a reload). A "Viral next post idea" button next to Generate drafts takes a note plus pasted screenshots and returns 3 ideas, each copyable or added to the board; screenshots are kept in `<draftsDir>/feed/` for the engine too. Every Claude call runs with no built-in tool and no MCP server (Read only for the screenshots), because commenters' text lands in the prompt. The notification click now brings the existing shippost tab's window forward (macOS switches desktop) and only opens a new window when none is open. The board previews posts as the author and adds no first comment unless the option has a real link.

**Files changed:** app/scripts/linkedin-comments.mjs (new), app/lib/claude.ts (new), app/lib/replies.ts (new), app/lib/ideas.ts (new), app/app/api/replies/route.ts (new), app/app/api/idea/route.ts (new), app/app/replies/page.tsx (new), app/components/RepliesBoard.tsx (new), app/components/IdeaButton.tsx (new), app/test/replies.test.ts (new), app/components/GeneratePanel.tsx, app/components/TopBar.tsx, app/components/TopPicks.tsx, app/app/page.tsx, app/app/stats/page.tsx, app/scripts/open-dashboard.sh, ROADMAP.md

## feat(linkedin): native profile posts, a raw-voice drafting recipe, and post stats with insights (2026-12-09)

**Problem:** Automated posts got 34 to 218 impressions while a hand-written profile post got 14,659. Measured live on LinkedIn: the company page has 14 followers and 142 impressions in 30 days, and every shippost post was a page post plus a repost. Nothing in shippost tracked how posts did, so the engine never learned.

**Solution:** Approving a pick now posts it natively on the author's profile (an item still queued in company mode is switched first). engine/SKILL.md is rewritten around what went viral: first person, 60 to 120 words, a feeling or opinion as the hook, one sticky phrase, what I built, an honest closing question; no hashtags, no link line, no brand tagline; a new react-to-the-feed pillar fed by screenshots dropped in `<draftsDir>/feed/`. New `app/scripts/linkedin-stats.mjs` reads every own post's impressions, reactions, comments and reposts headless (same profile as the poster), and `stats-insights.mjs` turns them into a quick summary, insights (medians, n shown, style compared among native posts only and only from 6 of them) and suggestions. They land in `stats.md`, which the harvest feeds to the engine, and in a new /stats page with a Refresh button. post-next refreshes stats before each slot, and the 3-day reminder now shows the quick summary.

**Files changed:** app/scripts/linkedin-stats.mjs (new), app/scripts/stats-insights.mjs (new), app/test/statsInsights.test.ts (new), app/lib/stats.ts (new), app/app/api/stats/route.ts (new), app/app/stats/page.tsx (new), app/components/RefreshStats.tsx (new), app/components/TopBar.tsx, app/components/TopPicks.tsx, app/app/page.tsx, app/scripts/post-next.mjs, engine/SKILL.md, engine/harvest.sh, ROADMAP.md

## fix(notify): clicking a shippost notification opens the dashboard again (2026-12-09)

**Problem:** Clicking a shippost notification did nothing visible. The click opened http://localhost:3030, but the dev server started by the 9:00 job was no longer running by the time Jordan clicked it, and a plain `open` reused a Chrome window on another desktop.

**Solution:** Notifications now use `-execute app/scripts/open-dashboard.sh <url>` instead of `-open <url>`. The script starts the dashboard if it is down, waits up to 60 s for it to answer, then opens the URL in a new Chrome window, which appears on the current desktop. Without Chrome it falls back to `open`.

**Files changed:** app/scripts/open-dashboard.sh (new), app/scripts/post-next.mjs, app/scripts/linkedin-post.mjs, engine/generate.sh, app/.gitignore (new), roadmap.md

## feat(settings): a loader on open, routes warmed on dev boot, and a cleaner settings page (2026-12-07)

**Problem:** Opening Settings showed nothing for seconds. Measured: the first visit after a dev-server start compiles the route (`Compiled /settings in 8.4s`), and while the Mac was overloaded (load average 98, other jobs running) even API calls took 10 to 20 s; with the machine calm they answer in under 0.3 s. The page itself stretched across the full width with small, loose sections.

**Solution:** The gear icon spins while /settings loads (`useLinkStatus`), and `app/settings/loading.tsx` shows a skeleton at once. In dev, `instrumentation.ts` fetches `/` and `/settings` 3 s after boot so they are compiled before the first click. The page is centered (max-w-4xl) with a subtitle; each section has its title and help on the left and controls on the right; the posting mode is two selectable cards instead of a toggle; the voice corpus count is a badge.

**Files changed:** app/components/TopBar.tsx, app/app/settings/loading.tsx (new), app/instrumentation.ts, app/app/settings/page.tsx, app/components/SettingsPanel.tsx, ROADMAP.md

## feat(drafts): a "Posted" filter on the drafts list (2026-12-07)

**Problem:** In a long drafts archive there was no way to see only the runs a post went out from.

**Solution:** A "Posted (N)" toggle next to the drafts search. When on, the list keeps only drafts with at least one posted option, and the search still applies on top.

**Files changed:** app/components/DraftList.tsx, ROADMAP.md

## feat(scheduler): a reminder every 3 days that opens the dashboard (2026-12-07)

**Problem:** Between posting slots nothing brought Jordan back to the app to approve or remove picks.

**Solution:** `post-next.mjs --remind` starts the dashboard if it is down, then shows a macOS notification (terminal-notifier) whose click opens http://localhost:3030. A local launchd agent `com.jordanperez.shippost-remind` (outside the repo) runs it every 259200 s (3 days).

**Files changed:** app/scripts/post-next.mjs, ROADMAP.md

## feat(board): remove an irrelevant pick so the next one slides in, and the repost comment GIF retries the file input (2026-12-07)

**Problem:** Some top-list picks were not relevant any more and there was no way to drop one: it kept its slot and the scheduler kept asking about it. Separately, Post now on #6 (2026-12-07) attached the GIF to the page comment but not to the comment on the repost: "Share photo" opened no file chooser in 10 s, and that timeout rejected the race before the file-input path could answer.

**Solution:** A Remove button on each board pick (hidden while posting). It un-approves a queued item if needed and records the option through the existing reject log (`POST /api/reject`, `.rejects.jsonl`), which also keeps the angle out of future drafts. The board hides options listed for that draft (`rejectedOptionsByDraftId`), so the next pick moves up; `post-next.mjs` skips them too, never posting or asking about a removed pick. In the poster, `attachCard` waits for the chooser OR the file input with `Promise.any`, so one failing path no longer cancels the other.

**Files changed:** app/app/page.tsx, app/components/TopPicks.tsx, app/scripts/post-next.mjs, app/scripts/linkedin-post.mjs, ROADMAP.md

## feat(video): approving a post makes its video, a usage limit waits instead of failing, media badges, the chat recovers (2026-12-07)

**Problem:** An approved post with no video went out bare. On 2026-12-06 all 6 batch renders failed in under a minute with "You've hit your 5-hour limit · resets 1:30am (Asia/Jerusalem)" and each needed a manual restart. The board list only marked posts that had a video, not which ones had an image or nothing. A video chat whose `--resume` session was lost answered 502 on every message until its chat.json was removed by hand.

**Solution:** `lib/videoStart.ts` `startVideo(draft, option)` is the one place a video job starts: with a fresh `.videos/.lock` it writes the option's job.json `{state: "queued", queuedAt}` and answers "queued", else it writes it `running` and spawns `make-video.mjs`. `POST /api/video {action: "make"}` keeps its contract (409 while the lock is held, 202 `{started: true}`). `POST /api/linkedin {action: "approve", approved: true, autoVideo: true}`, and an add with `approved: true, autoVideo: true`, start the option's video when it has no `_Video:_` line and none is already queued or running, and answer `video: "started" | "queued" | null`; only the board's Approve sends `autoVideo` (Post now never does, its post is already gone). `make-video.mjs` records its `pid` in job.json; when claude fails with a limit message carrying a reset time (`lib/videoQueue.ts` `limitRetryAt`: "resets 4:15pm", "resets 11pm", "resets at 6am", "resets 1:30am (Asia/Jerusalem)", "resets 16:45", read as this machine's local time, next occurrence plus 2 min) the job becomes `waiting` with `retryAt` and the limit line in `error`, keeps the lock (its heartbeat runs on) and retries at that time, at most twice; a limit message with no readable time still fails. When a job ends (done or failed) it starts the oldest `queued` job.json in `.videos/` (`oldestQueued`); a run that loses the lock race (exit 3) turns its own `running` job.json without a pid back into `queued`. `GET /api/video?draft=` (no option) lists `{jobs: {n: state}}`, and a `waiting` job with a stale lock settles to failed like a `running` one, and so does a `queued` one left with no live lock (the job ahead was killed before it could start it), so Make and Approve start it again. The Video panel shows "Queued" and "Waiting ... retries at HH:MM" and keeps polling in both. The board list shows one media badge per pick: video, image, no media, or "making video" (polled every 5 s while one is on the way). A chat turn whose `--resume` fails is retried once as a fresh session (`--session-id` new plus the system prompt) carrying the last 12 messages in its prompt, and chat.json keeps the new session id; if that retry also fails the answer is 502 and the history is unchanged.

**Files changed:** app/lib/videoQueue.ts (new), app/lib/videoStart.ts (new), app/lib/videoJob.ts, app/app/api/video/route.ts, app/app/api/linkedin/route.ts, app/scripts/make-video.mjs, app/components/VideoStudio.tsx, app/components/TopPicks.tsx, app/test/videoQueue.test.ts (new), app/test/autoVideo.test.ts (new), app/test/makeVideoQueue.test.ts (new), ROADMAP.md

## feat(linkedin): pick each first comment from app cards, and the comment GIF uploads again (2026-12-06)

**Problem:** The two first comments were fixed text, and their GIF was whatever the clip cut produced, so a post could not point at the app it was about with that app's own visual. Worse, the GIF never reached LinkedIn any more: all 3 comments of the 2026-12-06 runs logged `card not attached` (timed out waiting for a file chooser), and the last success was 2026-10-23.

**Solution:** A card catalog in config `commentCards` (`{id, name, url, text}`, ids `^[a-z0-9-]+$`, parsed by `loadConfig`); card `id`'s GIF is `<draftsDir>/.cards/<id>.gif`, built by `app/scripts/make-cards.mjs` (ffmpeg palette pass, 10 fps, at most 6 s, under 3 MB; a page with no media is recorded in headless Chromium). `lib/commentCards.ts` holds the catalog helpers and `defaultCards(option, mode)`: the page's comment starts on `hakolkal`, the author's on the app whose host the post links (text, page version or section C, bare or with a path), else `hakolkal`. `POST /api/linkedin {action: "cards", id, page?, author?}` writes `pageCard` / `authorCard` (catalog GIF paths) and the card's line into `pageComment` / `comment`, refuses an id outside the catalog (400) and an item that is posting (409); `addToQueue` takes the same `page` / `author` ids. At trigger time a picked card wins and the clip-cut card is the per-slot fallback (company: `postCard = pageCard ?? clip post card`, `repostCard = authorCard ?? clip repost card`; personal: `postCard = authorCard ?? clip repost card`). Switching an item's mode keeps a picked card's line. The board shows two rows of card tiles ("Page comment", "Your comment") with the line each will post; a click saves at once when the item exists, else it rides along with Approve or Post now. `/api/asset?which=appcard&card=<id>` serves a card's GIF. The poster attaches through the comment form's own file input first (the "Share photo" chooser is the fallback), and `--comment-test <urn> <gif>` types a line and attaches a GIF on a post without ever sending it. Verified live on 2026-12-06: one headless `--comment-test` on an already-published post showed the 2.9 MB Brollwise GIF attached in the comment box, nothing sent.

**Files changed:** app/lib/config.ts, app/lib/commentCards.ts (new), app/lib/linkedinQueue.ts, app/app/api/linkedin/route.ts, app/app/api/asset/route.ts, app/app/page.tsx, app/components/CommentCards.tsx (new), app/components/TopPicks.tsx, app/scripts/linkedin-post.mjs, app/scripts/make-cards.mjs (new), app/test/commentCards.test.ts (new), config.example.json, .gitignore, ROADMAP.md

## feat(engine): every draft must teach the reader something usable (2026-12-06)

**Problem:** Drafts could rank high on hook and voice and still leave the reader with nothing to use: product announcements and stories that end on a moral.

**Solution:** A hard "teach-something gate" in Step 6 of `engine/SKILL.md`: before ranking, each option must hand the reader a check, a rule of thumb, a reusable number, a step-by-step or a copyable before/after. A story with only a moral is rewritten (story as the hook, then 2 to 5 concrete lines) or swapped. Value under 7 is not shippable.

**Files changed:** engine/SKILL.md, ROADMAP.md

## feat(video): one button makes a marketing video for a post, with a planning chat (2026-12-06)

**Problem:** If the author liked a post, the only way to get a real video for it was a separate /marketing session by hand, and there was no place to say what kind of video it should be.

**Solution:** The board's preview gets a Video panel. "Make video" (`POST /api/video {action: "make"}`) spawns `app/scripts/make-video.mjs` detached. It runs one headless Claude Code session (`engine.claudeBin`, the local subscription login) in the marketing-studio checkout (`video.studioDir`). The API key is removed from that session's env, hooks stay on, and `--safe-mode` is never passed. The session is told to render one 4:5 MP4 with the /marketing pipeline to a path the script names, within 40 minutes, with no window, no paid API and nothing posted. Progress goes to `<draftsDir>/.videos/<draft>-o<n>.job.json`, and the panel polls it every 5 s. When ffprobe accepts the render: the file becomes `.videos/<draft>-o<n>.mp4`, the option gets its `_Video:_` line (`setVideoLine`, after re-reading the draft from disk), a queued or failed LinkedIn item for that option gets it as candidate 5, and a notification says so. Otherwise the job is marked failed with the reason, and the draft and the mp4 are left alone. Only one job runs at a time (`.videos/.lock`; the route answers 409 while it is held). "Plan it with AI" is a chat with a local `claude -p` session that knows the post and can read, but not edit, the studio. It proposes concepts with a recommendation and ends with a `brief` block that the render then follows. `cleanChatReply` strips from each reply the terminal-only endings and the dash and arrow characters that the author's global rules add, and the "Handled directly" dispatch line wherever it stands (a live turn put it just above the brief fence). Paid voiceover is out of scope for now.

**Files changed:** app/app/api/video/route.ts (new), app/scripts/make-video.mjs (new), app/lib/videoJob.ts (new), app/lib/draftParser.ts, app/lib/config.ts, app/components/VideoStudio.tsx (new), app/components/TopPicks.tsx, app/test/videoJob.test.ts (new), app/test/loopit-video-job-lib.test.ts, app/test/loopit-video-route.test.ts, app/test/loopit-make-video-script.test.ts, ROADMAP.md

## feat(linkedin): a top-10 board, approval-only scheduling and posts that never stay half done (2026-12-06)

**Problem:** Posting stopped for almost a month. LinkedIn's own scheduler cannot post on the company page and then repost from the author's profile, so every post was a manual session; the drafts list had grown to 60 runs with the strong options buried; and real runs failed in ways that left a post half published: a page that never finished loading, a Repost button that no longer opens its menu on a mouse click, an identity picker that does not open on a video post under a minute old, a member activity page with no `data-urn` any more, and a visible browser window the author kept working over.

**Solution:** The home page shows the newest `*_top<N>` draft as an interactive board (arrow keys, live LinkedIn preview with the option's own video, repost, first comment): its first 10 unposted options, the rest as a bench that slides in as posts go out; runs older than the list fold under "Older drafts". Each option gets "Approve for next slot" and "Post now". `app/scripts/post-next.mjs` (run by a local launchd job, Tue + Thu 9:00) posts only an approved item, and otherwise posts nothing and sends a macOS notification (terminal-notifier) that opens the board on that option. The runner now: posts headless (new headless Chromium; only `--login` opens a window, `SHIPPOST_LINKEDIN_HEADED=1` to debug); reloads a stalled navigation once (`gotoSafe`); opens Repost and the identity picker with Enter on the focused button, the click as fallback, with retries and a reload; waits 3 min after a video post before its follow-ups; finds the member's posts by their "View analytics" link when the activity page has no `data-urn`; and when any follow-up fails, deletes the repost and the page post (`deletePost`, confirmed by "Post not found") and puts the item back in the queue (`rollBack`, also `--rollback <id>`). Every run ends with a notification of its outcome. A half-posted item is never recorded as a pick or added to the voice corpus. `/api/linkedin` gains `approve`, an `approved` flag and `image: "auto"`; `/api/asset?which=video` streams an option's own `_Video:_`. `/shippost` keeps the top list current (SKILL Step 7.5). Verified live on 2026-12-06: a full run (page post, repost, the comment as the page, the comment as the member, each author read back from the page), and three rollbacks, every test post confirmed deleted.

**Files changed:** app/app/page.tsx, app/components/TopPicks.tsx, app/app/api/linkedin/route.ts, app/app/api/asset/route.ts, app/lib/linkedinQueue.ts, app/scripts/linkedin-post.mjs, app/scripts/post-next.mjs, engine/SKILL.md, ROADMAP.md

## fix(linkedin): a post about the company keeps its own first comment (2026-11-10)

**Problem:** The 2026-10-15 rule gives every profile-only client-outcome post the Infinify offer link as its first comment. A HakolKal ad post (client-outcome, section C linking hakolkal.com) was queued with the Infinify link instead of its own.

**Solution:** In `defaultComment`, a profile-only option whose section C already links `brand.companyUrl` keeps section C as written. Every other case is unchanged.

**Files changed:** `app/lib/firstComment.ts`, `app/test/firstComment.test.ts` (new case; fails without the fix).

## fix(x): a 5xx never re-queues an X post, and eight smaller queue fixes (2026-11-09)

**Problem:** A /review-deep of 8a3c790 found that a 5xx from X on a post put the item back in the queue as if nothing went out, though X may have created the post, so the next click could post it twice. It also found: "Edit with AI" on an X option dropped its `_Suggested visuals:_` line (the queue then renders nothing, silently); a keys file missing one key still counted as set, so Post started a run that exited without a word; the open queue covered the page on `/x` instead of pushing it aside; Post was clickable before the render state existed, so it could go out with no image; settling a dead run could overwrite an item that had just finished with a stale copy; the route and the poster shared one tmp file name per item; `check_after_secs: 0` polled STATUS with no wait; and an option missing from the draft was queued anyway.

**Solution:** A 5xx or 408 on a post marks the item failed with "check x.com before retrying" (a 4xx still re-queues). `edit.sh`'s X prompt keeps the visuals line. `GET /api/x-queue` reports `hasKeys` only when all four keys are present (their values never leave the function). The `queue-open` layout class applies on `/x` too. No render state yet counts as rendering. `settleDeadRuns` re-reads each item before marking it failed. Tmp names carry the pid (and random bytes in `writeItem`). The STATUS wait is at least 1 s. Enqueue refuses an option not in the draft. The loopit acceptance check for "a failure before the first post goes back to queued" now uses a 403, since a 503 is exactly the case that must not re-queue. Skipped: the stale-lock takeover race (same pattern as `lib/runLock.ts`), an upper bound on `--size` (CLI only), a cross-site guard on GET (mirrors `/api/linkedin`).

**Files changed:** app/scripts/x-post.mjs, app/app/api/x-queue/route.ts, app/lib/linkedinQueue.ts, app/components/{TopBar,XQueueBoard}.tsx, engine/edit.sh, app/test/{xPost,xQueueRoute,loopit-x-poster}.test.ts, README.md, ROADMAP.md

---

## feat(x): X drafts get 16:9 visuals and a queue that posts through the X API (2026-11-03)

**Problem:** The X tab (e1c40e2) was text only: an X option had no image prompt, nothing rendered for it, and posting meant copying each post, thread reply and link reply into X by hand. Looking at a real X batch, the author asked for the LinkedIn-style visuals (16:9) and an "Add to queue" flow that posts through the official X API, not a browser robot.

**Solution:** The LinkedIn queue is reused, parameterised by channel. `lib/linkedinQueue.ts` path helpers take an optional `channel` (default `linkedin`, so every LinkedIn caller is unchanged): X items live in `<draftsDir>/x/.queue/`, their candidates in `x/.visuals/`, and `listQueue` also checks each item's own `channel` field, so neither queue ever lists the other's items. Items gain `channel: "x"`, `thread`, `xIds` and `url`. `engine/SKILL-x.md` brings back `_Suggested visuals:_` with one AI prompt composed for a 16:9 frame (three takes of it are rendered). `render-visual.mjs` takes `--size WxH` and sets the flux latent to the exact-ratio pair of 16-multiples nearest the 4:5 pixel budget (1536x864 for 1600x900; the default stays 1088x1360 to 1080x1350). This departs from the plan's 1344x768: that pair is 1.75:1, not 16:9, and 1536x864 is the only exact 16:9 pair of 16-multiples near the template's 1.48 MP budget (the next one, 1792x1008, is 1.81 MP). `render-variants.mjs --channel x` reads `x/.queue` and `x/<draft>.md`, writes `x/.visuals` at 1600x900, keeps the 4:5 clip and cuts no comment cards; without the flag it is unchanged. `app/scripts/x-post.mjs` (no browser, stdlib plus `lib/xOauth.ts`, an RFC 5849 HMAC-SHA1 signer tested against X's documented example) uploads the picked candidate (v2 chunked upload, STATUS polled while a video processes, the v1.1 endpoint tried once on a 403/404 from initialize), then posts the post, each thread post and the link reply as a reply chain, saving each id to `xIds` as it comes back. An X refusal before the first id puts the item back in the queue; anything after it, or a lost answer to a post request, marks it failed with the ids kept, and Retry continues the chain. `--check` reads `GET /2/users/me`; `--dry-run` prints the chain and sends nothing. Keys come from `~/.shippost/x-keys.json` only, never printed or stored in an item. `POST /api/x-queue` validates every post at 280 the X way, at most 5 thread posts, and the draft in `x/`, then spawns the renderer; `trigger`, `requeue`, `check`, `GET` (items, images, `hasKeys`, picks recorded once on the X corpus) and `DELETE`. UI: "Add to queue" on `XOptionCard`, a new `XQueueBoard` behind the top bar's queue icon on `/x`, and `/api/asset?which=queue&channel=x`. `spawnDetached` moved 1:1 to `lib/spawnDetached.ts`. The draft title templates now use a plain hyphen. Not verified before the first real post: OAuth 1.0a on the v2 media upload, and how X shows the 4:5 clip.

**Files changed:** app/lib/linkedinQueue.ts, app/lib/spawnDetached.ts, app/lib/xOauth.ts, app/scripts/x-post.mjs, app/app/api/x-queue/route.ts, app/app/api/linkedin/route.ts, app/app/api/asset/route.ts, app/app/draft/[date]/page.tsx, app/components/{XQueueBoard,XOptionCard,TopBar}.tsx, engine/render-visual.mjs, engine/render-variants.mjs, engine/SKILL-x.md, engine/SKILL.md, app/test/{xOauth,xPost,xQueueRoute,xRender,draftParser}.test.ts, README.md, ROADMAP.md

---

## fix(poster): never post a video with its text wiped, and backfill the comment cards as .gif (2026-11-02)

**Problem:** On 2026-10-29 a 26 MB video post went out with NO text, although `pasteInto` had seen the text land: the editor was emptied while the video uploaded. LinkedIn also shows "Please remain on this page until your upload finishes" after Post, and the runner could navigate to the repost and comments before the upload finished. Separately, `render-variants.mjs` checked for `<id>-card-post.png` to decide whether to backfill the comment cards, but `cutCards` writes `.gif`, so the backfill re-ran on every call.

**Solution:** Post is first waited on with a trial click (enabled, not clicked; 5 min for a video, 30 s otherwise, the old default). The editor text is then read again, and if under 90% of the queued text is left (whitespace ignored) the run throws before clicking, so the item goes back to the queue with nothing posted. After a video post is confirmed, the runner waits for the "remain on this page" notice to disappear (logged, not fatal, if it is still up after 5 min). The backfill test now looks for the `.gif`. Not tested on a real LinkedIn post; a dry run returns before Post, so it never exercises the check.

**Files changed:** app/scripts/linkedin-post.mjs, engine/render-variants.mjs, ROADMAP.md

---

## feat: an "X" tab next to LinkedIn (2026-11-02)

**Problem:** shippost only drafted for LinkedIn: one drafts folder, one 3000-character prompt, one picks log, one voice corpus. The author is opening an X account and wanted the same 5-ranked-options flow for it, without touching how LinkedIn behaves.

**Solution:** One `channel` parameter (`linkedin` default, `x`). Every X file lives in an `x/` subfolder of the drafts folder (drafts, picks, rejects, X voice corpus, `.last_generate.json`, `.run.log`), which the flat LinkedIn listing never sees; the `.generating` lock stays in the root so only one headless run happens at a time. `SHIPPOST_CHANNEL=x` makes `generate.sh` point the model at `engine/SKILL-x.md` (one post of at most 280 characters, an optional `**B. Thread**` numbered `2/`, `3/`, the link in `**C. First comment**`), skip the company-mode block and the image render, and say "5 X drafts ready". `harvest.sh` then shows the X corpus first and the LinkedIn one as a voice seed ("match the voice, not the length"). The parser accepts `**B. Thread**` as an alias of the repost caption section. `lib/xText.ts` counts a post the way X does (twitter-text config v3: a link is 23, CJK and emoji 2, a plain count with no cap) and builds the `x.com/intent/post` compose link. The drafts, draft, pick, reject, edit and generate routes take `channel` (unknown value: 400); an X pick feeds the X corpus with a 40-character floor instead of 150. UI: a `LinkedIn | X` switch in the top bar, `/x` and `/x/draft/[date]`, and an `XOptionCard` with a live counter, per-post copy, "Open in X", "I posted this", "Not for me" and "Edit with AI". Posting stays manual; there is no X API and no scheduled X run.

**Files changed:** engine/SKILL-x.md, engine/generate.sh, engine/harvest.sh, engine/edit.sh, app/lib/channel.ts, app/lib/xText.ts, app/lib/voice.ts, app/lib/drafts.ts, app/lib/draftParser.ts, app/app/api/{drafts,drafts/[date],pick,reject,edit,generate,import}/route.ts, app/app/x/page.tsx, app/app/x/draft/[date]/page.tsx, app/components/{XOptionCard,TopBar,GeneratePanel,DraftList,DraftCarousel}.tsx, app/test/{xText,channel,xRoutes,engine,draftParser}.test.ts, README.md, ROADMAP.md

---

## docs: the 4:5 video rule works for anyone, not one machine (2026-11-02)

**Problem:** The SKILL's new "4:5 for LinkedIn" paragraph (9e08c02) named one author's absolute marketing-studio path and folder layout in a public repo, so for every other user it pointed at a tool and a command they do not have. It also contradicted the rule right above it ("only write this line with a path the author gave you"), matched "the same asset" by file name alone (a launch video's 4:5 cut sits next to an unrelated social clip of the same aspect), assumed `ffprobe` exists, and put its warning in a finish message a headless run never writes.

**Solution:** The taller cut is looked for beside the attached file (same folder, or a `matrix/` folder inside it) and is only taken when its duration matches the original within 1 s, checked with the same `ffprobe` call; a cut checked that way explicitly counts as the author's path. No `ffprobe` means the file is kept as given. The swap, or the absence of a taller cut, is reported in the finish message on an interactive run and on the draft's `>` line on a headless one. Checked on a real pair: `launch-video.mp4` and `matrix/launch-4x5.mp4` are both 55.317 s, the unrelated `social-4x5.mp4` is 10.048 s and is rejected.

**Files changed:** engine/SKILL.md, ROADMAP.md

---

## feat: a queued post can carry your own video as candidate 5 (2026-10-21)

**Problem:** A queued post could only go out with what the pipeline made for it: three rendered images (1-3) and, when config `video` is set, the generated PostClip (4). A finished video the author already had (a product demo, a screen recording) had no way in, short of posting by hand outside the queue.

**Solution:** A draft declares the video on one italic metadata line, `_Video:_ <absolute path>`, inside an option (that option only) or once before the first option (every option without its own). `draftParser` strips the line before cutting the sections, so it never lands in a post, a comment or the visuals, and a post sentence that merely starts with "Video:" is left alone. Queueing that option validates the file (absolute path, `.mp4`, exists, is a non-empty file, at most 200 MB, the cap justified by `/api/asset` reading a candidate whole into memory on every range request) and refuses with a clear 400 naming the `_Video:_` line otherwise, before anything is written or spawned. A valid file is COPIED (never moved; a copy-on-write clone on APFS) to `<id>-v5.mp4` under a temp name then renamed, and the item records the source as `attachVideo`. The board shows it as a second video thumbnail labelled "Your video" next to the generated clip; it is never the default pick and does not unblock a text-only post while images render. Posting 5 goes through the exact path 4 uses (`asset` built server-side, `.mp4` detected by the runner). The clip (4) is untouched. `edit.sh` keeps the line through AI edits. 13 new tests (230 total).

**Files changed:** app/lib/draftParser.ts, app/lib/linkedinQueue.ts, app/app/api/linkedin/route.ts, app/app/api/asset/route.ts, app/components/QueueBoard.tsx, engine/SKILL.md, engine/edit.sh, app/test/attachVideo.test.ts, app/test/assetRange.test.ts, app/test/linkedinQueue.test.ts, ROADMAP.md

---

## feat: the Render image button starts ComfyUI itself (2026-09-07)

**Problem:** The render path shipped with one deliberate hole: nothing in the app could start ComfyUI, so with the engine down a click on "Render image" ended in a card that said "Start it with: bash engine/comfy-headless.sh". That is the correct answer for the SCHEDULED path, where a 09:13 cron job on a machine that may be asleep must never decide on its own to load a 17 GB checkpoint (measured: it expands to roughly 24 GB resident and took this machine's swap from 12 GB to 36.4 GB in use). It is the wrong answer for a deliberate click, because clicking the button IS that decision, and handing a person a shell command at the exact moment they asked for an image is the friction the button existed to remove.

**Solution:** `POST /api/render` probes the engine before doing anything and, when it does not answer, runs `bash engine/comfy-headless.sh` and waits for it (the script was already idempotent, polls `/system_stats`, and exits 0 only once the server answers, 1 on failure, 180 s cap) before spawning the renderer. A failed start writes a result whose error carries the script's own diagnosis and stops there: no render is attempted against an engine that is not there. The diagnosis is the FIRST `shippost:`-prefixed stderr line, not the last one, because the likeliest failure prints the cause first and a generic "Install ComfyUI or set SHIPPOST_COMFY_DIR" hint second, so the renderer's last-line convention would have shown the hint and hidden the path; and the log is named only when it exists, since that same failure exits before the script ever creates it. A start is refused outright when the configured base URL is not on this machine: `comfy-headless.sh` always launches `main.py --listen 127.0.0.1` and only POLLS the configured URL, so starting on behalf of a remote engine would boot a local 20 GB server nobody asked for, wait out the full 180 s against a host that was never going to answer, and then report failure. The route also resolves the base URL itself, honouring `SHIPPOST_COMFY_PORT` the way the shell script does and passing the result to the renderer as `SHIPPOST_COMFY_URL`, which was previously the one env var that made the three call sites disagree.

So the card is not a two-minute dead spinner, the GET gained a `phase` (`starting`, then `rendering`, then null) published through a `.render_phase` file next to the existing lock and result files, read only while the lock says a run is live so a killed run cannot leave the card claiming "starting" forever. The shape stays backward compatible: `running` and `lastResult` are untouched. The button reads "Starting the image engine…" with a hint line under it during the start, and the client guards against a null phase, which is the legitimate answer whenever `generate.sh` holds the lock and writes no phase at all.

The whole run, start plus render, stays under the ONE `.rendering` lock, released on every path including a failed start. Because 180 s of start plus a 12 minute render plus the renderer's queue and download timeouts totals ~17.5 min against a 15 min `STALE_MS`, the lock is now heartbeated (`touchRunLock`, compare-and-utime, once a minute) rather than the render budget being cut: lowering the timeout does not actually fix it (even 10 minutes still totals ~15.5), it would have to drop to ~8 minutes, and that same constant governs the scheduled path where the problem does not exist. Heartbeating restores the intended meaning of "stale", which is that the run died, not that it was slow. `generate.sh` keeps today's behaviour exactly (it never starts the engine, renders only when it is already up, always returns 0) with a comment recording that the asymmetry is deliberate, and its lock release became compare-and-delete like the app's, since it does not heartbeat and an unconditional `rm` on an overrun would have handed a third caller permission to load the checkpoint alongside a live app render. Measured end to end: cold path 127 s wall clock from click to a 1080x1350 PNG (the server answers `/system_stats` within seconds, the checkpoint loads during sampling), warm path 120 s with no start attempted. 21 new tests (159 total).

**Files changed:** app/lib/comfy.ts, app/app/api/render/route.ts, app/lib/runLock.ts, app/components/OptionCard.tsx, engine/generate.sh, engine/render-visual.mjs, app/test/comfy.test.ts, app/test/runLock.test.ts, README.md

---

## feat: build a LinkedIn carousel PDF from an option and its rendered hero (2026-09-06)

**Problem:** A batch could produce a post and, since the render path landed, one image. It could not produce the format LinkedIn actually rewards for a walkthrough: a document post, a PDF whose pages the feed shows as swipeable slides. Building one by hand meant retyping the post into a design tool, and every retype is a chance for the copy on the slides to stop matching the copy in the post.

**Solution:** `cd app && npm run carousel -- <draft id> <option>` writes `<draftsDir>/.visuals/<draftId>-o<N>.pdf`. The slides are derived from the option's OWN post text through the existing parser, never from a second content model: paragraph 1 is the hook (over the rendered hero when there is one, inlined as a data URI so a `file://` page never has to resolve a subresource), the remaining paragraphs become one slide each - short ones and questions set as statements, bullet runs as bullet slides - and the closing slide reuses the link the engine's ladder already chose and wrote into the option's first comment, falling back to `brand.landingUrl` for `client-outcome` and `brand.siteUrl` otherwise. A bare "link in comments" line never reaches a slide, and a post too short to fill three slides is refused rather than published as a hook and a link. Type sizes come from character count rather than from measurement, because print crops in silence: hook 88 to 64 px, statement 104 to 72, body 46 or 40, all above the floors a feed thumbnail needs, with an overflow warning from the live page as a second line of defence. Colours are parsed out of the app's own `styles/globals.css`, so the deck cannot drift from the product, and `--accent` is fills and rules only: measured, `#8b5cf6` on the midnight preset's surface is 4.40:1, under the AA floor, so every coloured word uses `--accent2` (6.8:1 worst preset). The deck reads as one thing because the kicker, the rule, the wordmark, the counter and the 100 px frame land on the same pixels on every page while only the content block moves; the rule is a progress bar that completes exactly on the closing page, which is also the only page in the deck carrying a filled block, so the ask lands. Over the worst photo there is (pure white, no pre-darkening) the scrim still puts the hook at 11.3:1.

Deliberately CLI-only: the app links to a PDF that exists, it never builds one. That removes the whole `/api/render`-shaped surface (lock, result file, polling, spawn) and with it the real hazard, which is chromium competing with a ~20 GB flux checkpoint for unified memory - the script refuses outright (exit 3) while the `.rendering` lock is fresh, without taking it, since a CLI killed mid-run would leak a lock the app depends on. `carouselOptions` hides a PDF older than its draft: "Edit with AI" rewrites an option in place and keeps its number, so a stale PDF would keep its filename while holding copy the post no longer says, and unlike the hero PNG this artefact contains the post text itself. The script imports `app/lib/carousel.ts` and `draftParser.ts` directly under Node's type stripping (>= 22.18, guarded with a clear message), which is what keeps the content model in one place and under the vitest suite. Playwright is pinned to `~1.60.0`, not `^`: the caret resolves to 1.63, which wants a chromium revision that then has to be downloaded. Measured: `pdfinfo` reports `810 x 1013.04 pts`, which IS 1080x1350 CSS px (Chromium rounds the height by 0.04 %); it will never print the pixel figures, so that is the number to check. 15 new tests (134 total).

**Files changed:** app/lib/carousel.ts, app/scripts/build-carousel.mjs, app/lib/drafts.ts, app/app/api/asset/route.ts, app/app/draft/[date]/page.tsx, app/components/DraftCarousel.tsx, app/components/OptionCard.tsx, app/package.json, app/package-lock.json, app/test/carousel.test.ts, app/test/visuals.test.ts, scripts/doctor.sh, README.md

---

## feat: render an option's suggested visual with a local ComfyUI (2026-09-06)

**Problem:** Every option already ships three visual ideas and the first one carries a ready-to-render `AI prompt: "..."`, but nothing could turn it into an image. A post with an image gets meaningfully more reach, so the prompt was a to-do item the author had to carry into another tool, at the exact moment (right before posting) when friction wins. The draft parser also had no way to read those ideas: `extractVisuals` returned the whole block as one opaque string.

**Solution:** An end-to-end, entirely optional render path. `parseVisualIdeas` splits the visuals block into `{n, text, prompt, noAi}` ideas (tolerant of both the em-dash separator the SKILL template writes and the plain hyphen a humanized file ends up with), and `firstRenderablePrompt` picks the one the button uses. `engine/render-visual.mjs` (forked from marketing-studio's ComfyUI client, which is untouched) probes 127.0.0.1:8188 only (Docker commonly owns :8000), POSTs the pinned flux-schnell graph in `engine/workflows/linkedin-hero-flux.json` (4 steps, cfg 1.0, euler/simple, 1088x1360 because the latent is height/8), polls `/history`, downscales to exactly 1080x1350 with sharp, writes `<draftsDir>/.visuals/<draftId>-o<N>.png` tmp-then-rename, and POSTs `/free` so the checkpoint stops holding ~20-24 GB of unified memory. The prompt and seed are assigned into the parsed graph, never string-substituted into JSON text, so a prompt containing a quote or a backslash cannot produce an unparseable graph, and the seed reaches ComfyUI as the number its INT schema wants. `engine/comfy-headless.sh` starts the server detached and polls it ready (max 3 min), never calling `open`, so nothing needs a desktop session. `POST /api/render` mirrors `/api/edit` but takes its own `.rendering` lock, never `.generating`, so a render can neither block nor be blocked by a generation, and it pipes the renderer's stderr into `.last_render.json` so a failure reads as its actual cause instead of a shrug. `/api/asset` gained a `which=visual` branch whose path is BUILT from a validated draft id and a clamped integer. The card shows the PNG with a download link when it exists and a "Render image" button when it does not, polling the same way the AI edit does. `generate.sh` renders the top pick after the notification fires (not before it), taking the same lock, resolving `node` under a minimal launchd PATH, and always returning 0: exit 2 from the renderer means "ComfyUI is not running", which is not a failed run. Measured on an M5 Pro: 77 s for a cold render, 71 s warm, and the machine swaps hard while the model is resident, which is why only one image renders at a time. Known and accepted: the graph ends in `SaveImage`, so ComfyUI also keeps its own copy of every render in its `output/` folder, outside the repo and unpruned. 8 new tests (119 total).

**Files changed:** engine/render-visual.mjs, engine/comfy-headless.sh, engine/workflows/linkedin-hero-flux.json, engine/generate.sh, app/lib/draftParser.ts, app/lib/drafts.ts, app/app/api/render/route.ts, app/app/api/asset/route.ts, app/app/draft/[date]/page.tsx, app/components/DraftCarousel.tsx, app/components/OptionCard.tsx, app/test/visuals.test.ts, app/test/draftParser.test.ts, scripts/doctor.sh, README.md

---

## feat: buyer pillar + landing URL, import hardening, weekly cadence, run-state writes (2026-09-06)

**Problem:** Every draft was aimed at other developers by construction: the pillar taxonomy had no buyer-facing pillar, the only link ever offered was the portfolio, and nothing in the rubric asked whether a non-technical reader would recognise themselves in line 1. The voice corpus could be polluted silently: a LinkedIn full export's `messages.csv` (DMs) got in through the zip's "any .csv" fallback plus the `content` column fallback, and `addRecentPosts` accepted a 3-character block. The import wrote before showing anything. The cadence double-counted a pick logged twice (the same `(date, option)` re-logged nine days later moved "last posted" to a day nothing was posted). A scheduled run left no machine-readable trace: `.last_generate.json` was written only by the app's button, so it went 10 weeks stale while the scheduler ran daily; six failed runs signalled with a sound and nothing else; and a daily schedule with a 46h guard produced batches nobody read.

**Solution:** SKILL.md gains a **WHO THIS IS FOR** block fed by two new config keys, `brand.audience` and `brand.landingUrl` (loaded by `config.sh`, printed in the harvest's BRAND block, documented with neutral placeholders); a 5th pillar **client-outcome** (a named industry, the manual process, the before/after in hours or money, no tool name in the hook, CTA to the landing URL) that draws on the bio, the offers and the audience rather than commits, so it never starves, and carries a strict truthfulness rule (figures only from the harvest or an explicitly hypothetical frame, never an implied real client result); a hard cap of 2 of 5 on `smart-ai-workflow` + `build-in-public`; a 6th rubric dimension, **Owner recognition**, with reject-and-rewrite under 5; and a link ladder (client-outcome uses the landing URL, everything else the site URL). The app knows the new pillar (badge, steering category). Import hardening: no first-.csv fallback (the error lists the CSVs seen), `messages.csv` refused by name, `content`/`message` dropped from the column fallbacks, and `looksLikePost` (>= 150 chars, no HTML tag, no `%TOKEN%`) gates every corpus write as a second line of defence; the import route has a preview mode (detected column, counts, the two most recent posts, nothing written) and both the onboarding wizard and the Settings uploader show it and only write on "Yes, import these"; manual paste and import report `skipped`. `cadenceFromPicks` dedupes on `(date, option)` keeping the earliest timestamp. `generate.sh` writes `.last_generate.json` on success and failure in the app's shape, appends failures (with the run log tail) to `.failures.log`, logs its notification text, and when the newest pick is older than 5 days the notification reads "you have not posted in N days, M drafts waiting" (jq date math, fractional seconds stripped). The schedule examples document a weekly `Weekday` and the guard interaction (every successful run resets it, app button included, so a weekly schedule wants a lower `minGapHours`). Note: scheduled runs were already personal-only (launchd never sets the company-mode env); the personal-first switch only changes app-button runs. 11 new tests (105 total).

**Files changed:** engine/SKILL.md, engine/harvest.sh, engine/lib/config.sh, engine/generate.sh, engine/schedule/com.example.shippost.plist.example, engine/schedule/crontab.example, config.example.json, app/lib/sharesCsv.ts, app/lib/voice.ts, app/lib/theme.ts, app/app/api/import/route.ts, app/app/api/recent-posts/route.ts, app/components/wizard/OnboardingWizard.tsx, app/components/SettingsPanel.tsx, app/test/sharesCsv.test.ts, app/test/voice.test.ts, app/test/picks.test.ts, app/test/engine.test.ts, README.md, docs/linkedin-export.md

---

## fix: deep-review follow-up — stable option identity, quit guard, owner-token lock (2026-07-03)

**Problem:** A multi-agent deep review of the day's batch confirmed five issues: (1) position-derived numbers for tolerated generic headers were unstable identity — deleting an option shifted the survivors' numbers so logged picks/rejects highlighted the wrong cards, and "Edit with AI" (which matches the literal `Option N` header text) could rewrite a different block than the one clicked; (2) quitting mid-generation orphaned the `claude -p` child and leaked the run lock; (3) the run lock swallowed real errors (EACCES/ENOSPC) as "already running" forever, and a stale-but-alive run could unlink a newer run's lock; (4) with no `siteUrl`, the model wrote a "(no link — soft CTA)" placeholder that rendered as a copyable "paste as first comment" card; (5) in personal-only mode (no B section) the pasteable post swallowed everything after A, now including the C link.

**Solution:** (1) `normalizeDraftMarkdown` freezes generic headers into explicit `## Option N` on first read — before any pick/reject/edit/delete can record a number — so identity never drifts and edit/delete agree (verified live: opening the page rewrites the file); (2) `/api/quit` returns 409 while a run is live, with a friendly alert; (3) the lock now stores an owner token, release is compare-and-delete, and non-EEXIST failures throw instead of masquerading as "running"; (4) SKILL.md omits section C entirely when there's no link, with a render-guard belt for old drafts; (5) the A-section end anchor falls back to C/why/visuals when B is absent, and the C header regex tolerates slipped punctuation. Also: chronological-vs-lexical import sort is now all-or-nothing (a mixed file can't produce a non-transitive order), the folder browser honors an out-of-home `app.projectsRoot` like suggestions do, and the one real project name in a test fixture was replaced with a fictional one. 11 new tests (94 total), including the run lock's first unit tests.

**Files changed:** app/lib/draftParser.ts, app/lib/drafts.ts, app/lib/runLock.ts, app/app/api/generate/route.ts, app/app/api/edit/route.ts, app/app/api/quit/route.ts, app/components/TopBar.tsx, app/components/OptionCard.tsx, app/lib/sharesCsv.ts, app/lib/projects.ts, engine/SKILL.md, engine/generate.sh, app/test/draftParser.test.ts, app/test/sharesCsv.test.ts, app/test/runLock.test.ts

---

## feat: first-comment link section (C) — end-to-end (2026-07-03)

**Problem:** Links in a LinkedIn post body suppress reach; the fix is a link in the first comment — but drafts had nowhere to put one, and a half-started spec (SKILL.md only) would have corrupted the repost caption in the app because the parser didn't know section C existed. It also hardcoded the author's personal URL into the public template.

**Solution:** Full C section: SKILL.md drafts a `**C. First comment**` per option using a config-driven `brand.siteUrl` (surfaced by the harvest's BRAND block; empty = no links, soft CTAs), the parser extracts `firstComment` (and stops the B section at C so the caption stays clean), the app renders it as its own copyable card section, edit.sh preserves it on AI rewrites, and the README's publish ritual gained the paste-the-comment step.

**Files changed:** engine/SKILL.md, engine/harvest.sh, engine/lib/config.sh, engine/edit.sh, config.example.json, app/lib/draftParser.ts, app/components/OptionCard.tsx, app/test/draftParser.test.ts, README.md

---

## feat: quit button — stop the server from the UI (2026-07-03)

**Problem:** The app runs as a dev server someone started in a terminal (or a launcher); there was no way to stop it from the UI, so it lingered in the background unnoticed.

**Solution:** A power icon in the TopBar posts to a new `/api/quit` route (same cross-site guard as every mutating route) which flushes the response and exits the process — verified live: both `next dev` and the npm parent die. A farewell overlay tells the user how to relaunch. Plus a proper app icon.

**Files changed:** app/components/TopBar.tsx, app/app/api/quit/route.ts, app/app/icon.png

---

## fix: correctness pass — parser numbering, pick validation, atomic run lock, import ordering (2026-07-03)

**Problem:** Four latent bugs: (1) a tolerated generic option header numbered by position could collide with an explicit `## Option N` and make delete remove the wrong block; (2) `/api/pick` skipped the draft-id validation its sibling routes have, letting garbage corrupt the picks log join key; (3) the generate/edit lock was check-then-write, so two rapid clicks could spawn two overlapping `claude -p` runs; (4) LinkedIn imports sorted dates lexically, feeding the wrong "most recent" posts into the voice corpus for non-ISO (e.g. US) exports.

**Solution:** (1) when any generic header exists, ALL blocks are numbered by position — unique by construction, and parseDraft/parseDraftMeta/removeOptionFromMarkdown share the numbering; (2) `isDraftId` guard added to `/api/pick`; (3) a shared `acquireRunLock` creates the lock with `O_EXCL` (stale locks stolen safely); (4) dates compare as real timestamps when parseable, lexically otherwise. Each fix has a regression test. Also: a corrupt `.last_run` no longer breaks generate.sh's guard arithmetic.

**Files changed:** app/lib/draftParser.ts, app/app/api/pick/route.ts, app/lib/runLock.ts, app/app/api/generate/route.ts, app/app/api/edit/route.ts, app/lib/sharesCsv.ts, engine/generate.sh, app/test/draftParser.test.ts, app/test/sharesCsv.test.ts

---

## chore: portability + CI hardening + first engine tests (2026-07-03)

**Problem:** The folder browser and recent-project suggestions hardcoded `~/Desktop/Projects` (silently empty on any other layout); the README clone URL required SSH keys; CI ran only typecheck+vitest (no build, no shell lint); and the bash engine — the product core — had zero tests.

**Solution:** New `app.projectsRoot` config key (defaults preserved); README clones over https; CI now also runs `next build` and a shellcheck job (with a `.shellcheckrc` documenting deliberate style suppressions and real fixes applied: `cd || exit`, annotated word-splits); new `engine.test.ts` smoke-tests harvest.sh (digest carries brand/site URL/scrub list/fixture commits) and generate.sh (2-day guard, corrupt `.last_run`) against a throwaway repo + config — plus `SHIPPOST_NO_NOTIFY` so tests never pop desktop notifications. CONTRIBUTING.md added.

**Files changed:** app/lib/projects.ts, app/app/api/suggestions/route.ts, config.example.json, README.md, .github/workflows/ci.yml, .shellcheckrc, scripts/doctor.sh, app/test/engine.test.ts, engine/generate.sh, CONTRIBUTING.md

---

## a2d45e3 — feat: make suggested visuals scroll-stopping art, never the brand logo (2026-06-14)

**Problem:** The visual-suggestion guidance told the engine to "mix the types" and lean on the brand logo plus a generic conceptual shot, which produced forgettable, stock-style image ideas. The logo is the boring default the author already has.

**Solution:** Recast the 3 suggested visuals around a deliberate art-directed star slot (idea 1: an iconic character/archetype recast in the post's role, vivid art styles encouraged), kept idea 2 as the real screenshot/before-after, and made idea 3 a different lane (candid photo metaphor or a second, distinct art style). Hard-banned the brand logo as a suggestion in both the SKILL prompt and the harvest's logo hint, and required style variety across the 5 options so a batch never repeats one look.

**Files changed:** engine/SKILL.md, engine/harvest.sh

---

## verify — reject signal avoids a rejected angle, confirmed by a live run (2026-06-01)

**Problem:** The reject signal's plumbing was unit-tested, but whether a real headless generation actually honors REJECTED ANGLES was unverified.

**Solution:** Ran `engine/generate.sh --force` (the headless `claude -p` path behind the app's Generate button) after rejecting the freshest, most-postable angle (the reject feature itself), chosen because it was NOT in the recent-drafts anti-repeat set, so any avoidance is attributable to the rejection. The harvest fed that feature prominently as commit material; the generated draft produced 5 other recent-commit angles and zero mention of the rejected one. End-to-end loop confirmed: thumb-down → `.rejects.jsonl` → harvest `REJECTED ANGLES` → `SKILL.md` → generation skips it. Test artifacts (the seeded reject, generated draft, run logs) are gitignored, so no code change accompanies this entry.

**Files changed:** none (verification only).

---

## 93e996c — feat: "Not for me" reject signal that steers future generations (2026-06-01)

**Problem:** There was no way to tell the engine an angle was unwanted, so a rejected idea could resurface every run. Picks taught it what to write; nothing taught it what to avoid.

**Solution:** Added a "Not for me" button on each option that POSTs to a new `/api/reject` route, appending to a capped `.rejects.jsonl` (separate from picks, not added to the voice corpus). The harvest surfaces recent rejected topics and SKILL.md tells the engine never to offer them or close variants. Rejected state persists across reloads via `rejectedOptionsByDraftId` threaded through the draft page and carousel. Post/reject buttons are mutually exclusive and cross-guarded so an option can't end up in both logs.

**Files changed:** app/components/OptionCard.tsx, app/components/DraftCarousel.tsx, app/app/draft/[date]/page.tsx, app/app/api/reject/route.ts, app/lib/voice.ts, app/lib/config.ts, engine/harvest.sh, engine/SKILL.md, app/test/rejects.test.ts

---

## a21f227 — feat: posting cadence + streak on home, CI, picks-log hardening (2026-06-01)

**Problem:** Nothing surfaced the every-2-days posting habit (whether you were due, any streak); the picks log grew unbounded; an unreadable draft could 500 the whole list; and there was no CI to protect the test suite now that the repo is public.

**Solution:** Added a server-rendered CadenceBar (last-posted, on-cadence streak, due/on-track) backed by a pure, unit-tested `computeCadence`, fed by a single `pickData()` read shared with the posted badges. Capped the picks log (append normally, rewrite-to-trim only when over cap). Made `listDrafts` skip and log an unreadable draft. Added a GitHub Actions CI workflow running typecheck + vitest on push/PR.

**Files changed:** app/components/CadenceBar.tsx, app/app/page.tsx, app/lib/voice.ts, app/lib/drafts.ts, .github/workflows/ci.yml, app/test/cadence.test.ts, app/test/picks.test.ts

---

## be0b78c — feat: distinguish and track drafts on the list (topics, posted status, search) (2026-06-01)

**Problem:** The drafts list rendered an identical "N options · pillars" subtitle on every row, so runs were indistinguishable; there was no way to see which batches had already been posted; "I posted this" failed silently; and the list full-parsed every draft body just to render summaries.

**Solution:** Lead each row with the top-pick topic + score and the remaining option topics (dropping the repetitive pillars); read the previously write-only `.picks.jsonl` to badge runs already posted from (joined on the exact draft id); add client-side topic/date search; surface post failures; and parse headers only via a new `parseDraftMeta` that shares one split/header pass with `parseDraft`. Also hardened the picks reader against valid-JSON-but-non-object lines that would otherwise 500 the home page.

**Files changed:** app/components/DraftList.tsx, app/components/OptionCard.tsx, app/lib/draftParser.ts, app/lib/drafts.ts, app/lib/voice.ts, app/test/draftParser.test.ts, app/test/picks.test.ts

---
