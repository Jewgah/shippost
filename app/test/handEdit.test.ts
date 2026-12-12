import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseDraft } from "@/lib/draftParser";

// PATCH /api/drafts/[date] {option, text}: the board's hand edit (the pencil on Top picks).
// Section A of one option is replaced, the rest of the file stays byte for byte, and the
// option's queue item follows the same rule as the board's AI rewrite. HOME and the drafts
// dir are temp folders; nothing runs, nothing reaches LinkedIn.

const ID = "2031-05-01_090000";
const OLD2 = "Second post \u2014 the one to edit.\n\nIt has two paragraphs.";
const NEW2 = "A new hand-typed post.\n\nSecond paragraph, still mine.";
const DRAFT = `# LinkedIn drafts - 2031-05-01 · 3 options

> steer: none

## ⭐ Option 1 - build-in-public - first topic   (9.0/10)
**A. Company post**
First post, line one.

First post, line two.

**C. First comment**
https://example.com/acme

_Why it works:_ one.
_Suggested visuals:_
1. a desk (screenshot - no AI)

---
## Option 2 - lesson - second topic   (8.0/10)
_Video:_ /tmp/acme-clip.mp4
**A. Company post**
${OLD2}

**B. Repost caption (your profile)**
Caption two.

_Why it works:_ two.
_Suggested visuals:_
1. a chart - AI prompt: "a chart on a wall"

---
## Option 3 - cool-repo - third topic   (7.5/10)
**A. Company post**
Third post stays.

_Why it works:_ three.

---
Pillars used: build-in-public, lesson, cool-repo
Sources (scrubbed): commits
`;

let tmp: string;
let home: string;
const savedHome = process.env.HOME;
const savedCfg = process.env.SHIPPOST_CONFIG;
const draftFile = () => path.join(tmp, `${ID}.md`);
const acmeFile = () => path.join(tmp, "brands", "acme", "linkedin", `${ID}.md`);
const mainQueue = () => path.join(tmp, ".linkedin");
const acmeQueue = () => path.join(tmp, "brands", "acme", "linkedin", ".queue");
const lock = () => path.join(tmp, ".generating");

const patch = (id: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost/api/drafts/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: JSON.stringify(body),
  });
async function call(body: unknown, headers: Record<string, string> = {}, id = ID) {
  const { PATCH } = await import("@/app/api/drafts/[date]/route");
  const res = await PATCH(patch(id, body, headers), { params: Promise.resolve({ date: id }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

type Item = { id: string; draft: string; option: number; mode: string; text: string; status: string; approved?: boolean; repost: string; topic: string; createdAt: string };
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  draft: ID,
  option: 2,
  mode: "personal",
  text: "Second post - the one to edit.\n\nIt has two paragraphs.",
  repost: "",
  topic: "second topic",
  status: "queued",
  createdAt: "2031-05-01T10:00:00.000Z",
  ...over,
});
const putItem = (dir: string, it: Item) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${it.id}.json`), JSON.stringify(it));
};
const readQ = (dir: string, id: string) => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8")) as Item;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shippost-handedit-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(path.join(home, ".shippost"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ author: { name: "T" }, brand: { name: "Main" }, output: { draftsDir: tmp }, app: {} }));
  process.env.SHIPPOST_CONFIG = path.join(tmp, "config.json");
  process.env.HOME = home;
  fs.writeFileSync(
    path.join(home, ".shippost", "brands.json"),
    JSON.stringify({ default: "main", brands: [{ id: "main", name: "Main" }, { id: "acme", name: "Acme", kind: "product" }] })
  );
});
afterAll(() => {
  process.env.HOME = savedHome;
  process.env.SHIPPOST_CONFIG = savedCfg;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fs.writeFileSync(draftFile(), DRAFT);
  fs.chmodSync(draftFile(), 0o644);
  for (const d of [mainQueue(), acmeQueue(), path.join(tmp, "brands")]) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(lock(), { force: true });
});

describe("PATCH /api/drafts/[date]: what is saved", () => {
  it("replaces only section A of the named option: every other byte of the file is unchanged", async () => {
    const r = await call({ option: 2, text: NEW2 });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, changed: true, unapproved: false });
    const after = fs.readFileSync(draftFile(), "utf8");
    expect(after).toBe(DRAFT.replace(OLD2, NEW2));
    const d = parseDraft(after);
    const o2 = d.options.find((o) => o.n === 2)!;
    expect(o2.companyPost).toBe(NEW2);
    expect(o2.repostCaption).toBe("Caption two.");
    expect(o2.video).toBe("/tmp/acme-clip.mp4");
    const was = parseDraft(DRAFT);
    expect(d.options.find((o) => o.n === 1)!.raw).toBe(was.options[0].raw);
    expect(d.options.find((o) => o.n === 3)!.raw).toBe(was.options[2].raw);
    expect(d.footer).toBe(was.footer);
  });

  it("edits the first and the last option the same way (A before C, A before the why-line and footer)", async () => {
    expect((await call({ option: 1, text: "One, rewritten." })).status).toBe(200);
    expect((await call({ option: 3, text: "Three, rewritten.\nWith a second line." })).status).toBe(200);
    expect(fs.readFileSync(draftFile(), "utf8")).toBe(
      DRAFT.replace("First post, line one.\n\nFirst post, line two.", "One, rewritten.").replace("Third post stays.", "Three, rewritten.\nWith a second line.")
    );
  });

  it("trims the text, keeps a CRLF file's line endings and the file mode, leaves no temp file or lock", async () => {
    const crlf = DRAFT.replace(/\n/g, "\r\n");
    fs.writeFileSync(draftFile(), crlf);
    fs.chmodSync(draftFile(), 0o640);
    expect((await call({ option: 2, text: `\n  ${NEW2}\r\n\n` })).status).toBe(200);
    expect(fs.readFileSync(draftFile(), "utf8")).toBe(crlf.replace(OLD2.replace(/\n/g, "\r\n"), NEW2.replace(/\n/g, "\r\n")));
    expect(fs.statSync(draftFile()).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(tmp).filter((f) => f.includes(".tmp"))).toEqual([]);
    expect(fs.existsSync(lock())).toBe(false);
  });

  it("logs the hand edit as a voice example for the main project", async () => {
    await call({ option: 2, text: NEW2 });
    const lines = fs.readFileSync(path.join(tmp, ".linkedin", "voice-edits.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.at(-1)).toMatchObject({ draft: ID, option: 2, before: "Second post - the one to edit.\n\nIt has two paragraphs.", after: NEW2 });
  });

  it("the same wording as the draft already reads is not a change: nothing written, the approval stays", async () => {
    putItem(mainQueue(), item("q-same", { approved: true }));
    const r = await call({ option: 2, text: "Second post - the one to edit.\n\nIt has two paragraphs." });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ changed: false, unapproved: false });
    expect(fs.readFileSync(draftFile(), "utf8")).toBe(DRAFT);
    expect(readQ(mainQueue(), "q-same").approved).toBe(true);
  });

  it("another project's hand edit lands in its own drafts folder and queue, never the main one's", async () => {
    fs.mkdirSync(path.dirname(acmeFile()), { recursive: true });
    fs.writeFileSync(acmeFile(), DRAFT);
    putItem(acmeQueue(), item("q-acme", { approved: true }));
    putItem(mainQueue(), item("q-main", { approved: true }));
    const r = await call({ option: 2, text: NEW2 }, { cookie: "shippost-brand=acme" });
    expect(r.status).toBe(200);
    expect(fs.readFileSync(acmeFile(), "utf8")).toBe(DRAFT.replace(OLD2, NEW2));
    expect(fs.readFileSync(draftFile(), "utf8")).toBe(DRAFT);
    expect(readQ(acmeQueue(), "q-acme")).toMatchObject({ approved: false, text: NEW2 });
    expect(readQ(mainQueue(), "q-main")).toMatchObject({ approved: true });
  });
});

describe("PATCH /api/drafts/[date]: the queue follows the AI rewrite's rule", () => {
  it("a queued profile post takes the new text and loses its approval; other options' items are untouched", async () => {
    putItem(mainQueue(), item("q-two", { approved: true }));
    putItem(mainQueue(), item("q-one", { option: 1, approved: true, text: "First post, line one.\n\nFirst post, line two." }));
    const r = await call({ option: 2, text: NEW2 });
    expect(r.json).toMatchObject({ ok: true, unapproved: true });
    expect(readQ(mainQueue(), "q-two")).toMatchObject({ approved: false, text: NEW2 });
    expect(readQ(mainQueue(), "q-one")).toMatchObject({ approved: true, text: "First post, line one.\n\nFirst post, line two." });
  });

  it("an unapproved queued post takes the new text too", async () => {
    putItem(mainQueue(), item("q-open"));
    const r = await call({ option: 2, text: NEW2 });
    expect(r.json).toMatchObject({ unapproved: false });
    expect(readQ(mainQueue(), "q-open")).toMatchObject({ text: NEW2 });
    expect(readQ(mainQueue(), "q-open").approved).toBeFalsy();
  });

  it("an approved failed item and an approved company-mode item lose the approval, their text is left as the queue route leaves it", async () => {
    putItem(mainQueue(), item("q-failed", { status: "failed", approved: true }));
    putItem(mainQueue(), item("q-company", { mode: "company", approved: true, text: "Page version." }));
    await call({ option: 2, text: NEW2 });
    expect(readQ(mainQueue(), "q-failed")).toMatchObject({ approved: false, text: "Second post - the one to edit.\n\nIt has two paragraphs." });
    expect(readQ(mainQueue(), "q-company")).toMatchObject({ approved: false, text: "Page version." });
  });
});

describe("PATCH /api/drafts/[date]: refusals leave the file as it was", () => {
  const unchanged = () => expect(fs.readFileSync(draftFile(), "utf8")).toBe(DRAFT);

  it("refuses an empty text", async () => {
    for (const body of [{ option: 2, text: "" }, { option: 2, text: "  \n\t " }, { option: 2 }, { option: 2, text: 42 }]) {
      const r = await call(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error).toBeTruthy();
    }
    unchanged();
  });

  it("refuses a text over LinkedIn's 3000 characters, counted after humanizing; 3000 exactly is saved", async () => {
    expect((await call({ option: 2, text: "x".repeat(3001) })).status).toBe(400);
    // 2999 characters typed, but the em dash becomes " - ": 3001 in what the queue would post.
    expect((await call({ option: 2, text: `${"x".repeat(1499)}\u2014${"y".repeat(1499)}` })).status).toBe(400);
    unchanged();
    expect((await call({ option: 2, text: "x".repeat(3000) })).status).toBe(200);
  });

  it("refuses a bad draft id", async () => {
    for (const id of ["../../etc/passwd", "2031-05-01_09", "not-a-date"]) {
      expect((await call({ option: 2, text: NEW2 }, {}, id)).status, id).toBe(400);
    }
    unchanged();
  });

  it("refuses a bad option, and 404s an option the draft does not have", async () => {
    for (const option of [0, 100, 1.5, -1, "2", null]) {
      expect((await call({ option, text: NEW2 })).status, String(option)).toBe(400);
    }
    expect((await call({ option: 7, text: NEW2 })).status).toBe(404);
    unchanged();
  });

  it("404s a draft that does not exist", async () => {
    expect((await call({ option: 2, text: NEW2 }, {}, "2031-05-02_090000")).status).toBe(404);
  });

  it("refuses a cross-site request", async () => {
    expect((await call({ option: 2, text: NEW2 }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    unchanged();
  });

  it("refuses another channel than LinkedIn", async () => {
    expect((await call({ option: 2, text: NEW2, channel: "x" })).status).toBe(400);
    unchanged();
  });

  it("refuses with 409 while a generate or AI edit run holds the .generating lock, and leaves that lock alone", async () => {
    fs.writeFileSync(lock(), "other-run-token");
    const r = await call({ option: 2, text: NEW2 });
    expect(r.status).toBe(409);
    unchanged();
    expect(fs.readFileSync(lock(), "utf8")).toBe("other-run-token");
  });

  it("refuses with 409 while the option's post is going out", async () => {
    putItem(mainQueue(), item("q-posting", { status: "posting", approved: true }));
    const r = await call({ option: 2, text: NEW2 });
    expect(r.status).toBe(409);
    unchanged();
    expect(readQ(mainQueue(), "q-posting")).toMatchObject({ status: "posting", approved: true });
    // Another option's post going out does not block this one.
    fs.rmSync(path.join(mainQueue(), "q-posting.json"));
    putItem(mainQueue(), item("q-other", { option: 1, status: "posting" }));
    expect((await call({ option: 2, text: NEW2 })).status).toBe(200);
  });

  it("refuses a line the draft format would read as structure, naming it", async () => {
    for (const text of ["My post\n## Option 9 - x - y   (9/10)\nmore", "My post\nSources: my notes", "My post\n**B. Repost caption**", "My post\n_Video:_ /tmp/x.mp4", "My post\n---"]) {
      const r = await call({ option: 2, text });
      expect(r.status, text).toBe(400);
      expect(String(r.json.error)).toMatch(/^line 2 /);
    }
    unchanged();
  });
});
