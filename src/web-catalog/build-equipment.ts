import type { MasterData } from "../account/master.ts";
import type { AssetResolver } from "../assets/resolver.ts";
import {
  equipmentTypeDisplay,
  factionDisplay,
  hullDisplay,
  rarityDisplay,
  statDisplay,
} from "./display.ts";
import {
  WEB_EQUIPMENT_SCHEMA_VERSION,
  type WebEquipment,
  type WebEquipmentCatalog,
} from "./schemas.ts";

/**
 * Build the browser equipment catalog from master data + the asset resolver.
 *
 * Pure over its inputs: same inputs -> same bytes, no timestamp. Icon candidates
 * come from the resolver, which owns provider priority — the web layer never
 * constructs a provider URL. Personal inventory is NEVER included here.
 */
export function buildWebEquipmentCatalog(
  master: MasterData,
  resolver: AssetResolver,
): WebEquipmentCatalog {
  const equipment: WebEquipment[] = master.allEquipment().map((item) => ({
    id: item.id,
    name: item.name,
    aliases: [...item.aliases],
    rarity: rarityDisplay(item.rarity),
    rarityCode: item.rarity,
    faction: factionDisplay(item.faction),
    type: equipmentTypeDisplay(item.type),
    maxEnhancement: item.maxEnhancement,
    // Allow-lists of hull types. `hullRestriction` is an EXCLUSION list and is
    // deliberately not surfaced as compatibility.
    equippableMain: item.equippableMain.map(hullDisplay),
    equippableSub: item.equippableSub.map(hullDisplay),
    stats: item.stats.map((s) => ({
      stat: s.stat,
      label: statDisplay(s.stat),
      base: s.base,
      max: s.max,
    })),
    icons: resolver.equipmentIcons(item.id).map((c) => c.url),
  }));

  // Deterministic, and a sensible fixed reading order for the grid.
  equipment.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  return { schemaVersion: WEB_EQUIPMENT_SCHEMA_VERSION, equipment };
}
