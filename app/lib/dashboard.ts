// The Projects dashboard (app/projects/page.tsx), worked out from the registry's own view.
// PURE: no file is read here. The page passes each project's `accountsView` (lib/brands.ts) in, so
// a box can only be checked when the registry's status says so: nothing on a card is typed by hand
// except the campaigns, which are listed as stored.

import { CHANNELS, CHANNEL_LABEL, isHandPosted } from "./channelMeta";

/** One line per posting channel (lib/channelMeta.ts): a channel added there (TikTok) gets its line. */
export const DASH_SOCIALS: { id: string; label: string }[] = CHANNELS.map((c) => ({ id: c, label: CHANNEL_LABEL[c] }));

export type DashStatus = "connected" | "unchecked" | "created" | "missing";
export interface DashAccount {
  status: DashStatus;
  /** The social's poster has a `--check` (lib/brands.ts CHECKABLE). */
  canCheck: boolean;
  sharedFrom?: string;
  /** The project will never have this social: shown as "not planned", never counted as a gap. */
  notPlanned?: boolean;
}
export interface DashCampaign {
  name: string;
  status: "draft" | "paused" | "running" | "ended";
  budget: number;
  currency: string;
  endsOn?: string;
  url?: string;
}
export interface DashProject {
  id: string;
  name: string;
  isDefault: boolean;
  managedBy?: string;
  accounts: Record<string, DashAccount>;
  ads?: { ceiling?: { amount: number; currency: string } };
  campaigns?: DashCampaign[];
}

export interface DashLine {
  channel: string;
  label: string;
  created: boolean;
  connected: boolean;
  posted: boolean;
  /** Keys are there but the check has not passed since they last changed. */
  unchecked: boolean;
  /** The project whose account this line borrows, when it borrows one. */
  sharedFrom?: { id: string; name?: string };
  /** The project will never have this social: left out of the count and of the next step. */
  notPlanned?: true;
  /** Posted by hand (TikTok): no keys, so `connected` is "the account exists". */
  handPosted?: true;
}

export interface DashCard {
  project: DashProject;
  lines: DashLine[];
  plugged: number;
  total: number;
  nextStep: string;
}

/**
 * PURE. One social's three checks. A line that borrows another project's account reads that
 * account's status (same rule as the All accounts table). Keys connected: a passing check after the
 * keys last changed, or, on a social that has no check (the main project's LinkedIn browser
 * session), keys present, since that is all anyone can know there.
 */
export function lineOf(p: DashProject, social: { id: string; label: string }, all: DashProject[], posts?: Partial<Record<string, number>>): DashLine {
  const own = p.accounts[social.id] ?? { status: "missing" as const, canCheck: false };
  const src = own.sharedFrom ? all.find((o) => o.id === own.sharedFrom && o.id !== p.id) : undefined;
  const a = src?.accounts[social.id] ?? own;
  // A social posted by hand never has keys: once its account exists, there is nothing left to connect.
  const hand = isHandPosted(social.id);
  const connected = a.status === "connected" || (a.status === "unchecked" && !a.canCheck) || (hand && a.status !== "missing");
  return {
    channel: social.id,
    label: social.label,
    created: a.status !== "missing",
    connected,
    posted: (posts?.[social.id] ?? 0) > 0,
    unchecked: a.status === "unchecked" && !connected,
    ...(own.sharedFrom ? { sharedFrom: src ? { id: src.id, name: src.name } : { id: own.sharedFrom } } : {}),
    // The project's own plan, never the lending project's.
    ...(own.notPlanned ? { notPlanned: true as const } : {}),
    ...(hand ? { handPosted: true as const } : {}),
  };
}

/** PURE. The one next step, from the gaps, in this order: create, connect, post, start a paused campaign. */
export function nextStepOf(lines: DashLine[], campaigns: DashCampaign[] = [], managedBy?: string): string {
  // A project someone else runs: the same step, said as theirs.
  const next = managedBy ? `Next, for ${managedBy}:` : "Next:";
  const missing = lines.find((l) => !l.created);
  if (missing) return `${next} create the ${missing.label} account.`;
  const unconnected = lines.find((l) => !l.connected);
  if (unconnected) return `${next} connect the ${unconnected.label} account${unconnected.unchecked ? " (its keys are there: run Check in Settings)" : ""}.`;
  const silent = lines.find((l) => !l.posted);
  if (silent) return `${next} send a first post on ${silent.label}.`;
  const paused = campaigns.find((c) => c.status === "paused");
  if (paused) return `${next} start the paused campaign "${paused.name}".`;
  return lines.length ? "Everything is plugged: nothing to do here." : "No social is planned for this project: nothing to do here.";
}

/**
 * PURE. A project's card. `posts` is the count of posts sent per social, from the ledger (lib/ledger.ts postCounts).
 * A not-planned social keeps its line but is left out of "n of m plugged" and of the next step.
 */
export function cardOf(p: DashProject, all: DashProject[], posts?: Partial<Record<string, number>>): DashCard {
  const lines = DASH_SOCIALS.map((s) => lineOf(p, s, all, posts));
  const planned = lines.filter((l) => !l.notPlanned);
  return { project: p, lines, plugged: planned.filter((l) => l.connected).length, total: planned.length, nextStep: nextStepOf(planned, p.campaigns, p.managedBy) };
}

/** PURE. The main project first, projects run by someone else last, registry order otherwise. */
export function orderProjects<T extends { isDefault: boolean; managedBy?: string }>(list: T[]): T[] {
  const rank = (p: T) => (p.isDefault ? 0 : p.managedBy ? 2 : 1);
  return list.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(({ p }) => p);
}

/** PURE. "1,250" or "12.5": a budget as written, with no currency symbol guessed. */
export function formatAmount(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
