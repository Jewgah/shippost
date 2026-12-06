import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DraftOption } from "@/lib/draftParser";

// Acceptance checks (loopit shimmying-wishing-lampson): the first comments are picked from app cards
// (a catalog in config.json `commentCards`, each card's GIF at <draftsDir>/.cards/<id>.gif).
// Everything runs on a temp config + temp drafts dir. Child processes are stubbed: no browser, no
// renderer, nothing touches LinkedIn.

const spawned: string[] = [];
const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const stub = (name: string) => (...args: unknown[]) => {
    spawned.push(`${name} ${JSON.stringify(args).slice(0, 200)}`);
    return fakeChild();
  };
  const over = { spawn: stub("spawn"), fork: stub("fork"), exec: stub("exec"), execFile: stub("execFile") };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const DRAFT = "2026-11-02_120000";
const DRAFT_MD = `# LinkedIn drafts - 2026-11-02 · 1 options

## ⭐ Option 1 - build-in-public - a queued post   (9.0/10)
**A. Company post**
First post body.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

const CARDS = [
  { id: "hakolkal", name: "HakolKal", url: "https://hakolkal.com", text: "More of what we build: https://hakolkal.com" },
  { id: "infinify", name: "Infinify", url: "https://infinify.ai/en/diagnostic-ia/", text: "The AI diagnostic: https://infinify.ai/en/diagnostic-ia/" },
  { id: "brollwise", name: "Brollwise", url: "https://brollwise.com", text: "Try it on your own clip: https://brollwise.com" },
  { id: "snapstems", name: "Snapstems", url: "https://snapstems.com", text: "Split your own track: https://snapstems.com" },
  { id: "hostaluego", name: "Hostaluego", url: "https://hostaluego.com", text: "See it live: https://hostaluego.com" },
  // A card the task never named: the catalog is data, not a hard-coded list of five apps.
  { id: "loopit-demo", name: "Demo App", url: "https://demo-app.example.org/start", text: "The demo: https://demo-app.example.org/start" },
];
const textOf = (id: string) => CARDS.find((c) => c.id === id)!.text;

let tmp: string;
let qdir: string;
const catalogGif = (id: string) => path.join(tmp, ".cards", `${id}.gif`);
const clipCard = (itemId: string, kind: "post" | "repost") => path.join(tmp, ".visuals", `${itemId}-card-${kind}.gif`);
const GIF_BYTES = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

const same = (a: unknown, b: string) => {
  if (typeof a !== "string" || !a) return false;
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
};

const item = (id: string, mode: "company" | "personal", extra: Record<string, unknown> = {}) => ({
  id,
  draft: DRAFT,
  option: 1,
  topic: "a queued post",
  mode,
  text: "Post body",
  repost: mode === "company" ? "Repost caption" : "",
  comment: "hand written author comment",
  pageComment: mode === "company" ? "hand written page comment" : "",
  status: "queued",
  createdAt: "2026-11-02T10:00:00.000Z",
  ...extra,
});
const writeItem = (o: Record<string, unknown>) => fs.writeFileSync(path.join(qdir, `${o.id}.json`), JSON.stringify(o));
const readItem = (id: string) => JSON.parse(fs.readFileSync(path.join(qdir, `${id}.json`), "utf8")) as Record<string, unknown>;

type Handler = (req: Request) => Promise<Response>;
const loadRoute = async (): Promise<{ POST?: Handler }> => {
  try {
    return (await import("@/app/api/linkedin/route")) as { POST?: Handler };
  } catch (e) {
    console.error("linkedin route did not load:", String(e).slice(0, 300));
    return {};
  }
};
const post = async (body: Record<string, unknown>) => {
  const { POST } = await loadRoute();
  if (!POST) return null;
  return POST(
    new Request("http://localhost:3030/api/linkedin", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    })
  );
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-cards-"));
  qdir = path.join(tmp, ".linkedin");
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B", linkedinPageUrl: "https://www.linkedin.com/company/example-test/", companyUrl: "https://hakolkal.com" },
      scrub: {},
      output: { draftsDir: tmp, recentPostsFile: "recent-posts.md", voiceSampleFile: "voice-sample.md", picksLogFile: ".picks.jsonl" },
      app: {},
      commentCards: CARDS,
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.SHIPPOST_COMFY_URL = "http://comfy.invalid:8188";
  process.env.SHIPPOST_COMFY_DIR = path.join(tmp, "no-comfy-here");
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
  fs.mkdirSync(path.join(tmp, ".cards"), { recursive: true });
  for (const c of CARDS) fs.writeFileSync(catalogGif(c.id), GIF_BYTES);
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(qdir, { recursive: true, force: true });
  fs.mkdirSync(qdir, { recursive: true });
  fs.rmSync(path.join(tmp, ".visuals"), { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, ".visuals"), { recursive: true });
});

describe("comment cards", () => {
  it("cards action: picking cards writes the comment texts and catalog GIFs, and bad ids are refused", async () => {
    writeItem(item("cq1", "company"));
    const ok = await post({ action: "cards", id: "cq1", page: "hakolkal", author: "hostaluego" });
    expect(ok?.status, "CARDS-ACTION: picking two catalog cards on a queued item must answer 200").toBe(200);
    const after = readItem("cq1");
    expect(same(after.pageCard, catalogGif("hakolkal")), `CARDS-ACTION: pageCard must be the catalog GIF, got ${String(after.pageCard)}`).toBe(true);
    expect(same(after.authorCard, catalogGif("hostaluego")), `CARDS-ACTION: authorCard must be the catalog GIF, got ${String(after.authorCard)}`).toBe(true);
    expect(after.comment, "CARDS-ACTION: the author comment becomes the picked card's text").toBe(textOf("hostaluego"));
    expect(after.pageComment, "CARDS-ACTION: the page comment becomes the picked card's text").toBe(textOf("hakolkal"));

    // Unknown ids and path tricks are refused and change nothing.
    for (const bad of ["no-such-app", "../config", "HAKOLKAL"]) {
      const r = await post({ action: "cards", id: "cq1", author: bad });
      expect(r?.status ?? 0, `CARDS-ACTION: unknown card id "${bad}" must be refused (4xx)`).toBeGreaterThanOrEqual(400);
      expect(r?.status ?? 0).toBeLessThan(500);
    }
    expect(same(readItem("cq1").authorCard, catalogGif("hostaluego")), "CARDS-ACTION: a refused pick leaves the item unchanged").toBe(true);

    // Never while the item is going out.
    writeItem(item("cq2", "company", { status: "posting" }));
    const busy = await post({ action: "cards", id: "cq2", page: "hakolkal", author: "snapstems" });
    expect(busy?.status, "CARDS-ACTION: an item that is posting must be refused with 409").toBe(409);
    expect(readItem("cq2").authorCard ?? null).toBe(null);

    // Adding to the queue with picked cards creates the item with them (a card the task never named).
    const add = await post({ date: DRAFT, option: 1, mode: "company", text: "Post body", repost: "Repost caption", page: "hakolkal", author: "loopit-demo" });
    expect(add?.status, "CARDS-ACTION: adding to the queue with card ids must answer 200").toBe(200);
    const added = (await add!.json()) as { item?: { id?: string } };
    const created = readItem(String(added.item?.id));
    expect(same(created.authorCard, catalogGif("loopit-demo")), `CARDS-ACTION: addToQueue must keep the picked author card, got ${String(created.authorCard)}`).toBe(true);
    expect(same(created.pageCard, catalogGif("hakolkal")), `CARDS-ACTION: addToQueue must keep the picked page card, got ${String(created.pageCard)}`).toBe(true);
  });

  it("trigger uses the picked cards and falls back to the clip cards", async () => {
    // company, both picked: the picks win over the clip cards
    writeItem(item("tc1", "company", { pageCard: catalogGif("hakolkal"), authorCard: catalogGif("brollwise") }));
    // company, only the author picked: the page slot falls back to the clip's end card
    writeItem(item("tc2", "company", { authorCard: catalogGif("loopit-demo") }));
    // personal, author picked: it goes under the post itself
    writeItem(item("tp1", "personal", { authorCard: catalogGif("snapstems") }));
    // company, nothing picked: the clip cards as before
    writeItem(item("tc3", "company"));
    for (const id of ["tc1", "tc2", "tp1", "tc3"]) {
      fs.writeFileSync(clipCard(id, "post"), GIF_BYTES);
      fs.writeFileSync(clipCard(id, "repost"), GIF_BYTES);
    }
    for (const id of ["tc1", "tc2", "tp1", "tc3"]) {
      const r = await post({ action: "trigger", id, image: null });
      expect(r?.status, `trigger of ${id} must answer 200`).toBe(200);
    }
    expect(spawned.length, "each trigger starts the (stubbed) poster once").toBe(4);

    const tc1 = readItem("tc1");
    expect(same(tc1.postCard, catalogGif("hakolkal")), `TRIGGER-CARDS: company postCard must be the picked page card, got ${String(tc1.postCard)}`).toBe(true);
    expect(same(tc1.repostCard, catalogGif("brollwise")), `TRIGGER-CARDS: company repostCard must be the picked author card, got ${String(tc1.repostCard)}`).toBe(true);
    const tc2 = readItem("tc2");
    expect(same(tc2.postCard, clipCard("tc2", "post")), `TRIGGER-CARDS: an unpicked page slot falls back to the clip card, got ${String(tc2.postCard)}`).toBe(true);
    expect(same(tc2.repostCard, catalogGif("loopit-demo")), `TRIGGER-CARDS: company repostCard must be the picked author card, got ${String(tc2.repostCard)}`).toBe(true);
    const tp1 = readItem("tp1");
    expect(same(tp1.postCard, catalogGif("snapstems")), `TRIGGER-CARDS: personal postCard must be the picked author card, got ${String(tp1.postCard)}`).toBe(true);
    expect(tp1.repostCard ?? null, "TRIGGER-CARDS: a personal post has no repost card").toBe(null);
    const tc3 = readItem("tc3");
    expect(same(tc3.postCard, clipCard("tc3", "post")), "TRIGGER-CARDS: no pick keeps the clip post card").toBe(true);
    expect(same(tc3.repostCard, clipCard("tc3", "repost")), "TRIGGER-CARDS: no pick keeps the clip repost card").toBe(true);
  });

  it("defaultCards: hakolkal for the page, the post's own app for the author", async () => {
    type Picks = { page?: string; author?: string } | null | undefined;
    let fn: ((o: DraftOption, mode: "personal" | "company") => Picks) | undefined;
    try {
      const spec = path.resolve(__dirname, "..", "lib", "commentCards.ts");
      fn = ((await import(spec)) as { defaultCards?: typeof fn }).defaultCards;
    } catch (e) {
      console.error("lib/commentCards did not load:", String(e).slice(0, 200));
    }
    const opt = (o: Partial<DraftOption>) =>
      ({ n: 1, star: false, pillar: "build-in-public", topic: "t", score: null, companyPost: "", repostCaption: "", firstComment: "", companyPage: "", why: "", visual: "", video: "", raw: "", parsed: true, ...o }) as DraftOption;
    const pick = (o: DraftOption, mode: "personal" | "company") => (fn ? fn(o, mode) : null);

    const own = pick(opt({ companyPost: "I shipped stem splitting at https://snapstems.com/pricing today.", companyPage: "We shipped it: https://snapstems.com/pricing" }), "company");
    expect(own?.page, "DEFAULT-CARDS: the page slot defaults to hakolkal").toBe("hakolkal");
    expect(own?.author, "DEFAULT-CARDS: the author slot defaults to the app the post links").toBe("snapstems");

    const viaC = pick(opt({ companyPost: "A lesson about booking flows.", firstComment: "Try it here: https://hostaluego.com" }), "personal");
    expect(viaC?.author, "DEFAULT-CARDS: the author slot follows the app linked in section C").toBe("hostaluego");

    const unnamed = pick(opt({ companyPost: "Built a demo, open it at demo-app.example.org/start" }), "personal");
    expect(unnamed?.author, "DEFAULT-CARDS: any catalog card's host counts, not only the five apps").toBe("loopit-demo");

    const none = pick(opt({ companyPost: "A post that links no app at all." }), "personal");
    expect(none?.author, "DEFAULT-CARDS: no app linked falls back to hakolkal").toBe("hakolkal");
  });
});
