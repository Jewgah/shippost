import { describe, it, expect, vi } from "vitest";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The top bar's channel switch is built from CHANNELS: one link per channel on wide screens, the
// same list as a select on phones, the current page's channel marked in both.
// The components are compiled with the classic JSX transform under vitest: they need React in scope.
(globalThis as { React?: typeof React }).React = React;
let pathname = "/";
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ push() {}, refresh() {} }) }));

async function render(p: string) {
  pathname = p;
  const { default: TopBar } = await import("@/components/TopBar");
  return renderToStaticMarkup(createElement(TopBar, { brandName: "Acme" }));
}
const navOf = (html: string) => /<nav aria-label="Channel"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "";

describe("TopBar channel switch", () => {
  it("has one tab per channel, in order, with the current one marked", async () => {
    const html = await render("/instagram/draft/2026-12-10_120000");
    const nav = navOf(html);
    expect([...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["/", "/x", "/facebook", "/instagram", "/reddit", "/tiktok"]);
    expect([...nav.matchAll(/<a[^>]*aria-current="page"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Instagram"]);
  });

  it("offers the same six channels as a select for phones, the current one selected", async () => {
    const html = await render("/reddit");
    const select = /<select[^>]*aria-label="Channel"[^>]*>(.*?)<\/select>/s.exec(html)?.[0] ?? "";
    expect(select).toMatch(/sm:hidden/);
    expect([...select.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1])).toEqual(["linkedin", "x", "facebook", "instagram", "reddit", "tiktok"]);
    expect(select).toMatch(/<option value="reddit" selected="">/);
    expect(navOf(html)).toBeTruthy();
    expect(/<nav aria-label="Channel" class="([^"]*)"/.exec(html)?.[1]).toMatch(/hidden.*sm:flex/);
  });

  it("lets the header wrap to a second row on a phone and stay one row from sm up", async () => {
    const html = await render("/facebook");
    const row = /<header[^>]*><div class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(row.split(" ")).toEqual(expect.arrayContaining(["flex-wrap", "sm:flex-nowrap"]));
  });

  it("marks LinkedIn on the home page and on a LinkedIn draft", async () => {
    for (const p of ["/", "/draft/2026-12-10_120000"]) {
      const nav = navOf(await render(p));
      expect([...nav.matchAll(/<a[^>]*aria-current="page"[^>]*>([^<]+)</g)].map((m) => m[1]), p).toEqual(["LinkedIn"]);
    }
  });

  it("links Projects before the channel tabs, and on /projects marks it instead of a channel", async () => {
    const html = await render("/projects");
    const at = html.indexOf('href="/projects"');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(html.indexOf('<nav aria-label="Channel"'));
    expect(/<a[^>]*href="\/projects"[^>]*>/.exec(html)?.[0]).toContain('aria-current="page"');
    expect(navOf(html)).not.toContain("aria-current");
    expect(/<a[^>]*href="\/projects"[^>]*>/.exec(await render("/x"))?.[0]).not.toContain("aria-current");
  });
});
