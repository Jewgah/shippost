import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import type { DraftOption } from "@/lib/draftParser";

// The pencil on the board's Top picks (TopPicks.tsx): it swaps the post preview for a textarea
// holding the post, Save sends PATCH /api/drafts/<id> {option, text}, Escape cancels and
// Cmd/Ctrl+Enter saves. TopPicks is called as a plain function (no DOM in this repo) with a tiny
// stateful useState, so a click or a key changes the next render. fetch is stubbed.

const hooks = vi.hoisted(() => ({ states: [] as unknown[], i: 0, refreshed: 0 }));
vi.mock("react", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const init = (v: unknown) => (typeof v === "function" ? (v as () => unknown)() : v);
  const useState = (v: unknown) => {
    const k = hooks.i++;
    if (!(k in hooks.states)) hooks.states[k] = init(v);
    const set = (nv: unknown) => {
      hooks.states[k] = typeof nv === "function" ? (nv as (p: unknown) => unknown)(hooks.states[k]) : nv;
    };
    return [hooks.states[k], set];
  };
  const over = {
    useState,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (f: unknown) => f,
    useMemo: (f: () => unknown) => f(),
    useRef: (v: unknown) => ({ current: v ?? null }),
  };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => void hooks.refreshed++, push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
}));
vi.mock("framer-motion", () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  const motion = new Proxy({}, { get: (_t, tag: string) => (p: Record<string, unknown>) => createElement(tag, { className: p.className as string }, p.children as ReactNode) });
  return { AnimatePresence: Pass, motion, useReducedMotion: () => true };
});
vi.mock("@/components/VideoStudio", () => ({ default: () => null }));
vi.mock("@/components/LinkedInPreview", () => ({ default: () => null }));

import * as ReactNS from "react";
import TopPicks from "@/components/TopPicks";

(globalThis as unknown as { React: typeof ReactNS }).React = ReactNS;

const DATE = "2031-05-01_090000";
const POST = "Hook line of the post.\n\nBody of the post.";
const opt = (n: number): DraftOption =>
  ({ n, star: n === 1, pillar: "lesson", topic: `topic ${n}`, score: 8, companyPost: n === 1 ? POST : `Post ${n}.`, repostCaption: "", firstComment: "", companyPage: "", why: "", visual: "", video: "", raw: `## Option ${n}`, parsed: true }) as unknown as DraftOption;

type Q = { id: string; option: number; status: string; approved: boolean; mode?: string };
let queue: Q[] = [];
const render = () => {
  hooks.i = 0;
  const props = { date: DATE, options: [opt(1), opt(2)], posted: [], removed: [], queue, rendered: [], brandName: "Acme", hasLogo: false, authorName: "Author", cards: [], pick: 1 };
  return (TopPicks as unknown as (p: unknown) => ReactElement)(props);
};

function find(n: ReactNode, test: (e: ReactElement) => boolean): ReactElement | null {
  if (Array.isArray(n)) {
    for (const c of n) {
      const f = find(c, test);
      if (f) return f;
    }
    return null;
  }
  if (!isValidElement(n)) return null;
  if (test(n)) return n;
  return find((n.props as { children?: ReactNode }).children, test);
}
const textOf = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(textOf).join("") : isValidElement(n) ? textOf((n.props as { children?: ReactNode }).children) : "";
type Handlers = { onClick(...a: unknown[]): unknown; onChange(...a: unknown[]): unknown; onKeyDown(...a: unknown[]): unknown };
const props = (e: ReactElement | null) => (e?.props ?? {}) as { [k: string]: unknown } & Handlers;
const pencil = (t: ReactElement) => find(t, (e) => e.type === "button" && props(e)["aria-label"] === "Edit the text by hand");
const area = (t: ReactElement) => find(t, (e) => e.type === "textarea");
const button = (t: ReactElement, label: string) => find(t, (e) => e.type === "button" && textOf(e).trim() === label);
const key = (k: string, mod: Partial<{ metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key: k, metaKey: false, ctrlKey: false, ...mod, preventDefault() {} });
const flush = () => new Promise((r) => setTimeout(r, 0));

let calls: { url: string; method: string; body: Record<string, unknown> }[] = [];
let reply: { status: number; body: Record<string, unknown> } = { status: 200, body: { ok: true, changed: true, unapproved: false } };
beforeEach(() => {
  hooks.states = [];
  hooks.refreshed = 0;
  queue = [];
  calls = [];
  reply = { status: 200, body: { ok: true, changed: true, unapproved: false } };
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : {} });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  });
});

describe("the board's pencil (hand edit)", () => {
  it("is on the preview, labelled and titled, and opens a textarea holding the post in its place", () => {
    const p = pencil(render());
    expect(p, "no pencil on the post preview").not.toBeNull();
    expect(props(p).title).toBe("Edit the text by hand");
    props(p).onClick();
    const t = render();
    expect(props(area(t)).value).toBe(POST);
    expect(pencil(t), "the pencil stays while the textarea is open").toBeNull();
    expect(button(t, "Save")).not.toBeNull();
    expect(button(t, "Cancel")).not.toBeNull();
  });

  it("is not offered while the post is going out", () => {
    queue = [{ id: "q1", option: 1, status: "posting", approved: true, mode: "personal" }];
    expect(pencil(render())).toBeNull();
  });

  it("Cmd+Enter saves the typed text for that option, then closes the editor and refreshes", async () => {
    props(pencil(render())).onClick();
    props(area(render())).onChange({ target: { value: "Typed by hand." } });
    props(area(render())).onKeyDown(key("Enter", { metaKey: true }));
    await flush();
    const patch = calls.filter((c) => c.method === "PATCH");
    expect(patch).toEqual([{ url: `/api/drafts/${DATE}`, method: "PATCH", body: { option: 1, text: "Typed by hand." } }]);
    const t = render();
    expect(area(t)).toBeNull();
    expect(pencil(t)).not.toBeNull();
    expect(hooks.refreshed).toBe(1);
    expect(textOf(t)).toContain("Text saved.");
  });

  it("Ctrl+Enter saves too; a plain Enter only types", async () => {
    props(pencil(render())).onClick();
    props(area(render())).onKeyDown(key("Enter"));
    await flush();
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    props(area(render())).onKeyDown(key("Enter", { ctrlKey: true }));
    await flush();
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  });

  it("Escape cancels: nothing is sent, the preview is back", async () => {
    props(pencil(render())).onClick();
    props(area(render())).onChange({ target: { value: "Never saved." } });
    props(area(render())).onKeyDown(key("Escape"));
    await flush();
    const t = render();
    expect(area(t)).toBeNull();
    expect(pencil(t)).not.toBeNull();
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });

  it("a refused save keeps the editor and the typed text, and shows the server's message", async () => {
    reply = { status: 409, body: { error: "this post is going out right now: its text can no longer change" } };
    props(pencil(render())).onClick();
    props(area(render())).onChange({ target: { value: "Kept on error." } });
    await props(button(render(), "Save")).onClick();
    const t = render();
    expect(props(area(t)).value).toBe("Kept on error.");
    expect(textOf(t)).toContain("this post is going out right now");
    expect(hooks.refreshed).toBe(0);
  });

  it("says when the approval came off", async () => {
    reply = { status: 200, body: { ok: true, changed: true, unapproved: true } };
    queue = [{ id: "q1", option: 1, status: "queued", approved: true, mode: "personal" }];
    props(pencil(render())).onClick();
    props(area(render())).onChange({ target: { value: "New wording." } });
    await props(button(render(), "Save")).onClick();
    expect(textOf(render())).toContain("the approval is off");
  });

  it("Approve and Post now wait while the editor is open", async () => {
    props(pencil(render())).onClick();
    await props(find(render(), (e) => e.type === "button" && /Approve for next slot/.test(textOf(e)))).onClick();
    expect(calls.filter((c) => c.url.includes("/api/linkedin"))).toEqual([]);
    expect(textOf(render())).toContain("Save or cancel the text you are editing first");
  });
});
