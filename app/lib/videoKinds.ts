// The marketing-studio skills that render a video, offered under "Generate media". Each one is a
// SKILL.md in video.studioDir/skills/<kind>; make-video.mjs keeps its own hard rules on top
// (4:5, no paid voice or generation), so a skill that normally uses a paid voice renders without it.
export const VIDEO_KINDS = {
  "social-clip": "Social clip",
  "scenario-ad": "Scenario ad (story)",
  "app-moment": "App moment ad",
  "product-demo": "Product demo",
  "launch-video": "Launch video",
  "logo-reveal": "Logo reveal",
} as const;
export type VideoKind = keyof typeof VIDEO_KINDS;
export const isVideoKind = (k: unknown): k is VideoKind => typeof k === "string" && Object.hasOwn(VIDEO_KINDS, k);
