import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { projectProfile } from "@/lib/ledger";
import { parseBrand } from "@/lib/brands";

// SP-IGSLIDES: `npm run carousel -- <draft> <option> --project <id>` builds another project's Instagram slides
// from that project's own draft, with its registry name and site, into its own folder, where the queue's
// carousel action looks for that project's items only. HOME, the config, the registry and the drafts are temp;
// projects "acme" (main), "acme-kids" and "acme-tools". The script always runs from a throwaway copy of app/
// (a refusal that regressed would start Playwright); the builds use the real Playwright chromium (skipped where
// that chromium is not installed).

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const D = "2026-12-14_101500";
const KIDS = "acme-kids";
const TOOLS = "acme-tools";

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
let drafts: string;
let cfgFile: string;
let logo: string;
const saved = { HOME: process.env.HOME, SHIPPOST_CONFIG: process.env.SHIPPOST_CONFIG };

// The main project's config brand and registry entry: none of it may reach another project's slides.
const MAIN = { name: "Acme Main Co", site: "https://main.acme.example", landing: "https://start.acme.example/landing" };
const MAIN_REG = { name: "Acme Registry Main", site: "https://registry-main.acme.example" };
const KIDS_REG = { name: "Acme Kids Club", site: "https://kids.acme.example" };

const para = (who: string, k: number) => `${who} paragraph ${k} says one plain thing about step ${k} and nothing else.`;
/** One option, pillar client-outcome with no first comment: the closing link is the fallback (landing, else site). */
const draftMd = (who: string) =>
  `# drafts\n\n## Option 1 - client-outcome - ${who} slides   (9.0/10)\n**A. Company post**\n${[1, 2, 3, 4].map((k) => para(who, k)).join("\n\n")}\n\n_Why it works:_ test.\n`;
const projectDir = (brand: string) => path.join(drafts, "brands", brand, "instagram");
const visuals = (brand?: string) => (brand ? path.join(projectDir(brand), ".visuals") : path.join(drafts, ".visuals"));
const queueDir = (brand?: string) => (brand ? path.join(projectDir(brand), ".queue") : path.join(drafts, "instagram", ".queue"));
const itemFile = (id: string, brand?: string) => path.join(queueDir(brand), `${id}.json`);
const rawIg = (id: string, brand?: string) => fs.readFileSync(itemFile(id, brand), "utf8");
function writeIg(id: string, brand?: string) {
  fs.mkdirSync(queueDir(brand), { recursive: true });
  fs.writeFileSync(
    itemFile(id, brand),
    JSON.stringify({ id, channel: "instagram", draft: D, option: 1, topic: "t", mode: "personal", text: "A post.", repost: "", status: "queued", createdAt: "2026-12-14T10:00:00Z" })
  );
}
function writeFile(file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
/** Every file and folder under `root`, with each file's bytes: what "writes nothing" is compared on. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        out[`${path.relative(root, f)}/`] = "dir";
        walk(f);
      } else out[path.relative(root, f)] = `${fs.statSync(f).mtimeMs}:${fs.readFileSync(f).toString("base64")}`;
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}
const pngs = (dir: string) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .map((f) => new RegExp(`^${D}-o1-(\\d+)\\.png$`).exec(f)?.[1])
        .filter((k): k is string => k !== undefined)
        .map(Number)
        .sort((a, b) => a - b)
        .map((k) => path.join(dir, `${D}-o1-${k}.png`))
    : [];
function pngDims(file: string): number[] | null {
  const b = fs.readFileSync(file);
  return b.length >= 24 && b[0] === 0x89 && b.toString("latin1", 12, 16) === "IHDR" ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
}

const route = () => import("@/app/api/queue/route");
const cookieOf = (brand?: string): Record<string, string> => (brand ? { cookie: `shippost-brand=${brand}` } : {});
async function slidesListed(id: string, brand?: string): Promise<number | undefined> {
  const res = await (await route()).GET(new Request("http://localhost/api/queue?channel=instagram", { headers: cookieOf(brand) }));
  return ((await res.json()).items as { id: string; slides?: number }[]).find((i) => i.id === id)?.slides;
}
const useSlides = async (id: string, brand?: string) =>
  (await route()).POST(
    new Request("http://localhost/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...cookieOf(brand) },
      body: JSON.stringify({ channel: "instagram", action: "carousel", id }),
    })
  );

const env = () => {
  const e: Record<string, string | undefined> = { ...process.env, HOME: home, SHIPPOST_CONFIG: cfgFile, PLAYWRIGHT_BROWSERS_PATH: BROWSERS || undefined };
  delete e.SHIPPOST_VISUALS_DIR;
  return e as NodeJS.ProcessEnv;
};
/** build-carousel.mjs in a throwaway copy of app/ (its node_modules linked), so nothing runs inside the live app/ folder. */
function scriptCopy(): string {
  const work = path.join(tmp, "carousel-copy");
  if (!fs.existsSync(work)) {
    fs.mkdirSync(path.join(work, "app"), { recursive: true });
    for (const e of fs.readdirSync(APP)) {
      if (["node_modules", ".next", "test", "tsconfig.tsbuildinfo"].includes(e) || e.endsWith(".log")) continue;
      fs.cpSync(path.join(APP, e), path.join(work, "app", e), { recursive: true });
    }
    fs.symlinkSync(path.join(APP, "node_modules"), path.join(work, "app", "node_modules"));
  }
  return path.join(work, "app", "scripts", "build-carousel.mjs");
}
const run = (script: string, args: string[]) => {
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, ...args], { cwd: tmp, env: env(), encoding: "utf8", timeout: 90_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-igslides-"));
  home = path.join(tmp, "home");
  drafts = path.join(tmp, "drafts");
  cfgFile = path.join(tmp, "config.json");
  logo = path.join(tmp, "acme-main-logo.png");
  fs.writeFileSync(logo, "logo");
  fs.writeFileSync(
    cfgFile,
    JSON.stringify({
      author: { name: "Pat Writer" },
      brand: { name: MAIN.name, siteUrl: MAIN.site, landingUrl: MAIN.landing, logoPath: logo },
      output: { draftsDir: drafts },
      app: {},
    })
  );
  writeFile(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "acme",
      brands: [
        { id: "acme", name: MAIN_REG.name, siteUrl: MAIN_REG.site },
        { id: KIDS, name: KIDS_REG.name, siteUrl: KIDS_REG.site, kind: "product" },
        { id: TOOLS, name: "Acme Tools", kind: "product" },
      ],
    })
  );
  process.env.HOME = home;
  process.env.SHIPPOST_CONFIG = cfgFile;
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(drafts, { recursive: true, force: true });
  // The main project has draft D as a LinkedIn draft and as an Instagram one; each other project its own.
  writeFile(path.join(drafts, `${D}.md`), draftMd("Main project"));
  writeFile(path.join(drafts, "instagram", `${D}.md`), draftMd("Main project"));
  writeFile(path.join(projectDir(KIDS), `${D}.md`), draftMd("Kids club"));
  writeFile(path.join(projectDir(TOOLS), `${D}.md`), draftMd("Tools shed"));
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("projectProfile, the registry read of npm run carousel --project", () => {
  it("gives a project's name and site exactly as lib/brands.ts parseBrand does, null when it is not listed", () => {
    const entries = [
      { id: "acme-kids", name: "  Acme Kids Club ", siteUrl: " https://kids.acme.example " },
      { id: "acme-blank", name: "   " },
      { id: "acme-long", name: "A".repeat(120), siteUrl: 42 },
      { id: "acme-none" },
    ];
    const text = JSON.stringify({ brands: [...entries, { id: "acme-kids", name: "Second entry of the id" }] });
    for (const e of entries) {
      const b = parseBrand(e)!;
      expect(projectProfile(text, e.id), e.id).toEqual({ id: b.id, name: b.name, siteUrl: b.siteUrl });
    }
    expect(projectProfile(text, "acme-kids")?.name, "the first entry of an id wins").toBe("Acme Kids Club");
    expect(projectProfile(text, "acme-nope")).toBeNull();
    expect(projectProfile(text, "../acme-kids")).toBeNull();
    expect(projectProfile(null, "acme-kids")).toBeNull();
    expect(projectProfile("{broken", "acme-kids")).toBeNull();
  });
});

describe("npm run carousel --project refuses, writing nothing", () => {
  it("an unknown id, an invalid id, no id, a slipped flag, or a draft the project does not have: exit 1, naming it, and nothing written", () => {
    const shippost = path.join(home, ".shippost");
    const cases: { args: string[]; says: string[] }[] = [
      { args: [D, "1", "--project", "acme-nope"], says: ["acme-nope"] },
      { args: [D, "1", "--project", `../${KIDS}`], says: [`../${KIDS}`, "project"] },
      { args: [D, "1", "--project"], says: ["project"] },
      { args: [D, "1", "--project", ""], says: ["project"] },
      // A slipped flag never falls back to the main build (the main project has draft D).
      { args: [D, "1", "--brand", KIDS], says: ["--brand"] },
      { args: [D, "1", `--project=${KIDS}`], says: [`--project=${KIDS}`] },
    ];
    // A draft id the main project has (root and instagram/) but acme-kids does not: never the main draft.
    const mainOnly = "2026-12-13_080000";
    writeFile(path.join(drafts, `${mainOnly}.md`), draftMd("Main project"));
    writeFile(path.join(drafts, "instagram", `${mainOnly}.md`), draftMd("Main project"));
    cases.push({ args: [mainOnly, "1", "--project", KIDS], says: [mainOnly, KIDS] });
    // A project removed from the registry whose drafts folder is still there: not a project any more.
    writeFile(path.join(projectDir("acme-gone"), `${D}.md`), draftMd("Gone project"));
    cases.push({ args: [D, "1", "--project", "acme-gone"], says: ["acme-gone", "brands.json"] });
    for (const c of cases) {
      const before = { drafts: tree(drafts), shippost: tree(shippost) };
      const r = run(scriptCopy(), c.args);
      expect(r.status, `${c.args.join(" ")} exits 1: ${r.out}`).toBe(1);
      for (const s of c.says) expect(r.out, `${c.args.join(" ")} names ${s}`).toContain(s);
      expect(tree(drafts), `${c.args.join(" ")} wrote nothing under the drafts`).toEqual(before.drafts);
      expect(tree(shippost), `${c.args.join(" ")} wrote nothing under ~/.shippost`).toEqual(before.shippost);
    }
  });
});

describe("the queue's carousel action finds a project's slides in that project's own folder only", () => {
  it("same draft id in three projects: each card gets its own project's slides, never another's", async () => {
    writeIg("ig-main");
    writeIg("ig-kids", KIDS);
    writeIg("ig-tools", TOOLS);
    const kids = Array.from({ length: 4 }, (_, k) => {
      const f = path.join(visuals(KIDS), `${D}-o1-${k + 1}.png`);
      writeFile(f, `kids ${k + 1}`);
      return f;
    });

    expect(await slidesListed("ig-kids", KIDS), "acme-kids's card counts its own 4 slides").toBe(4);
    expect(await slidesListed("ig-main"), "the main card does not see acme-kids's slides").toBe(0);
    expect(await slidesListed("ig-tools", TOOLS), "acme-tools's card does not see acme-kids's slides").toBe(0);
    for (const [id, brand] of [["ig-main", undefined], ["ig-tools", TOOLS]] as const) {
      const before = rawIg(id, brand);
      const res = await useSlides(id, brand);
      expect(res.status, `${id}: no slides of its own, refused`).toBe(409);
      if (brand) expect((await res.json()).error, "the refusal's build hint names the project").toContain(`--project ${brand}`);
      expect(rawIg(id, brand), `${id}: item file unchanged`).toBe(before);
    }
    let res = await useSlides("ig-kids", KIDS);
    expect(res.status).toBe(200);
    expect(JSON.parse(rawIg("ig-kids", KIDS)).asset, "acme-kids's asset is its own slides, in slide order").toEqual(kids);

    // The main project's slides of the same draft and option: the main card gets them, the others do not.
    const main = Array.from({ length: 3 }, (_, k) => {
      const f = path.join(visuals(), `${D}-o1-${k + 1}.png`);
      writeFile(f, `main ${k + 1}`);
      return f;
    });
    expect(await slidesListed("ig-main")).toBe(3);
    expect(await slidesListed("ig-tools", TOOLS), "acme-tools still sees no slides").toBe(0);
    res = await useSlides("ig-main");
    expect(res.status).toBe(200);
    expect(JSON.parse(rawIg("ig-main")).asset, "the main asset is the main slides only").toEqual(main);
    expect(JSON.parse(rawIg("ig-kids", KIDS)).asset, "acme-kids keeps its own").toEqual(kids);
    writeIg("ig-kids-2", KIDS);
    expect(await slidesListed("ig-kids-2", KIDS), "a new acme-kids card still counts only its own 4").toBe(4);
  });
});

describe.skipIf(!CHROMIUM)("npm run carousel --project builds with the project's own name and site (real chromium)", () => {
  it(
    "acme-kids's slides carry its registry name and site, nothing of the main project, land where its queue finds them; the main build stays apart",
    async () => {
      const script = scriptCopy();
      const html = (dir: string) => fs.readFileSync(path.join(dir, `${D}-o1.slides.html`), "utf8");
      const forbidden = [MAIN.name, MAIN.site.replace(/^https?:\/\//, ""), MAIN.landing.replace(/^https?:\/\//, ""), logo, path.basename(logo), MAIN_REG.name, MAIN_REG.site.replace(/^https?:\/\//, ""), "Main project"];

      let r = run(script, [D, "1", "--project", KIDS]);
      expect(r.status, `the acme-kids build exits 0: ${r.out}`).toBe(0);
      const kidsHtml = html(visuals(KIDS));
      expect(kidsHtml, "its registry name").toContain(KIDS_REG.name);
      expect(kidsHtml, "its own draft's text").toContain("Kids club paragraph");
      expect(kidsHtml, "no first-comment text: the closing line is More at its registry site host, shown once").toContain(
        `More at ${KIDS_REG.site.replace(/^https?:\/\//, "").replace(/\/+$/, "")}</p>`
      );
      expect(kidsHtml, "no link line repeating that host").not.toContain('class="ctaUrl"');
      expect(kidsHtml, "the author's name never signs a project's deck").not.toContain("Pat Writer");
      for (const f of forbidden) expect(kidsHtml, `acme-kids's slides never carry "${f}"`).not.toContain(f);
      const kidsPngs = pngs(visuals(KIDS));
      expect(kidsPngs.length, "hook, 3 points, the ask").toBe(5);
      for (const f of kidsPngs) expect(pngDims(f), `${path.basename(f)} is 1080x1350`).toEqual([1080, 1350]);
      expect(pngs(visuals()), "nothing in the main project's folder").toEqual([]);

      // The queue: acme-kids's card finds them, the main and acme-tools cards do not.
      writeIg("ig-kids", KIDS);
      writeIg("ig-main");
      writeIg("ig-tools", TOOLS);
      expect(await slidesListed("ig-kids", KIDS)).toBe(5);
      expect(await slidesListed("ig-main")).toBe(0);
      expect(await slidesListed("ig-tools", TOOLS)).toBe(0);
      expect((await useSlides("ig-kids", KIDS)).status).toBe(200);
      expect(JSON.parse(rawIg("ig-kids", KIDS)).asset).toEqual(kidsPngs);

      // A project with no site: no link at all, the main project's neither.
      r = run(script, [D, "1", "--project", TOOLS]);
      expect(r.status, `the acme-tools build exits 0: ${r.out}`).toBe(0);
      const toolsHtml = html(visuals(TOOLS));
      expect(toolsHtml).toContain("Acme Tools");
      expect(toolsHtml, "no site: no closing link").not.toContain('class="ctaUrl"');
      for (const f of [...forbidden, KIDS_REG.name]) expect(toolsHtml, `acme-tools's slides never carry "${f}"`).not.toContain(f);

      // The main build, no --project: its own folder, its config brand (the positive control of the lists above).
      const kidsBytes = kidsPngs.map((f) => fs.readFileSync(f));
      r = run(script, [D, "1"]);
      expect(r.status, `the main build exits 0: ${r.out}`).toBe(0);
      const mainHtml = html(visuals());
      expect(mainHtml).toContain(MAIN.name);
      expect(mainHtml, "client-outcome: the main build's landing link").toContain(MAIN.landing.replace(/^https?:\/\//, ""));
      expect(mainHtml).toContain("Main project paragraph");
      expect(pngs(visuals()).length).toBe(5);
      expect(kidsPngs.map((f) => fs.readFileSync(f)), "acme-kids's PNG bytes untouched by the main build").toEqual(kidsBytes);
      expect(await slidesListed("ig-main")).toBe(5);
      expect((await useSlides("ig-main")).status).toBe(200);
      expect(JSON.parse(rawIg("ig-main")).asset, "the main card gets the main PNGs only").toEqual(pngs(visuals()));
      expect(JSON.parse(rawIg("ig-kids", KIDS)).asset).toEqual(kidsPngs);
      expect((await useSlides("ig-tools", TOOLS)).status).toBe(200);
      expect(JSON.parse(rawIg("ig-tools", TOOLS)).asset, "acme-tools's card gets its own build's PNGs").toEqual(pngs(visuals(TOOLS)));
    },
    120_000
  );
});
