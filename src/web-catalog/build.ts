import type { Ship } from "../normalization/schemas.ts";
import { AssetResolver } from "../assets/resolver.ts";
import { factionDisplay, hullDisplay, rarityDisplay } from "./display.ts";
import { WEB_CATALOG_SCHEMA_VERSION, type WebCatalog, type WebShip } from "./schemas.ts";

/**
 * Build the browser catalog from master ships + the asset resolver.
 *
 * Pure over its inputs: same inputs -> same bytes. No timestamp is emitted.
 *
 * Image candidates come from the existing AssetResolver, which already owns
 * provider priority. The web layer never constructs a provider URL.
 */
export function buildWebCatalog(ships: readonly Ship[], resolver: AssetResolver): WebCatalog {
  const records: WebShip[] = ships.map((ship) => ({
    id: ship.id,
    // Display data is resolved from CURRENT master data at prepare time.
    name: ship.names.en ?? ship.names.global ?? ship.names.code ?? ship.id,
    aliases: [...ship.aliases].sort((a, b) => a.localeCompare(b)),
    faction: factionDisplay(ship.faction.code),
    hull: hullDisplay(ship.hullType.code),
    rarity: rarityDisplay(ship.rarity.code),
    rarityCode: ship.rarity.code,
    // Ordered by the resolver; thumbnails are preferred over paintings by the UI.
    thumbnails: resolver.shipThumbnails(ship.id).map((c) => c.url),
    paintings: resolver.shipPaintings(ship.id).map((c) => c.url),
  }));

  // Deterministic, and a sensible fixed reading order for the grid. There are
  // real duplicate names (two Enterprises), so the canonical id breaks ties.
  records.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  return { schemaVersion: WEB_CATALOG_SCHEMA_VERSION, ships: records };
}
