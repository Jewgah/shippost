import { describe, it, expect } from "vitest";
import { airy } from "@/lib/ideas";

describe("airy", () => {
  it("breaks a one-block post after each sentence", () => {
    expect(airy("I fixed it. Now what? It works!")).toBe("I fixed it.\n\nNow what?\n\nIt works!");
  });
  it("keeps quotes with their sentence and leaves laid-out posts alone", () => {
    expect(airy(`He said 'done.' Then not.`)).toBe(`He said 'done.'\n\nThen not.`);
    expect(airy("Line one.\n\nLine two. Still two.")).toBe("Line one.\n\nLine two. Still two.");
  });
});
