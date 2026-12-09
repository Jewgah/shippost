import { firstRenderablePrompt } from "./draftParser";

/** The image prompt a post renders with: its own first AI prompt, or a plain photo prompt from the topic. */
export const imagePromptFor = (topic: string, visual: string) =>
  // No quoted title: a diffusion model paints quoted words as (garbled) text on the image.
  firstRenderablePrompt(visual) ??
  `candid editorial photo, a developer's desk, mood of ${topic.replace(/["'“”‘’]/g, "")}, available light only, shot on 35mm, subtle grain, no text, no letters, no numbers`;
