import "server-only";
import fs from "node:fs";
import path from "node:path";
import { isCardId, loadConfig, type CommentCard } from "./config";
import type { DraftOption } from "./draftParser";

/**
 * The comment cards (Jordan, 2026-12-06: "pick what comment to add, with cards, always gif + link
 * of an app"). The catalog is config `commentCards`; card `id`'s GIF is `<draftsDir>/.cards/<id>.gif`
 * (built by app/scripts/make-cards.mjs, never in the repo). A card is data: any configured card with
 * a GIF works the same.
 */

/** The page's own card: its comment is always the company's voice and site. */
export const PAGE_CARD = "hakolkal";

export const cardsDir = () => path.join(loadConfig().resolved.draftsDir, ".cards");

/** The catalog entry for `id`, or null when the id is not configured (exact match, so no case games). */
export function findCard(id: unknown): CommentCard | null {
  if (!isCardId(id)) return null;
  return loadConfig().commentCards.find((c) => c.id === id) ?? null;
}

/** The GIF path of a configured card: built only from an id the catalog holds, never from raw input. */
export function cardGif(id: unknown): string | null {
  const card = findCard(id);
  return card ? path.join(cardsDir(), `${card.id}.gif`) : null;
}

/** The catalog card whose GIF is `file` (a stored pageCard / authorCard path), or null. */
export function cardByGif(file: unknown): CommentCard | null {
  if (typeof file !== "string" || !file) return null;
  return loadConfig().commentCards.find((c) => path.join(cardsDir(), `${c.id}.gif`) === file) ?? null;
}

/** The cards the board offers: configured AND with a GIF on disk. */
export function listCards(): (CommentCard & { host: string })[] {
  return loadConfig()
    .commentCards.filter((c) => fs.existsSync(path.join(cardsDir(), `${c.id}.gif`)))
    .map((c) => ({ ...c, host: hostOf(c.url) }));
}

/** "https://www.brollwise.com/x" gives "brollwise.com"; "" when the url does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The cards a post starts with: the page comment is the company's card; the author's comment is the
 * app the post itself links (its text, page version or section C), the host bare or with a path,
 * never as part of a longer name. Another app wins over the page's own card; nothing found = the page's card.
 */
export function defaultCards(option: DraftOption, mode: "personal" | "company"): { page: string; author: string } {
  void mode; // same rule in both modes today: the page slot is simply unused on a personal post
  const text = [option.companyPost, option.companyPage, option.firstComment].filter(Boolean).join("\n").toLowerCase();
  const hits = loadConfig().commentCards.filter((c) => {
    const host = hostOf(c.url);
    return host && new RegExp(`(^|[^a-z0-9.-])(www\\.)?${escape(host)}(?![a-z0-9-]|\\.[a-z0-9])`).test(text);
  });
  const author = (hits.find((c) => c.id !== PAGE_CARD) ?? hits[0])?.id ?? PAGE_CARD;
  return { page: PAGE_CARD, author };
}
