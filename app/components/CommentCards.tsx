"use client";

export interface CardTile {
  id: string;
  name: string;
  host: string;
  text: string;
}
export type CardSlot = "page" | "author";

/**
 * The two first comments of a post, each picked from the app cards (GIF + link): the page's comment
 * on its post, and the author's comment (on the repost). The text under each row is what will be posted.
 */
export default function CommentCards({
  cards,
  value,
  onPick,
  disabled,
  slots = ["page", "author"],
}: {
  cards: CardTile[];
  value: Record<CardSlot, string>;
  onPick: (slot: CardSlot, id: string) => void;
  disabled?: boolean;
  /** Which rows to show: the board offers only "author" (native posts have no page comment). */
  slots?: CardSlot[];
}) {
  if (cards.length === 0) return null;
  const rows: [CardSlot, string][] = [
    ["page", "Page comment"],
    ["author", "Your comment"],
  ];
  return (
    <div className="space-y-3">
      {rows.filter(([slot]) => slots.includes(slot)).map(([slot, label]) => {
        const picked = cards.find((c) => c.id === value[slot]);
        return (
          <div key={slot} role="group" aria-label={label}>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</div>
            <div className="flex flex-wrap gap-2">
              {cards.map((c) => {
                const on = c.id === value[slot];
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={on}
                    onClick={() => onPick(slot, c.id)}
                    className={`flex w-28 cursor-pointer flex-col overflow-hidden rounded-lg border text-left transition duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 ${
                      on ? "border-accent bg-accent/10 ring-1 ring-accent" : "border-border bg-elevated hover:border-accent/60"
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/asset?which=appcard&card=${c.id}`} alt="" loading="lazy" className="h-14 w-full bg-bg object-cover" />
                    <span className="truncate px-1.5 pt-1 text-xs font-semibold text-fg">{c.name}</span>
                    <span className="truncate px-1.5 pb-1 font-mono text-[10px] text-muted">{c.host}</span>
                  </button>
                );
              })}
            </div>
            {picked && <p className="mt-1 whitespace-pre-wrap text-sm text-fg">{picked.text}</p>}
          </div>
        );
      })}
    </div>
  );
}
