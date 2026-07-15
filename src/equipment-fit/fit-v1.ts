import type { AppliedShipState } from "../ship-state/applied.ts";
import type { Equipment, ShipSlot, Skill } from "../normalization/schemas.ts";
import {
  analyzeEquipmentFit,
  type DemandFitConfidence,
  type EquipmentFitOptions,
  type MatchedContribution,
} from "./fit.ts";
import { getEquipmentWeaponPerformanceAtLevel } from "../equipment/weapon-performance.ts";
import { getEquipmentAircraftPerformanceAtLevel } from "../equipment/aircraft-performance.ts";
import {
  getEquipmentEffectSummary,
  type EquipmentEffectSummary,
  type SkillCoverageEntry,
} from "../equipment/equipment-effects.ts";

/**
 * Equipment Fit Engine v1.
 *
 * Builds ON TOP of v0 (which stays intact): it reuses v0's hard compatibility
 * gate and stat-fit, then layers HEURISTIC combat-fact scores from the
 * already-normalized `weaponPerformance` / `aircraftPerformance`, plus an
 * awareness pass over equipment skill/effect summaries.
 *
 * NOT DPS, NOT airstrike simulation, NOT allocation. Local stage data is
 * insufficient (see reports/stage-data-minimal-audit.md), so armor / air-pressure
 * targeting is used ONLY when the caller supplies manual context; otherwise the
 * score is general-purpose and says so via warnings.
 */

export type FitContentRole = "mob" | "boss" | "general";
export type ArmorClass = "light" | "medium" | "heavy";

/** Optional MANUAL context. Never auto-filled from local stage data. */
export interface EquipmentFitContextV1 {
  readonly targetArmor?: ArmorClass;
  readonly contentRole?: FitContentRole;
  readonly aircraftPressure?: "low" | "medium" | "high";
  readonly preferInterception?: boolean;
}

export interface EquipmentFitOptionsV1 extends EquipmentFitOptions {
  /** Master skills, for the effect-summary awareness pass. Optional. */
  readonly skills?: readonly Skill[];
  readonly skillCoverageLedger?: readonly SkillCoverageEntry[] | null;
}

export interface WeaponFitSummary {
  readonly damage: number | null;
  readonly reload: number | null;
  readonly coefficient: number | null;
  readonly count: number | null;
  readonly armorUsed: ArmorClass | "neutral";
  readonly armorModifier: number | null;
  readonly barragePresent: boolean;
}

export interface AircraftFitSummary {
  readonly armamentKinds: readonly string[];
  readonly maxArmamentDamage: number | null;
  readonly interceptorAvailable: boolean;
  readonly armorUsed: ArmorClass | "neutral";
  readonly barragePresent: boolean;
}

export interface FitScoreBreakdownV1 {
  readonly compatibilityScore: number;
  readonly statMatchScore: number;
  readonly weaponMatchScore: number;
  readonly aircraftMatchScore: number;
  /** Awareness only — prose-only effects are surfaced, never scored positive. */
  readonly effectAwarenessScore: number;
  readonly confidencePenalty: number;
  readonly totalFitScore: number;
}

export interface EquipmentFitAnalysisV1 {
  readonly shipId: string;
  readonly shipName: string;
  readonly slotId: string;
  readonly equipmentId: string;
  readonly equipmentName: string;
  readonly equipmentRarity: string;
  readonly rarityRank: number;
  readonly enhancementLevel: number;
  readonly compatible: boolean;
  readonly placement: "main" | "sub" | null;
  readonly fitScore: number;
  readonly scoreBreakdown: FitScoreBreakdownV1;
  readonly matchedContributions: readonly MatchedContribution[];
  readonly weaponSummary: WeaponFitSummary | null;
  readonly aircraftSummary: AircraftFitSummary | null;
  readonly effectSummary: EquipmentEffectSummary | null;
  readonly warnings: readonly string[];
  readonly limitations: readonly string[];
  readonly explanation: readonly string[];
  readonly confidence: DemandFitConfidence;
}

export interface EquipmentFitErrorV1 {
  readonly code: "invalid-enhancement-level";
  readonly message: string;
}

export type EquipmentFitResultV1 =
  | { readonly ok: true; readonly analysis: EquipmentFitAnalysisV1 }
  | { readonly ok: false; readonly error: EquipmentFitErrorV1 };

const clamp100 = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0);
const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);
const round1 = (n: number): number => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);

const CONFIDENCE_PENALTY: Record<DemandFitConfidence, number> = {
  high: 0,
  medium: 4,
  low: 8,
  unknown: 12,
};

/* ---------------------------------------------------------------------------
 * Weapon heuristic — combat facts, NOT DPS.
 * ------------------------------------------------------------------------- */

function scoreWeapon(
  equipment: Equipment,
  level: number,
  ctx: EquipmentFitContextV1,
  warnings: string[],
): { score: number; summary: WeaponFitSummary } | null {
  const r = getEquipmentWeaponPerformanceAtLevel(equipment, level);
  if (!r.ok) return null;
  const p = r.performance;

  const dmgTerm = clamp01((p.damage ?? 0) / 60);
  const coeffTerm = clamp01((p.coefficient ?? 1) / 1.5);
  const countTerm = clamp01((p.count ?? 1) / 6);
  // Lower reload is better. Monotonic, bounded, never NaN.
  const reloadTerm = p.reload !== null && p.reload > 0 ? clamp01(1000 / (1000 + p.reload)) : 0.3;

  // Armor: use the caller's target class when given; otherwise NEUTRAL (average
  // of the three modifiers), and warn that no stage armor context was supplied.
  let armorUsed: ArmorClass | "neutral" = "neutral";
  let armorModifier: number | null = null;
  if (ctx.targetArmor !== undefined && p.armorModifiers !== null) {
    armorUsed = ctx.targetArmor;
    armorModifier = p.armorModifiers[ctx.targetArmor];
  } else {
    if (ctx.targetArmor === undefined) warnings.push("no-stage-armor-context");
    if (p.armorModifiers !== null) {
      armorModifier = (p.armorModifiers.light + p.armorModifiers.medium + p.armorModifiers.heavy) / 3;
    }
  }
  const armorFactor = clamp01((armorModifier ?? 1) / 1.5);

  const base = 0.4 * dmgTerm + 0.2 * coeffTerm + 0.2 * countTerm + 0.2 * reloadTerm;
  const score = clamp100(100 * clamp01(base) * (0.5 + 0.5 * armorFactor));

  warnings.push("weapon-score-heuristic");
  if (p.ammo !== null) warnings.push("ammo-type-unlabelled");
  const barragePresent = p.barrageIds.length > 0;
  if (barragePresent) warnings.push("barrage-not-resolved");

  return {
    score,
    summary: {
      damage: p.damage,
      reload: p.reload,
      coefficient: p.coefficient,
      count: p.count,
      armorUsed,
      armorModifier: armorModifier === null ? null : round1(armorModifier),
      barragePresent,
    },
  };
}

/* ---------------------------------------------------------------------------
 * Aircraft heuristic — payload / interception facts, NOT airstrike DPS.
 * ------------------------------------------------------------------------- */

function scoreAircraft(
  equipment: Equipment,
  level: number,
  ctx: EquipmentFitContextV1,
  warnings: string[],
): { score: number; summary: AircraftFitSummary } | null {
  const r = getEquipmentAircraftPerformanceAtLevel(equipment, level);
  if (!r.ok) return null;
  const p = r.performance;

  const kinds = [...new Set(p.armaments.map((a) => a.kind))].sort();
  if (kinds.includes("unknown")) warnings.push("aircraft-armament-kind-unknown");

  let maxDamage = 0;
  let armorMod: number | null = null;
  let barragePresent = false;
  for (const a of p.armaments) {
    if (a.damage !== null && a.damage > maxDamage) {
      maxDamage = a.damage;
      if (ctx.targetArmor !== undefined && a.armorModifiers !== null) {
        armorMod = a.armorModifiers[ctx.targetArmor];
      } else if (a.armorModifiers !== null) {
        armorMod = (a.armorModifiers.light + a.armorModifiers.medium + a.armorModifiers.heavy) / 3;
      }
    }
    if (a.barrageIds.length > 0) barragePresent = true;
  }

  const payloadTerm = clamp01(maxDamage / 120);
  const armorFactor = clamp01((armorMod ?? 1) / 1.5);
  const pressureHigh = ctx.aircraftPressure === "high" || ctx.preferInterception === true;
  const interceptorTerm = p.interceptor.available ? (pressureHigh ? 0.3 : 0.05) : 0;

  const score = clamp100(100 * clamp01(payloadTerm * (0.5 + 0.5 * armorFactor) + interceptorTerm));

  warnings.push("aircraft-score-heuristic");
  if (ctx.aircraftPressure === undefined) warnings.push("no-aircraft-pressure-context");
  if (barragePresent) warnings.push("barrage-not-resolved");

  return {
    score,
    summary: {
      armamentKinds: kinds,
      maxArmamentDamage: maxDamage > 0 ? maxDamage : null,
      interceptorAvailable: p.interceptor.available,
      armorUsed: ctx.targetArmor ?? "neutral",
      barragePresent,
    },
  };
}

/* ---------------------------------------------------------------------------
 * v1 analysis.
 * ------------------------------------------------------------------------- */

export function analyzeEquipmentFitV1(
  state: AppliedShipState,
  slot: ShipSlot,
  equipment: Equipment,
  enhancementLevel: number,
  options: EquipmentFitOptionsV1 = {},
  context: EquipmentFitContextV1 = {},
): EquipmentFitResultV1 {
  const v0 = analyzeEquipmentFit(state, slot, equipment, enhancementLevel, options);
  if (!v0.ok) return { ok: false, error: { code: "invalid-enhancement-level", message: v0.error.message } };
  const a = v0.analysis;

  const base = {
    shipId: a.shipId,
    shipName: a.shipName,
    slotId: a.slotId,
    equipmentId: a.equipmentId,
    equipmentName: a.equipmentName,
    equipmentRarity: a.equipmentRarity,
    rarityRank: a.rarityRank,
    enhancementLevel: a.enhancementLevel,
    placement: a.placement,
  };

  // Compatibility is a hard gate — v0 already enforced it; keep score 0.
  if (!a.compatible) {
    return {
      ok: true,
      analysis: {
        ...base,
        compatible: false,
        fitScore: 0,
        scoreBreakdown: {
          compatibilityScore: 0,
          statMatchScore: 0,
          weaponMatchScore: 0,
          aircraftMatchScore: 0,
          effectAwarenessScore: 0,
          confidencePenalty: 0,
          totalFitScore: 0,
        },
        matchedContributions: [],
        weaponSummary: null,
        aircraftSummary: null,
        effectSummary: null,
        warnings: a.warnings.map((w) => w.code),
        limitations: [],
        explanation: a.explanation,
        confidence: "low",
      },
    };
  }

  const warnings: string[] = [];
  const limitations: string[] = [];
  const explanation: string[] = [...a.explanation];

  const statMatchScore = a.scoreBreakdown.statMatchScore;
  const weapon = scoreWeapon(equipment, enhancementLevel, context, warnings);
  const aircraft = scoreAircraft(equipment, enhancementLevel, context, warnings);
  const weaponMatchScore = weapon?.score ?? 0;
  const aircraftMatchScore = aircraft?.score ?? 0;

  // Effect awareness: surface, never add positive score for prose-only effects.
  let effectSummary: EquipmentEffectSummary | null = null;
  if (equipment.skillIds.length > 0) {
    if (options.skills !== undefined) {
      effectSummary = getEquipmentEffectSummary(equipment, options.skills, options.skillCoverageLedger);
      if (effectSummary.acceptedEffects.length === 0) {
        warnings.push("equipment-skill-prose-only", "equipment-skill-not-scored");
        limitations.push("equipment skill effects are prose-only; surfaced, not scored");
      }
    } else {
      warnings.push("equipment-skill-not-scored");
      limitations.push("skills not supplied to v1; equipment skill effects not summarized");
    }
  }
  const effectAwarenessScore = 0;

  const combat = Math.max(weaponMatchScore, aircraftMatchScore);
  const hasCombat = weapon !== null || aircraft !== null;

  const confidence = deriveConfidence({
    statMatchScore,
    combat,
    hasCombat,
    matchedCount: a.matchedContributions.length,
    contextComplete:
      (weapon !== null ? context.targetArmor !== undefined : true) &&
      (aircraft !== null ? context.aircraftPressure !== undefined : true),
    unknownKind: warnings.includes("aircraft-armament-kind-unknown"),
  });
  const confidencePenalty = CONFIDENCE_PENALTY[confidence];

  const total = hasCombat
    ? clamp100(0.45 * statMatchScore + 0.55 * combat - confidencePenalty)
    : clamp100(statMatchScore - confidencePenalty);

  if (weapon) explanation.push("Weapon combat facts scored heuristically (not DPS).");
  if (aircraft) explanation.push("Aircraft payload/interception scored heuristically (not airstrike DPS).");

  return {
    ok: true,
    analysis: {
      ...base,
      compatible: true,
      fitScore: round1(total),
      scoreBreakdown: {
        compatibilityScore: 100,
        statMatchScore: round1(statMatchScore),
        weaponMatchScore: round1(weaponMatchScore),
        aircraftMatchScore: round1(aircraftMatchScore),
        effectAwarenessScore,
        confidencePenalty,
        totalFitScore: round1(total),
      },
      matchedContributions: a.matchedContributions,
      weaponSummary: weapon?.summary ?? null,
      aircraftSummary: aircraft?.summary ?? null,
      effectSummary,
      warnings: [...new Set(warnings)],
      limitations,
      explanation,
      confidence,
    },
  };
}

function deriveConfidence(input: {
  statMatchScore: number;
  combat: number;
  hasCombat: boolean;
  matchedCount: number;
  contextComplete: boolean;
  unknownKind: boolean;
}): DemandFitConfidence {
  if (!input.hasCombat && input.matchedCount === 0) return "low";
  const strong = (input.combat >= 40 || input.statMatchScore >= 40) && input.matchedCount > 0;
  if (strong && input.contextComplete && !input.unknownKind) return "high";
  if (input.combat > 0 || input.statMatchScore > 0) return "medium";
  return "low";
}

/* ---------------------------------------------------------------------------
 * Ranking — one slot's candidates. No allocation.
 * ------------------------------------------------------------------------- */

const CONFIDENCE_ORDER: Record<DemandFitConfidence, number> = { high: 0, medium: 1, low: 2, unknown: 3 };

export function rankEquipmentFitsV1(
  analyses: readonly EquipmentFitAnalysisV1[],
): readonly EquipmentFitAnalysisV1[] {
  return [...analyses].sort((a, b) => {
    if (a.compatible !== b.compatible) return a.compatible ? -1 : 1;
    if (a.fitScore !== b.fitScore) return b.fitScore - a.fitScore;
    const conf = CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence];
    if (conf !== 0) return conf;
    if (a.rarityRank !== b.rarityRank) return b.rarityRank - a.rarityRank;
    return a.equipmentName.localeCompare(b.equipmentName) || a.equipmentId.localeCompare(b.equipmentId);
  });
}
