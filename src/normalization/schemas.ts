import { z } from "zod";

// ---------- Provenance ----------

export const SourceName = z.enum([
  "mrlar-azur-lane-data",
  "azur-lane-tools-data",
  "fernando-azur-lane",
  "lycoris-package",
]);
export type SourceName = z.infer<typeof SourceName>;

export const FieldProvenance = z.object({
  source: SourceName,
  sourcePath: z.string().min(1),
  sourceId: z.string().optional(),
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  transformation: z.string().optional(),
});
export type FieldProvenance = z.infer<typeof FieldProvenance>;

export const ProvenanceMap = z.record(z.string(), z.array(FieldProvenance).min(1));
export type ProvenanceMap = z.infer<typeof ProvenanceMap>;

// ---------- Source identifiers ----------

export const SourceIdentifiers = z.object({
  mrlar: z.string().optional(),
  azurLaneTools: z.array(z.string()).optional(),
  fernando: z.string().optional(),
  lycoris: z.string().optional(),
});
export type SourceIdentifiers = z.infer<typeof SourceIdentifiers>;

// ---------- Common referenced types ----------

const IntCodeRef = z.object({
  id: z.number().int(),
  code: z.string(),
});
export type IntCodeRef = z.infer<typeof IntCodeRef>;

// ---------- Ship ----------

/**
 * Which side of a fleet a ship may be deployed on.
 *
 * NOT inferred from the hull code and NOT from game knowledge: this is the
 * game's own `team_type`, read from `EN/ShareCfg/ship_data_by_type.json`, which
 * is keyed by hull-type id and states the side outright (`"vanguard"`, `"main"`,
 * `"submarine"`).
 *
 * `unsupported` means the hull has NO `team_type` entry in that file. It is an
 * explicit "we do not know how to deploy this", never a silent fallback to a
 * real side — a hull we cannot classify must not quietly become main or
 * vanguard.
 */
export const FormationSide = z.enum(["main", "vanguard", "submarine", "unsupported"]);
export type FormationSide = z.infer<typeof FormationSide>;

export const ShipClassification = z.object({
  isBase: z.boolean(),
  hasRetrofit: z.boolean(),
  isBulin: z.boolean(),
  isResearch: z.boolean(),
  isFate: z.boolean(),
  isMeta: z.boolean(),
  isCollab: z.boolean(),
  isMuSeries: z.boolean(),
  isLittleForm: z.boolean(),
});
export type ShipClassification = z.infer<typeof ShipClassification>;

export const ShipSlot = z.object({
  slotIndex: z.number().int(),
  equipmentTypes: z.array(z.number().int()),
  parallel: z.number().int(),
  efficiency: z.number(),
  base: z.number().int(),
  preload: z.number().int(),
  defaultEquipmentId: z.number().int().nullable(),
  capacity: z.number().int().optional(),
});

export const StatBlock = z.record(z.string(), z.union([z.number(), z.null()]));

export const FleetTechBonus = z.object({
  stat: z.string(),
  value: z.number(),
  hulls: z.array(z.number().int()),
});

export const ShipFleetTech = z.object({
  collect: z.object({
    points: z.number().int(),
    bonus: FleetTechBonus,
  }).nullable(),
  level: z.object({
    points: z.number().int(),
    bonus: FleetTechBonus,
  }).nullable(),
  limitBreak: z.object({
    points: z.number().int(),
    bonus: FleetTechBonus.nullable(),
  }).nullable(),
});

export const RetrofitInfo = z.object({
  hasRetrofit: z.boolean(),
  retrofitId: z.number().int().optional(),
  minLevel: z.number().int().optional(),
  minLimitBreak: z.number().int().optional(),
});

export const Ship = z.object({
  id: z.string().min(1),
  sourceIds: SourceIdentifiers,
  names: z.object({
    en: z.string().optional(),
    jp: z.string().optional(),
    cn: z.string().optional(),
    code: z.string().optional(),
    global: z.string().optional(),
  }),
  aliases: z.array(z.string()),
  classification: ShipClassification,
  hullType: IntCodeRef,
  /** The game's own `team_type` for this ship's hull. See {@link FormationSide}. */
  formationSide: FormationSide,
  faction: IntCodeRef,
  rarity: IntCodeRef,
  className: z.string().nullable(),
  subClassName: z.string().nullable(),
  releaseTimestampMs: z.number().int().nullable(),
  servers: z.array(z.string()),
  skillIds: z.array(z.number().int()),
  equipmentSlots: z.array(ShipSlot),
  baseStats: StatBlock.nullable(),
  fleetTech: ShipFleetTech.nullable(),
  retrofit: RetrofitInfo,
  uniqueAugmentId: z.number().int().nullable(),
  skinIds: z.array(z.number().int()),
  iconRef: z.string().nullable(),
  hasOathSkin: z.boolean(),
  provenance: ProvenanceMap,
  warnings: z.array(z.string()),
});
export type Ship = z.infer<typeof Ship>;

// ---------- Equipment ----------

export const EquipmentStat = z.object({
  stat: z.string(),
  values: z.array(z.number()),
});

export const Equipment = z.object({
  id: z.string().min(1),
  sourceIds: SourceIdentifiers,
  names: z.object({
    en: z.string().optional(),
  }),
  aliases: z.array(z.string()),
  type: IntCodeRef,
  rarity: IntCodeRef,
  faction: IntCodeRef,
  maxLevel: z.number().int(),
  hullRestriction: z.array(z.number().int()),
  equippableMain: z.array(z.number().int()),
  equippableSub: z.array(z.number().int()),
  stats: z.array(EquipmentStat),
  skillIds: z.array(z.number().int()),
  hasWeapon: z.boolean(),
  hasAircraft: z.boolean(),
  labels: z.array(z.string()),
  speciality: z.string(),
  tech: z.number().int(),
  limitGroup: z.number().int(),
  obtainable: z.boolean(),
  important: z.boolean(),
  iconRef: z.string().nullable(),
  provenance: ProvenanceMap,
  warnings: z.array(z.string()),
});
export type Equipment = z.infer<typeof Equipment>;

// ---------- Skill ----------

export const Skill = z.object({
  id: z.string().min(1),
  sourceIds: SourceIdentifiers,
  name: z.string(),
  description: z.string(),
  opsiDescription: z.string().nullable(),
  type: IntCodeRef,
  maxLevel: z.number().int(),
  values: z.array(z.array(z.string())),
  opsiValues: z.array(z.array(z.string())).nullable(),
  iconRef: z.union([z.string(), z.number().int()]).nullable(),
  provenance: ProvenanceMap,
  warnings: z.array(z.string()),
});
export type Skill = z.infer<typeof Skill>;

// ---------- Augment ----------

export const AugmentSkillUpgrade = z.object({
  replace: z.number().int().nullable(),
  with: z.number().int(),
});

export const Augment = z.object({
  id: z.string().min(1),
  sourceIds: SourceIdentifiers,
  name: z.string(),
  aliases: z.array(z.string()),
  type: IntCodeRef,
  rarity: IntCodeRef,
  faction: IntCodeRef,
  maxLevel: z.number().int(),
  hullRestriction: z.array(z.number().int()),
  stats: z.array(EquipmentStat),
  skillUpgrades: z.array(AugmentSkillUpgrade),
  labels: z.array(z.string()),
  speciality: z.string(),
  craftable: z.boolean(),
  obtainable: z.boolean(),
  important: z.boolean(),
  iconRef: z.string().nullable(),
  provenance: ProvenanceMap,
  warnings: z.array(z.string()),
});
export type Augment = z.infer<typeof Augment>;

// ---------- Conflicts ----------

export const ConflictKind = z.enum([
  "value-mismatch",
  "missing-in-primary",
  "ambiguous-name-match",
  "unmatched-source-record",
  "invalid-reference",
  "duplicate-canonical-id",
  "unsupported-variant-relation",
]);
export type ConflictKind = z.infer<typeof ConflictKind>;

export const ConflictRecord = z.object({
  kind: ConflictKind,
  entityType: z.enum(["ship", "equipment", "skill", "augment", "other"]),
  canonicalId: z.string().nullable(),
  field: z.string().optional(),
  // Keyed by source name (from SourceName), but not every source must be
  // present in every conflict — hence a permissive string key.
  sources: z.record(z.string(), z.unknown()).optional(),
  message: z.string(),
});
export type ConflictRecord = z.infer<typeof ConflictRecord>;

// ---------- Reports ----------

export const IdMappingEntry = z.object({
  canonicalId: z.string(),
  entityType: z.enum(["ship", "equipment", "skill", "augment"]),
  sourceIds: SourceIdentifiers,
});

export const UnmatchedRecord = z.object({
  entityType: z.enum(["ship", "equipment", "skill", "augment"]),
  source: SourceName,
  sourceId: z.string(),
  name: z.string().nullable(),
  reason: z.string(),
});

export const InvalidReference = z.object({
  entityType: z.enum(["ship", "equipment", "skill", "augment"]),
  canonicalId: z.string(),
  fromField: z.string(),
  targetType: z.enum(["ship", "equipment", "skill", "augment"]),
  targetId: z.string(),
  message: z.string(),
});

export const CoverageReport = z.object({
  ships: z.object({
    canonical: z.number().int(),
    matchedMrlar: z.number().int(),
    matchedAzurLaneTools: z.number().int(),
    matchedFernando: z.number().int(),
    matchedLycoris: z.number().int(),
    classifications: z.object({
      base: z.number().int(),
      bulin: z.number().int(),
      research: z.number().int(),
      fate: z.number().int(),
      meta: z.number().int(),
      collab: z.number().int(),
      muSeries: z.number().int(),
      withRetrofit: z.number().int(),
    }),
  }),
  equipment: z.object({
    canonical: z.number().int(),
    matchedMrlar: z.number().int(),
    matchedAzurLaneTools: z.number().int(),
    matchedFernando: z.number().int(),
  }),
  skills: z.object({
    canonical: z.number().int(),
    matchedMrlar: z.number().int(),
    matchedAzurLaneTools: z.number().int(),
    matchedFernando: z.number().int(),
  }),
  augments: z.object({
    canonical: z.number().int(),
    matchedMrlar: z.number().int(),
  }),
});

// ---------- Generated manifest ----------

export const GeneratedFileHash = z.object({
  path: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().nonnegative(),
});

export const GeneratedManifest = z.object({
  schemaVersion: z.literal(1),
  sourceCommits: z.object({
    lycorisPackageVersion: z.string(),
    lycorisSourceCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
    mrlarCommit: z.string().regex(/^[0-9a-f]{40}$/),
    azurLaneToolsCommit: z.string().regex(/^[0-9a-f]{40}$/),
    fernandoCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  }),
  counts: z.object({
    ships: z.number().int(),
    equipment: z.number().int(),
    skills: z.number().int(),
    augments: z.number().int(),
    conflicts: z.number().int(),
    unmatched: z.number().int(),
    invalidReferences: z.number().int(),
  }),
  files: z.array(GeneratedFileHash),
});
export type GeneratedManifest = z.infer<typeof GeneratedManifest>;

// ---------- Index shapes ----------

export const NameIndex = z.record(z.string(), z.array(z.string()));
export const SourceIdIndex = z.record(z.string(), z.record(z.string(), z.string()));
