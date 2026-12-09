import { it, expect } from "vitest";
import { fresh, newComments, statsStale } from "../scripts/replies-watch.mjs";

const now = Date.parse("2026-12-10T12:00:00Z");
it("watches only native posts younger than 48 h", () => {
  const posts = [
    { urn: "urn:li:activity:7535989463299072000", kind: "native", date: "2026-12-09T13:00:00Z" },
    { urn: "urn:li:activity:1'; rm -rf x", kind: "native", date: "2026-12-09T13:00:00Z" },
    { urn: "urn:li:activity:7535989463299072001", kind: "native", date: "2026-12-08T11:00:00Z" }, // 49 h
    { urn: "urn:li:activity:7535989463299072002", kind: "share", date: "2026-12-10T10:00:00Z" },
    { urn: "urn:li:activity:7535989463299072003", kind: "native", date: "not a date" },
  ];
  expect(fresh(posts, now).map((p: { urn: string }) => p.urn)).toEqual(["urn:li:activity:7535989463299072000"]);
  expect(fresh(undefined, now)).toEqual([]);
});
it("counts only unanswered comments from others that were not there before", () => {
  const before = { comments: [{ key: "x:old", mine: false, answered: false }] };
  const after = {
    comments: [
      { key: "x:old", mine: false, answered: false },
      { key: "y:new", mine: false, answered: false },
      { key: "me:reply", mine: true, answered: false },
      { key: "z:done", mine: false, answered: true },
    ],
  };
  expect(newComments(before, after).map((c: { key: string }) => c.key)).toEqual(["y:new"]);
  expect(newComments(null, after).map((c: { key: string }) => c.key)).toEqual(["x:old", "y:new"]);
});
it("refreshes stats when they are old or older than the last published post", () => {
  expect(statsStale(undefined, [], now)).toBe(true);
  expect(statsStale("2026-12-10T05:00:00Z", [], now)).toBe(true); // 7 h
  expect(statsStale("2026-12-10T10:00:00Z", ["2026-12-10T09:00:00Z"], now)).toBe(false);
  expect(statsStale("2026-12-10T10:00:00Z", ["2026-12-10T11:00:00Z"], now)).toBe(true);
});
