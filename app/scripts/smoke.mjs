// Read-only browser smoke test of the main screens: `npm run smoke` (from app/).
// Drives a headless Chromium against the RUNNING app (SMOKE_BASE, default http://localhost:3030).
// The app behind that port is the author's live one (real drafts, a logged-in LinkedIn session),
// so this script only reads: a FRESH browser context (never the LinkedIn profile folder), and a
// route handler on the context, installed before the first navigation, that aborts every request
// that is not GET or HEAD and reports it as a FAIL. The one exception is the replies page reading
// its own thread on load (POST /api/replies {action:"load"}): it is aborted too, but only noted.
// Exit codes: 0 all checks passed, 1 at least one FAIL line, 2 the app (or the browser) is not available.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const BASE = (process.env.SMOKE_BASE || "http://localhost:3030").replace(/\/+$/, "");
const STEP_MS = 4000; // one wait per step: a broken page fails fast and the whole run stays short

// The video types come from the app's own list. Parsed as text because a plain .mjs cannot import .ts.
const VIDEO_TYPES = [...readFileSync(new URL("../lib/videoKinds.ts", import.meta.url), "utf8").matchAll(/^\s*"[a-z-]+":\s*"([^"]+)",/gm)].map((m) => m[1]);

// A parse that finds nothing would make the submenu check pass for the wrong reason.
if (VIDEO_TYPES.length < 2) {
  console.error("smoke: could not read the video types from lib/videoKinds.ts (did its format change?)");
  process.exit(2);
}

let passed = 0;
let failed = 0;
const fail = (msg) => {
  failed++;
  console.log(`FAIL ${msg}`);
};
const ok = () => {
  passed++;
};
const skip = (msg) => console.log(`skip: ${msg}`);

// Widget checks, one entry per widget. run(page) throws a message to fail, returns a string to skip.
const homeBoard = (page) => page.getByText("Every pick is posted").isVisible();
// An empty board has no dropdown and no menu: by design that fails the board checks, with a hint.
const EMPTY_HINT = async (page) => ((await homeBoard(page)) ? " (the board is empty: refill it, then run the smoke again)" : "");

const PAGES = [
  {
    path: "/",
    widgets: [
      {
        name: "board has the 'Which list' switch (two buttons or the old dropdown)",
        async run(page) {
          const group = page.getByRole("group", { name: "Which list" }).first();
          const dropdown = page.getByRole("combobox", { name: "Which list" }).first();
          if (!((await group.isVisible()) || (await dropdown.isVisible()))) throw new Error("no 'Which list' switch on the board" + (await EMPTY_HINT(page)));
        },
      },
      {
        name: "'Generate media' opens 3 choices and the marketing-studio submenu lists the video types",
        async run(page) {
          const btn = page.getByRole("button", { name: /^Generate media/ }).first();
          if (!(await btn.isVisible())) throw new Error("no 'Generate media' button on the board" + (await EMPTY_HINT(page)));
          if (await btn.isDisabled()) throw new Error("'Generate media' is disabled (a render or image is running: wait for it, then run the smoke again)");
          await btn.click();
          const items = page.getByRole("menu").getByRole("menuitem");
          await items.first().waitFor({ timeout: STEP_MS }).catch(() => {});
          const n = await items.count();
          if (n !== 3) throw new Error(`'Generate media' menu shows ${n} choices, expected 3`);
          // Only the third choice is ever clicked: it just swaps the menu. The first two POST.
          await items.filter({ hasText: /Marketing-studio video/ }).click();
          await page.getByRole("menuitem", { name: /Back/ }).waitFor({ timeout: STEP_MS }).catch(() => {});
          const texts = await page.getByRole("menu").getByRole("menuitem").allInnerTexts();
          if (!texts.some((t) => /Back/.test(t))) throw new Error("marketing-studio video type submenu did not open");
          const missing = VIDEO_TYPES.filter((t) => !texts.some((x) => x.includes(t)));
          if (missing.length) throw new Error(`marketing-studio submenu is missing video type(s): ${missing.join(", ")}`);
        },
      },
      {
        name: "'Viral next post idea' opens its dialog",
        async run(page) {
          await page.getByRole("button", { name: /Viral next post idea/ }).first().click({ timeout: STEP_MS }).catch(() => {});
          const dlg = page.getByRole("dialog", { name: "Viral next post idea" });
          if (!(await dlg.waitFor({ timeout: STEP_MS }).then(() => true, () => false))) throw new Error("the 'Viral next post idea' dialog did not open");
          await page.keyboard.press("Escape");
        },
      },
    ],
  },
  { path: "/stats", widgets: [] },
  { path: "/network", widgets: [] },
  {
    path: "/replies",
    widgets: [
      {
        name: "'Show answered' adds the answered cards right under the toggle",
        async run(page) {
          await page.getByRole("heading", { name: /To answer/ }).waitFor({ timeout: STEP_MS }).catch(() => {});
          const toggle = page.getByRole("button", { name: /^Show answered \(\d+\)/ });
          if (!(await toggle.count())) return "no thread with answered comments to expand";
          const n = Number((await toggle.innerText()).match(/\((\d+)\)/)[1]);
          // Found from the heading, not the toggle, so it stays valid if the toggle is re-created.
          const cards = page.getByRole("heading", { name: /To answer/ }).locator("xpath=ancestor::div[1]/following-sibling::ul[1]/li");
          const before = await cards.allInnerTexts();
          await toggle.click();
          await page.getByRole("button", { name: /^Hide answered/ }).waitFor({ timeout: STEP_MS }).catch(() => {});
          const after = await cards.allInnerTexts();
          if (after.length !== before.length + n) throw new Error(`'Show answered' should add ${n} answered cards, the list went from ${before.length} to ${after.length}`);
          // Inserted on top: the old cards must still be the tail, in order.
          if (after.slice(n).join("\n") !== before.join("\n")) throw new Error("the answered cards are not right under the toggle (they were added below the cards to answer)");
        },
      },
    ],
  },
  { path: "/settings", widgets: [] },
  // The channel tabs (app/lib/channelMeta.ts CHANNELS). `tab: true`: loaded when the home page's
  // top bar has a Channel switch; a switch without the tab is a FAIL, no switch at all (an app
  // older than the tabs) is a skip line.
  { path: "/facebook", tab: true, widgets: [] },
  { path: "/instagram", tab: true, widgets: [] },
  { path: "/reddit", tab: true, widgets: [] },
  { path: "/tiktok", tab: true, widgets: [] },
];

// POST /api/replies {action:"load"} is what the replies board fires by itself when no thread is stored.
const isKnownRead = (req) => {
  if (req.method() !== "POST" || new URL(req.url()).pathname !== "/api/replies") return false;
  try {
    return JSON.parse(req.postData() || "{}").action === "load";
  } catch {
    return false;
  }
};

async function main() {
  const host = new URL(BASE).host;
  try {
    await fetch(BASE, { signal: AbortSignal.timeout(5000) });
  } catch {
    console.error(`smoke: the app is not running at ${host} (start it with "npm run dev", or set SMOKE_BASE)`);
    process.exit(2);
  }

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    console.error(`smoke: cannot start Chromium (${e.message.split("\n")[0]}); try "npx playwright install chromium"`);
    process.exit(2);
  }
  // Fresh context: no cookies, no LinkedIn profile.
  // Service workers are blocked: their requests would bypass the route handler below.
  const context = await browser.newContext({ serviceWorkers: "block" });
  // Installed before any page exists, so it covers every page and frame this context ever opens.
  await context.route("**/*", (route) => {
    const req = route.request();
    const method = req.method();
    if (method === "GET" || method === "HEAD") return route.continue();
    const path = new URL(req.url()).pathname;
    if (isKnownRead(req)) console.log(`note: blocked ${method} ${path} (the replies board reads its own thread on load)`);
    else fail(`${method} ${path} was attempted by the page and aborted (the smoke test is read-only)`);
    return route.abort();
  });

  // The tabs of the home page's Channel switch, read on the first page: null when it has none.
  let tabs = null;
  for (const pg of PAGES) {
    if (pg.tab) {
      if (tabs === null) {
        skip(`${pg.path}: the home page has no Channel switch`);
        continue;
      }
      if (!tabs.includes(pg.path)) {
        fail(`${pg.path}: no tab for it in the top bar's Channel switch (tabs: ${tabs.join(", ") || "none"})`);
        continue;
      }
    }
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_MS);
    const problems = [];
    page.on("console", (m) => {
      // Chromium's own report of a request we aborted on purpose is not an app error.
      if (m.type() === "error" && !/net::ERR_FAILED/.test(m.text())) problems.push(`console error on ${pg.path}: ${m.text()}`);
    });
    page.on("pageerror", (e) => problems.push(`uncaught error on ${pg.path}: ${e.message}`));
    try {
      const res = await page.goto(BASE + pg.path, { waitUntil: "load", timeout: 8000 });
      if (!res || res.status() !== 200) problems.push(`${pg.path} answered ${res ? res.status() : "nothing"}, expected 200`);
      await page.waitForLoadState("networkidle", { timeout: STEP_MS }).catch(() => {});
    } catch (e) {
      problems.push(`${pg.path} did not load: ${e.message.split("\n")[0]}`);
    }
    if (pg.path === "/") {
      const links = page.locator('nav[aria-label="Channel"] a');
      if ((await links.count()) > 0) tabs = await links.evaluateAll((as) => as.map((a) => new URL(a.href).pathname));
    }
    for (const w of pg.widgets) {
      try {
        const r = await w.run(page);
        if (typeof r === "string") skip(`${w.name}: ${r}`);
        else ok();
      } catch (e) {
        fail(`${pg.path}: ${w.name}: ${e.message.split("\n")[0]}`);
      }
    }
    await page.waitForTimeout(200); // let a late console error land
    if (problems.length) problems.forEach(fail);
    else ok();
    await page.close();
  }
  await browser.close();

  if (failed) {
    console.log(`smoke: ${failed} failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`smoke: ${passed} checks passed`);
}

main().catch((e) => {
  console.error(`smoke: crashed: ${e.message}`);
  process.exit(2);
});
