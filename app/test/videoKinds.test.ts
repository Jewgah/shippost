import { it, expect } from "vitest";
import { isVideoKind } from "@/lib/videoKinds";

it("accepts only the listed marketing-studio video skills", () => {
  expect(isVideoKind("scenario-ad")).toBe(true);
  for (const k of ["ship", "__proto__", "toString", "../x", 3, undefined]) expect(isVideoKind(k)).toBe(false);
});
