import { providerById } from "./providers/registry.ts";
import type {
  AssetCandidate,
  AssetCatalog,
  EquipmentAssets,
  ProviderInfo,
  ShipAssets,
  SkillAssets,
} from "./schemas.ts";

/**
 * Provider-independent asset resolution.
 *
 * Reads the generated catalog and nothing else. It does NOT construct provider
 * URLs (that lives in src/assets/providers/), touch account storage, download
 * images, test reachability, or write any cache.
 *
 * Every method returns candidates in provider-priority order, and an empty
 * array when nothing is known — missing art is a normal result.
 */
export class AssetResolver {
  readonly #ships: ReadonlyMap<string, ShipAssets>;
  readonly #skills: ReadonlyMap<string, SkillAssets>;
  readonly #equipment: ReadonlyMap<string, EquipmentAssets>;
  readonly #catalog: AssetCatalog;

  constructor(catalog: AssetCatalog) {
    this.#catalog = catalog;
    this.#ships = new Map(catalog.ships.map((s) => [s.shipId, s]));
    this.#skills = new Map(catalog.skills.map((s) => [s.skillId, s]));
    this.#equipment = new Map(catalog.equipment.map((e) => [e.equipmentId, e]));
  }

  get catalog(): AssetCatalog {
    return this.#catalog;
  }

  /** Ordered thumbnail candidates for a canonical ship id; [] if none. */
  shipThumbnails(shipId: string): readonly AssetCandidate[] {
    return this.#ships.get(shipId)?.thumbnails ?? [];
  }

  /** Ordered painting candidates for a canonical ship id; [] if none. */
  shipPaintings(shipId: string): readonly AssetCandidate[] {
    return this.#ships.get(shipId)?.paintings ?? [];
  }

  /** Ordered icon candidates for a canonical skill id; [] if none. */
  skillIcons(skillId: string): readonly AssetCandidate[] {
    return this.#skills.get(skillId)?.icons ?? [];
  }

  /** Ordered icon candidates for a canonical equipment id; [] if none. */
  equipmentIcons(equipmentId: string): readonly AssetCandidate[] {
    return this.#equipment.get(equipmentId)?.icons ?? [];
  }

  /** Provider metadata, including the license status of its images. */
  provider(id: string): ProviderInfo | null {
    return this.#catalog.manifest.providers.find((p) => p.id === id) ?? providerById(id);
  }

  /** True when the images this provider serves have no established license. */
  licenseUnresolved(id: string): boolean {
    return this.provider(id)?.licenseStatus !== "confirmed";
  }
}
