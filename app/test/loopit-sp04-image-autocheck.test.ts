import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";

// Acceptance check (loopit SP-04): after "Generate media > Generate image" renders an image, the
// media box asks the art-director check (POST /api/media-about {action:"check"}) and, when the
// verdict is not ok, rewrites the prompt with that change (the existing instruction POST) and
// renders ONE more time. A regenerate asked through "About this media" is not auto-checked. A
// failed or unusable check leaves the first image with no error shown.
// No DOM in this repo: a tiny hook runtime below keeps VideoStudio's state between renders and
// runs its effects, timers are faked, and fetch is stubbed. Nothing reaches the live app or ComfyUI.

const rt = vi.hoisted(() => ({
  active: false,
  idx: 0,
  slots: [] as unknown[],
  pendingEffects: [] as { i: number; fn: () => unknown }[],
  dirty: false,
}));

vi.mock("react", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const init = (v: unknown) => (typeof v === "function" ? (v as () => unknown)() : v);
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
  type Slot = { value?: unknown; set?: (v: unknown) => void; deps?: unknown[]; cleanup?: unknown };
  const slot = (): [Slot, number, boolean] => {
    const i = rt.idx++;
    const fresh = !(i in rt.slots);
    if (fresh) rt.slots[i] = {};
    return [rt.slots[i] as Slot, i, fresh];
  };
  const useState = (v: unknown) => {
    if (!rt.active) return [init(v), () => {}];
    const [s, , fresh] = slot();
    if (fresh) {
      s.value = init(v);
      s.set = (n: unknown) => {
        const next = typeof n === "function" ? (n as (p: unknown) => unknown)(s.value) : n;
        if (!Object.is(next, s.value)) {
          s.value = next;
          rt.dirty = true;
        }
      };
    }
    return [s.value, s.set];
  };
  const useReducer = (r: (s: unknown, a: unknown) => unknown, v: unknown, i3?: (x: unknown) => unknown) => {
    if (!rt.active) return [i3 ? i3(v) : v, () => {}];
    const [s, , fresh] = slot();
    if (fresh) {
      s.value = i3 ? i3(v) : v;
      s.set = (a: unknown) => {
        const next = r(s.value, a);
        if (!Object.is(next, s.value)) {
          s.value = next;
          rt.dirty = true;
        }
      };
    }
    return [s.value, s.set];
  };
  const useRef = (v: unknown) => {
    if (!rt.active) return { current: v ?? null };
    const [s, , fresh] = slot();
    if (fresh) s.value = { current: v ?? null };
    return s.value;
  };
  const memo = (f: () => unknown, deps?: unknown[]) => {
    if (!rt.active) return f();
    const [s, , fresh] = slot();
    if (fresh || !deps || !same(s.deps, deps)) {
      s.value = f();
      s.deps = deps;
    }
    return s.value;
  };
  const useEffect = (fn: () => unknown, deps?: unknown[]) => {
    if (!rt.active) return;
    const [s, i, fresh] = slot();
    if (fresh || !deps || !same(s.deps, deps)) {
      s.deps = deps;
      rt.pendingEffects.push({ i, fn });
    }
  };
  const over = {
    useState,
    useReducer,
    useRef,
    useEffect,
    useLayoutEffect: useEffect,
    useInsertionEffect: useEffect,
    useMemo: memo,
    useCallback: (f: unknown, deps?: unknown[]) => memo(() => f, deps),
    useId: () => "sp04-id",
    useTransition: () => [false, (f: () => void) => f()],
    useDeferredValue: (v: unknown) => v,
  };
  return { ...actual, ...over, default: { ...(actual.default as object), ...over } };
});
const router = vi.hoisted(() => ({ refresh() {}, push() {}, replace() {}, back() {}, prefetch() {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
}));

import * as ReactNS from "react";
import VideoStudio from "@/components/VideoStudio";

(globalThis as unknown as { React: typeof ReactNS }).React = ReactNS;

type Props = Parameters<typeof VideoStudio>[0];
const PROPS = { date: "2026-12-01_090000", option: 1, hasVideo: false, hasImage: true, onImage: () => {}, topic: "a night build", visual: "" } as Props;

let tree: ReactElement | null = null;
let texts: string[] = [];

function expand(n: ReactNode): ReactNode {
  if (Array.isArray(n)) return n.map(expand);
  if (!isValidElement(n)) return n;
  if (typeof n.type === "function") return expand((n.type as (p: unknown) => ReactNode)(n.props));
  const p = n.props as { children?: ReactNode };
  return { ...n, props: { ...(n.props as object), children: expand(p.children) } } as ReactElement;
}
const textOf = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number"
    ? String(n)
    : Array.isArray(n)
      ? n.map(textOf).join(" ")
      : isValidElement(n)
        ? textOf((n.props as { children?: ReactNode }).children)
        : "";
function find(n: ReactNode, pred: (e: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(n)) n.forEach((c) => find(c, pred, out));
  else if (isValidElement(n)) {
    if (pred(n)) out.push(n);
    find((n.props as { children?: ReactNode }).children, pred, out);
  }
  return out;
}

function render() {
  for (let pass = 0; pass < 25; pass++) {
    rt.dirty = false;
    rt.idx = 0;
    rt.active = true;
    let out: ReactNode;
    try {
      out = (VideoStudio as unknown as (p: Props) => ReactNode)(PROPS);
    } finally {
      rt.active = false;
    }
    tree = expand(out) as ReactElement;
    texts.push(textOf(tree).replace(/\s+/g, " "));
    const effects = rt.pendingEffects.splice(0);
    for (const { i, fn } of effects) {
      const s = rt.slots[i] as { cleanup?: unknown };
      if (typeof s.cleanup === "function") (s.cleanup as () => void)();
      s.cleanup = fn();
    }
    if (!rt.dirty) return;
  }
}
const lastText = () => texts[texts.length - 1] ?? "";
const realImmediate = () => new Promise<void>((r) => setImmediate(r));

async function settle(rounds = 8) {
  for (let k = 0; k < rounds; k++) {
    for (let j = 0; j < 5; j++) await realImmediate();
    render();
    await vi.advanceTimersByTimeAsync(3100);
    for (let j = 0; j < 5; j++) await realImmediate();
    render();
  }
}
async function clickButton(label: RegExp) {
  const b = find(tree, (e) => e.type === "button" && label.test(textOf(e)))[0];
  if (!b) throw new Error(`no button matching ${label} in: ${lastText()}`);
  const p = b.props as { onClick?: (e: unknown) => unknown; disabled?: boolean };
  if (p.disabled) throw new Error(`button ${label} is disabled in: ${lastText()}`);
  await p.onClick?.({ preventDefault() {}, stopPropagation() {} });
  await settle(1);
}
async function generateImage() {
  await clickButton(/Generate media/);
  await clickButton(/Generate image/);
}

// ---- fetch stub ----
type Call = { url: string; method: string; body: Record<string, unknown> };
let calls: Call[] = [];
let verdict: () => Response | Promise<Response>;
let holdCheck: Promise<void> | null = null;
let releaseCheck: () => void = () => {};
let pollsUntilDone = 0;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  rt.slots = [];
  rt.pendingEffects = [];
  tree = null;
  texts = [];
  calls = [];
  holdCheck = null;
  pollsUntilDone = 0;
  verdict = () => json({ ok: true });
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const method = (init?.method ?? "GET").toUpperCase();
    let body: Record<string, unknown> = {};
    try {
      body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    } catch {
      /* not JSON */
    }
    const u = String(url);
    calls.push({ url: u, method, body });
    if (u.startsWith("/api/video")) return json({ job: null, chat: [], brief: null });
    if (u.startsWith("/api/render")) {
      if (method === "POST") {
        pollsUntilDone = 1;
        return json({ started: true });
      }
      if (pollsUntilDone > 0) {
        pollsUntilDone--;
        return json({ running: true, lastResult: null });
      }
      return json({ running: false, lastResult: { ok: true } });
    }
    if (u.startsWith("/api/media-about")) {
      if (method === "GET") return json({ kind: "image", why: "It shows the night build.", prompt: "first prompt" });
      if (body.action === "check") {
        if (holdCheck) await holdCheck;
        return verdict();
      }
      if (body.action === "suggest") return json({ suggestion: "Make it warmer" });
      if (typeof body.instruction === "string") return json({ kind: "image", prompt: `REWRITTEN PROMPT: ${body.instruction}` });
    }
    return json({});
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const renders = () => calls.filter((c) => c.url.startsWith("/api/render") && c.method === "POST");
const checks = () => calls.filter((c) => c.url.startsWith("/api/media-about") && c.body.action === "check");
const rewrites = () => calls.filter((c) => c.url.startsWith("/api/media-about") && c.method === "POST" && typeof c.body.instruction === "string");

describe("SP-04 Generate image is checked, and improved once", () => {
  it("a not-ok verdict rewrites the prompt with its change and renders exactly one more time, and the next click is checked again", async () => {
    render();
    await settle(1);
    holdCheck = new Promise<void>((r) => (releaseCheck = r));
    verdict = () => json({ ok: false, change: "Make the coffee cup steam" });
    await generateImage();
    await settle(4);
    expect(renders().length, "the first render was not started").toBe(1);
    expect(checks().length, "expected the art-director check to be asked after the render finished").toBe(1);
    expect(lastText(), "the media box does not say it is checking the image").toMatch(/Checking the image/i);
    releaseCheck();
    await settle(12);

    expect(rewrites().length, "the not-ok change was not sent to rewrite the prompt").toBe(1);
    expect(rewrites()[0].body.instruction).toBe("Make the coffee cup steam");
    expect(renders().length, "a not-ok verdict must render exactly one more time, never loop").toBe(2);
    expect(renders()[1].body.prompt, "the second render did not use the rewritten prompt").toBe("REWRITTEN PROMPT: Make the coffee cup steam");
    expect(texts.some((t) => /Improving the image: Make the coffee cup steam/i.test(t)), "the media box never said what it is improving").toBe(true);
    expect(lastText()).not.toMatch(/Checking the image|Improving the image/i);

    // A second click starts its own check, with its own single re-render budget.
    const checksBefore = checks().length;
    verdict = () => json({ ok: true });
    await generateImage();
    await settle(12);
    expect(renders().length, "the second click did not render").toBe(3);
    expect(checks().length, "the second click's image was not checked").toBeGreaterThan(checksBefore);
    expect(rewrites().length, "an ok verdict must not rewrite the prompt").toBe(1);
  });

  it("a failed or unusable check keeps the first image, shows no error and never re-renders", async () => {
    render();
    await settle(1);
    verdict = () => json({ error: "CHECK-EXPLODED" }, 502);
    await generateImage();
    await settle(12);
    expect(checks().length, "expected the art-director check to be asked after the render finished").toBe(1);
    expect(renders().length, "a failed check must not re-render").toBe(1);
    expect(texts.join(" "), "a failed check surfaced an error").not.toMatch(/CHECK-EXPLODED/);
    expect(find(tree, (e) => (e.props as { role?: string }).role === "alert").length, "an error is shown after a failed check").toBe(0);

    verdict = () => new Response("<html>gateway timeout</html>", { status: 200, headers: { "Content-Type": "text/html" } });
    await generateImage();
    await settle(12);
    expect(checks().length, "expected the art-director check to be asked after the render finished").toBe(2);
    expect(renders().length, "an unparsable check must not re-render").toBe(2);
    expect(rewrites().length).toBe(0);
    expect(find(tree, (e) => (e.props as { role?: string }).role === "alert").length, "an error is shown after an unparsable check").toBe(0);
    expect(lastText()).not.toMatch(/Checking the image|Improving the image/i);
  });

  it("a regenerate asked through About this media is not auto-checked, while Generate image is", async () => {
    render();
    await settle(1);
    verdict = () => json({ ok: false, change: "Make the sky purple" });
    await clickButton(/About this media/);
    await settle(2);
    const area = find(tree, (e) => e.type === "textarea")[0];
    if (!area) throw new Error(`no change box in the About panel: ${lastText()}`);
    (area.props as { onChange: (e: unknown) => void }).onChange({ target: { value: "Make the desk lamp green" } });
    render();
    const form = find(tree, (e) => e.type === "form" && find(e, (x) => x.type === "textarea").length > 0)[0];
    await (form.props as { onSubmit: (e: unknown) => unknown }).onSubmit({ preventDefault() {} });
    await settle(12);
    expect(rewrites().length, "the About regenerate did not send its change").toBe(1);
    expect(renders().length, "the About regenerate did not render").toBe(1);
    expect(renders()[0].body.prompt).toBe("REWRITTEN PROMPT: Make the desk lamp green");
    expect(checks().length, "a regenerate the author asked for was auto-checked").toBe(0);

    // Positive control: the same stub records the check when the image comes from Generate image.
    await generateImage();
    await settle(12);
    expect(checks().length, "expected the art-director check to be asked after the render finished").toBe(1);
    expect(renders().length, "Generate image with a not-ok verdict renders twice").toBe(3);
  });
});
