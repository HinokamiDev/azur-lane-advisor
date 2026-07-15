import type {
  Equipment,
  InferredEffect,
  IntCodeRef,
  Skill,
  SkillParameter,
} from "../normalization/schemas.ts";

/**
 * Equipment Skill / Special Effect Summary.
 *
 * A pure RESOLVER over data that already exists: it turns `equipment.skillIds`
 * into structured, source-backed summaries so a future Fit Engine can SEE gear
 * effects. It changes no master data and invents no mechanics.
 *
 * What it does:
 *   - resolves `skillIds` to normalized skills (name, type, prose description,
 *     parameters);
 *   - surfaces any ACCEPTED inferred effects the skill carries;
 *   - reports coverage-ledger status (accepted / deferred-known / unclassified)
 *     when a ledger is supplied;
 *   - classifies each ref (structured / prose-only / deferred / unclassified /
 *     unresolved) and preserves prose as reference text.
 *
 * What it must NOT do (and does not): parse arbitrary prose into mechanics,
 * assign any DPS or utility score, or claim triggers/uptime/probabilities that
 * are not already structured.
 *
 * MEASURED reality of the current corpus (reported here so the classification is
 * not mistaken for a bug): every one of the 184 distinct equipment skill ids
 * resolves, NONE carries an accepted inferred effect, and NONE appears in the
 * ship-derived coverage ledger. So equipment skills are RESOLVED-BUT-PROSE-ONLY
 * today — the effect text is real but not modelled, which the summary states
 * plainly rather than reading as "no effect".
 */

/** One clause disposition from the coverage ledger. Matches MasterData. */
export interface SkillCoverageEntry {
  readonly skillId: string;
  readonly disposition: "accepted" | "deferred-known" | "unclassified";
}

export type EffectStatus =
  /** The skill carries an accepted, structured inferred effect. */
  | "structured-accepted"
  /** Resolves; ledger marks a deferred-known clause; no accepted effect. */
  | "deferred-known"
  /** Resolves; ledger marks an unclassified clause; no accepted effect. */
  | "unclassified"
  /** Resolves and has prose, but no accepted effect and no ledger clause. */
  | "resolved-prose-only"
  /** Resolves but carries no description, parameters or effect. */
  | "resolved-no-detail"
  /** The skill id does not resolve against master skills. */
  | "unresolved";

export type EffectConfidence = "high" | "medium" | "low" | "unknown";

export interface ResolvedEquipmentSkill {
  readonly skillId: string;
  readonly name: string | null;
  readonly type: IntCodeRef | null;
  /** Prose reference text (already normalized). Never parsed into mechanics. */
  readonly description: string | null;
  /** The normalized `$N` parameter slots, surfaced as-is (may be empty). */
  readonly parameters: readonly SkillParameter[];
  /** Accepted inferred effects the skill carries (empty for equipment today). */
  readonly acceptedEffects: readonly InferredEffect[];
  readonly coverage: {
    readonly inLedger: boolean;
    readonly accepted: number;
    readonly deferredKnown: number;
    readonly unclassified: number;
  };
  readonly status: EffectStatus;
  readonly source: "master:skills.json" | "unresolved";
}

export interface EquipmentEffectSummary {
  readonly equipmentId: string;
  readonly equipmentName: string;
  readonly skillIds: readonly string[];
  readonly resolvedSkills: readonly ResolvedEquipmentSkill[];
  readonly unresolvedSkillIds: readonly string[];
  /** Accepted inferred effects, flattened across all resolved skills. */
  readonly acceptedEffects: readonly InferredEffect[];
  readonly deferredKnownCount: number;
  readonly unclassifiedCount: number;
  readonly coverageConfidence: EffectConfidence;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
}

/* ---------------------------------------------------------------------------
 * Coverage index.
 * ------------------------------------------------------------------------- */

interface CoverageCounts {
  readonly accepted: number;
  readonly deferredKnown: number;
  readonly unclassified: number;
}

/** Aggregate ledger clauses per skill id. Null when no ledger was supplied. */
export function buildEffectCoverageIndex(
  entries: readonly SkillCoverageEntry[] | null | undefined,
): ReadonlyMap<string, CoverageCounts> | null {
  if (entries === null || entries === undefined) return null;
  const index = new Map<string, { accepted: number; deferredKnown: number; unclassified: number }>();
  for (const entry of entries) {
    const row = index.get(entry.skillId) ?? { accepted: 0, deferredKnown: 0, unclassified: 0 };
    if (entry.disposition === "accepted") row.accepted += 1;
    else if (entry.disposition === "deferred-known") row.deferredKnown += 1;
    else if (entry.disposition === "unclassified") row.unclassified += 1;
    index.set(entry.skillId, row);
  }
  return index;
}

/* ---------------------------------------------------------------------------
 * Resolution.
 * ------------------------------------------------------------------------- */

/** The resolved per-skill summaries for one equipment item, in id order. */
export function getEquipmentSkillSummaries(
  equipment: Equipment,
  skills: readonly Skill[],
  coverage?: readonly SkillCoverageEntry[] | null,
): ResolvedEquipmentSkill[] {
  const skillIndex = new Map(skills.map((s) => [s.id, s]));
  return getEquipmentSkillSummariesIndexed(
    equipment,
    skillIndex,
    buildEffectCoverageIndex(coverage),
  );
}

/** As {@link getEquipmentSkillSummaries}, with pre-built indexes (for bulk use). */
export function getEquipmentSkillSummariesIndexed(
  equipment: Equipment,
  skillIndex: ReadonlyMap<string, Skill>,
  coverageIndex: ReadonlyMap<string, CoverageCounts> | null,
): ResolvedEquipmentSkill[] {
  // Stable order: the skill ids as strings, sorted, so output is deterministic.
  const ids = equipment.skillIds.map(String).sort((a, b) => a.localeCompare(b));
  return ids.map((skillId) => {
    const skill = skillIndex.get(skillId);
    const cov = coverageIndex?.get(skillId);
    const coverageBlock = {
      inLedger: cov !== undefined,
      accepted: cov?.accepted ?? 0,
      deferredKnown: cov?.deferredKnown ?? 0,
      unclassified: cov?.unclassified ?? 0,
    };

    if (skill === undefined) {
      return {
        skillId,
        name: null,
        type: null,
        description: null,
        parameters: [],
        acceptedEffects: [],
        coverage: coverageBlock,
        status: "unresolved" as const,
        source: "unresolved" as const,
      };
    }

    const description = skill.description.length > 0 ? skill.description : null;
    const status = classify(skill, coverageBlock, description);
    return {
      skillId,
      name: skill.name.length > 0 ? skill.name : null,
      type: skill.type,
      description,
      parameters: skill.parameters,
      acceptedEffects: skill.inferredEffects,
      coverage: coverageBlock,
      status,
      source: "master:skills.json" as const,
    };
  });
}

function classify(
  skill: Skill,
  coverage: { deferredKnown: number; unclassified: number },
  description: string | null,
): EffectStatus {
  if (skill.inferredEffects.length > 0) return "structured-accepted";
  if (coverage.deferredKnown > 0) return "deferred-known";
  if (coverage.unclassified > 0) return "unclassified";
  if (description !== null || skill.parameters.length > 0) return "resolved-prose-only";
  return "resolved-no-detail";
}

/** The full effect summary for one equipment item. */
export function getEquipmentEffectSummary(
  equipment: Equipment,
  skills: readonly Skill[],
  coverage?: readonly SkillCoverageEntry[] | null,
): EquipmentEffectSummary {
  const skillIndex = new Map(skills.map((s) => [s.id, s]));
  return getEquipmentEffectSummaryIndexed(
    equipment,
    skillIndex,
    buildEffectCoverageIndex(coverage),
    coverage !== undefined,
  );
}

export function getEquipmentEffectSummaryIndexed(
  equipment: Equipment,
  skillIndex: ReadonlyMap<string, Skill>,
  coverageIndex: ReadonlyMap<string, CoverageCounts> | null,
  coverageProvided: boolean,
): EquipmentEffectSummary {
  const equipmentName = equipment.names.en ?? equipment.id;
  const skillIds = equipment.skillIds.map(String).sort((a, b) => a.localeCompare(b));
  const resolvedSkills = getEquipmentSkillSummariesIndexed(equipment, skillIndex, coverageIndex);

  const unresolvedSkillIds = resolvedSkills
    .filter((r) => r.status === "unresolved")
    .map((r) => r.skillId);
  const acceptedEffects = resolvedSkills.flatMap((r) => r.acceptedEffects);
  const deferredKnownCount = resolvedSkills.reduce((n, r) => n + r.coverage.deferredKnown, 0);
  const unclassifiedCount = resolvedSkills.reduce((n, r) => n + r.coverage.unclassified, 0);

  const warnings: string[] = [];
  const limitations: string[] = [];

  if (unresolvedSkillIds.length > 0) {
    warnings.push(
      `unresolved equipment skill id(s): ${unresolvedSkillIds.join(", ")} — not in master skills`,
    );
  }
  if (!coverageProvided && skillIds.length > 0) {
    limitations.push("coverage ledger not supplied; per-skill coverage status is unknown");
  }
  const proseOnly = resolvedSkills.filter(
    (r) => r.status === "resolved-prose-only" || r.status === "resolved-no-detail",
  );
  if (proseOnly.length > 0) {
    limitations.push(
      `${proseOnly.length} skill(s) resolve to PROSE ONLY — the effect text is real but not modelled as a structured effect, and is never scored`,
    );
  }
  if (skillIds.length > 0 && acceptedEffects.length === 0) {
    limitations.push(
      "no accepted inferred effects on this item's skills — 'no accepted effect' is NOT 'no effect'; see the description text",
    );
  }

  return {
    equipmentId: equipment.id,
    equipmentName,
    skillIds,
    resolvedSkills,
    unresolvedSkillIds,
    acceptedEffects,
    deferredKnownCount,
    unclassifiedCount,
    coverageConfidence: deriveConfidence({
      hasSkills: skillIds.length > 0,
      unresolved: unresolvedSkillIds.length,
      acceptedCount: acceptedEffects.length,
      allAccepted: resolvedSkills.length > 0 && resolvedSkills.every((r) => r.status === "structured-accepted"),
      deferredKnownCount,
      unclassifiedCount,
    }),
    warnings,
    limitations,
  };
}

function deriveConfidence(input: {
  hasSkills: boolean;
  unresolved: number;
  acceptedCount: number;
  allAccepted: boolean;
  deferredKnownCount: number;
  unclassifiedCount: number;
}): EffectConfidence {
  // Nothing to assess, or a ref we could not resolve.
  if (!input.hasSkills) return "unknown";
  if (input.unresolved > 0) return "unknown";
  // Accepted, structured effects present.
  if (input.acceptedCount > 0) return input.allAccepted ? "high" : "medium";
  // Resolves, but the effects are prose-only / deferred / unclassified — real
  // text, not modelled. This is where all equipment skills land TODAY.
  return "low";
}
