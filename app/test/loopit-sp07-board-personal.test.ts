import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DraftOption } from "@/lib/draftParser";

// Acceptance checks (loopit SP-07): the dashboard board is personal-only. No page card picker, no
// company or repost wording, the author card picker only when the post has a first comment, and
// every queue item the board creates or touches is mode "personal".
// TopPicks is called as a plain function with inert hooks (no DOM in this repo), its tree is
// rendered to static markup for the wording, and its buttons' handlers are called directly with a
// stubbed fetch: nothing reaches the live app or LinkedIn.

vi.mock("react", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const init = (v: unknown) => (typeof v === "function" ? (v as () => unknown)() : v);
  const over = {
    useState: (v: unknown) => [init(v), () => {}],
    useReducer: (_r: unknown, v: unknown) => [v, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (f: unknown) => f,
    useMemo: (f: () => unknown) => f(),
    useRef: (v: unknown) => ({ current: v ?? null }),
    useTransition: () => [false, (f: () => void) => f()],
  };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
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

// The app compiles JSX with the classic runtime here (tsconfig jsx: preserve), so components need a global React.
(globalThis as unknown as { React: typeof ReactNS }).React = ReactNS;

const CARDS = [
  { id: "hakolkal", name: "HakolKal", host: "hakolkal.com", text: "More of what I build: https://hakolkal.com" },
  { id: "brollwise", name: "Brollwise", host: "brollwise.com", text: "Cut b-roll faster: https://brollwise.com" },
];

const opt = (n: number, firstComment: string): DraftOption =>
  ({
    n,
    star: n === 1,
    pillar: "build-in-public",
    topic: `topic number ${n}`,
    score: 8.5,
    companyPost: `Hook line for option ${n}.\n\nBody of the post.`,
    repostCaption: `Caption that sits over the shared post ${n}.`,
    firstComment,
    companyPage: "",
    why: "_Why it works:_ a reason.",
    visual: "",
    video: "",
    raw: `## Option ${n}`,
    parsed: true,
  }) as unknown as DraftOption;

type Q = { id: string; option: number; status: string; approved: boolean; mode?: string; pageCard?: string | null; authorCard?: string | null };

function board(options: DraftOption[], queue: Q[] = []) {
  const props = {
    date: "2026-12-01_090000",
    options,
    posted: [],
    removed: [],
    queue,
    rendered: [],
    brandName: "Brand",
    hasLogo: false,
    authorName: "Author",
    hasAvatar: false,
    cards: CARDS,
    pick: options[0].n,
  } as unknown as Parameters<typeof TopPicks>[0];
  const tree = (TopPicks as unknown as (p: unknown) => ReactElement)(props);
  const html = renderToStaticMarkup(tree);
  const text = html.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ");
  return { tree, html, text };
}

const textOf = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(textOf).join("") : isValidElement(n) ? textOf((n.props as { children?: ReactNode }).children) : "";

function buttons(n: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(n)) n.forEach((c) => buttons(c, out));
  else if (isValidElement(n)) {
    if (n.type === "button") out.push(n);
    buttons((n.props as { children?: ReactNode }).children, out);
  }
  return out;
}

async function click(tree: ReactElement, label: RegExp) {
  const b = buttons(tree).find((x) => label.test(textOf(x)));
  if (!b) throw new Error(`no button matching ${label}`);
  await (b.props as { onClick: () => unknown }).onClick();
}

let calls: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url: String(url), body });
    const payload = body.option !== undefined && !body.action ? { item: { id: "created-1" }, video: null } : { ok: true, jobs: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  });
});

const linkedin = () => calls.filter((c) => c.url.includes("/api/linkedin"));

describe("SP-07 board is personal-only", () => {
  it("a post with a first comment offers only Your comment, no page card, no company or repost wording, and creates a personal item", async () => {
    const { tree, html, text } = board([opt(1, "The repo: https://example.com/x"), opt(2, "")]);
    expect(html, "the Your comment card picker shows for a post with a first comment").toMatch(/Your comment/i);
    expect(html).toContain("brollwise.com");
    expect(text, "page card picker still rendered on the board").not.toMatch(/page comment/i);
    expect(text, "repost wording still rendered on the board").not.toMatch(/repost/i);
    expect(text, "company wording still rendered on the board").not.toMatch(/company/i);

    await click(tree, /approve/i);
    const created = linkedin().filter((c) => c.body.option !== undefined && !c.body.action);
    expect(created.length, "approving a fresh post creates one queue item").toBe(1);
    expect(created[0].body.mode).toBe("personal");
    expect(created[0].body.page, "a page card sent with a personal item").toBeUndefined();
    expect(linkedin().every((c) => c.body.mode === undefined || c.body.mode === "personal")).toBe(true);
  });

  it("a post with no first comment shows the None line and no card picker, and Post now keeps every item personal", async () => {
    const { tree, text } = board([opt(3, ""), opt(4, "The repo: https://example.com/y")], [
      { id: "old-company-item", option: 3, status: "queued", approved: false, mode: "company", pageCard: "hakolkal.gif", authorCard: "hakolkal.gif" },
    ]);
    expect(text).toMatch(/None: posted on its own/);
    expect(text, "a card picker shows for a post with no first comment").not.toMatch(/your comment|page comment/i);
    expect(text, "repost wording still rendered for a post with no first comment").not.toMatch(/repost/i);
    expect(text, "company wording still rendered for a post with no first comment").not.toMatch(/company/i);

    await click(tree, /post now/i);
    const sent = linkedin();
    expect(sent.length, "Post now on a queued item calls the queue API").toBeGreaterThan(0);
    expect(sent.some((c) => c.body.action === "mode" && c.body.id === "old-company-item" && c.body.mode === "personal")).toBe(true);
    expect(sent.some((c) => c.body.action === "trigger")).toBe(true);
    expect(sent.every((c) => c.body.mode === undefined || c.body.mode === "personal")).toBe(true);
    expect(sent.every((c) => c.body.page === undefined)).toBe(true);
  });
});
