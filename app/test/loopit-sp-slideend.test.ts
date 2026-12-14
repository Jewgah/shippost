import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// SP-SLIDEEND: the Instagram slides of a project other than the main one (`npm run carousel -- <draft> <N> --project
// <id>`) close with that project's own name and "More at <its site>". The closing slide's footer carries the project's
// registry name, never config.json author.name. An option whose first comment gives no text closes on "More at <the
// project's site host>" (https:// and a trailing slash dropped), with no link line under it when that line would only
// repeat the same host; a project with no site closes on "More from <project name>" and no link line. A first comment
// that has text keeps it as the closing line, as today. Without --project (or with the main project's id) every slide
// is byte for byte the HTML of BASE's build.
// Everything is temp: HOME (its ~/.shippost/brands.json), the config, the drafts. Every build runs the real Playwright
// chromium from a throwaway copy of app/ (node_modules linked, never .next), so nothing runs inside the live app/
// folder; skipped where that chromium is not installed.

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(APP, "..");
/** The commit before SP-SLIDEEND: its app/ tree is "today's build". */
const BASE = "5ff08e1";
const D = "2026-12-14_101500";
const AUTHOR = "Tess Author";
const MAIN = { name: "Acme Main Studio", site: "https://main-site.acme.example", landing: "https://main-landing.acme.example/start" };
/** Its registry site carries a trailing slash on purpose: the closing line drops it. */
const KIDS = { id: "acme-kids", name: "Acme Kids", site: "https://kids.acme.example/", host: "kids.acme.example" };
/** A project with no siteUrl in the registry. */
const TOOLS = { id: "acme-tools", name: "Acme Tools" };
/** A first comment that is only a link, on another host than the project's site. */
const ELSEWHERE = "https://shop.acme.example/kids";
const KIT_LINE = "Grab the kit here";

const CHROMIUM = (() => {
  try {
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();
/** The folder holding Playwright's browsers, read with the real HOME (the tests switch HOME to a temp one). */
const BROWSERS = (() => {
  try {
    const parts = chromium.executablePath().split(path.sep);
    const i = parts.findIndex((s) => /^chromium-\d+$/.test(s));
    return i > 0 ? parts.slice(0, i).join(path.sep) : "";
  } catch {
    return "";
  }
})();

let tmp: string;
let home: string;
const saved = { HOME: process.env.HOME };

// A real PNG (RGB, one colour), for the main project's hero.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function pngBytes(w: number, h: number, rgb: [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + w * 3);
  for (let i = 0; i < w; i++) row.set(rgb, 1 + i * 3);
  const raw = Buffer.alloc(row.length * h);
  for (let y = 0; y < h; y++) row.copy(raw, y * row.length);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

function writeConfig(file: string, draftsDir: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      author: { name: AUTHOR },
      brand: { name: MAIN.name, siteUrl: MAIN.site, landingUrl: MAIN.landing },
      output: { draftsDir },
      app: {},
    })
  );
}

/**
 * A draft of three-paragraph options, every paragraph carrying `word`. `comments[n]` is option n's first comment,
 * null for none (pillar client-outcome, so the link is then the fallback of lib/carousel.ts ctaFromOption).
 */
const draftMd = (word: string, comments: Record<number, string | null>) =>
  "# drafts\n\n" +
  Object.entries(comments)
    .map(
      ([n, c]) =>
        `## Option ${n} - client-outcome - ${word} slides ${n}   (9.0/10)\n**A. Company post**\n${["a", "b", "c"]
          .map((k) => `${word} point ${k} says one plain thing and nothing else.`)
          .join("\n\n")}\n\n${c === null ? "" : `**C. First comment**\n${c}\n\n`}_Why it works:_ test.\n`
    )
    .join("\n");
function put(dir: string, id: string, md: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.md`), md);
}
/** The main project's draft (Instagram-only) and the hero of its option 1, in the drafts dir `dd`. */
function seedMain(dd: string) {
  put(path.join(dd, "instagram"), D, draftMd("Lighthouse", { 1: null, 2: "https://shop.acme.example/main", 3: `${KIT_LINE}: ${MAIN.site}/kit` }));
  fs.mkdirSync(path.join(dd, ".visuals"), { recursive: true });
  fs.writeFileSync(path.join(dd, ".visuals", `${D}-o1.png`), pngBytes(6, 4, [180, 40, 90]));
}

/** A throwaway copy of an app/ tree (node_modules linked to the live one, never .next). */
function copyApp(from: string, to: string): string {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from)) {
    if (["node_modules", ".next", "test", "tsconfig.tsbuildinfo"].includes(e) || e.endsWith(".log")) continue;
    fs.cpSync(path.join(from, e), path.join(to, e), { recursive: true });
  }
  fs.symlinkSync(path.join(APP, "node_modules"), path.join(to, "node_modules"));
  return to;
}
let nowApp = "";
/** The live app/ as it is now (this task's code), copied once per run. */
function currentApp(): string {
  if (!nowApp) nowApp = copyApp(APP, path.join(tmp, "now", "app"));
  return nowApp;
}

/** `npm run carousel -- ...args` of the app copy `app`, with the temp HOME and the config `cfg`. */
function build(app: string, cfg: string, args: string[]): { status: number | null; out: string } {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, SHIPPOST_CONFIG: cfg, PLAYWRIGHT_BROWSERS_PATH: BROWSERS || undefined };
  delete env.SHIPPOST_VISUALS_DIR;
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(app, "scripts", "build-carousel.mjs"), ...args], {
    cwd: path.dirname(app),
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: 90_000,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let dd = "";
let cfg = "";
const decks = new Map<string, string>();
/** The slides' HTML of `--project <id>` option `option`, built once per run. */
function projectDeck(id: string, option: number): string {
  const key = `${id}:${option}`;
  const had = decks.get(key);
  if (had !== undefined) return had;
  const r = build(currentApp(), cfg, [D, String(option), "--project", id]);
  expect(r.status, `the --project ${id} build of option ${option} exits 0: ${r.out}`).toBe(0);
  const f = path.join(dd, "brands", id, "instagram", ".visuals", `${D}-o${option}.slides.html`);
  expect(fs.existsSync(f), `the --project ${id} build of option ${option} writes ${f}`).toBe(true);
  const html = fs.readFileSync(f, "utf8");
  decks.set(key, html);
  return html;
}

/** Markup to the words a reader sees (tags out, entities decoded, whitespace collapsed). */
const words = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
/** The deck's last slide (the closing one): all its words, and its footer's words (null when it has none). */
function closing(html: string): { text: string; foot: string | null } {
  const parts = html.split(/<section\b/);
  const last = parts[parts.length - 1];
  const inner = last.slice(0, Math.max(0, last.indexOf("</section>")));
  const foot = /<(\w+)\b[^>]*\bclass="[^"]*\bfoot\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/.exec(inner);
  return { text: words(`<x${inner}`), foot: foot ? words(foot[2]) : null };
}
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const moreAt = (host: string) => new RegExp(`More at ${host.replace(/[.]/g, "\\.")}(?![\\w/])`);

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-slideend-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Acme Main Listing", kind: "portfolio", siteUrl: "https://main-listing.acme.example" },
        { id: KIDS.id, name: KIDS.name, kind: "product", siteUrl: KIDS.site },
        { id: TOOLS.id, name: TOOLS.name, kind: "product" },
      ],
    })
  );
  process.env.HOME = home;
  dd = path.join(tmp, "drafts");
  cfg = path.join(tmp, "config.json");
  writeConfig(cfg, dd);
  seedMain(dd);
  put(path.join(dd, "brands", KIDS.id, "instagram"), D, draftMd("Pinwheel", { 1: null, 2: ELSEWHERE, 3: `${KIT_LINE}: ${KIDS.site}kit` }));
  put(path.join(dd, "brands", TOOLS.id, "instagram"), D, draftMd("Anvil", { 1: null }));
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!CHROMIUM)("SP-SLIDEEND a project's Instagram deck closes on its own name and site", () => {
  it(
    "SLIDEEND-SIGN the closing slide of a --project build is signed by the project, with or without a first comment, with or without a site",
    () => {
      for (const [id, name, option] of [
        [KIDS.id, KIDS.name, 1],
        [KIDS.id, KIDS.name, 3],
        [TOOLS.id, TOOLS.name, 1],
      ] as const) {
        const c = closing(projectDeck(id, option));
        expect(c.text.includes(AUTHOR), `SLIDEEND-SIGN ${id} option ${option}: the closing slide never shows config.json author.name ${AUTHOR} (closing slide: ${c.text})`).toBe(
          false
        );
        expect(c.foot, `SLIDEEND-SIGN ${id} option ${option}: the closing slide keeps a footer (closing slide: ${c.text})`).not.toBeNull();
        expect(c.foot ?? "", `SLIDEEND-SIGN ${id} option ${option}: the closing slide's footer shows the registry name ${name}`).toContain(name);
      }
    },
    150_000
  );

  it(
    "SLIDEEND-CLOSE no first-comment text closes on More at the site host (no repeated link line), no site on More from the name, a comment's own text stays",
    () => {
      // No first comment: the link would be the project's own site, so it is said once, in the closing line.
      let c = closing(projectDeck(KIDS.id, 1));
      expect(moreAt(KIDS.host).test(c.text), `SLIDEEND-CLOSE ${KIDS.id} option 1, no first comment: the closing line reads More at ${KIDS.host} (closing slide: ${c.text})`).toBe(
        true
      );
      expect(count(c.text, KIDS.host), `SLIDEEND-CLOSE ${KIDS.id} option 1: the site host is shown once, no link line repeating it (closing slide: ${c.text})`).toBe(1);
      expect(c.text, `SLIDEEND-CLOSE ${KIDS.id} option 1: not today's generic line`).not.toContain("More of what I build");

      // A first comment that is only a link, elsewhere: the closing line is still the site's, and that other link stays.
      c = closing(projectDeck(KIDS.id, 2));
      expect(moreAt(KIDS.host).test(c.text), `SLIDEEND-CLOSE ${KIDS.id} option 2, a link-only first comment: the closing line reads More at ${KIDS.host} (closing slide: ${c.text})`).toBe(
        true
      );
      expect(c.text, `SLIDEEND-CLOSE ${KIDS.id} option 2: the comment's link to another host is still shown under it`).toContain(ELSEWHERE.replace(/^https:\/\//, ""));
      expect(count(c.text, KIDS.host), `SLIDEEND-CLOSE ${KIDS.id} option 2: the site host is shown once (closing slide: ${c.text})`).toBe(1);

      // A first comment with text: that text is the closing line, as today, with its link.
      c = closing(projectDeck(KIDS.id, 3));
      expect(c.text, `SLIDEEND-CLOSE ${KIDS.id} option 3: the first comment's own text is the closing line`).toContain(KIT_LINE);
      expect(c.text, `SLIDEEND-CLOSE ${KIDS.id} option 3: its link stays`).toContain(`${KIDS.host}/kit`);
      for (const bad of ["More at", "More from", "More of what I build"]) {
        expect(c.text, `SLIDEEND-CLOSE ${KIDS.id} option 3: a first comment with text is not replaced by ${bad}`).not.toContain(bad);
      }

      // No site: More from <name>, and no link line at all.
      c = closing(projectDeck(TOOLS.id, 1));
      expect(/More from Acme Tools(?![\w])/.test(c.text), `SLIDEEND-CLOSE ${TOOLS.id} option 1, no site: the closing line reads More from ${TOOLS.name} (closing slide: ${c.text})`).toBe(
        true
      );
      expect(/https?:|acme\.example/.test(c.text), `SLIDEEND-CLOSE ${TOOLS.id} option 1: no link line (closing slide: ${c.text})`).toBe(false);
    },
    150_000
  );

  it(
    "SLIDEEND-MAIN without --project, or with the main project's id, every slide is byte for byte the HTML of the commit before this task",
    () => {
      const relevant = ["app/lib", "app/styles", "app/scripts"];
      if (spawnSync("git", ["-C", REPO, "cat-file", "-e", `${BASE}^{commit}`]).status !== 0) {
        console.warn(`SLIDEEND-MAIN: ${BASE} is not in this clone (a shallow checkout), the byte comparison is skipped`);
        return;
      }
      if (spawnSync("git", ["-C", REPO, "diff", "--quiet", BASE, "HEAD", "--", ...relevant]).status !== 0) {
        // Past this task's own commit the main slides may change on purpose: the comparison is this task's gate.
        console.warn(`SLIDEEND-MAIN: HEAD's ${relevant.join(", ")} differ from ${BASE}, the byte comparison is skipped`);
        return;
      }
      const htmlOf = (dir: string, option: number) => fs.readFileSync(path.join(dir, ".visuals", `${D}-o${option}.slides.html`));
      const mainBuild = (app: string, config: string, dir: string, args: string[], label: string) => {
        const r = build(app, config, args);
        expect(r.status, `SLIDEEND-MAIN ${label} exits 0: ${r.out}`).toBe(0);
        return htmlOf(dir, Number(args[1]));
      };

      const archive = spawnSync("git", ["-C", REPO, "archive", "--format=tar", BASE, "app"], { maxBuffer: 1 << 28 });
      expect(archive.status, `git archive ${BASE}: ${archive.stderr}`).toBe(0);
      const baseRoot = path.join(tmp, "base");
      fs.mkdirSync(baseRoot, { recursive: true });
      expect(spawnSync("tar", ["-x", "-C", baseRoot], { input: archive.stdout }).status, "the BASE tree is extracted").toBe(0);
      const baseApp = path.join(baseRoot, "app");
      fs.symlinkSync(path.join(APP, "node_modules"), path.join(baseApp, "node_modules"));
      const bdd = path.join(tmp, "base-drafts");
      const bcfg = path.join(tmp, "base-config.json");
      writeConfig(bcfg, bdd);
      seedMain(bdd);

      for (const option of [1, 2, 3]) {
        const base = mainBuild(baseApp, bcfg, bdd, [D, String(option)], `${BASE}'s build of option ${option}`);
        const now = mainBuild(currentApp(), cfg, dd, [D, String(option)], `the build of option ${option}`);
        expect(base.toString("utf8").includes(AUTHOR), `SLIDEEND-MAIN option ${option}: today's main deck is signed ${AUTHOR} (control)`).toBe(true);
        expect(now.equals(base), `SLIDEEND-MAIN without --project, option ${option}: the slides' HTML is byte for byte ${BASE}'s`).toBe(true);
      }
      const viaId = mainBuild(currentApp(), cfg, dd, [D, "1", "--project", "main"], "the --project main build of option 1");
      expect(viaId.equals(htmlOf(bdd, 1)), `SLIDEEND-MAIN --project main, option 1: the slides' HTML is byte for byte ${BASE}'s plain build`).toBe(true);
    },
    170_000
  );
});
