import type { WebShip } from "../../../src/web-catalog/schemas.ts";

/**
 * Local, synchronous search. No network request, no fuzzy-match dependency.
 *
 * Normalisation: lowercased, trimmed, and repeated internal whitespace collapsed
 * to a single space.
 */
export function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Whitespace-insensitive form: every space removed.
 *
 * Collapsing whitespace alone is not enough. "BEL   fast" collapses to
 * "bel fast", which is NOT a substring of "belfast" — the space is still there.
 * Comparing the space-stripped forms as well makes "BEL   fast" match Belfast,
 * while "bel" and "belfast" keep working exactly as before.
 */
export function stripWhitespace(value: string): string {
  return normalizeSearchText(value).replace(/\s+/g, "");
}

/** Anything searchable: it has a canonical id, a display name, and aliases. */
export interface Searchable {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
}

/** Everything an item can be found by: English name, aliases, canonical id. */
export function searchTermsFor(item: Searchable): string[] {
  return [item.name, ...item.aliases, item.id];
}

/**
 * Substring match against name / aliases / canonical id, compared both with
 * normalised whitespace and with whitespace removed entirely.
 * An empty query matches everything.
 */
export function itemMatches(
  item: Searchable,
  normalizedQuery: string,
  strippedQuery: string,
): boolean {
  if (normalizedQuery === "") return true;
  return searchTermsFor(item).some((raw) => {
    const term = normalizeSearchText(raw);
    if (term.includes(normalizedQuery)) return true;
    // Whitespace-insensitive fallback: "bel fast" -> "belfast".
    return stripWhitespace(raw).includes(strippedQuery);
  });
}

/** Shared by the ship catalog and the equipment catalog. */
export function searchItems<T extends Searchable>(items: readonly T[], query: string): T[] {
  const normalized = normalizeSearchText(query);
  if (normalized === "") return [...items];
  const stripped = stripWhitespace(query);
  return items.filter((item) => itemMatches(item, normalized, stripped));
}

export function searchShips(ships: readonly WebShip[], query: string): WebShip[] {
  return searchItems(ships, query);
}
