import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Acceptance check (loopit SP-PLAN): once a social of a project is marked not planned (PATCH
// /api/brands {id, channel, planned: false}), the queue routes refuse to add a post on it or to
// approve one queued before, with an error that says "not planned"; nothing is written. The same
// project's planned socials still add and approve (positive control), and {planned: true} lets the
// queued item be approved again. The main project's X queue (/api/x-queue) refuses the same way.
// HOME and the drafts dir are temp folders.

const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const stub = () => () => fakeChild();
  const over = { spawn: stub(), fork: stub(), exec: stub(), execFile: stub(), execSync: stub(), spawnSync: stub(), execFileSync: stub() };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

type Handler = (req: Request) => Promise<Response>;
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
const as = (brand?: string): Record<string, string> => (brand ? { cookie: `shippost-brand=${brand}` } : {});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body),
  });
const queueRoute = () => import("@/app/api/queue/route");
const xRoute = () => import("@/app/api/x-queue/route");
const brandsRoute = async () => (await import(/* @vite-ignore */ "@/app/api/brands/route")) as { PATCH: Handler };

const queueDir = (c: string) => path.join(tmp, "brands", ACME, c, ".queue");
const xQueueDir = () => path.join(tmp, "x", ".queue");
const files = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : []);
const add = async (c: string) => (await queueRoute()).POST(post("/api/queue", { channel: c, date: DRAFT, option: 1, text: "A post." }, as(ACME)));
const approve = async (c: string, id: string) => (await queueRoute()).POST(post("/api/queue", { channel: c, action: "approve", id }, as(ACME)));
const addX = async () => (await xRoute()).POST(post("/api/x-queue", { date: DRAFT, option: 1, text: "A post." }));

async function plan(id: string, channel: string, planned: boolean) {
  const { PATCH } = await brandsRoute();
  const r = await PATCH(
    new Request("http://localhost:3030/api/brands", {
      method: "PATCH",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ id, channel, planned }),
    })
  );
  expect(r.status, `SPPLAN-SEED: PATCH /api/brands {id: ${id}, channel: ${channel}, planned: ${planned}} must answer 200 (${await r.clone().text()})`).toBe(200);
}

async function refusedNotPlanned(res: Response, what: string) {
  expect(res.status, `SPPLAN-QUEUE: ${what} on a not-planned social must be refused`).toBeGreaterThanOrEqual(400);
  expect(res.status, `${what}: refused, not a server error`).toBeLessThan(500);
  const j = (await res.json()) as { error?: string };
  expect(j.error ?? "", `SPPLAN-QUEUE: ${what}: the refusal names the reason (not planned)`).toMatch(/not planned/i);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-sp-plan-queue-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp, picksLogFile: ".picks.jsonl" }, app: {} })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.HOME = home;
});
afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(path.join(home, ".shippost"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "brands"), { recursive: true, force: true });
  fs.rmSync(path.join(tmp, "x"), { recursive: true, force: true });
  for (const c of ["facebook", "reddit"]) {
    fs.mkdirSync(path.join(tmp, "brands", ACME, c), { recursive: true });
    fs.writeFileSync(path.join(tmp, "brands", ACME, c, `${DRAFT}.md`), md(`acme ${c} topic`));
  }
  fs.mkdirSync(path.join(tmp, "x"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "x", `${DRAFT}.md`), md("x topic"));
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: ACME, name: "Acme", kind: "product" }] })
  );
});

describe("SP-PLAN queue routes refuse a not-planned social", () => {
  it("refuses add and approve on a not-planned social of the project, the planned ones still work, and planning it back lifts it", async () => {
    // Queued while it was still planned.
    const first = await add("facebook");
    expect(first.status, "before it is marked, Facebook adds like any social").toBe(200);
    const { item } = (await first.json()) as { item: { id: string } };
    const file = path.join(queueDir("facebook"), `${item.id}.json`);
    const before = fs.readFileSync(file, "utf8");

    await plan(ACME, "facebook", false);
    await refusedNotPlanned(await add("facebook"), "adding to the Facebook queue");
    expect(files(queueDir("facebook")), "SPPLAN-QUEUE: nothing new is queued").toHaveLength(1);
    await refusedNotPlanned(await approve("facebook", item.id), "approving a Facebook post queued before");
    expect(fs.readFileSync(file, "utf8"), "SPPLAN-QUEUE: the queued item is untouched").toBe(before);

    // Positive control: the same project's planned social adds and approves.
    const other = await add("reddit");
    expect(other.status, "positive control: a planned social of the same project still adds").toBe(200);
    const { item: rItem } = (await other.json()) as { item: { id: string } };
    expect((await approve("reddit", rItem.id)).status, "positive control: and approves").toBe(200);

    // Planned again: the item queued before can be approved.
    await plan(ACME, "facebook", true);
    const appr = await approve("facebook", item.id);
    expect(appr.status, `SPPLAN-BACK: once planned again, approving works (${await appr.clone().text()})`).toBe(200);
  });

  it("the main project's X queue refuses the same way", async () => {
    const ok = await addX();
    expect(ok.status, `before it is marked, the main project's X adds (${await ok.clone().text()})`).toBe(200);
    expect(files(xQueueDir())).toHaveLength(1);
    await plan("main", "x", false);
    await refusedNotPlanned(await addX(), "adding to the main project's X queue");
    expect(files(xQueueDir()), "SPPLAN-QUEUE: nothing new is queued on X").toHaveLength(1);
  });
});
