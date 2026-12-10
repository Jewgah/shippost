import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DraftOption } from "@/lib/draftParser";

// Acceptance checks (loopit SP-LB): on the board the "Which list" dropdown becomes two buttons side by
// side in one group named "Which list", the selected one pressed, the second one disabled when there is
// no viral idea, and a click switches the list and puts the selection back on the first post.
// No DOM in this repo: React's state hooks are replaced by a tiny store kept between renders (the board
// renders first, so its own hooks always take the first slots), every <button> created during a render
// is recorded so its onClick can be called, and the markup is read from renderToStaticMarkup.
// Nothing reaches the live app: fetch is stubbed.

const H = vi.hoisted(() => ({ store: new Map<number, unknown>(), slot: 0 }));

vi.mock("react", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const init = (v: unknown) => (typeof v === "function" ? (v as () => unknown)() : v);
  const over = {
    useState: (v: unknown) => {
      const k = H.slot++;
      const val = H.store.has(k) ? H.store.get(k) : init(v);
      const set = (nv: unknown) => {
        const prev = H.store.has(k) ? H.store.get(k) : val;
        H.store.set(k, typeof nv === "function" ? (nv as (p: unknown) => unknown)(prev) : nv);
      };
      return [val, set];
    },
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (f: unknown) => f,
    useMemo: (f: () => unknown) => f(),
    useRef: (v: unknown) => ({ current: v ?? null }),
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
// The media panel always gets the open post: its stand-in prints that option number.
vi.mock("@/components/VideoStudio", () => ({ default: (p: { option: number }) => createElement("i", { "data-open-option": p.option }) }));
vi.mock("@/components/LinkedInPreview", () => ({ default: () => null }));

import * as ReactNS from "react";
import TopPicks from "@/components/TopPicks";

// Classic JSX runtime under vitest: components read a global React. Its createElement is wrapped to
// record the props of every <button>, wherever it is rendered (the board or a child component).
type Props = Record<string, unknown> & { children?: ReactNode; onClick?: (e: unknown) => unknown };
let buttons: Props[] = [];
const realCreate = ReactNS.createElement as (...a: unknown[]) => unknown;
(globalThis as unknown as { React: unknown }).React = {
  ...ReactNS,
  createElement: (type: unknown, props: Props | null, ...children: unknown[]) => {
    if (type === "button") buttons.push({ ...(props ?? {}), children: children.length > 1 ? (children as ReactNode[]) : (children[0] as ReactNode) ?? props?.children });
    return realCreate(type, props, ...children);
  },
};

const DATE = "2026-12-01_090000";
const opt = (n: number, idea: boolean): DraftOption =>
  ({
    n,
    star: false,
    pillar: "build-in-public",
    topic: idea ? `idea post ${n}` : `top post ${n}`,
    score: 8,
    companyPost: `Hook line for option ${n}.\n\nBody.`,
    repostCaption: "",
    firstComment: "",
    companyPage: "",
    why: "",
    visual: "",
    video: "",
    raw: idea ? `## Option ${n}\n_Source:_ viral idea button` : `## Option ${n}`,
    parsed: true,
  }) as unknown as DraftOption;

// 4 generated posts and 2 viral ideas, limit 3: the labels read "Top 3 to post" and "Top 2 viral ideas".
const MIXED = [opt(1, false), opt(2, false), opt(3, false), opt(4, false), opt(5, true), opt(6, true)];
const NO_IDEAS = [opt(1, false), opt(2, false), opt(3, false), opt(4, false)];

function render(options: DraftOption[]) {
  buttons = [];
  H.slot = 0;
  const props = { date: DATE, options, posted: [], removed: [], queue: [], rendered: [], brandName: "Brand", hasLogo: false, authorName: "Author", cards: [], pick: 1, limit: 3 } as unknown as Parameters<typeof TopPicks>[0];
  return renderToStaticMarkup(createElement(TopPicks as never, props as never));
}

const textOf = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(textOf).join("") : isValidElement(n) ? textOf((n.props as { children?: ReactNode }).children) : "";
const plain = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&#x27;|&amp;|&nbsp;/g, " ").replace(/\s+/g, " ").trim();

// The element carrying role="group" and aria-label="Which list", up to its matching close tag.
function group(html: string): string | null {
  const open = [...html.matchAll(/<([a-z0-9]+)\b[^>]*>/g)].find((m) => /\brole="group"/.test(m[0]) && /\baria-label="Which list"/.test(m[0]));
  if (!open) return null;
  const tag = open[1];
  let depth = 0;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  re.lastIndex = open.index!;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.index!, m.index + m[0].length);
  }
  return html.slice(open.index!);
}
function groupButtons(html: string) {
  const g = group(html);
  expect(g, `SPLB-GROUP: no element with role="group" and aria-label="Which list" on the board\n${html.slice(0, 1500)}`).not.toBeNull();
  return [...g!.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((m) => ({
    attrs: m[1],
    label: plain(m[2]),
    pressed: /\baria-pressed="([^"]*)"/.exec(m[1])?.[1] ?? null,
    disabled: /\sdisabled=""/.test(m[1]),
    cls: /\bclass="([^"]*)"/.exec(m[1])?.[1] ?? "",
  }));
}
// The post the board has open, as handed to its media panel.
const activeOption = (html: string) => Number(/data-open-option="(\d+)"/.exec(html)?.[1]);
function click(match: (p: Props) => boolean, what: string) {
  const b = buttons.find(match);
  if (!b || typeof b.onClick !== "function") throw new Error(`SPLB-CLICK: no clickable button for ${what}`);
  b.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: {}, target: {} });
}
const listButton = (re: RegExp) => (p: Props) => p["aria-pressed"] !== undefined && re.test(textOf(p.children));
const postButton = (topic: string) => (p: Props) => p["aria-pressed"] === undefined && textOf(p.children).includes(topic);

beforeEach(() => {
  H.store.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});

describe("SP-LB the board's list switch is two buttons", () => {
  it("shows both lists as side-by-side buttons in the 'Which list' group, the open one pressed, with live counts; no viral idea disables the second", () => {
    const html = render(MIXED);
    expect(html, "SPLB-NO-SELECT: the 'Which list' dropdown must be gone").not.toMatch(/<select\b[^>]*aria-label="Which list"/);
    const bs = groupButtons(html);
    expect(bs.map((b) => b.label), "SPLB-LABELS: two buttons, live counts").toEqual(["Top 3 to post", "Top 2 viral ideas"]);
    expect(bs.map((b) => b.pressed), "SPLB-PRESSED: the open list is aria-pressed true, the other false").toEqual(["true", "false"]);
    expect(bs[0].cls, "SPLB-ACTIVE-LOOK: the pressed button must look different from the other").not.toBe(bs[1].cls);
    expect(bs.map((b) => b.disabled), "SPLB-ENABLED: with viral ideas both buttons are enabled").toEqual([false, false]);

    H.store.clear();
    const none = groupButtons(render(NO_IDEAS));
    expect(none.map((b) => b.label), "SPLB-LABELS-NONE").toEqual(["Top 3 to post", "Top 0 viral ideas"]);
    expect(none.map((b) => b.disabled), "SPLB-DISABLED: no viral idea disables the second button only").toEqual([false, true]);
    expect(none.map((b) => b.pressed), "SPLB-PRESSED-NONE").toEqual(["true", "false"]);
  });

  it("a click on a list button switches the list and puts the selection back on its first post, both ways", () => {
    render(MIXED);
    click(postButton("top post 3"), "the third generated post");
    let html = render(MIXED);
    expect(activeOption(html), "SPLB-CONTROL: clicking a post opens it").toBe(3);

    click(listButton(/viral ideas/), "the 'viral ideas' list button");
    html = render(MIXED);
    const bs = groupButtons(html);
    expect(bs.map((b) => b.pressed), "SPLB-SWITCH: after the click the viral ideas button is the pressed one").toEqual(["false", "true"]);
    expect(html, "SPLB-SWITCH: the viral ideas list is shown").toContain("idea post 5");
    expect(html, "SPLB-SWITCH: the generated list is no longer shown").not.toContain("top post 2");
    expect(activeOption(html), "SPLB-FIRST: the selection goes back to the first viral idea").toBe(5);

    click(postButton("idea post 6"), "the second viral idea");
    expect(activeOption(render(MIXED)), "SPLB-CONTROL: clicking the second idea opens it").toBe(6);
    click(listButton(/to post/), "the 'to post' list button");
    html = render(MIXED);
    expect(groupButtons(html).map((b) => b.pressed), "SPLB-SWITCH-BACK: the 'to post' button is pressed again").toEqual(["true", "false"]);
    expect(activeOption(html), "SPLB-FIRST-BACK: the selection goes back to the first generated post").toBe(1);
  });
});
