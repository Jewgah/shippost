import { describe, it, expect } from "vitest";
import { limitRetryAt, oldestQueued } from "@/lib/videoQueue";

// Local-time instants: the reset time in the limit message is the machine's own clock.
const at = (h: number, m = 0, day = 7) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const MARGIN = 2 * 60 * 1000;

describe("limitRetryAt", () => {
  it("reads the reset time of the subscription limit message, as the next local occurrence plus 2 min", () => {
    const now = at(14, 0);
    expect(limitRetryAt("You've hit your 5-hour limit · resets 4:15pm", now)).toBe(at(16, 15) + MARGIN);
    expect(limitRetryAt("You've hit your weekly limit · resets 11pm", now)).toBe(at(23, 0) + MARGIN);
    expect(limitRetryAt("You've hit your 5-hour limit · resets 1:30am (Asia/Jerusalem)", now)).toBe(at(1, 30, 8) + MARGIN);
    expect(limitRetryAt("5-hour limit reached · resets at 6am", now)).toBe(at(6, 0, 8) + MARGIN);
  });

  it("rolls to tomorrow when the time already passed today, and handles 12am / 12pm", () => {
    expect(limitRetryAt("You've hit your limit · resets 9:00am", at(10, 0))).toBe(at(9, 0, 8) + MARGIN);
    expect(limitRetryAt("You've hit your limit · resets 12am", at(10, 0))).toBe(at(0, 0, 8) + MARGIN);
    expect(limitRetryAt("You've hit your limit · resets 12pm", at(10, 0))).toBe(at(12, 0) + MARGIN);
    expect(limitRetryAt("You've hit your limit · resets 16:45", at(10, 0))).toBe(at(16, 45) + MARGIN);
  });

  it("is null when there is no readable reset time or no limit at all", () => {
    const now = at(10, 0);
    expect(limitRetryAt("You've hit your 5-hour limit", now)).toBeNull();
    expect(limitRetryAt("You've hit your limit · resets soon", now)).toBeNull();
    expect(limitRetryAt("You've hit your limit · resets 13pm", now)).toBeNull();
    expect(limitRetryAt("no video made", now)).toBeNull();
    expect(limitRetryAt("the render resets 4pm", now)).toBeNull();
    expect(limitRetryAt("", now)).toBeNull();
  });
});

describe("oldestQueued", () => {
  it("picks the queued job that waited longest, ignoring the other states", () => {
    const jobs = [
      { draft: "2026-12-01", option: 1, state: "running", queuedAt: 1 },
      { draft: "2026-12-01", option: 2, state: "queued", queuedAt: 300 },
      { draft: "2026-12-02", option: 4, state: "queued", queuedAt: 200 },
      { draft: "2026-12-02", option: 5, state: "failed", queuedAt: 100 },
    ];
    expect(oldestQueued(jobs)).toMatchObject({ draft: "2026-12-02", option: 4 });
    expect(oldestQueued(jobs.filter((j) => j.state !== "queued"))).toBeNull();
    expect(oldestQueued([])).toBeNull();
  });
});
