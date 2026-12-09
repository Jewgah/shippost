import { firstRenderablePrompt } from "./draftParser";

/** The image prompt a post renders with: its own first AI prompt, or a plain photo prompt from the topic. */
export const imagePromptFor = (topic: string, visual: string) =>
  // No quoted title: a diffusion model paints quoted words as (garbled) text on the image.
  firstRenderablePrompt(visual) ??
  `candid editorial photo, a developer's desk, mood of ${topic.replace(/["'“”‘’]/g, "")}, available light only, shot on 35mm, subtle grain, no text, no letters, no numbers`;

/** The art director's verdict on a rendered image, read from the model's text. Anything unusable counts as
 *  ok, so a flaky check never costs the author an extra render. (Own scan: lib/claude.ts is server-only.) */
export function parseImageVerdict(text: string): { ok: boolean; change: string } {
  const body = String(text ?? "");
  for (let i = body.indexOf("{"); i >= 0; i = body.indexOf("{", i + 1)) {
    for (let j = body.indexOf("}", i); j >= 0; j = body.indexOf("}", j + 1)) {
      let v: unknown;
      try {
        v = JSON.parse(body.slice(i, j + 1));
      } catch {
        continue;
      }
      if (!v || typeof v !== "object" || !("ok" in v)) break;
      if (body.slice(0, i).trimEnd().endsWith("[")) break; // a JSON array is not a verdict
      const { ok, change } = v as { ok: unknown; change?: unknown };
      const c = typeof change === "string" ? change.trim() : "";
      return ok === false && c ? { ok: false, change: c } : { ok: true, change: "" };
    }
  }
  return { ok: true, change: "" };
}
