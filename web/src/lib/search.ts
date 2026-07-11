import type { WebShip } from "../../../src/web-catalog/schemas.ts";

/**
 * Local, synchronous search. No network request, no fuzzy-match dependency.
 *
 * Normalisation: lowercased, trimmed, and repeated internal whitespace collapsed
 * to a single space — so "  BEL   fast " and "belfast" behave sensibly.
 */
export function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Everything a ship can be found by: English name, aliases, canonical id. */
export function searchTermsFor(ship: WebShip): string[] {
  return [ship.name, ...ship.aliases, ship.id].map(normalizeSearchText);
}

/**
 * Substring match against name / aliases / canonical id.
 * An empty query returns every ship, in catalog order.
 */
export function searchShips(ships: readonly WebShip[], query: string): WebShip[] {
  const q = normalizeSearchText(query);
  if (q === "") return [...ships];
  return ships.filter((ship) => searchTermsFor(ship).some((term) => term.includes(q)));
}
