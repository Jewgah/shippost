import { describe, expect, it } from "vitest";
import { parseImageVerdict } from "@/lib/mediaPrompt";

describe("parseImageVerdict", () => {
  it("reads a bare not-ok verdict and trims the change", () => {
    expect(parseImageVerdict('{"ok": false, "change": "  Show a wallet  "}')).toEqual({ ok: false, change: "Show a wallet" });
  });
  it("finds it inside prose and a code fence", () => {
    expect(parseImageVerdict('Sure.\n```json\n{"ok":false,"change":"Remove the text"}\n```\nDone {x}')).toEqual({ ok: false, change: "Remove the text" });
  });
  it("keeps ok verdicts ok even with a change", () => {
    expect(parseImageVerdict('{"ok":true,"change":"tweak"}')).toEqual({ ok: true, change: "" });
  });
  it("counts anything unusable as ok", () => {
    for (const t of ["", "looks fine", "{broken", '[{"ok":false,"change":"x"}]', '{"ok":false}', '{"ok":false,"change":"  "}'])
      expect(parseImageVerdict(t).ok).toBe(true);
  });
});
