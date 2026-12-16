"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import ThemeSwitcher from "./ThemeSwitcher";
import QueueBoard from "./QueueBoard";
import XQueueBoard from "./XQueueBoard";
import ChannelQueueBoard from "./ChannelQueueBoard";
import { CHANNELS, CHANNEL_LABEL, channelFromPath, channelHref, isQueueChannel } from "@/lib/channelMeta";

const QUEUE_OPEN_KEY = "shippost-queue-open";

export default function TopBar({
  brandName,
  hasLogo = false,
  authorName = "",
  hasAvatar = false,
  brands = [],
  brand = "",
}: {
  brandName: string;
  hasLogo?: boolean;
  authorName?: string;
  hasAvatar?: boolean;
  /** Every project (lib/brands.ts); the picker shows only when there are two or more. */
  brands?: { id: string; name: string }[];
  /** The selected project's id (the `shippost-brand` cookie, validated server-side). */
  brand?: string;
}) {
  const router = useRouter();
  const reduce = useReducedMotion();
  const path = usePathname() ?? "";
  // The channel of the page: one tab per entry of CHANNELS (lib/channelMeta.ts).
  const cur = channelFromPath(path);
  const crossChannel = path === "/projects" || path === "/activity";
  const onX = cur === "x";
  const [quitting, setQuitting] = useState(false);
  // The LinkedIn queue lives in this dropdown, on every page. It stays open across pages and
  // reloads (remembered per browser) until closed with the icon or Esc.
  const [queueOpen, setQueueOpen] = useState(false);
  const [queued, setQueued] = useState(0);
  const [queuedX, setQueuedX] = useState(0);
  const [queuedOther, setQueuedOther] = useState(0);
  const waiting = onX ? queuedX : isQueueChannel(cur) ? queuedOther : queued;
  const queueName = `${CHANNEL_LABEL[cur]} post queue`;
  // The panel is portalled to <body>: the header's backdrop-blur would otherwise become the
  // containing block of a `fixed` child and squash the panel into the header's 56px.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const queueRef = useRef<HTMLDivElement>(null);
  const queueBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    try {
      setQueueOpen(localStorage.getItem(QUEUE_OPEN_KEY) === "1");
    } catch {
      /* storage blocked: starts closed */
    }
  }, []);
  const toggleQueue = useCallback((open: boolean) => {
    setQueueOpen(open);
    try {
      localStorage.setItem(QUEUE_OPEN_KEY, open ? "1" : "0");
    } catch {
      /* storage blocked: still works for this page */
    }
  }, []);
  // "Add to queue" on a card opens the dropdown, so the new post (and its renders) is in view.
  // Wide screens: the open queue pushes the page content left instead of covering it, so the
  // draft recenters in the space that is left (styles/globals.css, html.queue-open).
  useEffect(() => {
    document.documentElement.classList.toggle("queue-open", queueOpen);
    return () => document.documentElement.classList.remove("queue-open");
  }, [queueOpen]);
  useEffect(() => {
    const open = () => toggleQueue(true);
    window.addEventListener("shippost:queue-changed", open);
    return () => window.removeEventListener("shippost:queue-changed", open);
  }, [toggleQueue]);
  // A click anywhere outside the dropdown (and outside its own icon, which toggles) closes it.
  useEffect(() => {
    if (!queueOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (queueRef.current?.contains(t) || queueBtnRef.current?.contains(t)) return;
      toggleQueue(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [queueOpen, toggleQueue]);
  useEffect(() => {
    if (!queueOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Esc in a text field (editing a draft) belongs to the field, not to the dropdown.
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === "Escape") toggleQueue(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [queueOpen, toggleQueue]);

  async function quit() {
    if (!confirm("Stop the shippost server? The app will close and the browser tab can be closed.")) return;
    try {
      const res = await fetch("/api/quit", { method: "POST" });
      if (res.status === 409) {
        const j = await res.json().catch(() => ({}));
        alert(j.error || "A generation is still running — wait for it to finish before quitting.");
        return;
      }
      setQuitting(true);
    } catch {
      setQuitting(true); // server already went down mid-request — same outcome
    }
  }

  return (
    <header className="sticky top-0 z-20 border-b border-border bg-bg/80 backdrop-blur">
      {/* Phones: the icons wrap to a second row instead of running off the screen. */}
      <div className="relative flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:flex-nowrap sm:px-6 lg:px-10">
        <Link href="/" className="flex items-baseline gap-2">
          <motion.span
            whileHover={reduce ? undefined : { scale: 1.04 }}
            whileTap={reduce ? undefined : { scale: 0.98 }}
            className="inline-block font-mono text-lg font-bold tracking-tight text-fg"
          >
            ship
            <span className="text-shimmer bg-gradient-to-r from-accent via-accent2 to-accent bg-clip-text text-transparent">
              post
            </span>
          </motion.span>
          {brandName && (
            <span className="text-xs text-muted">· {brandName}</span>
          )}
        </Link>
        <div className="flex items-center gap-2">
        {/* First in the bar: every project's checklist (app/projects/page.tsx). */}
        <Link
          href="/projects"
          aria-current={path === "/projects" ? "page" : undefined}
          className={`flex min-h-[36px] items-center rounded-full border px-3 text-xs font-medium transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:min-h-0 sm:py-1 ${
            path === "/projects" ? "border-accent bg-accent text-bg" : "border-border text-muted hover:border-accent hover:text-fg"
          }`}
        >
          Projects
        </Link>
        {brands.length > 1 && (
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <span className="hidden sm:inline">Project</span>
            <select
              value={brand}
              onChange={(e) => {
                // Read by every server page and API route (lib/brands.ts), so the whole app follows the pick.
                document.cookie = `shippost-brand=${encodeURIComponent(e.target.value)}; path=/; max-age=31536000; samesite=lax`;
                router.refresh();
              }}
              aria-label="Project"
              className="max-w-[8rem] cursor-pointer truncate rounded-full border border-border bg-bg px-2 py-1 text-xs font-medium text-fg transition hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <nav aria-label="Channel" className="hidden items-center rounded-full border border-border p-0.5 text-xs sm:flex">
          {/* Projects and Activity span every channel: no tab reads as current there. */}
          {CHANNELS.map((c) => (
            <Link
              key={c}
              href={channelHref(c)}
              aria-current={c === cur && !crossChannel ? "page" : undefined}
              className={`rounded-full px-3 py-1 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                c === cur && !crossChannel ? "bg-accent text-bg" : "text-muted hover:text-fg"
              }`}
            >
              {CHANNEL_LABEL[c]}
            </Link>
          ))}
        </nav>
        {/* Phones: five tabs do not fit beside the icons, so the same list is a select. */}
        <select
          value={cur}
          onChange={(e) => router.push(channelHref(e.target.value as (typeof CHANNELS)[number]))}
          aria-label="Channel"
          className="min-h-[36px] max-w-[7.5rem] cursor-pointer rounded-full border border-border bg-bg px-2 py-1 text-xs font-medium text-fg transition hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:hidden"
        >
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {CHANNEL_LABEL[c]}
            </option>
          ))}
        </select>
        </div>
        <div className="flex items-center gap-3">
          <button
            ref={queueBtnRef}
            type="button"
            onClick={() => toggleQueue(!queueOpen)}
            aria-expanded={queueOpen}
            aria-controls="queue-dropdown"
            aria-label={`${queueName}${waiting ? `, ${waiting} waiting` : ""}`}
            title={queueName}
            className={`relative transition hover:text-accent ${queueOpen ? "text-accent" : "text-muted"}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <path d="M17 16l3 2-3 2v-4z" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            {waiting > 0 && (
              <span className="absolute -right-2 -top-2 min-w-[16px] rounded-full bg-accent px-1 text-center font-mono text-[10px] leading-4 text-bg">
                {waiting}
              </span>
            )}
          </button>
          <Link href="/replies" aria-label="Answer comments" title="Answer comments" className={`transition hover:text-accent ${path === "/replies" ? "text-accent" : "text-muted"}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </Link>
          <Link href="/network" aria-label="Grow your network" title="Grow your network" className={`transition hover:text-accent ${path === "/network" ? "text-accent" : "text-muted"}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM19 8v6M22 11h-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>
          <Link href="/activity" aria-label="Activity: posts sent and spend" title="Activity: posts sent and spend" className={`transition hover:text-accent ${path === "/activity" ? "text-accent" : "text-muted"}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M3 12h4l3-8 4 16 3-8h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>
          <Link href="/stats" aria-label="Post stats" title="Post stats" className={`transition hover:text-accent ${path === "/stats" ? "text-accent" : "text-muted"}`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </Link>
          <Link
            href="/settings"
            aria-label="Settings"
            title="Settings"
            className="text-muted transition hover:text-accent"
          >
            <SettingsIcon />
          </Link>
          <ThemeSwitcher />
          <button
            type="button"
            onClick={quit}
            aria-label="Quit shippost"
            title="Quit shippost (stop the server)"
            className="text-muted transition hover:text-red-500"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 2v10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <path
                d="M7.5 6.5a8 8 0 109 0"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
      {/* Always mounted (hidden when closed) so the badge stays current; polls slower while closed. */}
      {mounted &&
        createPortal(
          <div
            ref={queueRef}
            id="queue-dropdown"
            hidden={!queueOpen}
            className="fixed bottom-4 right-4 top-28 z-30 sm:top-16 w-[min(var(--queue-w),calc(100vw-32px))] overflow-y-auto rounded-2xl border border-border bg-bg p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-fg">{CHANNEL_LABEL[cur]} queue</h2>
              <button
                type="button"
                onClick={() => toggleQueue(false)}
                aria-label="Close the queue"
                className="rounded px-1 text-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                ✕
              </button>
            </div>
            {/* LinkedIn and X stay mounted so each badge count stays current; the other channel's board is hidden. */}
            <div hidden={cur !== "linkedin"}>
              {/* Keyed by project: a switch remounts the boards, so they load that project's queue at once. */}
              <QueueBoard
                key={`li-${brand}`}
                brandName={brandName}
                hasLogo={hasLogo}
                authorName={authorName}
                hasAvatar={hasAvatar}
                pollMs={queueOpen && cur === "linkedin" ? 3_000 : 15_000}
                onCount={setQueued}
              />
            </div>
            <div hidden={!onX}>
              <XQueueBoard key={`x-${brand}`} pollMs={queueOpen && onX ? 3_000 : 15_000} onCount={setQueuedX} />
            </div>
            {/* Facebook, Instagram, Reddit, TikTok: only the current channel's board is mounted (keyed, so a switch reloads it). */}
            {isQueueChannel(cur) && (
              <ChannelQueueBoard key={`${cur}-${brand}`} channel={cur} pollMs={queueOpen ? 3_000 : 15_000} onCount={setQueuedOther} />
            )}
          </div>,
          document.body
        )}
      {quitting && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-bg/95 backdrop-blur">
          <p className="font-mono text-lg font-bold text-fg">shippost stopped</p>
          <p className="text-sm text-muted">
            Server shut down. You can close this tab — relaunch with <code>npm run dev</code> (or
            your own launcher) anytime.
          </p>
        </div>
      )}
    </header>
  );
}

// The gear spins while /settings loads (a cold dev compile took 8 s with no feedback, 2026-12-07).
function SettingsIcon() {
  const { pending } = useLinkStatus();
  return (
    <span className={`block ${pending ? "animate-spin text-accent" : ""}`}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2" />
                    <path
                      d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H1a2 2 0 110-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V1a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
    </span>
  );
}
