import { z } from "zod";

/**
 * Bumping this is breaking: the loader rejects any version it does not know.
 * v2 added equipment icons (the catalog gained equipment.json). The catalog is
 * generated and gitignored, so a stale v1 is simply regenerated.
 */
export const ASSET_CATALOG_SCHEMA_VERSION = 2;

export const AssetKind = z.enum([
  "ship-thumbnail",
  "ship-painting",
  "skill-icon",
  "equipment-icon",
]);
export type AssetKind = z.infer<typeof AssetKind>;

export const ProviderId = z.enum(["lycoris-images", "fernando"]);
export type ProviderId = z.infer<typeof ProviderId>;

/**
 * License status of the IMAGES a provider points at — not of the code or data
 * package that carries the URLs. Both current providers are unresolved; see
 * THIRD_PARTY_NOTICES.md and docs/asset-capability-audit.md.
 *
 * `license-not-found` must never be read as permission to redistribute.
 */
export const LicenseStatus = z.enum(["license-not-found", "confirmed"]);
export type LicenseStatus = z.infer<typeof LicenseStatus>;

/**
 * One provider's reference to one image. `url` is retained verbatim from the
 * upstream source; `sourceRef` records where in that source it came from, so a
 * candidate can always be traced back without re-deriving it.
 *
 * This is a REFERENCE. No image content is ever stored here.
 */
export const AssetCandidate = z.object({
  provider: ProviderId,
  url: z.string().url(),
  sourceRef: z.string().min(1),
});
export type AssetCandidate = z.infer<typeof AssetCandidate>;

/** Canonical master ship id is the only master information stored. */
export const ShipAssets = z.object({
  shipId: z.string().min(1),
  thumbnails: z.array(AssetCandidate),
  paintings: z.array(AssetCandidate),
});
export type ShipAssets = z.infer<typeof ShipAssets>;

/** Canonical master skill id is the only master information stored. */
export const SkillAssets = z.object({
  skillId: z.string().min(1),
  icons: z.array(AssetCandidate),
});
export type SkillAssets = z.infer<typeof SkillAssets>;

/** Canonical master equipment id is the only master information stored. */
export const EquipmentAssets = z.object({
  equipmentId: z.string().min(1),
  icons: z.array(AssetCandidate),
});
export type EquipmentAssets = z.infer<typeof EquipmentAssets>;

export const ProviderInfo = z.object({
  id: ProviderId,
  name: z.string().min(1),
  upstreamUrl: z.string().url(),
  /** Which asset kinds this provider actually supplies. */
  supports: z.array(AssetKind),
  licenseStatus: LicenseStatus,
  licenseNote: z.string().min(1),
  /** Lower sorts first when ordering candidates. */
  priority: z.number().int().nonnegative(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

export const AssetCatalogManifest = z.object({
  schemaVersion: z.literal(ASSET_CATALOG_SCHEMA_VERSION),
  /** Which upstream commits / package versions produced this catalog. */
  sourcePins: z.object({
    fernandoCommit: z.string().min(1).nullable(),
    lycorisPackageVersion: z.string().min(1),
  }),
  providers: z.array(ProviderInfo),
  counts: z.object({
    masterShips: z.number().int().nonnegative(),
    masterSkills: z.number().int().nonnegative(),
    shipsWithAnyAsset: z.number().int().nonnegative(),
    shipsWithThumbnail: z.number().int().nonnegative(),
    shipsWithPainting: z.number().int().nonnegative(),
    skillsWithIcon: z.number().int().nonnegative(),
    masterEquipment: z.number().int().nonnegative(),
    equipmentWithIcon: z.number().int().nonnegative(),
    shipsWithNoAsset: z.number().int().nonnegative(),
    skillsWithNoIcon: z.number().int().nonnegative(),
    equipmentWithNoIcon: z.number().int().nonnegative(),
    candidates: z.number().int().nonnegative(),
  }),
  /** sha256 of each generated file, for integrity checks. */
  files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
});
export type AssetCatalogManifest = z.infer<typeof AssetCatalogManifest>;

/** Loose envelope, parsed first so an unsupported version gives a clear error. */
export const AssetCatalogEnvelope = z.object({ schemaVersion: z.number().int() });

export interface AssetCatalog {
  readonly manifest: AssetCatalogManifest;
  readonly ships: readonly ShipAssets[];
  readonly skills: readonly SkillAssets[];
  readonly equipment: readonly EquipmentAssets[];
}

export const ASSETS_DIR_REL = "data/generated/assets";
export const CATALOG_FILES = {
  manifest: "manifest.json",
  ships: "ships.json",
  skills: "skills.json",
  equipment: "equipment.json",
} as const;
