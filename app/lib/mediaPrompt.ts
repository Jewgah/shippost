import { firstRenderablePrompt } from "./draftParser";

/** The image prompt a post renders with: its own first AI prompt, or a plain photo prompt from the topic. */
export const imagePromptFor = (topic: string, visual: string) =>
  firstRenderablePrompt(visual) ?? `candid editorial photo about "${topic}", a developer's desk, available light only, shot on 35mm, subtle grain`;
