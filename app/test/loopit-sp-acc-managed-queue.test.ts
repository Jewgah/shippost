import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-ACC): a project with `managedBy` set ("father") is tracked but never
// posted from here. Every queue action for it (add, approve, trigger) on every queue route is refused
// with a message naming who manages it, and nothing is written or spawned. The positive control: the
// same calls for an unmanaged product project still work. HOME and the drafts dir are temp folders.

const spawned: string[] = [];
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as typeof import("node:child_process");
  const spawn = vi.fn((_cmd: string, args: string[]) => {
    spawned.push(JSON.stringify(args));
    return { unref() {}, on() { return this; } };
  });
  return { ...actual, spawn, default: { ...(actual as unknown as { default: object }).default, spawn } };
});

const DRAFT = "2026-12-10_120000";
const md = (topic: string) => `# drafts

## Option 1 - build-in-public - ${topic}   (9.0/10)
**A. Company post**
A post about ${topic}.

_Why it works:_ test.
`;

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const ACME = "acme";
const DAD = "dadco";
const as = (brand: string) => ({ cookie: `shippost-brand=${brand}` });

const req = (url: string, body: unknown, headers: Record<string, string>) =>
  new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body),
  });
const queueRoute = () => import("@/app/api/queue/route");
const xRoute = () => import("@/app/api/x-queue/route");
const liRoute = () => import("@/app/api/linkedin/route");
const queueDir = (c: string, brand: string) => path.join(tmp, "brands", brand, c, ".queue");
const files = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const add = async (c: string, brand: string) =>
  (await queueRoute()).POST(req("/api/queue", { channel: c, date: DRAFT, option: 1, text: "A post." }, as(brand)));

function registry(dadManaged: boolean) {
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({
      default: "main",
      brands: [
        { id: "main", name: "Main" },
        { id: ACME, name: "Acme", kind: "product" },
        { id: DAD, name: "Dad Co", kind: "product", ...(dadManaged ? { managedBy: "father" } : {}) },
      ],
    })
  );
}

async function refusedNamingManager(res: Response, what: string) {
  expect(res.status, `${what}: a managed project's queue action must be refused`).toBeGreaterThanOrEqual(400);
  expect(res.status, `${what}: refused, not a server error`).toBeLessThan(500);
  const j = (await res.json()) as { error?: string };
  expect(j.error ?? "", `${what}: the refusal must name who manages the project`).toMatch(/father/);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-acc-managed-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.HOME = home;
  for (const brand of [ACME, DAD])
    for (const c of ["facebook", "reddit"]) {
      fs.mkdirSync(path.join(tmp, "brands", brand, c), { recursive: true });
      fs.writeFileSync(path.join(tmp, "brands", brand, c, `${DRAFT}.md`), md(`${brand} ${c} topic`));
    }
  fs.mkdirSync(path.join(tmp, "x"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "x", `${DRAFT}.md`), md("x topic"));
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), md("linkedin topic"));
});
afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(path.join(tmp, "brands", ACME), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "brands", DAD, "facebook", ".queue"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "brands", DAD, "reddit", ".queue"), { recursive: true, force: true });
  for (const c of ["facebook", "reddit"]) {
    fs.mkdirSync(path.join(tmp, "brands", ACME, c), { recursive: true });
    fs.writeFileSync(path.join(tmp, "brands", ACME, c, `${DRAFT}.md`), md(`acme ${c} topic`));
  }
  registry(true);
});

describe("SP-ACC managedBy: tracked, never posted from here", () => {
  it("refuses adding to any queue for a managed project, naming the manager, while an unmanaged project still adds", async () => {
    const ok = await add("facebook", ACME);
    expect(ok.status, "positive control: an unmanaged project still adds").toBe(200);
    expect(files(queueDir("facebook", ACME))).toHaveLength(1);

    await refusedNamingManager(await add("facebook", DAD), "facebook add");
    await refusedNamingManager(await add("reddit", DAD), "reddit add");
    expect(files(queueDir("facebook", DAD)), "nothing queued for the managed project").toHaveLength(0);
    expect(files(queueDir("reddit", DAD)), "nothing queued for the managed project").toHaveLength(0);

    await refusedNamingManager(await (await xRoute()).POST(req("/api/x-queue", { date: DRAFT, option: 1, text: "A post." }, as(DAD))), "x add");
    await refusedNamingManager(
      await (await liRoute()).POST(req("/api/linkedin", { date: DRAFT, option: 1, mode: "personal", text: "A post." }, as(DAD))),
      "linkedin add"
    );
    expect(spawned, "nothing starts for a managed project").toEqual([]);
  });

  it("refuses approve and trigger on an item queued before the project became managed, leaving it as it was", async () => {
    registry(false);
    const added = await add("facebook", DAD);
    expect(added.status, "before managedBy is set the project adds like any other").toBe(200);
    const { item } = (await added.json()) as { item: { id: string } };
    const file = path.join(queueDir("facebook", DAD), `${item.id}.json`);
    const before = fs.readFileSync(file, "utf8");

    registry(true);
    const { POST } = await queueRoute();
    await refusedNamingManager(await POST(req("/api/queue", { channel: "facebook", action: "approve", id: item.id }, as(DAD))), "approve");
    await refusedNamingManager(await POST(req("/api/queue", { channel: "facebook", action: "trigger", id: item.id }, as(DAD))), "trigger");
    expect(fs.readFileSync(file, "utf8"), "the managed project's item is untouched").toBe(before);

    // Positive control: the same approve on an unmanaged project goes through.
    const { item: acmeItem } = (await (await add("facebook", ACME)).json()) as { item: { id: string } };
    const appr = await POST(req("/api/queue", { channel: "facebook", action: "approve", id: acmeItem.id }, as(ACME)));
    expect(appr.status, "positive control: approving an unmanaged project's item works").toBe(200);
    expect(spawned).toEqual([]);
  });
});
