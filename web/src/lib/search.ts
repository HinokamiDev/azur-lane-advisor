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

/** Everything a ship can be found by: English name, aliases, canonical id. */
export function searchTermsFor(ship: WebShip): string[] {
  return [ship.name, ...ship.aliases, ship.id];
}

/**
 * Substring match against name / aliases / canonical id, compared both with
 * normalised whitespace and with whitespace removed entirely.
 * An empty query returns every ship, in catalog order.
 */
export function shipMatches(ship: WebShip, normalizedQuery: string, strippedQuery: string): boolean {
  if (normalizedQuery === "") return true;
  return searchTermsFor(ship).some((raw) => {
    const term = normalizeSearchText(raw);
    if (term.includes(normalizedQuery)) return true;
    // Whitespace-insensitive fallback: "bel fast" -> "belfast".
    return stripWhitespace(raw).includes(strippedQuery);
  });
}

export function searchShips(ships: readonly WebShip[], query: string): WebShip[] {
  const normalized = normalizeSearchText(query);
  if (normalized === "") return [...ships];
  const stripped = stripWhitespace(query);
  return ships.filter((ship) => shipMatches(ship, normalized, stripped));
}
