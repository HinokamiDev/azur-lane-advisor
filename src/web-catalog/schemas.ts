import { z } from "zod";

/**
 * Schema for the browser-readable ship catalog.
 *
 * Shared by the Node generator and the browser loader, so the two can never
 * drift. This module is deliberately PURE (zod only, no node:fs) — it is
 * imported into the browser bundle.
 */
export const WEB_CATALOG_SCHEMA_VERSION = 1;

/**
 * One ship, reduced to exactly what the catalog screen renders.
 *
 * No personal account data, no skills, no provenance, no stats, no full master
 * record, and never any image bytes — `thumbnails` / `paintings` are remote URL
 * references, ordered by the asset resolver's provider priority.
 */
export const WebShip = z.object({
  /** Canonical master ship id. */
  id: z.string().min(1),
  /** Current English display name, resolved from master data at prepare time. */
  name: z.string().min(1),
  /** Master aliases, where the ship has any. Used for search. */
  aliases: z.array(z.string()),
  faction: z.string().min(1),
  hull: z.string().min(1),
  rarity: z.string().min(1),
  /** Raw rarity code, used only for visual emphasis. */
  rarityCode: z.string().min(1),
  /** Ordered remote references. Thumbnails are preferred over paintings. */
  thumbnails: z.array(z.string().url()),
  paintings: z.array(z.string().url()),
});
export type WebShip = z.infer<typeof WebShip>;

export const WebCatalog = z.object({
  schemaVersion: z.literal(WEB_CATALOG_SCHEMA_VERSION),
  ships: z.array(WebShip),
});
export type WebCatalog = z.infer<typeof WebCatalog>;

/** Parsed first, so an unsupported version gives a clear error. */
export const WebCatalogEnvelope = z.object({ schemaVersion: z.number().int() });

export const WEB_CATALOG_REL = "web/public/generated/ship-catalog.json";
/** Path the browser fetches it from (Vite serves web/public at the root). */
export const WEB_CATALOG_URL = "/generated/ship-catalog.json";

/* ---------------------------------------------------------------------------
 * Equipment catalog — a SEPARATE generated file, so the ship catalog stays
 * exactly as it is and neither has to be re-fetched to render the other.
 * ------------------------------------------------------------------------- */

export const WEB_EQUIPMENT_SCHEMA_VERSION = 1;

/** One stat line, at +0 and at the item's real maximum enhancement. */
export const WebEquipmentStat = z.object({
  stat: z.string().min(1),
  label: z.string().min(1),
  base: z.number(),
  max: z.number(),
});
export type WebEquipmentStat = z.infer<typeof WebEquipmentStat>;

/**
 * One canonical equipment item, reduced to what the catalog + detail panel show.
 *
 * No personal inventory, no provenance, no raw upstream record, no image bytes.
 * `icons` are remote URL references produced by the asset resolver.
 */
export const WebEquipment = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  aliases: z.array(z.string()),
  rarity: z.string().min(1),
  rarityCode: z.string().min(1),
  faction: z.string().min(1),
  type: z.string().min(1),
  /**
   * The item's REAL maximum enhancement, from master `maxLevel`. Per-item —
   * observed values are 3, 6, 7, 10, 11 and 13, so no fixed cap is assumed.
   */
  maxEnhancement: z.number().int().nonnegative(),
  /** Hull types that may equip this in a main / sub slot (allow-lists). */
  equippableMain: z.array(z.string()),
  equippableSub: z.array(z.string()),
  stats: z.array(WebEquipmentStat),
  icons: z.array(z.string().url()),
});
export type WebEquipment = z.infer<typeof WebEquipment>;

export const WebEquipmentCatalog = z.object({
  schemaVersion: z.literal(WEB_EQUIPMENT_SCHEMA_VERSION),
  equipment: z.array(WebEquipment),
});
export type WebEquipmentCatalog = z.infer<typeof WebEquipmentCatalog>;

export const WEB_EQUIPMENT_REL = "web/public/generated/equipment-catalog.json";
export const WEB_EQUIPMENT_URL = "/generated/equipment-catalog.json";
