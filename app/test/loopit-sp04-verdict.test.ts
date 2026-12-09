import { describe, it, expect } from "vitest";
import * as mediaPrompt from "@/lib/mediaPrompt";

// Acceptance check (loopit SP-04): the art-director verdict on a generated image is read from the
// model's text by a pure function. A JSON verdict {ok, change} is found even with prose or a fence
// around it; anything unusable (no JSON, broken JSON, not ok but no change to apply) counts as ok,
// so a bad answer never triggers a re-render.

type Verdict = { ok: boolean; change?: string };
const parse = (text: string): Verdict => {
  const fn = (mediaPrompt as unknown as { parseImageVerdict?: (t: string) => Verdict }).parseImageVerdict;
  expect(typeof fn, "parseImageVerdict is not exported from the media prompt module").toBe("function");
  return (fn as (t: string) => Verdict)(text);
};

describe("SP-04 image verdict parsing", () => {
  it("reads a not-ok verdict and its change, with prose around the JSON", () => {
    const v = parse('Sure, here is my verdict.\n{"ok": false, "change": "  Make the laptop screen glow blue and show a tired face  "}\nHope that helps!');
    expect(v.ok, "a not-ok verdict wrapped in prose was read as ok").toBe(false);
    expect(v.change).toBe("Make the laptop screen glow blue and show a tired face");
  });

  it("reads a verdict inside a markdown fence", () => {
    const v = parse('```json\n{"ok":false,"change":"New concept: a lighthouse in fog"}\n```');
    expect(v.ok, "a fenced not-ok verdict was read as ok").toBe(false);
    expect(v.change).toBe("New concept: a lighthouse in fog");
    expect(parse('```json\n{"ok": true}\n```').ok).toBe(true);
  });

  it("an ok verdict stays ok even when it carries a change", () => {
    expect(parse('{"ok": true, "change": "maybe a touch brighter"}').ok).toBe(true);
  });

  it("anything unusable counts as ok", () => {
    for (const text of [
      "",
      "I could not open the image file.",
      '{"ok": false, "change": "Make it',
      '{"ok": false}',
      '{"ok": false, "change": "   "}',
      "[1, 2, 3]",
    ]) {
      expect(parse(text).ok, `unusable answer read as not ok: ${JSON.stringify(text)}`).toBe(true);
    }
  });
});
