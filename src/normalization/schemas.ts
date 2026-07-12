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

/**
 * What ONE raw value token actually is, classified strictly.
 *
 * `values` is a text-substitution table, not a magnitude table, so a token is
 * only ever called a number when the WHOLE token is one:
 *
 *   percent          "12.5%"                  — a magnitude, unit in the kind
 *   scalar           "40"                     — a magnitude, unitless
 *   level-reference  "Lv.3"                   — a barrage/skill level, NOT a magnitude
 *   prose            " and Crit Rate by 3.0%" — a sentence fragment; never parsed
 *   empty            ""                       — the slot contributes nothing at this level
 *
 * `empty` is not a defensive placeholder: 58 real tokens are empty strings, in
 * slots whose text only appears above a certain level.
 */
export const SkillTokenKind = z.enum(["percent", "scalar", "level-reference", "prose", "empty"]);
export type SkillTokenKind = z.infer<typeof SkillTokenKind>;

export const SkillParameterLevel = z.object({
  /** 1-based skill level. */
  level: z.number().int().positive(),
  /** The source token, ALWAYS preserved verbatim whatever its kind. */
  raw: z.string(),
  kind: SkillTokenKind,
  /**
   * The magnitude, only for `percent` and `scalar`. Null for every other kind.
   *
   * Percent is stored AS WRITTEN: "12.5%" -> 12.5, never 0.125. The `kind`
   * carries the unit, so nothing is scaled and nothing is lost.
   */
  numericValue: z.number().nullable(),
  /**
   * The level a `level-reference` points at ("Lv.3" -> 3). Null otherwise.
   *
   * Deliberately a separate field from `numericValue`: a barrage level is not a
   * magnitude and must never be summed or compared as one.
   */
  referencedLevel: z.number().int().positive().nullable(),
});
export type SkillParameterLevel = z.infer<typeof SkillParameterLevel>;

/**
 * One structured value slot, bound to its `$N` placeholder, for every level.
 *
 * The slot is the ground truth: `values[0]` is always `$1`, regardless of where
 * — or whether — the description mentions it. A slot the prose never references
 * is kept and marked `referenced: false`, never dropped.
 *
 * This binds VALUES to PLACEHOLDERS. It does not identify effects, stats,
 * targets, triggers or roles — none of which exist in structured form.
 */
export const SkillParameter = z.object({
  /** 1-based, matching the placeholder: index 1 is `values[0]` is `$1`. */
  index: z.number().int().positive(),
  placeholder: z.string().min(1),
  /** Whether the canonical English description actually references this slot. */
  referenced: z.boolean(),
  levels: z.array(SkillParameterLevel),
});
export type SkillParameter = z.infer<typeof SkillParameter>;

/**
 * Canonical stat codes, matching the project's existing convention — these are
 * the keys of `ship.baseStats`, which is why accuracy is `hit`, not `acc`.
 *
 * `crit_rate` and `crit_damage` are the two exceptions: they are real, commonly
 * buffed quantities in the prose but have NO `baseStats` counterpart, so a
 * consumer must not assume every code resolves against a ship's base stats.
 */
export const StatCode = z.enum([
  "fp",
  "trp",
  "avi",
  "aa",
  "rld",
  "eva",
  "hit",
  "asw",
  "spd",
  "hp",
  "crit_rate",
  "crit_damage",
]);
export type StatCode = z.infer<typeof StatCode>;

/**
 * An effect INFERRED FROM ENGLISH DESCRIPTION TEXT. Not structured game data.
 *
 * No local source carries structured skill effects (see docs/skill-data-audit.md),
 * so this is read out of prose and is fallible by construction. It is marked as
 * such on every record — `source` and `confidence` exist precisely so that a
 * consumer can never mistake an inference for a fact the game asserts.
 *
 * The magnitude is NOT stored here. `parameterIndex` points at an existing
 * normalized `parameters[i]`, so the value at a given level is resolved through
 * the structured layer and can never drift from it.
 *
 * Coverage is deliberately incomplete: no inferred effect means "the extractor
 * was not confident", NEVER "this skill has no buff".
 */
/**
 * Whether the effect's ACTIVATION is understood. It is not.
 *
 * An extracted self stat buff proves exactly three things: a stat goes up, the
 * target is this ship, and the magnitude is `parameters[parameterIndex]`. It
 * proves NOTHING about when the buff applies — the trigger, probability,
 * duration, cooldown and uptime are all still locked in the prose and are not
 * interpreted anywhere in this pipeline.
 *
 * This field exists so that uncertainty is a POSITIVE ASSERTION rather than an
 * absence a consumer could misread. Without it, a skill that only fires on a
 * "20% chance ... for 8s" would be indistinguishable from a permanent buff,
 * because both would simply lack trigger fields. `unresolved` says outright:
 * do not assume this is unconditional or permanent.
 *
 * It is a single-member enum on purpose. A future task that genuinely resolves
 * activation would add members; until then there is nothing else to say.
 */
export const EffectConditionality = z.enum(["unresolved"]);
export type EffectConditionality = z.infer<typeof EffectConditionality>;

/**
 * Canonical hull codes — the values of `HULL_TYPES` in `catalogs.ts`, and the
 * same codes `ship.hullType.code` carries. Display text is NEVER stored as hull
 * identity: "DDs" and "Destroyers" both normalize to `dd`.
 */
export const HullCode = z.enum([
  "dd",
  "cl",
  "ca",
  "cb",
  "bb",
  "bc",
  "bm",
  "cv",
  "cvl",
  "ss",
  "ssv",
  "cav",
  "bbv",
  "ar",
  "ae",
]);
export type HullCode = z.infer<typeof HullCode>;

/**
 * Whether the buffing ship is itself among the recipients.
 *
 * The prose almost never says. "Increases the FP of all DDs in your fleet" does
 * not state whether the caster (if a DD) is included, and the game's own
 * behaviour is not something a description can be made to assert. So this is
 * `unresolved` unless the text says **other** outright, which happens exactly
 * once in the corpus:
 *
 *   802030  "increases your OTHER CLs' AA by $2"   -> excluded
 *
 * Never assume "all ships" includes or excludes the caster.
 */
export const EffectSelfInclusion = z.enum(["excluded", "unresolved"]);
export type EffectSelfInclusion = z.infer<typeof EffectSelfInclusion>;

/**
 * Who receives the buff. A discriminated union so the recipient is
 * machine-readable rather than a sentence.
 *
 * Only three kinds are extracted. Faction-, position- (Vanguard / Main Fleet),
 * named-ship- and class-targeted buffs all exist in the corpus and are all
 * REJECTED — see the rejection reasons in `skill-effects.ts`.
 */
export const EffectTarget = z.discriminatedUnion("kind", [
  /** The ship carrying the skill. */
  z.object({ kind: z.literal("self") }),
  /** Every ship in the player's fleet. */
  z.object({
    kind: z.literal("fleet-all"),
    selfInclusion: EffectSelfInclusion,
  }),
  /** Every ship of the given hull types in the player's fleet. */
  z.object({
    kind: z.literal("fleet-hull"),
    /** Canonical codes, sorted — a hull target is a SET, not an ordered list. */
    hullTypes: z.array(HullCode).min(1),
    selfInclusion: EffectSelfInclusion,
  }),
]);
export type EffectTarget = z.infer<typeof EffectTarget>;

export const InferredEffect = z.object({
  /** Only one family is extracted today. */
  family: z.literal("stat-buff"),
  /** Machine-readable recipient. See {@link EffectTarget}. */
  target: EffectTarget,
  stat: StatCode,
  /** Refers to `Skill.parameters[].index`. The magnitude lives there, not here. */
  parameterIndex: z.number().int().positive(),
  /**
   * ALWAYS `"unresolved"`. Trigger, probability, duration, cooldown and uptime
   * are NOT extracted. See {@link EffectConditionality}.
   */
  conditionality: EffectConditionality,
  confidence: z.literal("high"),
  /** This is an inference from prose, and says so. */
  source: z.literal("description-text"),
  /** The exact clause the inference was drawn from. */
  evidence: z.string().min(1),
});
export type InferredEffect = z.infer<typeof InferredEffect>;

export const Skill = z.object({
  id: z.string().min(1),
  sourceIds: SourceIdentifiers,
  name: z.string(),
  description: z.string(),
  opsiDescription: z.string().nullable(),
  type: IntCodeRef,
  maxLevel: z.number().int(),
  /** The raw substitution table, preserved verbatim. Never replaced. */
  values: z.array(z.array(z.string())),
  opsiValues: z.array(z.array(z.string())).nullable(),
  /**
   * `values`, bound to the description's `$N` placeholders and classified.
   * Additive: `values` remains the untouched source of truth.
   */
  parameters: z.array(SkillParameter),
  /**
   * Effects INFERRED from the English description. Additive, and explicitly not
   * structured game data — see {@link InferredEffect}. Empty means "not
   * confidently extractable", never "no such effect".
   */
  inferredEffects: z.array(InferredEffect),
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
