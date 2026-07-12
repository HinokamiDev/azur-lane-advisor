import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Ship, Skill, type SkillTokenKind } from "../normalization/schemas.ts";
import {
  classifyToken,
  numericValueOf,
  placeholderIndices,
} from "../normalization/skill-parameters.ts";
import {
  extractStatBuffs,
  hullVocabulary,
  scanCandidateSpans,
  statVocabulary,
  type RejectionReason,
} from "../normalization/skill-effects.ts";
import {
  buildSkillEffectLedger,
  DEFERRED_FAMILIES,
  PRE_ALIAS_BASELINE,
  SELF_EFFECT_BASELINE,
} from "../normalization/skill-effect-ledger.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";

/**
 * A factual audit of what skill data this repository ACTUALLY has.
 *
 * Research and measurement only: it computes counts, it does not model effects,
 * assign roles, or score anything. Every number is derived from local files —
 * no network, and nothing is written to generated master data.
 *
 * The load-bearing distinction it enforces: a number appearing INSIDE a
 * description string is not structured data. `values` is a real structured
 * array; `description` is localized prose. See `TIERS`.
 */

/** How reliably a fact can be extracted from the data we actually hold. */
export type Tier = "A" | "B" | "C" | "D";

export const TIERS: Readonly<Record<Tier, string>> = {
  A: "directly structured and reliable",
  B: "derivable through stable structured relationships",
  C: "only available through description-text parsing",
  D: "unavailable or too ambiguous",
};

/** The upstream files this audit reads. Missing required ones are a hard error. */
export interface SourceFile {
  readonly label: string;
  readonly path: string;
  readonly required: boolean;
  readonly exists: boolean;
  readonly bytes: number;
  /** Records held, once parsed. Null when absent or not a keyed object. */
  readonly records: number | null;
  readonly note: string;
}

export interface SkillCounts {
  readonly totalSkills: number;
  readonly totalShips: number;
  readonly shipsWithZeroSkills: number;
  readonly shipsWithSkills: number;
  readonly shipSkillReferences: number;
  readonly unresolvedShipSkillReferences: number;
  /** Skills reachable from at least one ship. */
  readonly skillsAttachedToShips: number;
  /** Skills in master data that no ship references (equipment / enemy / world skills). */
  readonly orphanSkills: number;
  readonly skillsOnMoreThanOneShip: number;
}

/** A structured field that genuinely exists on the normalized skill record. */
export interface StructuredField {
  readonly field: string;
  readonly tier: Tier;
  /** Records carrying a non-empty value. */
  readonly present: number;
  readonly percent: number;
  readonly source: string;
  readonly note: string;
}

/**
 * Token counts, keyed by the CANONICAL classification from
 * `src/normalization/skill-parameters.ts`. The audit deliberately reuses the
 * production classifier rather than re-deriving one, so the report can never
 * disagree with the data it describes.
 */
export type TokenKindCounts = Readonly<Record<SkillTokenKind, number>>;

/** The normalized parameter layer: $N bound to values[N-1], per level. */
export interface ParameterLayerCounts {
  readonly skillsWithParameters: number;
  readonly parameterSlots: number;
  readonly levelTokens: number;
  readonly tokenKinds: TokenKindCounts;
  readonly referencedSlots: number;
  readonly unreferencedSlots: number;
  /** Slots whose token kind is not stable across levels. */
  readonly mixedKindSlots: number;
  /** Tokens of a numeric kind whose value failed to parse. Must be 0. */
  readonly parseFailures: number;
  /** Warning categories emitted by normalization, counted. */
  readonly warningCategories: Readonly<Record<string, number>>;
}

/**
 * The ONE inferred-effect class extracted so far: self stat buffs, read out of
 * the English description. Text-derived, deliberately incomplete.
 */
export interface InferredEffectCounts {
  /* -- CLAUSE unit: one "increase ... by $N" span in the description. -- */
  readonly candidateClauses: number;
  readonly acceptedClauses: number;
  readonly rejectedClauses: number;

  /* -- STAT-BINDING unit: one (stat, parameter) pair. One clause can carry
        several — "this ship's FP, TRP, and RLD by $2" is 1 clause, 3 bindings. -- */
  readonly candidateStatBindings: number;
  readonly acceptedStatBindings: number;
  readonly rejectedStatBindings: number;
  /** Bindings on accepted clauses that were suppressed as duplicates. */
  readonly duplicateBindingsSuppressed: number;

  /** Effects actually emitted (= acceptedStatBindings - duplicates). */
  readonly acceptedEffects: number;
  /** acceptedEffects / acceptedClauses. */
  readonly effectsPerAcceptedClause: number;

  readonly acceptedSkills: number;
  /** Of the ship-attached skills specifically. */
  readonly acceptedShipSkills: number;
  readonly shipSkillCoveragePercent: number;
  /** Rejections are CLAUSE-level decisions: every reason rejects a whole clause. */
  readonly rejectionsByReason: Readonly<Record<string, number>>;
  /** Accepted effects grouped by the self phrase the clause used. */
  readonly acceptedBySelfPhrase: Readonly<Record<string, number>>;

  /* -- group targets -- */
  readonly candidateClausesByTargetKind: Readonly<Record<string, number>>;
  readonly acceptedClausesByTargetKind: Readonly<Record<string, number>>;
  readonly acceptedEffectsByTargetKind: Readonly<Record<string, number>>;
  /** Accepted fleet-hull effects, counted per canonical hull code. */
  readonly acceptedEffectsByHull: Readonly<Record<string, number>>;
  /** Effects whose target names more than one hull. */
  readonly multiHullEffects: number;
  /** Effects whose text said "other", so the caster is explicitly excluded. */
  readonly explicitOtherEffects: number;
  readonly hullVocabularySize: number;
  readonly effectsByStat: Readonly<Record<string, number>>;
  /** How the bound parameter's magnitude is expressed. */
  readonly parameterPercent: number;
  readonly parameterScalar: number;
  readonly acceptedExamples: readonly string[];
  readonly rejectedExamples: readonly string[];
  readonly statVocabularySize: number;
}

/**
 * The extraction coverage ledger, as the audit reports it.
 *
 * The one question this section exists to answer: is anything the extractor
 * declined to model now INVISIBLE? Every candidate clause in the corpus must
 * land in exactly one disposition, and the three must add back up to the whole.
 */
export interface CoverageLedgerCounts {
  readonly candidateClauses: number;
  readonly accepted: number;
  readonly deferredKnown: number;
  readonly unclassified: number;
  /** accepted + deferred-known + unclassified === candidateClauses. */
  readonly reconciles: boolean;

  readonly acceptedEffects: number;
  readonly acceptedEffectsByTargetKind: Readonly<Record<string, number>>;
  readonly deferredByFamily: Readonly<Record<string, number>>;
  readonly deferredByTargetFamily: Readonly<Record<string, number>>;
  /** One real clause per deferred family, so no family is a bare number. */
  readonly deferredExamples: Readonly<Record<string, string>>;
  readonly unclassifiedExamples: readonly string[];

  /* -- proof: self coverage did not regress -- */
  readonly selfEffectBaseline: number;
  readonly selfEffects: number;
  readonly selfRegressed: boolean;

  /* -- self-reference aliases: `this boat's`, `this unit's` -- */
  readonly aliasClausesByPhrase: Readonly<Record<string, number>>;
  readonly aliasCandidateClauses: number;
  readonly aliasAcceptedClauses: number;
  readonly aliasDeferredClauses: number;
  readonly aliasUnclassifiedClauses: number;
  readonly aliasAcceptedEffects: number;
  readonly aliasDuplicateSuppressed: number;
  readonly aliasDeferredByFamily: Readonly<Record<string, number>>;
  readonly aliasAcceptedExamples: readonly string[];
  readonly aliasDeferredExamples: readonly string[];
  /** The self count is `baseline + alias effects` — exactly, or this is false. */
  readonly selfDeltaExplainedByAliases: boolean;

  /* -- before / after, so the move is auditable rather than asserted -- */
  readonly preAliasSelfEffects: number;
  readonly preAliasDeferredKnown: number;
  readonly preAliasAcceptedClauses: number;
  readonly preAliasUnclassified: number;
  /** Group targets must be untouched by a self-grammar change. */
  readonly fleetAllEffects: number;
  readonly fleetHullEffects: number;
  readonly fleetTargetsUnchanged: boolean;

  /* -- proof: no candidate phrase silently disappeared -- */
  /** Spans found by the universal scanner, independent of the extractor. */
  readonly scannedCandidateSpans: number;
  readonly ledgerEntries: number;
  readonly everySpanAccountedFor: boolean;
  /** Deferred families that have a documented future extractor. */
  readonly familiesWithRecommendedExtractor: number;
  readonly familyCount: number;
}

/** Placeholder/value-slot disagreements, by category. */
export interface MismatchCounts {
  /** The audit's original measure: skills WITH placeholders whose count != slots. */
  readonly skillsWithPlaceholderSlotMismatch: number;
  readonly placeholdersButNoValues: number;
  readonly fewerPlaceholdersThanSlots: number;
  readonly morePlaceholdersThanSlots: number;
  readonly valuesButNoPlaceholders: number;
  /** Skills repeating a placeholder ($1 twice) — one parameter, not two. */
  readonly skillsWithRepeatedPlaceholders: number;
  /** Skills whose placeholder set skips an index ($1 and $3, no $2). */
  readonly skillsWithNonContiguousPlaceholders: number;
}

export interface ParameterisationCounts {
  readonly skillsWithValues: number;
  readonly skillsWithPlaceholders: number;
  /** `$N` placeholder count equals the number of value slots. */
  readonly placeholdersMatchValueSlots: number;
  readonly placeholdersMismatchValueSlots: number;
  /** Every value slot holds exactly `maxLevel` entries. */
  readonly valueSlotsMatchMaxLevel: number;
  readonly valueSlotsMismatchMaxLevel: number;
  readonly skillsWithThreeOrMoreValueSlots: number;
  readonly maxValueSlotsOnOneSkill: number;
  readonly tokenKinds: TokenKindCounts;
}

export interface VariantCounts {
  readonly distinctNames: number;
  readonly namesSharedByMultipleSkills: number;
  readonly distinctDescriptions: number;
  readonly descriptionsSharedByMultipleSkills: number;
}

export interface SpecialFormCounts {
  readonly metaShips: number;
  readonly metaSkills: number;
  readonly retrofitShips: number;
  readonly retrofitShipSkills: number;
  readonly shipsWithUniqueAugment: number;
  readonly uniqueAugmentShipSkills: number;
}

/**
 * A candidate effect family, counted by matching the DESCRIPTION TEXT.
 *
 * These counts are evidence of how much semantic information exists ONLY in
 * prose. They are explicitly NOT a structured extraction, and are reported at
 * tier C for exactly that reason.
 */
export interface TextSignal {
  readonly family: string;
  readonly matches: number;
  readonly percentOfShipSkills: number;
  readonly tier: Tier;
}

export interface SkillAudit {
  readonly sources: readonly SourceFile[];
  readonly counts: SkillCounts;
  readonly skillTypeDistribution: Readonly<Record<string, number>>;
  readonly structuredFields: readonly StructuredField[];
  readonly parameterisation: ParameterisationCounts;
  readonly parameterLayer: ParameterLayerCounts;
  readonly mismatches: MismatchCounts;
  readonly inferredEffects: InferredEffectCounts;
  readonly coverageLedger: CoverageLedgerCounts;
  readonly variants: VariantCounts;
  readonly specialForms: SpecialFormCounts;
  readonly textSignals: readonly TextSignal[];
  readonly statTokens: Readonly<Record<string, number>>;
}

export class SkillAuditError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SkillAuditError";
  }
}

/* ---------------------------------------------------------------------------
 * Source inventory.
 * ------------------------------------------------------------------------- */

interface SourceSpec {
  readonly label: string;
  readonly rel: string;
  readonly required: boolean;
  readonly note: string;
}

/**
 * Every local file that could plausibly carry skill effects.
 *
 * The two `Cfg` stubs are listed deliberately: they are where the game's real
 * buff/effect tables WOULD live, and measuring that they are empty is the
 * central negative finding of this audit.
 */
const SOURCES: readonly SourceSpec[] = [
  {
    label: "normalized skills",
    rel: `${MASTER_DIR_REL}/skills.json`,
    required: true,
    note: "generated master data — the audit's primary input",
  },
  {
    label: "normalized ships",
    rel: `${MASTER_DIR_REL}/ships.json`,
    required: true,
    note: "ship -> skillIds relationships",
  },
  {
    label: "MrLar skills",
    rel: "external/mrlar-azur-lane-data/data/skills.json",
    required: false,
    note: "primary upstream: description, name, type, max, icon, values[][]",
  },
  {
    label: "raw EN skill_data_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/skill_data_template.json",
    required: false,
    note: "the game's own skill config: desc, desc_add, type, max_level",
  },
  {
    label: "raw EN skill_data_display",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/skill_data_display.json",
    required: false,
    note: "id + name only — carries no effect data",
  },
  {
    label: "raw EN skill_benefit_template",
    rel: "external/azur-lane-tools-data/EN/ShareCfg/skill_benefit_template.json",
    required: false,
    note: "OpSi skill upgrades; `effect` holds opaque ids into a table we do not have",
  },
  {
    label: "raw EN buffCfg",
    rel: "external/azur-lane-tools-data/EN/buffCfg.json",
    required: false,
    note: "WHERE REAL BUFF EFFECTS WOULD LIVE — present but an empty stub",
  },
  {
    label: "raw EN skillCfg",
    rel: "external/azur-lane-tools-data/EN/skillCfg.json",
    required: false,
    note: "WHERE REAL SKILL EFFECTS WOULD LIVE — present but an empty stub",
  },
  {
    label: "Fernando skills",
    rel: "external/fernando-azur-lane/skill.json",
    required: false,
    note: "id, type, name, desc, icon, max_level — values baked into the prose",
  },
];

function inspectSources(projectRoot: string): SourceFile[] {
  return SOURCES.map((spec) => {
    const path = resolve(projectRoot, spec.rel);
    if (!existsSync(path)) {
      return { ...spec, path: spec.rel, exists: false, bytes: 0, records: null };
    }
    const raw = readFileSync(path, "utf8");
    let records: number | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) records = parsed.length;
      else if (parsed !== null && typeof parsed === "object") {
        // The game configs carry a non-numeric "all" index key; never count it.
        records = Object.keys(parsed).filter((k) => k !== "all").length;
      }
    } catch {
      records = null;
    }
    return {
      label: spec.label,
      path: spec.rel,
      required: spec.required,
      note: spec.note,
      exists: true,
      bytes: raw.length,
      records,
    };
  });
}

/* ---------------------------------------------------------------------------
 * Text signals. Tier C by construction.
 * ------------------------------------------------------------------------- */

/**
 * Candidate effect families, matched against the DESCRIPTION.
 *
 * Every one of these is tier C: the pattern is prose, not a field. They measure
 * how much meaning is locked in text, which is the whole point of the audit.
 */
const TEXT_FAMILIES: readonly { family: string; pattern: RegExp }[] = [
  // The game writes "DMG", not "damage" — matching only the long form found 50
  // skills instead of 1,140. A reminder that prose matching is brittle by nature.
  { family: "damage", pattern: /\bdamage\b|\bDMG\b/i },
  { family: "barrage", pattern: /barrage/i },
  { family: "stat-buff", pattern: /increase[sd]?\b|\bbuff/i },
  { family: "stat-debuff", pattern: /decrease[sd]?\b|reduce[sd]?\s+(their|enemy)/i },
  { family: "heal", pattern: /\bheal|restore[sd]?\s.*\bHP\b|recover[sd]?\s.*\bHP\b/i },
  { family: "shield", pattern: /\bshield/i },
  { family: "damage-reduction", pattern: /damage taken|DMG taken|reduces? .*(damage|DMG)/i },
  { family: "reload-change", pattern: /\bRLD\b|reload/i },
  { family: "airstrike-support", pattern: /airstrike|air strike/i },
  { family: "torpedo", pattern: /torpedo/i },
  { family: "summon", pattern: /summon|deploy[sd]?\b/i },
  { family: "probability", pattern: /\bchance\b/i },
  { family: "duration", pattern: /\bfor\s+(\$\d+|\d+(\.\d+)?)s\b/i },
  { family: "cooldown", pattern: /\bevery\s+(\$\d+|\d+(\.\d+)?)s\b/i },
  { family: "fleet-restriction", pattern: /\b(your|the same|main) fleet\b|vanguard/i },
  { family: "faction-restriction", pattern: FACTION_PATTERN() },
  { family: "hull-restriction", pattern: /\b(BB|BC|CV|CVL|CA|CL|DD|SS|BM|AR)s\b/ },
];

function FACTION_PATTERN(): RegExp {
  return /Eagle Union|Royal Navy|Sakura Empire|Iron Blood|Dragon Empery|Northern Parliament|Iris Libre|Vichya Dominion|Sardegna Empire|Eastern Radiance|Iris Orthodoxy/i;
}

/** The self phrases the grammar accepts. Used to audit pronoun safety. */
/**
 * Every marker that licenses a self effect, aliases included.
 *
 * Order matters: the aliases are listed BEFORE bare `own`, so an alias clause is
 * attributed to the alias rather than to the fallback.
 */
const SELF_PHRASES = [
  "this ship's",
  "this ship\u2019s",
  "this boat's",
  "this boat\u2019s",
  "this unit's",
  "this unit\u2019s",
  "own",
] as const;

/** Canonical stat tokens, as they appear in the prose. */
const STAT_TOKENS = ["FP", "TRP", "AVI", "RLD", "AA", "EVA", "ACC", "HP", "ASW", "SPD"] as const;

/* ---------------------------------------------------------------------------
 * The audit.
 * ------------------------------------------------------------------------- */

function readMaster<T>(projectRoot: string, file: string, schema: z.ZodType<T>): T {
  const path = resolve(projectRoot, MASTER_DIR_REL, file);
  if (!existsSync(path)) {
    throw new SkillAuditError(
      `master data not found at ${MASTER_DIR_REL}/${file}. Run \`npm run data:sync\` first.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new SkillAuditError(`${MASTER_DIR_REL}/${file} is not valid JSON.`, { cause });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new SkillAuditError(
      `${MASTER_DIR_REL}/${file} does not match the normalized schema. Run \`npm run data:sync\`.`,
    );
  }
  return result.data;
}

/** Distinct `$N` placeholders in a description. Delegates to the production binder. */
export function placeholderCount(description: string): number {
  return placeholderIndices(description).length;
}

export function auditSkills(projectRoot: string): SkillAudit {
  const skills = readMaster(projectRoot, "skills.json", z.array(Skill));
  const ships = readMaster(projectRoot, "ships.json", z.array(Ship));

  const byId = new Map(skills.map((s) => [s.id, s]));

  // ---- ship <-> skill relationships ----
  let shipsWithZeroSkills = 0;
  let shipSkillReferences = 0;
  let unresolvedShipSkillReferences = 0;
  const attachedCount = new Map<string, number>();

  for (const ship of ships) {
    if (ship.skillIds.length === 0) shipsWithZeroSkills += 1;
    for (const numericId of ship.skillIds) {
      shipSkillReferences += 1;
      const id = String(numericId);
      if (!byId.has(id)) {
        unresolvedShipSkillReferences += 1;
        continue;
      }
      attachedCount.set(id, (attachedCount.get(id) ?? 0) + 1);
    }
  }

  const counts: SkillCounts = {
    totalSkills: skills.length,
    totalShips: ships.length,
    shipsWithZeroSkills,
    shipsWithSkills: ships.length - shipsWithZeroSkills,
    shipSkillReferences,
    unresolvedShipSkillReferences,
    skillsAttachedToShips: attachedCount.size,
    orphanSkills: skills.length - attachedCount.size,
    skillsOnMoreThanOneShip: [...attachedCount.values()].filter((n) => n > 1).length,
  };

  const shipSkills = skills.filter((s) => attachedCount.has(s.id));

  // ---- skill type enum (a REAL structured field) ----
  const skillTypeDistribution: Record<string, number> = {};
  for (const s of skills) {
    const key = `${s.type.code} (${s.type.id})`;
    skillTypeDistribution[key] = (skillTypeDistribution[key] ?? 0) + 1;
  }

  // ---- parameterisation: values[] vs $N placeholders vs maxLevel ----
  let skillsWithValues = 0;
  let skillsWithPlaceholders = 0;
  let placeholdersMatchValueSlots = 0;
  let placeholdersMismatchValueSlots = 0;
  let valueSlotsMatchMaxLevel = 0;
  let valueSlotsMismatchMaxLevel = 0;
  let skillsWithThreeOrMoreValueSlots = 0;
  let maxValueSlotsOnOneSkill = 0;
  const shapes: Record<SkillTokenKind, number> = {
    percent: 0,
    scalar: 0,
    "level-reference": 0,
    prose: 0,
    empty: 0,
  };

  for (const s of skills) {
    const slots = s.values.length;
    if (slots > 0) {
      skillsWithValues += 1;
      if (slots >= 3) skillsWithThreeOrMoreValueSlots += 1;
      if (slots > maxValueSlotsOnOneSkill) maxValueSlotsOnOneSkill = slots;

      // Every slot should hold exactly one entry per skill level.
      if (s.values.every((slot) => slot.length === s.maxLevel)) valueSlotsMatchMaxLevel += 1;
      else valueSlotsMismatchMaxLevel += 1;

      for (const slot of s.values) {
        for (const token of slot) shapes[classifyToken(token)] += 1;
      }
    }

    const placeholders = placeholderCount(s.description);
    if (placeholders > 0) {
      skillsWithPlaceholders += 1;
      if (placeholders === slots) placeholdersMatchValueSlots += 1;
      else placeholdersMismatchValueSlots += 1;
    }
  }

  const parameterisation: ParameterisationCounts = {
    skillsWithValues,
    skillsWithPlaceholders,
    placeholdersMatchValueSlots,
    placeholdersMismatchValueSlots,
    valueSlotsMatchMaxLevel,
    valueSlotsMismatchMaxLevel,
    skillsWithThreeOrMoreValueSlots,
    maxValueSlotsOnOneSkill,
    tokenKinds: shapes,
  };

  // ---- variants: do skills share a template identity? ----
  const nameCount = new Map<string, number>();
  const descCount = new Map<string, number>();
  for (const s of skills) {
    nameCount.set(s.name, (nameCount.get(s.name) ?? 0) + 1);
    const key = s.description.trim();
    descCount.set(key, (descCount.get(key) ?? 0) + 1);
  }
  const variants: VariantCounts = {
    distinctNames: nameCount.size,
    namesSharedByMultipleSkills: [...nameCount.values()].filter((n) => n > 1).length,
    distinctDescriptions: descCount.size,
    descriptionsSharedByMultipleSkills: [...descCount.values()].filter((n) => n > 1).length,
  };

  // ---- special forms ----
  const skillIdsOf = (subset: readonly (typeof ships)[number][]): Set<string> =>
    new Set(subset.flatMap((s) => s.skillIds.map(String)));

  const metaShips = ships.filter((s) => s.classification.isMeta);
  const retrofitShips = ships.filter((s) => s.retrofit.hasRetrofit);
  const augmentShips = ships.filter((s) => s.uniqueAugmentId !== null);

  const specialForms: SpecialFormCounts = {
    metaShips: metaShips.length,
    metaSkills: skillIdsOf(metaShips).size,
    retrofitShips: retrofitShips.length,
    retrofitShipSkills: skillIdsOf(retrofitShips).size,
    shipsWithUniqueAugment: augmentShips.length,
    uniqueAugmentShipSkills: skillIdsOf(augmentShips).size,
  };

  // ---- structured fields that ACTUALLY exist on the record ----
  const nonEmpty = (predicate: (s: (typeof skills)[number]) => boolean): number =>
    skills.filter(predicate).length;

  const pct = (n: number): number =>
    skills.length === 0 ? 0 : Math.round((n / skills.length) * 1000) / 10;

  const structuredFields: StructuredField[] = [
    {
      field: "id",
      tier: "A",
      present: skills.length,
      percent: pct(skills.length),
      source: "MrLar skills.json / raw EN skill_data_template",
      note: "canonical string id; the ship join key",
    },
    {
      field: "name",
      tier: "A",
      present: nonEmpty((s) => s.name.trim() !== ""),
      percent: pct(nonEmpty((s) => s.name.trim() !== "")),
      source: "MrLar `name`",
      note: "display only — carries no effect semantics",
    },
    {
      field: "type",
      tier: "A",
      present: skills.length,
      percent: pct(skills.length),
      source: "MrLar `type` (0 equip, 1 offensive, 2 defensive, 3 support)",
      note: "the ONLY structured semantic classifier; 4 values, very coarse",
    },
    {
      field: "maxLevel",
      tier: "A",
      present: skills.length,
      percent: pct(skills.length),
      source: "MrLar `max`",
      note: "level cap; indexes into every `values` slot",
    },
    {
      field: "values",
      tier: "A",
      present: skillsWithValues,
      percent: pct(skillsWithValues),
      source: "MrLar `values` / raw EN `desc_add`",
      note: "per-placeholder, per-level MAGNITUDES. Real arrays, not prose.",
    },
    {
      field: "description",
      tier: "C",
      present: nonEmpty((s) => s.description.trim() !== ""),
      percent: pct(nonEmpty((s) => s.description.trim() !== "")),
      source: "MrLar `description` / raw EN `desc`",
      note: "localized prose with $N slots — ALL semantics live only here",
    },
    {
      field: "opsiDescription",
      tier: "C",
      present: nonEmpty((s) => s.opsiDescription !== null),
      percent: pct(nonEmpty((s) => s.opsiDescription !== null)),
      source: "MrLar `opsi_description`",
      note: "Operation Siren variant text; same textual limits",
    },
    {
      field: "opsiValues",
      tier: "A",
      present: nonEmpty((s) => s.opsiValues !== null && s.opsiValues.length > 0),
      percent: pct(nonEmpty((s) => s.opsiValues !== null && s.opsiValues.length > 0)),
      source: "MrLar `opsi_values`",
      note: "OpSi magnitudes, same shape as `values`",
    },
    {
      field: "iconRef",
      tier: "A",
      present: nonEmpty((s) => s.iconRef !== null),
      percent: pct(nonEmpty((s) => s.iconRef !== null)),
      source: "MrLar `icon`",
      note: "display only",
    },
  ];

  // ---- text signals (tier C by construction) ----
  const textSignals: TextSignal[] = TEXT_FAMILIES.map(({ family, pattern }) => {
    const matches = shipSkills.filter((s) => pattern.test(s.description)).length;
    return {
      family,
      matches,
      percentOfShipSkills:
        shipSkills.length === 0 ? 0 : Math.round((matches / shipSkills.length) * 1000) / 10,
      // Matched against prose, never a field. This is precisely why it is C.
      tier: "C",
    };
  });

  const statTokens: Record<string, number> = {};
  for (const token of STAT_TOKENS) {
    const re = new RegExp(`\\b${token}\\b`);
    statTokens[token] = shipSkills.filter((s) => re.test(s.description)).length;
  }

  // ---- the normalized parameter layer ----
  const tokenKinds: Record<SkillTokenKind, number> = {
    percent: 0,
    scalar: 0,
    "level-reference": 0,
    prose: 0,
    empty: 0,
  };
  let parameterSlots = 0;
  let levelTokens = 0;
  let referencedSlots = 0;
  let unreferencedSlots = 0;
  let mixedKindSlots = 0;
  let parseFailures = 0;
  const warningCategories: Record<string, number> = {};

  for (const skill of skills) {
    for (const parameter of skill.parameters) {
      parameterSlots += 1;
      if (parameter.referenced) referencedSlots += 1;
      else unreferencedSlots += 1;

      const kinds = new Set<SkillTokenKind>();
      for (const level of parameter.levels) {
        levelTokens += 1;
        tokenKinds[level.kind] += 1;
        kinds.add(level.kind);
        // A numeric kind that produced no number would be a silent data loss.
        if (
          (level.kind === "percent" || level.kind === "scalar") &&
          level.numericValue === null
        ) {
          parseFailures += 1;
        }
      }
      if (kinds.size > 1) mixedKindSlots += 1;
    }
    for (const warning of skill.warnings) {
      // Collapse the variable parts so categories aggregate.
      const key = warning.replace(/\$\d+/g, "$N").replace(/\d+/g, "N");
      warningCategories[key] = (warningCategories[key] ?? 0) + 1;
    }
  }

  const parameterLayer: ParameterLayerCounts = {
    skillsWithParameters: skills.filter((s) => s.parameters.length > 0).length,
    parameterSlots,
    levelTokens,
    tokenKinds,
    referencedSlots,
    unreferencedSlots,
    mixedKindSlots,
    parseFailures,
    warningCategories,
  };

  // ---- placeholder / slot mismatches, by category ----
  let placeholdersButNoValues = 0;
  let fewerPlaceholdersThanSlots = 0;
  let morePlaceholdersThanSlots = 0;
  let valuesButNoPlaceholders = 0;
  let skillsWithRepeatedPlaceholders = 0;
  let skillsWithNonContiguousPlaceholders = 0;

  for (const skill of skills) {
    const indices = placeholderIndices(skill.description);
    const slots = skill.values.length;

    const raw = skill.description.match(/\$\d+/g) ?? [];
    if (raw.length > indices.length) skillsWithRepeatedPlaceholders += 1;
    // A set that skips an index: $1 and $3 with no $2.
    if (indices.length > 0 && indices[indices.length - 1] !== indices.length) {
      skillsWithNonContiguousPlaceholders += 1;
    }

    if (indices.length === slots) continue;
    if (slots === 0) placeholdersButNoValues += 1;
    else if (indices.length === 0) valuesButNoPlaceholders += 1;
    else if (indices.length < slots) fewerPlaceholdersThanSlots += 1;
    else morePlaceholdersThanSlots += 1;
  }

  // ---- inferred effects (TEXT-DERIVED) ----
  //
  // CLAUSES and STAT BINDINGS are different units and never share a counter.
  const rejectionsByReason: Record<string, number> = {};
  const effectsByStat: Record<string, number> = {};
  const acceptedBySelfPhrase: Record<string, number> = {};
  const candidateClausesByTargetKind: Record<string, number> = {};
  const acceptedClausesByTargetKind: Record<string, number> = {};
  const acceptedEffectsByTargetKind: Record<string, number> = {};
  const acceptedEffectsByHull: Record<string, number> = {};
  let multiHullEffects = 0;
  let explicitOtherEffects = 0;
  const acceptedExamples: string[] = [];
  const rejectedExamples: string[] = [];
  const seenReasonExample = new Set<RejectionReason>();

  let candidateClauses = 0;
  let acceptedClauses = 0;
  let rejectedClauses = 0;
  let candidateStatBindings = 0;
  let acceptedStatBindings = 0;
  let rejectedStatBindings = 0;
  let acceptedEffects = 0;
  let acceptedSkills = 0;
  let acceptedShipSkills = 0;
  let parameterPercent = 0;
  let parameterScalar = 0;

  for (const skill of skills) {
    const extraction = extractStatBuffs(skill.description, skill.parameters);

    for (const clause of extraction.clauses) {
      candidateClauses += 1;
      candidateStatBindings += clause.statTokenCount;
      const kind = clause.targetKind ?? "(unresolved target)";
      candidateClausesByTargetKind[kind] = (candidateClausesByTargetKind[kind] ?? 0) + 1;
      if (clause.accepted) {
        acceptedClauses += 1;
        acceptedClausesByTargetKind[kind] = (acceptedClausesByTargetKind[kind] ?? 0) + 1;
        acceptedStatBindings += clause.statTokenCount;
        acceptedEffects += clause.emitted;
      } else {
        rejectedClauses += 1;
        rejectedStatBindings += clause.statTokenCount;
        rejectionsByReason[clause.reason!] = (rejectionsByReason[clause.reason!] ?? 0) + 1;
        if (!seenReasonExample.has(clause.reason!)) {
          seenReasonExample.add(clause.reason!);
          rejectedExamples.push(`[${skill.id}] ${clause.reason}: "${clause.evidence}"`);
        }
      }
    }

    if (skill.inferredEffects.length === 0) continue;
    acceptedSkills += 1;
    if (attachedCount.has(skill.id)) acceptedShipSkills += 1;
    if (acceptedExamples.length < 6) {
      const effect = skill.inferredEffects[0]!;
      acceptedExamples.push(
        `[${skill.id}] ${skill.name} -> ${effect.stat} = $${effect.parameterIndex}  "${effect.evidence}"`,
      );
    }

    for (const effect of skill.inferredEffects) {
      effectsByStat[effect.stat] = (effectsByStat[effect.stat] ?? 0) + 1;

      const target = effect.target;
      acceptedEffectsByTargetKind[target.kind] =
        (acceptedEffectsByTargetKind[target.kind] ?? 0) + 1;

      if (target.kind === "self") {
        // Which self phrase licensed this effect — the pronoun-safety measure.
        const lowered = effect.evidence.toLowerCase();
        const phrase = SELF_PHRASES.find((p) => lowered.includes(`${p} `)) ?? "(unknown)";
        acceptedBySelfPhrase[phrase] = (acceptedBySelfPhrase[phrase] ?? 0) + 1;
      } else {
        if (target.selfInclusion === "excluded") explicitOtherEffects += 1;
        if (target.kind === "fleet-hull") {
          if (target.hullTypes.length > 1) multiHullEffects += 1;
          for (const hull of target.hullTypes) {
            acceptedEffectsByHull[hull] = (acceptedEffectsByHull[hull] ?? 0) + 1;
          }
        }
      }

      const parameter = skill.parameters.find((p) => p.index === effect.parameterIndex);
      // Acceptance already guarantees every level is percent or scalar.
      if (parameter?.levels[0]?.kind === "percent") parameterPercent += 1;
      else if (parameter?.levels[0]?.kind === "scalar") parameterScalar += 1;
    }
  }

  const inferredEffects: InferredEffectCounts = {
    candidateClauses,
    acceptedClauses,
    rejectedClauses,
    candidateStatBindings,
    acceptedStatBindings,
    rejectedStatBindings,
    duplicateBindingsSuppressed: acceptedStatBindings - acceptedEffects,
    acceptedEffects,
    effectsPerAcceptedClause:
      acceptedClauses === 0 ? 0 : Math.round((acceptedEffects / acceptedClauses) * 100) / 100,
    acceptedSkills,
    acceptedShipSkills,
    shipSkillCoveragePercent:
      shipSkills.length === 0
        ? 0
        : Math.round((acceptedShipSkills / shipSkills.length) * 1000) / 10,
    rejectionsByReason,
    acceptedBySelfPhrase,
    candidateClausesByTargetKind,
    acceptedClausesByTargetKind,
    acceptedEffectsByTargetKind,
    acceptedEffectsByHull,
    multiHullEffects,
    explicitOtherEffects,
    hullVocabularySize: hullVocabulary().length,
    effectsByStat,
    parameterPercent,
    parameterScalar,
    acceptedExamples,
    rejectedExamples,
    statVocabularySize: statVocabulary().length,
  };

  /* -- The extraction coverage ledger. ------------------------------------- */

  const ledger = buildSkillEffectLedger(ships, skills);

  // The disappearance proof. The span scan is run AGAIN here, straight from the
  // descriptions and independently of the extractor, so the two cannot agree by
  // construction: if the extractor ever stops emitting a clause for a phrase it
  // used to see, this count and the ledger's stop matching.
  const scannedCandidateSpans = skills.reduce(
    (n, skill) => n + scanCandidateSpans(skill.description).length,
    0,
  );

  // One real clause per family, so a reader never has to take a bare count on
  // faith. Deterministic: the first entry in ledger order.
  const deferredExamples: Record<string, string> = {};
  for (const entry of ledger.entries) {
    if (entry.disposition !== "deferred-known" || entry.deferredFamily === null) continue;
    deferredExamples[entry.deferredFamily] ??= `[${entry.skillId}] ${entry.evidence}`;
  }

  const unclassifiedExamples = ledger.entries
    .filter((e) => e.disposition === "unclassified")
    .slice(0, 12)
    .map((e) => `[${e.skillId}] ${e.evidence}`);

  const selfEffects = ledger.acceptedEffectsByTargetKind["self"] ?? 0;
  const fleetAllEffects = ledger.acceptedEffectsByTargetKind["fleet-all"] ?? 0;
  const fleetHullEffects = ledger.acceptedEffectsByTargetKind["fleet-hull"] ?? 0;
  const alias = ledger.selfAlias;

  const coverageLedger: CoverageLedgerCounts = {
    candidateClauses: ledger.totals.candidateClauses,
    accepted: ledger.totals.accepted,
    deferredKnown: ledger.totals.deferredKnown,
    unclassified: ledger.totals.unclassified,
    reconciles: ledger.totals.reconciles,
    acceptedEffects: ledger.totals.acceptedEffects,
    acceptedEffectsByTargetKind: ledger.acceptedEffectsByTargetKind,
    deferredByFamily: ledger.deferredByFamily,
    deferredByTargetFamily: ledger.deferredByTargetFamily,
    deferredExamples,
    unclassifiedExamples,
    selfEffectBaseline: SELF_EFFECT_BASELINE,
    selfEffects,
    selfRegressed: selfEffects < SELF_EFFECT_BASELINE,

    aliasClausesByPhrase: alias.clausesByPhrase,
    aliasCandidateClauses: alias.candidateClauses,
    aliasAcceptedClauses: alias.acceptedClauses,
    aliasDeferredClauses: alias.deferredClauses,
    aliasUnclassifiedClauses: alias.unclassifiedClauses,
    aliasAcceptedEffects: alias.acceptedEffects,
    aliasDuplicateSuppressed: alias.duplicateSuppressed,
    aliasDeferredByFamily: alias.deferredByFamily,
    aliasAcceptedExamples: alias.acceptedExamples,
    aliasDeferredExamples: alias.deferredExamples,
    // The whole point: the self count grew by the alias effects and by NOTHING
    // else. If some unrelated change also moved it, this goes false.
    selfDeltaExplainedByAliases:
      selfEffects === PRE_ALIAS_BASELINE.selfEffects + alias.acceptedEffects,

    preAliasSelfEffects: PRE_ALIAS_BASELINE.selfEffects,
    preAliasDeferredKnown: PRE_ALIAS_BASELINE.deferredKnown,
    preAliasAcceptedClauses: PRE_ALIAS_BASELINE.acceptedClauses,
    preAliasUnclassified: PRE_ALIAS_BASELINE.unclassified,
    fleetAllEffects,
    fleetHullEffects,
    fleetTargetsUnchanged:
      fleetAllEffects === PRE_ALIAS_BASELINE.fleetAllEffects &&
      fleetHullEffects === PRE_ALIAS_BASELINE.fleetHullEffects,

    scannedCandidateSpans,
    ledgerEntries: ledger.entries.length,
    everySpanAccountedFor: scannedCandidateSpans === ledger.entries.length,
    familiesWithRecommendedExtractor: Object.values(DEFERRED_FAMILIES).filter(
      (d) => d.recommendedExtractor.length > 0,
    ).length,
    familyCount: Object.keys(DEFERRED_FAMILIES).length,
  };

  const mismatches: MismatchCounts = {
    // The audit's original headline measure, kept comparable across commits.
    skillsWithPlaceholderSlotMismatch: parameterisation.placeholdersMismatchValueSlots,
    placeholdersButNoValues,
    fewerPlaceholdersThanSlots,
    morePlaceholdersThanSlots,
    valuesButNoPlaceholders,
    skillsWithRepeatedPlaceholders,
    skillsWithNonContiguousPlaceholders,
  };

  return {
    sources: inspectSources(projectRoot),
    counts,
    skillTypeDistribution,
    structuredFields,
    parameterisation,
    parameterLayer,
    mismatches,
    inferredEffects,
    coverageLedger,
    variants,
    specialForms,
    textSignals,
    statTokens,
  };
}

/* ---------------------------------------------------------------------------
 * Reporting.
 * ------------------------------------------------------------------------- */

function formatKinds(kinds: TokenKindCounts): string {
  return (Object.entries(kinds) as [SkillTokenKind, number][])
    .map(([k, n]) => `${k}=${n}`)
    .join("  ");
}

export function formatAudit(audit: SkillAudit): string {
  const out: string[] = [];
  const line = (s = ""): void => void out.push(s);

  line("Skill data audit — measurement only, no effect model is implied.");
  line();

  line("Sources inspected");
  for (const s of audit.sources) {
    const state = !s.exists
      ? "MISSING"
      : s.records === null
        ? `${s.bytes} bytes`
        : `${s.records} records`;
    line(`  ${s.label.padEnd(30)} ${state.padStart(16)}  ${s.path}`);
  }
  line();

  const c = audit.counts;
  line("Coverage");
  line(`  skills (normalized)            ${c.totalSkills}`);
  line(`  ships                          ${c.totalShips}`);
  line(`  ships with >= 1 skill          ${c.shipsWithSkills}`);
  line(`  ships with 0 skills            ${c.shipsWithZeroSkills}`);
  line(`  ship -> skill references       ${c.shipSkillReferences}`);
  line(`  unresolved references          ${c.unresolvedShipSkillReferences}`);
  line(`  skills used by >= 1 ship       ${c.skillsAttachedToShips}`);
  line(`  orphan skills (no ship)        ${c.orphanSkills}`);
  line(`  skills shared by > 1 ship      ${c.skillsOnMoreThanOneShip}`);
  line();

  line("Skill type (the only structured semantic field)");
  for (const [k, v] of Object.entries(audit.skillTypeDistribution).sort()) {
    line(`  ${k.padEnd(20)} ${String(v).padStart(6)}`);
  }
  line();

  line("Structured fields on the normalized record");
  for (const f of audit.structuredFields) {
    line(
      `  [${f.tier}] ${f.field.padEnd(18)} ${String(f.present).padStart(6)} (${String(f.percent).padStart(5)}%)  ${f.note}`,
    );
  }
  line();

  const p = audit.parameterisation;
  line("Magnitudes (`values`) — structured, but semantically unbound");
  line(`  skills with values[]                    ${p.skillsWithValues}`);
  line(`  skills with $N placeholders             ${p.skillsWithPlaceholders}`);
  line(`  placeholders == value slots             ${p.placeholdersMatchValueSlots}`);
  line(`  placeholders != value slots             ${p.placeholdersMismatchValueSlots}`);
  line(`  every slot has exactly maxLevel entries ${p.valueSlotsMatchMaxLevel}`);
  line(`  ...exceptions                           ${p.valueSlotsMismatchMaxLevel}`);
  line(`  skills with >= 3 value slots            ${p.skillsWithThreeOrMoreValueSlots}`);
  line(`  most value slots on one skill           ${p.maxValueSlotsOnOneSkill}`);
  line(
    `  value token kinds                       ${formatKinds(p.tokenKinds)}`,
  );
  line();

  const pl = audit.parameterLayer;
  line("Normalized parameter layer — $N bound to values[N-1] (NOT effect extraction)");
  line(`  skills with parameters         ${pl.skillsWithParameters}`);
  line(`  parameter slots                ${pl.parameterSlots}`);
  line(`  level tokens                   ${pl.levelTokens}`);
  line(`  token kinds                    ${formatKinds(pl.tokenKinds)}`);
  line(`  referenced slots               ${pl.referencedSlots}`);
  line(`  unreferenced slots (kept)      ${pl.unreferencedSlots}`);
  line(`  mixed-kind slots               ${pl.mixedKindSlots}`);
  line(`  numeric parse failures         ${pl.parseFailures}`);
  line();

  line("Normalization warnings, by category");
  for (const [category, n] of Object.entries(pl.warningCategories).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`  ${String(n).padStart(5)}  ${category}`);
  }
  line();

  const m = audit.mismatches;
  line("Placeholder / value-slot mismatches");
  line(`  skills with a placeholder/slot mismatch  ${m.skillsWithPlaceholderSlotMismatch}`);
  line(`    ...references $N but has NO values     ${m.placeholdersButNoValues}`);
  line(`    ...fewer placeholders than slots       ${m.fewerPlaceholdersThanSlots}`);
  line(`    ...more placeholders than slots        ${m.morePlaceholdersThanSlots}`);
  line(`  values but no placeholders               ${m.valuesButNoPlaceholders}`);
  line(`  skills repeating a placeholder           ${m.skillsWithRepeatedPlaceholders}`);
  line(`  skills with non-contiguous placeholders  ${m.skillsWithNonContiguousPlaceholders}`);
  line();

  const ie = audit.inferredEffects;
  line("Inferred effects — stat buffs [TEXT-DERIVED, NOT structured game data]");
  line("  Targets extracted: self | fleet-all | fleet-hull.");
  line("  !! Extraction source is the ENGLISH DESCRIPTION TEXT, not a game field.");
  line("  !! Activation remains UNRESOLVED — no trigger, probability, duration or cooldown.");
  line("  !! Coverage is INTENTIONALLY INCOMPLETE — the extractor rejects rather than guesses.");
  line("  !! The absence of an inferred group buff does NOT mean none exists.");
  line();
  line("  -- CLAUSE unit (one \"increase ... by $N\" span) --");
  line(`  candidate clauses              ${ie.candidateClauses}`);
  line(`    accepted clauses             ${ie.acceptedClauses}`);
  line(`    rejected clauses             ${ie.rejectedClauses}`);
  line();
  line("  -- STAT-BINDING unit (one (stat, parameter) pair) --");
  line("  A clause can carry several: \"this ship's FP, TRP, and RLD by $2\" is 1 clause, 3 bindings.");
  line(`  candidate stat bindings        ${ie.candidateStatBindings}`);
  line(`    accepted stat bindings       ${ie.acceptedStatBindings}`);
  line(`    rejected stat bindings       ${ie.rejectedStatBindings}`);
  line(`    duplicates suppressed        ${ie.duplicateBindingsSuppressed}`);
  line();
  line(`  ACCEPTED EFFECTS               ${ie.acceptedEffects}`);
  line(`  effects per accepted clause    ${ie.effectsPerAcceptedClause}`);
  line();
  line(`  accepted skills                ${ie.acceptedSkills}`);
  line(`  accepted ship-attached skills  ${ie.acceptedShipSkills} (${ie.shipSkillCoveragePercent}% of ship skills)`);
  line(`  stat vocabulary phrases        ${ie.statVocabularySize}`);
  line(`  bound parameter is percent     ${ie.parameterPercent}`);
  line(`  bound parameter is scalar      ${ie.parameterScalar}`);
  line();
  line("  reconciliation");
  line(`    clauses:  ${ie.acceptedClauses} accepted + ${ie.rejectedClauses} rejected = ${ie.candidateClauses}`);
  line(`    bindings: ${ie.acceptedStatBindings} accepted + ${ie.rejectedStatBindings} rejected = ${ie.candidateStatBindings}`);
  line(`    effects:  ${ie.acceptedStatBindings} accepted bindings - ${ie.duplicateBindingsSuppressed} duplicates = ${ie.acceptedEffects}`);
  line();
  line("  ALL effects carry conditionality=\"unresolved\": trigger, probability,");
  line("  duration, cooldown and uptime are NOT extracted. Absence of those fields");
  line("  is NOT evidence that a buff is unconditional or permanent.");
  line();

  line("  -- TARGET breakdown --");
  line("  candidate clauses by resolved target kind");
  for (const [kind, n] of Object.entries(ie.candidateClausesByTargetKind).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${kind.padEnd(22)} ${String(n).padStart(5)}`);
  }
  line("  accepted clauses by target kind");
  for (const [kind, n] of Object.entries(ie.acceptedClausesByTargetKind).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${kind.padEnd(22)} ${String(n).padStart(5)}`);
  }
  line("  accepted effects by target kind");
  for (const [kind, n] of Object.entries(ie.acceptedEffectsByTargetKind).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${kind.padEnd(22)} ${String(n).padStart(5)}`);
  }
  line();
  line("  accepted fleet-hull effects by canonical hull code");
  for (const [hull, n] of Object.entries(ie.acceptedEffectsByHull).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${hull.padEnd(8)} ${String(n).padStart(5)}`);
  }
  line(`  multi-hull targets             ${ie.multiHullEffects}`);
  line(`  explicit "other" (caster excluded) ${ie.explicitOtherEffects}`);
  line(`  hull vocabulary phrases        ${ie.hullVocabularySize}`);
  line("  Self-inclusion is `unresolved` unless the text says \"other\": the prose");
  line("  does not say whether the caster is among the recipients.");
  line();

  line("  accepted effects by self phrase (pronoun safety)");
  for (const [phrase, n] of Object.entries(ie.acceptedBySelfPhrase).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${phrase.padEnd(16)} ${String(n).padStart(5)}`);
  }
  line("    (`its own` / `her own` / `his own` are refused: their antecedent is");
  line("     anaphoric and in this corpus belongs to a summon, not the ship.)");
  line();

  line("  effects by stat");
  for (const [stat, n] of Object.entries(ie.effectsByStat).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${stat.padEnd(12)} ${String(n).padStart(5)}`);
  }
  line();

  line("  rejections by reason");
  for (const [reason, n] of Object.entries(ie.rejectionsByReason).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    line(`    ${reason.padEnd(24)} ${String(n).padStart(5)}`);
  }
  line();

  line("  accepted examples");
  for (const example of ie.acceptedExamples) line(`    ${example}`);
  line();
  line("  rejected examples (one per reason)");
  for (const example of ie.rejectedExamples) line(`    ${example}`);
  line();

  /* ---------------------------------------------------------------------------
   * The extraction coverage ledger.
   * ------------------------------------------------------------------------- */

  const cl = audit.coverageLedger;
  const ok = (pass: boolean) => (pass ? "OK" : "**FAIL**");

  line("Extraction coverage ledger [EVERY candidate clause, accepted or not]");
  line("  A rejection must never look like an absence. Each stat-buff candidate");
  line("  clause lands in exactly ONE disposition, and the three add back up to");
  line("  the whole — so a phrase cannot drop out unnoticed.");
  line();
  line("  The candidate universe is every `increase ... by $N` span in a skill");
  line("  description. Decreases, chances, durations, barrages and heals also bind");
  line("  $N but are NOT stat buffs, and are out of this ledger by definition.");
  line();
  line("  !! THIS MEASURES STAT-BUFF CANDIDATE COVERAGE, *NOT* SKILL COVERAGE.");
  line("  !! \"reconciles OK\" means every `increase ... by $N` phrase has a");
  line("  !! disposition. It does NOT mean a skill is understood. Debuffs,");
  line("  !! triggers, durations, cooldowns, barrages, heals and shields are");
  line("  !! OUTSIDE the candidate universe and are not counted here at all.");
  line();

  line("  -- 1. ACCEPTED (an inferred effect was emitted) --");
  line(`  accepted clauses               ${cl.accepted}`);
  line(`  accepted effects               ${cl.acceptedEffects}`);
  line("  accepted effects by target kind");
  for (const [kind, n] of Object.entries(cl.acceptedEffectsByTargetKind)) {
    line(`    ${kind.padEnd(26)} ${String(n).padStart(5)}`);
  }
  line("  Only self / fleet-all / fleet-hull are emitted. Nothing else is.");
  line();

  line("  -- 2. DEFERRED-KNOWN (a recognized family, deliberately not emitted) --");
  line(`  deferred clauses               ${cl.deferredKnown}`);
  line("  by family");
  for (const [family, n] of Object.entries(cl.deferredByFamily)) {
    line(`    ${family.padEnd(26)} ${String(n).padStart(5)}`);
    const example = cl.deferredExamples[family];
    if (example !== undefined) line(`      e.g. ${example}`);
  }
  line();
  line("  by target family (who WOULD receive it)");
  for (const [family, n] of Object.entries(cl.deferredByTargetFamily)) {
    line(`    ${family.padEnd(26)} ${String(n).padStart(5)}`);
  }
  line();
  line(`  Every one of the ${cl.familyCount} families carries a recommended future extractor`);
  line(`  (${cl.familiesWithRecommendedExtractor}/${cl.familyCount} documented). They are recorded per clause — with evidence,`);
  line("  skill id, family, target family and rejection reason — in");
  line(`  ${MASTER_DIR_REL}/reports/skill-effect-coverage.json.`);
  line("  DEFERRED IS NOT REJECTED, AND REJECTED IS NOT FORGOTTEN.");
  line();

  line("  -- 3. UNCLASSIFIED (could not be reliably categorized) --");
  line(`  unclassified clauses           ${cl.unclassified}`);
  line("  These are the honest unknowns. The classifier is deliberately NOT");
  line("  widened to sweep them into a plausible family: a bucket that never");
  line("  fills tells you nothing. Examples:");
  for (const example of cl.unclassifiedExamples) line(`    ${example}`);
  line();

  line("  -- 4. RECONCILIATION --");
  line(
    `  ${cl.accepted} accepted + ${cl.deferredKnown} deferred-known + ${cl.unclassified} unclassified = ${
      cl.accepted + cl.deferredKnown + cl.unclassified
    }`,
  );
  line(`  candidate clauses                                    = ${cl.candidateClauses}`);
  line(`  reconciles                     ${ok(cl.reconciles)}`);
  line();

  line("  -- 5. SELF-REFERENCE ALIASES (`this boat's`, `this unit's`) --");
  line("  An alias is EXTRA SELF GRAMMAR AND NOTHING ELSE. It adds no target");
  line("  family: every effect below is target { kind: \"self\" }, identical in");
  line("  shape to a `this ship's` effect. No new target kind exists.");
  line();
  line("  candidate alias clauses, by phrase");
  for (const [phrase, n] of Object.entries(cl.aliasClausesByPhrase)) {
    line(`    ${phrase.padEnd(26)} ${String(n).padStart(5)}`);
  }
  line(`  candidate alias clauses        ${cl.aliasCandidateClauses}`);
  line(`    accepted                     ${cl.aliasAcceptedClauses}`);
  line(`    deferred-known               ${cl.aliasDeferredClauses}`);
  line(`    unclassified                 ${cl.aliasUnclassifiedClauses}`);
  line(`  accepted alias EFFECTS         ${cl.aliasAcceptedEffects}`);
  line(`  alias duplicates suppressed    ${cl.aliasDuplicateSuppressed}`);
  line();
  line("  alias clauses NOT accepted, by blocker (the recipient is fine — the");
  line("  quantity or the binding is what stops them)");
  for (const [family, n] of Object.entries(cl.aliasDeferredByFamily)) {
    line(`    ${family.padEnd(26)} ${String(n).padStart(5)}`);
  }
  line();
  line("  accepted examples");
  for (const example of cl.aliasAcceptedExamples) line(`    ${example}`);
  line("  deferred examples");
  for (const example of cl.aliasDeferredExamples) line(`    ${example}`);
  line();

  line("  -- 6. PROOF: self grew ONLY by the aliases, and groups did not move --");
  line(`  self effects, pinned baseline  ${cl.selfEffectBaseline}`);
  line(`  self effects, now              ${cl.selfEffects}`);
  line(`  no regression                  ${ok(!cl.selfRegressed)}`);
  line(
    `  delta                          ${cl.selfEffects - cl.preAliasSelfEffects} = ${cl.aliasAcceptedEffects} alias effects`,
  );
  line(`  delta explained by aliases     ${ok(cl.selfDeltaExplainedByAliases)}`);
  line("  A self count that moved for any OTHER reason is not a coverage win —");
  line("  it is an unnoticed bug. This line is what tells the two apart.");
  line();
  line("  group targets must be untouched by a self-grammar change");
  line(`    fleet-all   ${String(cl.fleetAllEffects).padStart(4)}  (was ${PRE_ALIAS_BASELINE.fleetAllEffects})`);
  line(`    fleet-hull  ${String(cl.fleetHullEffects).padStart(4)}  (was ${PRE_ALIAS_BASELINE.fleetHullEffects})`);
  line(`  unchanged                      ${ok(cl.fleetTargetsUnchanged)}`);
  line();
  line("  before -> after (this task)");
  line(`    accepted clauses      ${String(cl.preAliasAcceptedClauses).padStart(5)} -> ${cl.accepted}`);
  line(`    deferred-known        ${String(cl.preAliasDeferredKnown).padStart(5)} -> ${cl.deferredKnown}`);
  line(`    unclassified          ${String(cl.preAliasUnclassified).padStart(5)} -> ${cl.unclassified}`);
  line(`    self effects          ${String(cl.preAliasSelfEffects).padStart(5)} -> ${cl.selfEffects}`);
  line();

  line("  -- 7. PROOF: no candidate phrase silently disappears --");
  line(`  spans found by the scanner     ${cl.scannedCandidateSpans}`);
  line(`  clauses in the ledger          ${cl.ledgerEntries}`);
  line(`  every span accounted for       ${ok(cl.everySpanAccountedFor)}`);
  line("  The scan is re-run here straight from the descriptions, independently");
  line("  of the extractor, so the two cannot agree merely by construction. If a");
  line("  phrase the extractor used to see stops producing a clause, these two");
  line("  counts diverge and this line fails.");
  line();

  const v = audit.variants;
  line("Variants / template identity");
  line(`  distinct names                 ${v.distinctNames}`);
  line(`  names on > 1 skill id          ${v.namesSharedByMultipleSkills}`);
  line(`  distinct descriptions          ${v.distinctDescriptions}`);
  line(`  descriptions on > 1 skill id   ${v.descriptionsSharedByMultipleSkills}`);
  line();

  const sf = audit.specialForms;
  line("Special forms");
  line(`  META ships ${sf.metaShips} -> ${sf.metaSkills} skills`);
  line(`  retrofit ships ${sf.retrofitShips} -> ${sf.retrofitShipSkills} skills`);
  line(`  ships with a unique augment ${sf.shipsWithUniqueAugment} -> ${sf.uniqueAugmentShipSkills} skills`);
  line();

  line("Text-only signals [tier C] — matched against DESCRIPTION prose, not fields");
  for (const t of audit.textSignals) {
    line(`  ${t.family.padEnd(22)} ${String(t.matches).padStart(5)} (${t.percentOfShipSkills}% of ship skills)`);
  }
  line();

  line("Stat tokens in prose [tier C]");
  line(
    `  ${Object.entries(audit.statTokens)
      .map(([k, n]) => `${k}=${n}`)
      .join("  ")}`,
  );
  line();

  line("Bottom line: no local source carries structured skill EFFECTS.");
  line("The parameter layer binds VALUES to PLACEHOLDERS and classifies tokens —");
  line("that layer is structured and exact.");
  line("The inferred-effect layer is READ OUT OF ENGLISH PROSE. It is the only");
  line("part of this pipeline that guesses, it guesses conservatively, and its");
  line("silence means \"not confident\", never \"no such effect\".");

  return out.join("\n");
}
