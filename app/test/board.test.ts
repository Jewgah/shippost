import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { boardId, mergeBatch, splitOptions } from "../scripts/board.mjs";

const opt = (n: number, score: string, body: string, star = false) => `## ${star ? "⭐ " : ""}Option ${n} - lesson - topic ${n}   (${score}/10)\n**A. Company post**\n${body}`;
const BOARD = `# Board\n\n> note\n\n${opt(1, "9.5", "one", true)}\n\n---\n${opt(2, "9.0", "two")}\n\n_Source:_ old.md option 2\n\n---\n${opt(7, "9.0", "an idea")}\n\n_Source:_ viral idea button, 2026-12-09\n`;
const BATCH = `# batch\n\n${opt(1, "9.7", "new top", true)}\n\n---\n${opt(2, "9.0", "new tie")}\n\n---\n${opt(3, "8.0", "new low")}\n\n---\npillars used: lesson\nscrubbed: yes\n`;

describe("mergeBatch", () => {
  const { md, added } = mergeBatch(BOARD, BATCH, "2026-12-10.md");
  const blocks = splitOptions(md).blocks;
  it("adds every option with a fresh number and keeps the old numbers", () => {
    expect(added).toBe(3);
    expect(blocks.map((b: string) => Number(b.match(/Option (\d+)/)![1]))).toEqual([8, 1, 9, 2, 7, 10]);
  });
  it("ranks by score, a tie above the older post, one star on the first, footer dropped", () => {
    expect(blocks[0]).toContain("new top");
    expect(md.match(/⭐/g)).toHaveLength(1);
    expect(blocks[0].startsWith("## ⭐ Option 8 ")).toBe(true);
    expect(md).not.toContain("pillars used");
    expect(blocks[2]).toContain("_Source:_ 2026-12-10.md option 2");
  });
  it("is idempotent and keeps the head", () => {
    expect(mergeBatch(md, BATCH, "2026-12-10.md")).toEqual({ md, added: 0 });
    expect(md.startsWith("# Board\n\n> note\n\n## ")).toBe(true);
  });
  it("does not take option 1 for option 10", () => {
    const b = `${opt(4, "9.0", "ten")}\n\n_Source:_ b.md option 10\n`;
    expect(mergeBatch(b, `${opt(1, "8.0", "one")}\n`, "b.md").added).toBe(1);
  });
  it("starts a board from nothing", () => {
    const r = mergeBatch("", BATCH, "2026-12-10.md");
    expect(r.added).toBe(3);
    expect(splitOptions(r.md).blocks).toHaveLength(3);
  });
});

describe("boardId", () => {
  it("adopts the newest list once, then a newer top file cannot replace it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-"));
    expect(boardId(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, "2026-12-06_top15.md"), "x");
    expect(boardId(dir)).toBe("2026-12-06_top15");
    fs.writeFileSync(path.join(dir, "2026-12-09_top5.md"), "x");
    expect(boardId(dir)).toBe("2026-12-06_top15");
  });
});
