// The Activity page's numbers (app/activity/page.tsx), worked out from ledger lines (lib/ledger.ts).
// PURE: no file is read here, `now` is passed in.

import { X_PRICE_UNSET, type LedgerLine } from "./ledger";

const DAY = 24 * 60 * 60 * 1000;
const time = (at: string) => {
  const t = Date.parse(at);
  return Number.isNaN(t) ? 0 : t;
};

/** PURE. Newest first; the file order breaks a tie (the later line first). */
export function newestFirst(lines: LedgerLine[]): LedgerLine[] {
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => time(b.l.at) - time(a.l.at) || b.i - a.i)
    .map(({ l }) => l);
}

export interface AccountRow {
  brand: string;
  channel: string;
  /** The newest line's account name ("" when no line names one). */
  account: string;
  last7: number;
  last30: number;
  newest: LedgerLine;
}

/** PURE. One row per project and channel that has posts, the most recently active first. */
export function accountRows(lines: LedgerLine[], now: Date): AccountRow[] {
  const rows = new Map<string, AccountRow>();
  const n = now.getTime();
  for (const l of newestFirst(lines)) {
    const key = `${l.brand}/${l.channel}`;
    let row = rows.get(key);
    if (!row) {
      row = { brand: l.brand, channel: l.channel, account: "", last7: 0, last30: 0, newest: l };
      rows.set(key, row);
    }
    if (!row.account && l.account) row.account = l.account;
    const age = n - time(l.at);
    if (age >= 0 && age <= 7 * DAY) row.last7++;
    if (age >= 0 && age <= 30 * DAY) row.last30++;
  }
  return [...rows.values()];
}

export interface Spend {
  /** Sum of posting costs per currency, this calendar month (UTC). Never added across currencies. */
  month: Record<string, number>;
  total: Record<string, number>;
  /** At least one X post was counted at 0 because the price per post is not set in the config. */
  priceUnset: boolean;
}

const add = (to: Record<string, number>, cur: string, amount: number) => {
  to[cur] = Math.round(((to[cur] ?? 0) + amount) * 1e6) / 1e6;
};

/** PURE. A project's posting costs from its ledger lines. */
export function spendOf(lines: LedgerLine[], now: Date): Spend {
  const thisMonth = now.toISOString().slice(0, 7);
  const out: Spend = { month: {}, total: {}, priceUnset: false };
  for (const l of lines) {
    if (!l.cost) continue;
    if (l.cost.why === X_PRICE_UNSET) out.priceUnset = true;
    add(out.total, l.cost.currency, l.cost.amount);
    const t = time(l.at);
    if (t && new Date(t).toISOString().slice(0, 7) === thisMonth) add(out.month, l.cost.currency, l.cost.amount);
  }
  return out;
}

/** PURE. "0.015 USD · 3 EUR", or "nothing" when no cost was recorded. */
export function formatMoney(byCurrency: Record<string, number>): string {
  const parts = Object.entries(byCurrency)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cur, n]) => `${n.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${cur}`);
  return parts.length ? parts.join(" · ") : "nothing";
}
