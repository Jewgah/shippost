import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// SP-IGSLIDES: `npm run carousel -- <draft id> <option> --project <id>` builds another project's Instagram slides
// from that project's own draft folder (the one channelDir("instagram", <id>) gives), with that project's registry
// name and site where the main project's brand name and link go; nothing of the main project's brand is on them.
// An unknown or invalid project, or a draft missing from that project's folder, exits non-zero naming it and
// writes nothing. Without --project the build is today's, byte for byte (compared with the script of BASE). The
// slide PNGs of a project build are the ones the queue's carousel action finds for that project's items
// (shippost-brand cookie), never for another project's item of the same draft id.
// Everything is temp: HOME (its ~/.shippost/brands.json), the config, the drafts. Every build runs the real
// Playwright chromium from a throwaway copy of app/ (node_modules linked, never .next), so nothing runs inside
// the live app/ folder; skipped where that chromium is not installed.

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(APP, "..");
/** The commit before SP-IGSLIDES: its build-carousel.mjs is "today's build". */
const BASE = "e3fd6b3";
const D = "2026-12-13_101500";
const D3 = "2026-12-12_093000";
const MAIN = { name: "Acme Main Studio", site: "https://main-site.acme.example", landing: "https://main-landing.acme.example/start" };
/** The main project's own registry entry (its name and site differ from config.brand on purpose). */
const MAIN_LISTED = { name: "Acme Main Listing", site: "https://main-listing.acme.example" };
const KIDS = { id: "acme-kids", name: "Acme Kids", site: "https://kids.acme.example" };
/** A project with no siteUrl in the registry. */
const TOOLS = { id: "acme-tools", name: "Acme Tools", site: "" };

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
let logo: string;
const saved = { HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG };

// A real PNG (RGB, one colour).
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
/** A PNG file's [width, height] from its IHDR, or null when it is not a PNG. */
function pngDims(file: string): number[] | null {
  const b = fs.readFileSync(file);
  return b.length >= 24 && b[0] === 0x89 && b.toString("latin1", 12, 16) === "IHDR" ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
}
const sha = (f: string) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const host = (u: string) => u.replace(/^https?:\/\//, "");

function writeConfig(file: string, draftsDir: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      author: { name: "Tess Author" },
      brand: { name: MAIN.name, siteUrl: MAIN.site, landingUrl: MAIN.landing, logoPath: logo },
      output: { draftsDir },
      app: {},
    })
  );
}

/**
 * A draft whose option n has `opts[n]` paragraphs, every one carrying `word`. Pillar client-outcome and no first
 * comment, so the closing slide's link is the fallback: the landing link, then the site (lib/carousel.ts ctaFromOption).
 */
const draftMd = (word: string, opts: Record<number, number>) =>
  "# drafts\n\n" +
  Object.entries(opts)
    .map(
      ([n, c]) =>
        `## Option ${n} - client-outcome - ${word} slides ${n}   (9.0/10)\n**A. Company post**\n${Array.from(
          { length: c },
          (_, k) => `${word} point ${"abcdefgh"[k]} says one plain thing and nothing else.`
        ).join("\n\n")}\n\n_Why it works:_ test.\n`
    )
    .join("\n");
/** A draft file written an hour ago, so everything a build writes is newer. */
function put(dir: string, id: string, md: string) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.md`);
  fs.writeFileSync(f, md);
  const past = new Date(Date.now() - 3600_000);
  fs.utimesSync(f, past, past);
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

/** Every file and folder under `roots`: path -> size:mtime (a folder: "dir"). */
function snap(...roots: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) {
        out.set(f + path.sep, "dir");
        walk(f);
      } else {
        const s = fs.lstatSync(f);
        out.set(f, `${s.size}:${s.mtimeMs}`);
      }
    }
  };
  for (const r of roots) if (fs.existsSync(r)) walk(r);
  return out;
}
/** What changed between two snaps: "+f" created or rewritten, "-f" removed. */
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [f, v] of after) if (before.get(f) !== v) out.push(`+${f}`);
  for (const f of before.keys()) if (!after.has(f)) out.push(`-${f}`);
  return out.sort();
}
/** The files (not folders) created or rewritten between two snaps. */
const written = (before: Map<string, string>, after: Map<string, string>) =>
  changes(before, after)
    .filter((c) => c.startsWith("+") && !c.endsWith(path.sep))
    .map((c) => c.slice(1));
const slideNo = (f: string) => Number(/-(\d+)\.png$/.exec(f)?.[1] ?? NaN);
const inSlideOrder = (files: string[]) => [...files].sort((a, b) => slideNo(a) - slideNo(b) || a.localeCompare(b));
const real = (xs: unknown): unknown => (Array.isArray(xs) ? xs.map((x) => (typeof x === "string" && fs.existsSync(x) ? fs.realpathSync(x) : x)) : xs);

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igslides-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: MAIN_LISTED.name, kind: "portfolio", siteUrl: MAIN_LISTED.site },
        { id: KIDS.id, name: KIDS.name, kind: "product", siteUrl: KIDS.site },
        { id: TOOLS.id, name: TOOLS.name, kind: "product" },
      ],
    })
  );
  logo = path.join(tmp, "acme-main-logo.png");
  fs.writeFileSync(logo, pngBytes(8, 8, [10, 120, 200]));
  process.env.HOME = home;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!CHROMIUM)("IGSLIDES-BUILD npm run carousel --project builds that project's slides with its own name and site", () => {
  it(
    "the project's own Instagram draft, its registry name and site where the brand name and link go, nothing of the main project; a project with no site gets no main link either",
    () => {
      const root = path.join(tmp, "build");
      const dd = path.join(root, "drafts");
      const cfg = path.join(root, "config.json");
      writeConfig(cfg, dd);
      // The main project has a draft of the same id in both of its folders: a project build never takes it.
      put(dd, D, draftMd("Lighthouse", { 1: 3 }));
      put(path.join(dd, "instagram"), D, draftMd("Lighthouse", { 1: 3 }));
      put(path.join(dd, "brands", KIDS.id, "instagram"), D, draftMd("Pinwheel", { 1: 4 }));
      put(path.join(dd, "brands", TOOLS.id, "instagram"), D, draftMd("Anvil", { 1: 3 }));
      const app = currentApp();
      const watched = () => snap(dd, path.join(home, ".shippost"));

      for (const p of [
        { ...KIDS, word: "Pinwheel" },
        { ...TOOLS, word: "Anvil" },
      ]) {
        const before = watched();
        const r = build(app, cfg, [D, "1", "--project", p.id]);
        expect(r.status, `IGSLIDES-BUILD ${p.id}: the build exits 0: ${r.out}`).toBe(0);
        const files = written(before, watched());
        const html = files.filter((f) => f.endsWith(".html"));
        const pngs = files.filter((f) => f.endsWith(".png"));
        expect(html.length, `IGSLIDES-BUILD ${p.id}: the build leaves its slides' HTML source beside them (wrote: ${files.join(", ")})`).toBeGreaterThan(0);
        expect(pngs.length, `IGSLIDES-BUILD ${p.id}: one PNG per slide (wrote: ${files.join(", ")})`).toBeGreaterThanOrEqual(3);
        for (const f of pngs) expect(pngDims(f), `IGSLIDES-BUILD ${p.id}: ${path.basename(f)} is a 1080x1350 slide`).toEqual([1080, 1350]);
        for (const f of html) {
          const h = fs.readFileSync(f, "utf8");
          expect(h.includes(p.word), `IGSLIDES-BUILD ${p.id}: the slides are built from its own Instagram draft (${f})`).toBe(true);
          expect(h.includes(p.name), `IGSLIDES-BUILD ${p.id}: its registry name "${p.name}" is on the slides`).toBe(true);
          if (p.site) expect(h.includes(host(p.site)), `IGSLIDES-BUILD ${p.id}: its registry site ${p.site} is the slides' link`).toBe(true);
          for (const bad of [MAIN.name, host(MAIN.site), host(MAIN.landing), MAIN_LISTED.name, host(MAIN_LISTED.site), "Lighthouse", logo, path.basename(logo)]) {
            expect(h.includes(bad), `IGSLIDES-BUILD ${p.id}: nothing of the main project is on its slides, found "${bad}"`).toBe(false);
          }
        }
      }
    },
    150_000
  );
});

describe.skipIf(!CHROMIUM)("IGSLIDES-QUEUE a project's slides are its own items' carousel, never another project's", () => {
  it(
    "after a --project build, that project's item (cookie) gets exactly those PNGs; the main project's and a third project's item of the same draft id see none; a main build later does not cross over either way",
    async () => {
      const root = path.join(tmp, "queue");
      const dd = path.join(root, "drafts");
      const cfg = path.join(root, "config.json");
      writeConfig(cfg, dd);
      process.env.SHIPPOST_CONFIG = cfg;
      put(path.join(dd, "instagram"), D, draftMd("Lighthouse", { 1: 3 }));
      put(path.join(dd, "brands", KIDS.id, "instagram"), D, draftMd("Pinwheel", { 1: 4 }));
      put(path.join(dd, "brands", TOOLS.id, "instagram"), D, draftMd("Anvil", { 1: 3 }));

      const qdir = (brand?: string) => (brand ? path.join(dd, "brands", brand, "instagram", ".queue") : path.join(dd, "instagram", ".queue"));
      const itemFile = (id: string, brand?: string) => path.join(qdir(brand), `${id}.json`);
      const readIg = (id: string, brand?: string) => JSON.parse(fs.readFileSync(itemFile(id, brand), "utf8"));
      const writeIg = (id: string, brand?: string) => {
        fs.mkdirSync(qdir(brand), { recursive: true });
        fs.writeFileSync(
          itemFile(id, brand),
          JSON.stringify({ id, channel: "instagram", draft: D, option: 1, topic: "t", mode: "personal", text: "A post.", repost: "", status: "queued", createdAt: "2026-12-13T12:00:00Z" })
        );
      };
      writeIg("ig-main");
      writeIg("ig-kids", KIDS.id);
      writeIg("ig-tools", TOOLS.id);

      const route = () => import("@/app/api/queue/route");
      const ck = (brand?: string): Record<string, string> => (brand ? { cookie: `shippost-brand=${brand}` } : {});
      const carousel = async (id: string, brand?: string) =>
        (await route()).POST(
          new Request("http://localhost/api/queue", {
            method: "POST",
            headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...ck(brand) },
            body: JSON.stringify({ channel: "instagram", action: "carousel", id }),
          })
        );
      const slidesOn = async (id: string, brand?: string) => {
        const res = await (await route()).GET(new Request("http://localhost/api/queue?channel=instagram", { headers: ck(brand) }));
        const items = (await res.json()).items as { id: string; slides?: number }[];
        return items.find((i) => i.id === id)?.slides;
      };
      const refused = async (id: string, brand: string | undefined, label: string) => {
        const before = readIg(id, brand);
        const res = await carousel(id, brand);
        expect(res.status, `IGSLIDES-QUEUE ${label}: the carousel action is refused`).toBeGreaterThanOrEqual(400);
        expect(readIg(id, brand), `IGSLIDES-QUEUE ${label}: the item is unchanged`).toEqual(before);
      };
      const takes = async (id: string, brand: string | undefined, pngs: string[], label: string) => {
        const res = await carousel(id, brand);
        const answer = await res.json();
        expect(res.status, `IGSLIDES-QUEUE ${label}: the carousel action answered ${res.status}: ${answer.error ?? ""}`).toBe(200);
        expect(real(readIg(id, brand).asset), `IGSLIDES-QUEUE ${label}: the asset is exactly that build's slide PNGs, in slide order`).toEqual(real(inSlideOrder(pngs)));
      };

      const app = currentApp();
      const watched = () => snap(dd, path.join(home, ".shippost"));
      let before = watched();
      let r = build(app, cfg, [D, "1", "--project", KIDS.id]);
      expect(r.status, `IGSLIDES-QUEUE the ${KIDS.id} build exits 0: ${r.out}`).toBe(0);
      const kidsPngs = written(before, watched()).filter((f) => f.endsWith(".png"));
      expect(kidsPngs.length, `IGSLIDES-QUEUE the ${KIDS.id} build wrote its slide PNGs`).toBeGreaterThanOrEqual(3);

      // Same draft id, same option, other projects: none of acme-kids's slides.
      expect(await slidesOn("ig-main"), `IGSLIDES-QUEUE the main project's card shows no slide of ${KIDS.id}'s build of the same draft id`).toBe(0);
      await refused("ig-main", undefined, "main item, only the other project's slides built");
      expect(await slidesOn("ig-tools", TOOLS.id), `IGSLIDES-QUEUE ${TOOLS.id}'s card shows no slide of ${KIDS.id}'s build`).toBe(0);
      await refused("ig-tools", TOOLS.id, `${TOOLS.id} item, only ${KIDS.id}'s slides built`);

      // The project's own card, through its cookie: exactly as for the main project.
      expect(await slidesOn("ig-kids", KIDS.id), `IGSLIDES-QUEUE ${KIDS.id}'s card counts the slides its build wrote`).toBe(kidsPngs.length);
      await takes("ig-kids", KIDS.id, kidsPngs, `${KIDS.id} item after its build`);

      // A main build of the same draft and option: its own PNGs, none of the project's, the project's untouched.
      const kidsBytes = kidsPngs.map(sha);
      before = watched();
      r = build(app, cfg, [D, "1"]);
      expect(r.status, `IGSLIDES-QUEUE the main build exits 0: ${r.out}`).toBe(0);
      const mainPngs = written(before, watched()).filter((f) => f.endsWith(".png"));
      expect(mainPngs.length, "IGSLIDES-QUEUE the main build wrote its slide PNGs").toBeGreaterThanOrEqual(3);
      expect(
        mainPngs.filter((f) => kidsPngs.includes(f)),
        `IGSLIDES-QUEUE the main build never writes over ${KIDS.id}'s slide PNGs`
      ).toEqual([]);
      expect(kidsPngs.map((f) => (fs.existsSync(f) ? sha(f) : "(gone)")), `IGSLIDES-QUEUE ${KIDS.id}'s slide PNGs are untouched by the main build`).toEqual(kidsBytes);
      expect(await slidesOn("ig-main"), "IGSLIDES-QUEUE the main card counts the main build's slides").toBe(mainPngs.length);
      await takes("ig-main", undefined, mainPngs, "main item after the main build");
      await takes("ig-kids", KIDS.id, kidsPngs, `${KIDS.id} item after the main build`);
      expect(await slidesOn("ig-tools", TOOLS.id), `IGSLIDES-QUEUE ${TOOLS.id}'s card still shows no slide`).toBe(0);
    },
    150_000
  );
});

describe.skipIf(!CHROMIUM)("IGSLIDES-REFUSE a missing or bad project, or a draft missing from it, writes nothing; without --project the build is today's", () => {
  it(
    "unknown id, invalid id, draft only in the main project's folders: non-zero, named, nothing written; no --project: the same files and byte-identical HTML as the script of the commit before this task",
    () => {
      const root = path.join(tmp, "refuse");
      const dd = path.join(root, "drafts");
      const cfg = path.join(root, "config.json");
      /** The main project's drafts (one Instagram-only, one in the root as well) and the hero of D option 1. */
      const seed = (dir: string) => {
        put(path.join(dir, "instagram"), D, draftMd("Lighthouse", { 1: 3 }));
        put(dir, D3, draftMd("Harbor", { 2: 4 }));
        put(path.join(dir, "instagram"), D3, draftMd("Quay", { 2: 5 }));
        fs.mkdirSync(path.join(dir, ".visuals"), { recursive: true });
        fs.writeFileSync(path.join(dir, ".visuals", `${D}-o1.png`), pngBytes(6, 4, [180, 40, 90]));
      };
      writeConfig(cfg, dd);
      seed(dd);
      // acme-kids has D but not D3.
      put(path.join(dd, "brands", KIDS.id, "instagram"), D, draftMd("Pinwheel", { 1: 3 }));
      const app = currentApp();
      const watched = () => snap(dd, path.join(home, ".shippost"));

      const cases: { args: string[]; what: string; named: (out: string) => boolean; names: string }[] = [
        { args: [D, "1", "--project", "acme-nope"], what: "an unknown project id", named: (o) => o.includes("acme-nope"), names: "acme-nope" },
        {
          args: [D, "1", "--project", "../acme-kids"],
          what: "an invalid project id",
          named: (o) => o.includes("../acme-kids") || /\bproject\b/i.test(o) || /brand id/i.test(o),
          names: "the value or the word project",
        },
        { args: [D3, "2", "--project", KIDS.id], what: `a draft missing from ${KIDS.id}'s folder (the main project has it)`, named: (o) => o.includes(D3), names: D3 },
      ];
      for (const c of cases) {
        const before = watched();
        const r = build(app, cfg, c.args);
        expect(r.status !== 0 && r.status !== null, `IGSLIDES-REFUSE ${c.what} exits non-zero (exit ${r.status}): ${r.out}`).toBe(true);
        expect(c.named(r.out), `IGSLIDES-REFUSE ${c.what}: the output names ${c.names}: ${r.out}`).toBe(true);
        expect(changes(before, watched()), `IGSLIDES-REFUSE ${c.what} writes nothing`).toEqual([]);
      }

      // Positive control for "writes nothing", and the new side of the comparison: main builds with no --project.
      const rel = (dir: string, files: string[]) => files.map((f) => path.relative(dir, f)).sort();
      const mainBuild = (appDir: string, cfgFile: string, dir: string, args: string[], label: string) => {
        const before = snap(dir);
        const r = build(appDir, cfgFile, args);
        expect(r.status, `IGSLIDES-SAME ${label} exits 0: ${r.out}`).toBe(0);
        return rel(dir, written(before, snap(dir)));
      };
      const nowD = mainBuild(app, cfg, dd, [D, "1"], "the main build of the Instagram-only draft");
      expect(nowD.length, "IGSLIDES-SAME the watch sees what a build writes").toBeGreaterThan(0);
      const nowD3 = mainBuild(app, cfg, dd, [D3, "2"], "the main build of the root draft");

      if (spawnSync("git", ["-C", REPO, "cat-file", "-e", `${BASE}^{commit}`]).status !== 0) {
        console.warn(`IGSLIDES-SAME: ${BASE} is not in this clone (a shallow checkout), the byte comparison is skipped`);
        return;
      }
      // Today's build: the app/ tree of BASE. While the committed lib/ and styles/ are still BASE's (the gate, before
      // this task's commit) all of it is BASE's; once a later commit changes them, BASE's script runs on the current ones.
      const baseRoot = path.join(root, "base");
      const archive = spawnSync("git", ["-C", REPO, "archive", "--format=tar", BASE, "app"], { maxBuffer: 1 << 28 });
      expect(archive.status, `git archive ${BASE}: ${archive.stderr}`).toBe(0);
      fs.mkdirSync(baseRoot, { recursive: true });
      expect(spawnSync("tar", ["-x", "-C", baseRoot], { input: archive.stdout }).status, "the BASE tree is extracted").toBe(0);
      const baseApp = path.join(baseRoot, "app");
      if (spawnSync("git", ["-C", REPO, "diff", "--quiet", BASE, "HEAD", "--", "app/lib", "app/styles"]).status !== 0) {
        for (const d of ["lib", "styles"]) {
          fs.rmSync(path.join(baseApp, d), { recursive: true, force: true });
          fs.cpSync(path.join(APP, d), path.join(baseApp, d), { recursive: true });
        }
      }
      fs.symlinkSync(path.join(APP, "node_modules"), path.join(baseApp, "node_modules"));
      const bdd = path.join(root, "base-drafts");
      const bcfg = path.join(root, "base-config.json");
      writeConfig(bcfg, bdd);
      seed(bdd);
      put(path.join(bdd, "brands", KIDS.id, "instagram"), D, draftMd("Pinwheel", { 1: 3 }));
      const baseD = mainBuild(baseApp, bcfg, bdd, [D, "1"], `${BASE}'s build of the Instagram-only draft`);
      const baseD3 = mainBuild(baseApp, bcfg, bdd, [D3, "2"], `${BASE}'s build of the root draft`);

      for (const [now, base, label] of [
        [nowD, baseD, "the Instagram-only draft"],
        [nowD3, baseD3, "the root draft"],
      ] as const) {
        expect(now, `IGSLIDES-SAME without --project, ${label}: the build writes exactly the files today's build writes`).toEqual(base);
        const htmls = now.filter((f) => f.endsWith(".html"));
        expect(htmls.length, `IGSLIDES-SAME ${label}: the build writes its HTML`).toBeGreaterThan(0);
        for (const f of htmls) {
          expect(
            fs.readFileSync(path.join(dd, f)).equals(fs.readFileSync(path.join(bdd, f))),
            `IGSLIDES-SAME without --project, ${label}: ${f} is byte for byte today's`
          ).toBe(true);
        }
      }
    },
    170_000
  );
});
