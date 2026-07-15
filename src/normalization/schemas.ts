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

/**
 * One hull type, with the fleet side the GAME assigns it.
 *
 * This exists because a ship's `formationSide` is a property of its HULL, and a
 * retrofit can CHANGE the hull (An Shan: dd -> ddgv). Re-deriving the side after
 * a hull change needs a hull-keyed lookup, and the only honest source for it is
 * the same `team_type` normalization already reads.
 *
 * Persisting it is what lets runtime code re-derive the side WITHOUT inferring
 * anything from the hull code. `ddgv` is the reason: NO ship has it as a base
 * hull, so it cannot be recovered from the ship corpus — only from the source.
 */
export const HullType = z.object({
  id: z.number().int(),
  code: z.string().min(1),
  /** The game's own `type_name` ("Destroyer", "DDG"). Null when unstated. */
  typeName: z.string().nullable(),
  /** The game's own `team_type`. `unsupported` when the source has no entry. */
  formationSide: FormationSide,
  provenance: z.array(FieldProvenance).min(1),
});
export type HullType = z.infer<typeof HullType>;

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
export type ShipSlot = z.infer<typeof ShipSlot>;

/**
 * A stat block. SPARSE BY HULL, and deliberately so.
 *
 * A stat a hull does not have is an ABSENT KEY — not `0`, and not `null`. A
 * carrier has no `fp`; only carriers have `avi`. Zero would be a lie (it is not
 * "zero firepower", it is "firepower does not apply"), and requiring every key
 * would force one.
 *
 * `null` is reserved for a stat the source names but leaves empty — that is a
 * different statement from "this hull has no such stat" and the two are kept
 * apart.
 *
 * The consequence for consumers is sharp: `stats.fp + buff` on a carrier is
 * `undefined + n` = **NaN**, silently. Read stats through
 * `getShipStat()` in `ship-stats.ts`, which returns `null` and never NaN.
 */
export const StatBlock = z.record(z.string(), z.union([z.number(), z.null()]));
export type StatBlock = z.infer<typeof StatBlock>;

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

/**
 * The canonical stat vocabulary.
 *
 * Shared by the skill effect layer and by retrofit stat bonuses, so the two can
 * never disagree about what "fp" means. Every stat code the retrofit source uses
 * (`aa asw avi eva fp hit hp rld spd trp`) is in here; a code that is NOT is
 * reported as unsupported rather than mapped onto a neighbour.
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

/* ---------------------------------------------------------------------------
 * Retrofit.
 *
 * Normalized as DELTAS. Nothing here is applied to `baseStats`,
 * `limitBreakStages` or `skillIds` — those remain PRE-RETROFIT, and
 * `ship.basis.retrofitApplied` says so in the data itself.
 * ------------------------------------------------------------------------- */

/** A flat stat bonus the retrofit grants. Canonical stat codes only. */
export const RetrofitStatBonus = z.object({
  stat: StatCode,
  value: z.number(),
});
export type RetrofitStatBonus = z.infer<typeof RetrofitStatBonus>;

/**
 * A skill the retrofit changes.
 *
 * The source distinguishes the two cases outright, so we do too rather than
 * collapsing them: `{replace: null, with: N}` ADDS a skill, `{replace: M, with: N}`
 * REPLACES M with N. Both ids are preserved — a consumer that only learns "the
 * ship gains N" cannot work out that it also LOSES M.
 *
 * `upgraded` is deliberately absent: the source has no notion of a skill LEVEL
 * upgrade on retrofit, and inventing a distinction it does not make would be a
 * guess. `unknown` exists only as an escape hatch — it is emitted when `with` is
 * present but `replace` is neither a number nor null, i.e. the source stopped
 * being expressible. No record in the current corpus is `unknown`.
 */
export const RetrofitSkillChange = z.object({
  kind: z.enum(["added", "replaced", "unknown"]),
  /** The skill the retrofit grants. Always present. */
  skillId: z.number().int(),
  /** The skill it displaces. Non-null exactly when `kind` is `replaced`. */
  replacesSkillId: z.number().int().nullable(),
});
export type RetrofitSkillChange = z.infer<typeof RetrofitSkillChange>;

/**
 * A change the retrofit makes to ONE equipment slot.
 *
 * Every field is null when the source states no change for it. `slotIndex` is
 * 1-based and lines up with `equipmentSlots[].slotIndex`.
 */
export const RetrofitSlotChange = z.object({
  slotIndex: z.number().int(),
  /** Additive: the source states `+0.25`, meaning +25 percentage points. */
  efficiencyDelta: z.number().nullable(),
  /** Additive change to the mount count (`base` upstream). */
  mountDelta: z.number().int().nullable(),
  preloadDelta: z.number().int().nullable(),
  /** A REPLACEMENT list of allowed equipment types, not a delta. */
  equipmentTypes: z.array(z.number().int()).nullable(),
  defaultEquipmentId: z.number().int().nullable(),
});
export type RetrofitSlotChange = z.infer<typeof RetrofitSlotChange>;

/** One item stack a retrofit stage costs. `itemId` is a MrLar `items.json` id. */
export const RetrofitItemCost = z.object({
  itemId: z.number().int(),
  amount: z.number().int(),
});
export type RetrofitItemCost = z.infer<typeof RetrofitItemCost>;

/**
 * One STAGE of a node — the unit the player actually buys.
 *
 * A node is not atomic. 371 of the 1225 nodes in the corpus have two or three
 * stages (Maury's "Torpedo Enhancement III" has three), and each stage has its
 * OWN description and its OWN item cost. The two arrays are index-aligned in the
 * source — `nodes[].descriptions.length === cost[letter].items.length` holds for
 * every one of the 1225 nodes — which is what lets us zip them together here.
 *
 * `descriptions` is PROSE and is preserved verbatim, NEVER parsed. The stat
 * effect of a stage exists only as prose ("+5 trp"); the structured totals live
 * in `statBonuses` at the retrofit level. Splitting those totals back across
 * stages by reading the prose would be an invention, so a per-stage stat bonus
 * is simply not available.
 */
export const RetrofitNodeStage = z.object({
  /** 1-based, matching the source's array order. */
  stage: z.number().int(),
  /** PROSE, verbatim. NEVER parsed. */
  descriptions: z.array(z.string()),
  /** This stage's own item cost. Sorted by `itemId`. */
  items: z.array(RetrofitItemCost),
});
export type RetrofitNodeStage = z.infer<typeof RetrofitNodeStage>;

/**
 * What a node costs, beyond its per-stage items.
 *
 * From MrLar `data/ship_retro_cost.json`, a SEPARATE file from `ships.json`,
 * keyed ship id -> node letter. Every one of the 1225 nodes has a cost row.
 *
 * `coins` is a single scalar even on a multi-stage node, while `items` is
 * per-stage. The source does not say whether that scalar is charged per stage or
 * once for the whole node, so it is recorded EXACTLY as stated and never
 * multiplied out. A consumer that needs the true coin total must resolve that
 * ambiguity deliberately.
 */
export const RetrofitNodeRequirements = z.object({
  coins: z.number().int().nullable(),
  /** Duplicate copies of the ship (bulins) the node consumes. 0 or 1 in corpus. */
  duplicateCopies: z.number().int().nullable(),
});
export type RetrofitNodeRequirements = z.infer<typeof RetrofitNodeRequirements>;

/**
 * One node of the retrofit graph.
 *
 * Identity is the source's own `letter` (A, B, C …), which is unique within a
 * ship and stable across syncs. `parentNodeIds` is the source's `requires`.
 * `minLevel` / `minLimitBreak` are the node's OWN gate, distinct from the
 * retrofit-level gate.
 */
export const RetrofitNode = z.object({
  /** The source `letter`. Unique within the ship. */
  nodeId: z.string().min(1),
  name: z.string(),
  /** Source `requires`. Empty for a root node. Sorted. */
  parentNodeIds: z.array(z.string()),
  minLevel: z.number().int(),
  minLimitBreak: z.number().int(),
  /** The source's own grid position. Layout only — it is not the ordering. */
  position: z.object({ x: z.number(), y: z.number() }),
  iconRef: z.string().nullable(),
  /** The source's `is_infinite`. Four nodes in the corpus carry it. */
  isInfinite: z.boolean(),
  /** The buyable stages, in source order. Never empty. */
  stages: z.array(RetrofitNodeStage),
  /** Null when the cost file has no row for this node. */
  requirements: RetrofitNodeRequirements.nullable(),
});
export type RetrofitNode = z.infer<typeof RetrofitNode>;

/** Equipment the retrofit grants implicitly (source `ghost_equipment`). */
export const RetrofitGhostEquipment = z.object({
  equipmentId: z.number().int(),
  level: z.number().int(),
  efficiency: z.number(),
});

/** Rolled-up totals. Derived from the node/delta data, never from prose. */
export const RetrofitSummary = z.object({
  nodeCount: z.number().int(),
  /** Every stage of every node — the number of steps the player actually buys. */
  stageCount: z.number().int(),
  /** Sum of `statBonuses`, keyed by canonical stat code. */
  totalStatBonuses: z.record(z.string(), z.number()),
  addedSkillIds: z.array(z.number().int()),
  /** The NEW skill ids of a replacement. */
  replacementSkillIds: z.array(z.number().int()),
  /** The OLD skill ids a replacement displaces. */
  replacedSkillIds: z.array(z.number().int()),
  slotsChanged: z.number().int(),
  /**
   * Sum of every node's `coins`, each counted ONCE regardless of stage count —
   * because the source's per-node scalar does not say it is per-stage. Null when
   * no node has a cost row.
   */
  totalCoins: z.number().int().nullable(),
  /** Duplicate copies summed across nodes. */
  totalDuplicateCopies: z.number().int().nullable(),
  /** Every stage's items summed, keyed by item id (stringified for stability). */
  totalItems: z.record(z.string(), z.number()),
});
export type RetrofitSummary = z.infer<typeof RetrofitSummary>;

export const RetrofitEffects = z.object({
  /** Gate to begin the retrofit at all. */
  minLevel: z.number().int(),
  minLimitBreak: z.number().int(),
  powerBonus: z.number().nullable(),
  /** The source's id for the retrofitted ship, when it states one. */
  retrofitShipId: z.number().int().nullable(),
  /**
   * The retrofit CHANGES THE HULL for nine ships (e.g. Fusou BB -> BBV, An Shan
   * DD -> DDGv). Recorded, never applied — and note that `formationSide` is
   * derived from the hull, so applying it later is not a one-field change.
   */
  hullChange: z.object({ from: IntCodeRef, to: IntCodeRef }).nullable(),
  statBonuses: z.array(RetrofitStatBonus),
  skillChanges: z.array(RetrofitSkillChange),
  equipmentSlotChanges: z.array(RetrofitSlotChange),
  ghostEquipment: z.array(RetrofitGhostEquipment),
  nodes: z.array(RetrofitNode),
  /**
   * Keys on the source's `retro.stats` OTHER than `flat`, which we can see but
   * deliberately do NOT model.
   *
   * They are not bonuses. They are a hull-conversion REBASE — a whole new base
   * stat block plus growth for the converted hull (Mogami's `hp: 1840` is her
   * retrofitted BASE, not a +1840 bonus) — or a nested alternate form (`ddg_m`,
   * the DDG main-fleet variant of the An Shan class, which carries its own
   * stats, scaling and skill changes).
   *
   * Merging any of it into `statBonuses` would double-count a rebase as a bonus,
   * so only the FIELD NAMES are kept. The values are left in the source until
   * the semantics are understood, and the audit reports every one of them.
   */
  unsupportedStatFields: z.array(z.string()),
  /**
   * Keys on `retro` itself that we read but do not model (`date`, `tags`,
   * `gift_dislike`). Named so the audit can report them instead of them
   * vanishing silently.
   */
  unsupportedFields: z.array(z.string()),
  /**
   * The result of validating the node graph, carried WITH the data.
   *
   * The corpus is clean today (zero duplicate ids, zero dangling parents, zero
   * cycles), so these are all empty. They exist so that if the source ever
   * regresses, the breakage is visible in the data itself rather than only in a
   * log line nobody reads. A cycle is REPORTED, never broken.
   */
  graph: z.object({
    duplicateNodeIds: z.array(z.string()),
    missingParentNodeIds: z.array(z.string()),
    /** Node ids that participate in a dependency cycle. */
    cyclicNodeIds: z.array(z.string()),
  }),
  summary: RetrofitSummary,
});
export type RetrofitEffects = z.infer<typeof RetrofitEffects>;

export const RetrofitInfo = z.object({
  hasRetrofit: z.boolean(),
  retrofitId: z.number().int().optional(),
  minLevel: z.number().int().optional(),
  minLimitBreak: z.number().int().optional(),
  /**
   * The retrofit's actual effects, as DELTAS. Null when the ship has none.
   *
   * Additive: the fields above are unchanged, so every existing consumer keeps
   * working.
   */
  effects: RetrofitEffects.nullable(),
});

/* ---------------------------------------------------------------------------
 * Limit break.
 * ------------------------------------------------------------------------- */

/** Sortie oil: `start` to enter the battle, `end` per sortie. Source verbatim. */
export const OilCost = z.object({
  start: z.number().int(),
  end: z.number().int(),
});
export type OilCost = z.infer<typeof OilCost>;

/**
 * A ship's stats, slots and skills ALL change with limit break, and MrLar states
 * every stage. A stage is therefore the unit at which a ship is actually
 * comparable to another ship — not the ship itself.
 *
 * Stage identity is EXPLICIT and never positional. `stage` is the number of
 * limit breaks performed (0 = none), `code` is a stable string, and
 * `sourceStageId` is the source's own id for the stage (MrLar `lb_data[].id`,
 * unique within a ship). A consumer must never have to infer which stage it is
 * holding from where it sat in an array.
 */
export const LimitBreakStage = z.object({
  /** Limit breaks PERFORMED. 0 = base, un-limit-broken. */
  stage: z.number().int().min(0),
  /** Stable code: `lb0` … `lb3`. */
  code: z.string().min(1),
  /** The source's own id for this stage. Unique within the ship. */
  sourceStageId: z.number().int(),
  isBase: z.boolean(),
  isMax: z.boolean(),
  stars: z.number().int(),
  starMax: z.number().int(),
  /** Level required BEFORE this limit break can be performed. */
  minLevel: z.number().int(),
  /**
   * Level cap at this stage.
   *
   * NULL when the source states no further cap. MrLar writes a literal `0` for
   * the final stage, and a level cap of zero is not a thing a ship can have — it
   * is a sentinel. Storing the raw 0 would read as "cannot be levelled", so the
   * sentinel is translated once, here, and never propagated.
   */
  levelCap: z.number().int().nullable(),
  /** Null only if the source omits it. It never does today — all 877 carry it. */
  oilCost: OilCost.nullable(),
  /** The stat block AT THIS STAGE. Sparse by hull — see {@link StatBlock}. */
  stats: StatBlock.nullable(),
  /** The skills the ship actually has at this stage. */
  skillIds: z.array(z.number().int()),
  /** The slots as they are at this stage: efficiency and mounts both grow. */
  equipmentSlots: z.array(ShipSlot),
});
export type LimitBreakStage = z.infer<typeof LimitBreakStage>;

/** Which limit-break stage a top-level field was read from. */
export const FieldBasis = z.enum(["limit-break-0", "max-limit-break"]);
export type FieldBasis = z.infer<typeof FieldBasis>;

/**
 * WHICH STAGE EACH TOP-LEVEL FIELD CAME FROM.
 *
 * The top-level fields are a legacy convenience and they are NOT all read from
 * the same stage: `baseStats` is the un-limit-broken block, while
 * `equipmentSlots` and `skillIds` are the fully limit-broken ones. That was
 * true before this field existed too — the difference is that it was invisible,
 * so a consumer could pair an LB0 stat block with LB3 slot efficiencies and get
 * a systematically flattering answer with nothing to warn them.
 *
 * `mixed` is COMPUTED, not declared: it is true exactly when the bases disagree
 * AND the ship really has more than one stage. Anything reading these fields
 * together must either honour `mixed` or read `limitBreakStages` instead — which
 * is the honest way and is why the stages exist.
 */
export const ShipFieldBasis = z.object({
  baseStats: FieldBasis,
  equipmentSlots: FieldBasis,
  skillIds: FieldBasis,
  /** True when the above do not all agree for this ship. */
  mixed: z.boolean(),
  /**
   * ALWAYS FALSE, and it is a literal so it cannot quietly become true.
   *
   * Every stat, slot and skill on this record — top-level AND in
   * `limitBreakStages` — is PRE-RETROFIT. `retrofit.effects` holds the retrofit
   * as DELTAS and nothing applies them. A consumer that wants the retrofitted
   * ship must apply them itself, deliberately.
   */
  retrofitApplied: z.literal(false),
});
export type ShipFieldBasis = z.infer<typeof ShipFieldBasis>;

/**
 * Armor.
 *
 * The source gives a bare integer (MrLar `0/1/2`) and NO local source names it.
 * Fernando independently encodes the same three-way split — offset by one
 * (`1/2/3`), correlating 1:1 across every matched ship (419/214/117 with no
 * cross-contamination) — which corroborates that armor is a three-class
 * CATEGORY rather than a magnitude, but still does not name the classes.
 *
 * So the code is preserved and `label` is NULL. It is left unmapped on purpose:
 * naming these "light / medium / heavy" would be game knowledge, not data, and
 * this project does not guess. The mapping is DEFERRED until a source states it.
 *
 * Note what this means for consumers: `baseStats.armor` sits alongside `hp` and
 * `fp` but is NOT a magnitude. Scaling it, summing it, or buffing it is
 * meaningless.
 */
export const ShipArmor = z.object({
  code: z.number().int(),
  label: z.string().nullable(),
});
export type ShipArmor = z.infer<typeof ShipArmor>;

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
  /** LEGACY BASIS: max limit break. See {@link ShipFieldBasis}. */
  skillIds: z.array(z.number().int()),
  /** LEGACY BASIS: max limit break. See {@link ShipFieldBasis}. */
  equipmentSlots: z.array(ShipSlot),
  /** LEGACY BASIS: limit break 0. See {@link ShipFieldBasis}. */
  baseStats: StatBlock.nullable(),
  /**
   * Which stage each of the three fields above was read from.
   *
   * They do NOT all agree. This field is what makes that impossible to miss.
   */
  basis: ShipFieldBasis,
  /**
   * Every limit-break stage the source states, in ascending order.
   *
   * THE HONEST WAY TO READ A SHIP. Each stage carries its own stats, slots and
   * skills, so a consumer never has to pair fields from different stages.
   */
  limitBreakStages: z.array(LimitBreakStage),
  /** A three-class category, NOT a magnitude. Label deferred. See {@link ShipArmor}. */
  armor: ShipArmor.nullable(),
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

/**
 * A per-enhancement number series: one value per enhancement step from +0.
 *
 * When the source field is enhancement-aligned its length is `maxLevel + 1`
 * (measured true for damage/reload/coefficient on all 534 gun weapons). A series
 * whose length does not match is still preserved verbatim, with a warning on the
 * record — never padded or truncated to fit.
 */
export const EnhancementNumberSeries = z.array(z.number());
export type EnhancementNumberSeries = z.infer<typeof EnhancementNumberSeries>;

/**
 * Three armor-class damage modifiers, in MrLar's fixed `armor_mod` order.
 *
 * The source stores a bare `[a, b, c]` triple. The order is MrLar / AzurLaneTools
 * convention `[light, medium, heavy]` — the same order documented in the
 * equipment data inventory. It is a NAMED MAPPING OF A SOURCE ORDER, not an
 * inferred mechanic: the numbers are copied verbatim, only labelled.
 */
export const ArmorModifiers = z.object({
  light: z.number(),
  medium: z.number(),
  heavy: z.number(),
});
export type ArmorModifiers = z.infer<typeof ArmorModifiers>;

/**
 * Structured weapon COMBAT FACTS from the MrLar `weapon` object, for non-aircraft
 * weapons (guns, torpedoes, missiles, AA guns, depth charges).
 *
 * These are SOURCE FACTS, not a damage model. Nothing here is combined into DPS:
 * `damage`, `reload` and `coefficient` are kept as separate per-enhancement
 * series exactly as the source states them, `armor_mod` is labelled but not
 * applied, and `barrage_id` is kept only as a REFERENCE — barrages are not
 * resolved into performance. Aircraft `weapon` objects (plane body stats) and
 * `armaments[]` payloads are deliberately NOT normalized here.
 */
export const EquipmentWeaponPerformance = z.object({
  source: z.literal("mrlar-azur-lane-data:equipments[].weapon"),
  /** MrLar `weapon_type` id. Kept as a code; not mapped to a label here. */
  weaponType: z.number().int().nullable(),
  /** MrLar `weapon.stat` — the ship stat that scales this weapon (fp/trp/aa/asw). */
  scalingStat: z.string().nullable(),
  /** Per-enhancement damage series (aligned to maxLevel+1 when `aligned`). */
  damage: EnhancementNumberSeries.nullable(),
  /** Per-enhancement reload series. Higher is SLOWER; never inverted into a rate. */
  reload: EnhancementNumberSeries.nullable(),
  /** Per-enhancement damage coefficient/multiplier series. */
  coefficient: EnhancementNumberSeries.nullable(),
  /** Scalar rounds/barrels per salvo (`weapon.count`). */
  count: z.number().nullable(),
  /** Raw numeric `weapon.ammo`. NOT labelled — the source encodes it as a number. */
  ammo: z.number().nullable(),
  /** Raw numeric `weapon.bullet_type`. NOT labelled. */
  bulletType: z.number().int().nullable(),
  /** `weapon.range` as a `[min, max]` pair (not a per-enhancement series). */
  range: z.tuple([z.number(), z.number()]).nullable(),
  /** Labelled `armor_mod` triple. Order documented on {@link ArmorModifiers}. */
  armorModifiers: ArmorModifiers.nullable(),
  /** `weapon.volley_info` as a `[a, b]` pair, preserved verbatim. */
  volley: z.tuple([z.number(), z.number()]).nullable(),
  /** Barrage REFERENCES only (`String(barrage_id)`). Never resolved to math. */
  barrageIds: z.array(z.string()),
  /** Raw upstream ids, kept as strings so a later phase can resolve them. */
  rawRefs: z.object({
    barrageId: z.string().optional(),
    bulletId: z.string().optional(),
    weaponId: z.string().optional(),
  }),
  /** True when damage/reload/coefficient all have length `maxLevel + 1`. */
  aligned: z.boolean(),
  /** Per-record data problems (malformed/length-mismatched fields). */
  warnings: z.array(z.string()),
});
export type EquipmentWeaponPerformance = z.infer<typeof EquipmentWeaponPerformance>;

/**
 * One munition an aircraft carries (`armaments[]`) — a gun burst, a bomb, a
 * torpedo or a rocket. A weapon-like object with its OWN per-enhancement series.
 *
 * `kind` is derived ONLY from the source `weapon_type` (+ `bullet_type` to split
 * torpedo vs rocket); an unrecognized combination stays `"unknown"` with a
 * warning rather than a guess. `weaponType` / `bulletType` / `name` are kept raw
 * so a consumer can always re-derive. Nothing is combined into airstrike math.
 */
export const AircraftArmament = z.object({
  /** Position in the source `armaments[]` array — stable identity. */
  sourceIndex: z.number().int(),
  kind: z.enum(["gun", "bomb", "torpedo", "rocket", "unknown"]),
  /** Source `name`, e.g. "4 x 12.7mm Cannon". Verbatim. */
  name: z.string().nullable(),
  damage: EnhancementNumberSeries.nullable(),
  /** Present for guns; null for single-drop bombs/torpedoes (empty upstream). */
  reload: EnhancementNumberSeries.nullable(),
  coefficient: EnhancementNumberSeries.nullable(),
  count: z.number().nullable(),
  ammo: z.number().nullable(),
  bulletType: z.number().int().nullable(),
  weaponType: z.number().int().nullable(),
  armorModifiers: ArmorModifiers.nullable(),
  range: z.tuple([z.number(), z.number()]).nullable(),
  /** Source `airdrop` flag (bombs/torpedoes dropped vs guns fired). */
  airdrop: z.boolean().nullable(),
  /** Barrage REFERENCES only. Never resolved. */
  barrageIds: z.array(z.string()),
  rawRefs: z.object({
    barrageId: z.string().optional(),
    bulletId: z.string().optional(),
    weaponId: z.string().optional(),
  }),
  warnings: z.array(z.string()),
});
export type AircraftArmament = z.infer<typeof AircraftArmament>;

/**
 * Aircraft plane-body stats + interceptor facts. Source facts, NOT airstrike DPS.
 *
 * The plane's damage lives on its {@link AircraftArmament} payload, not here.
 * `hp` / `hpGrowth` / `reload` are per-enhancement series; the rest are scalars.
 */
export const AircraftPlaneStats = z.object({
  hp: EnhancementNumberSeries.nullable(),
  hpGrowth: EnhancementNumberSeries.nullable(),
  /** The plane's own reload/airstrike-cooldown series. */
  reload: EnhancementNumberSeries.nullable(),
  speed: z.number().nullable(),
  dodge: z.number().nullable(),
  dodgeLimit: z.number().nullable(),
  crashDamage: z.number().nullable(),
  /** Planes launched per sortie (`weapon.count`). */
  count: z.number().nullable(),
});
export type AircraftPlaneStats = z.infer<typeof AircraftPlaneStats>;

export const AircraftInterceptor = z.object({
  /** MrLar `is_interceptor`. */
  available: z.boolean(),
  count: z.number().nullable(),
  reload: EnhancementNumberSeries.nullable(),
});
export type AircraftInterceptor = z.infer<typeof AircraftInterceptor>;

/**
 * Structured aircraft equipment facts, for AIRCRAFT weapons only (fighters,
 * dive/torpedo bombers, seaplanes, ASW planes) — the `weapon.aircraft === true`
 * plane body plus its `armaments[]` payload.
 *
 * SOURCE FACTS, not a model: no airstrike damage, no interception score, and
 * barrage ids are references. Non-aircraft weapons carry `weaponPerformance`
 * instead; the two are mutually exclusive.
 */
export const EquipmentAircraftPerformance = z.object({
  source: z.literal("mrlar-azur-lane-data:equipments[].weapon/armaments"),
  /** The equipment type code (fighter / dive_bomber / torpedo_bomber / …). */
  aircraftType: z.string().nullable(),
  planeStats: AircraftPlaneStats,
  interceptor: AircraftInterceptor,
  armaments: z.array(AircraftArmament),
  rawRefs: z.object({
    aircraftId: z.string().optional(),
    weaponId: z.string().optional(),
    barrageIds: z.array(z.string()),
  }),
  /** True when hp / hpGrowth / reload all have length `maxLevel + 1`. */
  aligned: z.boolean(),
  warnings: z.array(z.string()),
});
export type EquipmentAircraftPerformance = z.infer<typeof EquipmentAircraftPerformance>;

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
  /**
   * Structured weapon combat facts, for NON-AIRCRAFT weapons only. Absent
   * (optional) on non-weapon gear and on aircraft — old records without the key
   * stay valid, which is why this is optional rather than nullable-required.
   */
  weaponPerformance: EquipmentWeaponPerformance.optional(),
  /**
   * Structured aircraft facts, for AIRCRAFT weapons only (plane body + payload).
   * Mutually exclusive with `weaponPerformance`; optional so records without it
   * stay valid.
   */
  aircraftPerformance: EquipmentAircraftPerformance.optional(),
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
