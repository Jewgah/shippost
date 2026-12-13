import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DraftOption } from "@/lib/draftParser";

// The comment cards (app GIF + link) picked per comment: the catalog, the defaults, the "cards"
// action, addToQueue's ids, and the trigger's per-slot fallback to the clip cards.
// Child processes are stubbed: nothing here may start a browser or a renderer.

const spawned: string[] = [];
const fakeChild = () => ({ unref() {}, on() { return this; }, once() { return this; }, pid: 0, stdout: null, stderr: null });
vi.mock("node:child_process", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const stub = (name: string) => (...args: unknown[]) => {
    spawned.push(`${name} ${JSON.stringify(args).slice(0, 120)}`);
    return fakeChild();
  };
  const over = { spawn: stub("spawn"), fork: stub("fork"), exec: stub("exec"), execFile: stub("execFile") };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});

const DRAFT = "2026-10-01_120000";
const DRAFT_MD = `# LinkedIn drafts - 2026-10-01 · 1 option

## Option 1 - build-in-public - a post   (9.0/10)
**A. Company post**
A post body.

**B. Repost caption**
A caption.

_Why it works:_ test.
_Suggested visuals:_
1. screenshot (screenshot - no AI)

---
`;

const CARDS = [
  { id: "hakolkal", name: "HakolKal", url: "https://hakolkal.com", text: "More of what we build: https://hakolkal.com" },
  { id: "brollwise", name: "Brollwise", url: "https://brollwise.com", text: "Try it: https://brollwise.com" },
  { id: "snapstems", name: "Snapstems", url: "https://snapstems.com", text: "Stems: https://snapstems.com" },
  { id: "infinify", name: "Infinify", url: "https://infinify.ai/en/diagnostic-ia/", text: "The diagnostic: https://infinify.ai/en/diagnostic-ia/" },
];

let tmp: string;
let qdir: string;
const gif = (id: string) => path.join(tmp, ".cards", `${id}.gif`);
const clip = (id: string, kind: string) => path.join(tmp, ".visuals", `${id}-card-${kind}.gif`);

const put = (id: string, extra: Record<string, unknown> = {}) =>
  fs.writeFileSync(
    path.join(qdir, `${id}.json`),
    JSON.stringify({ id, draft: DRAFT, option: 1, topic: "t", mode: "company", text: "x", repost: "y", comment: "c", pageComment: "p", status: "queued", createdAt: "2026-10-01T10:00:00.000Z", ...extra })
  );
const read = (id: string) => JSON.parse(fs.readFileSync(path.join(qdir, `${id}.json`), "utf8"));
const post = async (body: Record<string, unknown>) => {
  const { POST } = await import("@/app/api/linkedin/route");
  return POST(
    new Request("http://localhost:3030/api/linkedin", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    })
  );
};
const opt = (companyPost: string, firstComment = "", companyPage = "") => ({ companyPost, firstComment, companyPage, pillar: "lesson" }) as DraftOption;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-cards-"));
  qdir = path.join(tmp, ".linkedin");
  fs.writeFileSync(
    path.join(tmp, "config.json"),
    JSON.stringify({
      author: { name: "T" },
      brand: { name: "B", linkedinPageUrl: "https://www.linkedin.com/company/example-test/" },
      output: { draftsDir: tmp },
      app: {},
      commentCards: [...CARDS, { id: "Bad Id", name: "x", url: "https://x.com", text: "x" }],
    })
  );
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.SHIPPOST_COMFY_URL = "http://comfy.invalid:8188";
  fs.writeFileSync(path.join(tmp, `${DRAFT}.md`), DRAFT_MD);
  fs.mkdirSync(path.join(tmp, ".cards"), { recursive: true });
  fs.mkdirSync(path.join(tmp, ".visuals"), { recursive: true });
  for (const c of CARDS) fs.writeFileSync(gif(c.id), "GIF89a");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  spawned.length = 0;
  fs.rmSync(qdir, { recursive: true, force: true });
  fs.mkdirSync(qdir, { recursive: true });
});

describe("the card catalog", () => {
  it("parses config commentCards, dropping a malformed id", async () => {
    const { loadConfig } = await import("@/lib/config");
    expect(loadConfig().commentCards.map((c) => c.id)).toEqual(["hakolkal", "brollwise", "snapstems", "infinify"]);
  });
  it("lists only the cards whose GIF exists, and builds a path only from a catalog id", async () => {
    const { listCards, cardGif } = await import("@/lib/commentCards");
    fs.rmSync(gif("snapstems"));
    try {
      expect(listCards().map((c) => c.id)).toEqual(["hakolkal", "brollwise", "infinify"]);
    } finally {
      fs.writeFileSync(gif("snapstems"), "GIF89a");
    }
    expect(cardGif("brollwise")).toBe(gif("brollwise"));
    for (const bad of ["../config", "Brollwise", "nope", "", null]) expect(cardGif(bad)).toBeNull();
  });
});

describe("defaultCards", () => {
  it("page = hakolkal; author = the app the post links, bare, with a scheme or with a path", async () => {
    const { defaultCards } = await import("@/lib/commentCards");
    expect(defaultCards(opt("I built https://brollwise.com this week"), "company")).toEqual({ page: "hakolkal", author: "brollwise" });
    expect(defaultCards(opt("see brollwise.com/pricing"), "personal").author).toBe("brollwise");
    expect(defaultCards(opt("a post", "Link: snapstems.com"), "company").author).toBe("snapstems");
    expect(defaultCards(opt("a post", "", "page version: infinify.ai"), "company").author).toBe("infinify");
  });
  it("another app wins over the company site, and nothing found = hakolkal", async () => {
    const { defaultCards } = await import("@/lib/commentCards");
    expect(defaultCards(opt("hakolkal.com built snapstems.com"), "company").author).toBe("snapstems");
    expect(defaultCards(opt("no link here"), "company").author).toBe("hakolkal");
    expect(defaultCards(opt("notsnapstems.community and brollwise.comet"), "company").author).toBe("hakolkal");
  });
});

describe("POST /api/linkedin cards", () => {
  it("writes each picked slot's GIF and line; an omitted slot stays as it was", async () => {
    put("cards01", { pageCard: "/keep/page.gif", pageComment: "keep" });
    const r = await post({ action: "cards", id: "cards01", author: "brollwise" });
    expect(r.status).toBe(200);
    const it1 = read("cards01");
    expect(it1.authorCard).toBe(gif("brollwise"));
    expect(it1.comment).toBe("Try it: https://brollwise.com");
    expect(it1.pageCard).toBe("/keep/page.gif");
    expect(it1.pageComment).toBe("keep");
    expect((await post({ action: "cards", id: "cards01", page: "hakolkal" })).status).toBe(200);
    expect(read("cards01").pageCard).toBe(gif("hakolkal"));
    expect(read("cards01").pageComment).toBe(CARDS[0].text);
  });
  it("refuses an id outside the catalog (4xx) and leaves the item unchanged", async () => {
    put("cards02");
    const before = fs.readFileSync(path.join(qdir, "cards02.json"), "utf8");
    for (const bad of ["nope", "Brollwise", "../config", "../../etc/passwd"]) {
      const r = await post({ action: "cards", id: "cards02", page: bad });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      // a bad author id refuses the whole request, even with a good page id
      expect((await post({ action: "cards", id: "cards02", page: "hakolkal", author: bad })).status).toBe(400);
    }
    expect(fs.readFileSync(path.join(qdir, "cards02.json"), "utf8")).toBe(before);
  });
  it("an empty author id takes the card off: no GIF, no comment line, the page slot untouched", async () => {
    put("cards05", { pageCard: "/keep/page.gif", pageComment: "keep" });
    expect((await post({ action: "cards", id: "cards05", author: "brollwise" })).status).toBe(200);
    expect(read("cards05").authorCard).toBe(gif("brollwise"));
    expect((await post({ action: "cards", id: "cards05", author: "" })).status).toBe(200);
    const it5 = read("cards05");
    expect(it5.authorCard).toBeUndefined();
    expect(it5.comment).toBe("");
    expect(it5.pageCard).toBe("/keep/page.gif");
    expect(it5.pageComment).toBe("keep");
  });
  it("refuses an item that is posting with 409", async () => {
    put("cards03", { status: "posting" });
    expect((await post({ action: "cards", id: "cards03", author: "brollwise" })).status).toBe(409);
    expect(read("cards03").authorCard).toBeUndefined();
  });
  it("addToQueue stores the picked ids as catalog GIF paths, and refuses an unknown one", async () => {
    const r = await post({ date: DRAFT, option: 1, mode: "company", text: "A post body.", repost: "A caption.", page: "hakolkal", author: "snapstems" });
    expect(r.status).toBe(200);
    const { item } = await r.json();
    expect(read(item.id)).toMatchObject({ pageCard: gif("hakolkal"), authorCard: gif("snapstems"), comment: CARDS[2].text, pageComment: CARDS[0].text });
    const n = fs.readdirSync(qdir).length;
    expect((await post({ date: DRAFT, option: 1, mode: "company", text: "A post body.", repost: "A caption.", author: "../config" })).status).toBe(400);
    expect(fs.readdirSync(qdir).length).toBe(n);
  });
  it("the text action re-reads a queued profile post from its draft and touches nothing else", async () => {
    put("text01", { mode: "personal", text: "old wording", comment: "kept", authorCard: gif("brollwise"), approved: true });
    expect((await post({ action: "text", id: "text01" })).status).toBe(200);
    expect(read("text01")).toMatchObject({ text: "A post body.", comment: "kept", authorCard: gif("brollwise"), approved: true, mode: "personal" });
    // Not a company post, not a post that is going out, not an item whose draft is gone.
    put("text02", { mode: "company", text: "old" });
    put("text03", { mode: "personal", text: "old", status: "posting" });
    put("text04", { mode: "personal", text: "old", draft: "2026-10-02_120000" });
    expect((await post({ action: "text", id: "text02" })).status).toBe(409);
    expect((await post({ action: "text", id: "text03" })).status).toBe(409);
    expect((await post({ action: "text", id: "text04" })).status).toBe(404);
    for (const id of ["text02", "text03", "text04"]) expect(read(id).text).toBe("old");
    // A failed profile post too: approved again, the scheduler posts the text it holds.
    put("text05", { mode: "personal", text: "old", status: "failed" });
    expect((await post({ action: "text", id: "text05" })).status).toBe(200);
    expect(read("text05")).toMatchObject({ text: "A post body.", status: "failed" });
  });
  it("switching mode keeps a picked card's own line", async () => {
    put("cards04", { mode: "company", authorCard: gif("brollwise"), comment: CARDS[1].text });
    const r = await post({ action: "mode", id: "cards04", mode: "personal" });
    expect(r.status).toBe(200);
    expect(read("cards04").comment).toBe(CARDS[1].text);
  });
});

describe("trigger: a picked card wins, the clip card is the per-slot fallback", () => {
  const trig = (id: string) => post({ action: "trigger", id, image: null });
  beforeEach(() => {
    for (const k of ["post", "repost"]) for (const id of ["trg1", "trg2", "trg3", "trg4"]) fs.writeFileSync(clip(id, k), "GIF89a");
  });
  it("company: pageCard / authorCard win", async () => {
    put("trg1", { pageCard: gif("hakolkal"), authorCard: gif("brollwise") });
    expect((await trig("trg1")).status).toBe(200);
    expect(read("trg1")).toMatchObject({ postCard: gif("hakolkal"), repostCard: gif("brollwise") });
  });
  it("company: only the author picked, the page slot still gets the clip card", async () => {
    put("trg2", { authorCard: gif("brollwise") });
    await trig("trg2");
    expect(read("trg2")).toMatchObject({ postCard: clip("trg2", "post"), repostCard: gif("brollwise") });
  });
  it("personal: the author's card goes on the post, no repost card", async () => {
    put("trg3", { mode: "personal", pageCard: gif("hakolkal"), authorCard: gif("snapstems") });
    await trig("trg3");
    expect(read("trg3")).toMatchObject({ postCard: gif("snapstems"), repostCard: null });
  });
  it("nothing picked: unchanged, the clip cards", async () => {
    put("trg4");
    await trig("trg4");
    expect(read("trg4")).toMatchObject({ postCard: clip("trg4", "post"), repostCard: clip("trg4", "repost") });
  });
});
