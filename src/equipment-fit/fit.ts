import type { AppliedShipState } from "../ship-state/applied.ts";
import type { Equipment, ShipSlot } from "../normalization/schemas.ts";
import {
  getShipDemandProfile,
  type ShipDemandContext,
  type StatDemand,
} from "../ship-state/demand.ts";
import {
  getEquipmentStatContributions,
  type EquipmentStatContribution,
} from "../equipment/equipment-stats.ts";
import {
  evaluateAssignment,
  type Incompatibility,
} from "../account/compatibility.ts";
import type {
  MasterEquipmentView,
  MasterShipSlot,
  MasterShipView,
} from "../account/master.ts";
import type { EquipmentCopy } from "../account/schemas.ts";
import { EQUIPMENT_TYPES, HULL_TYPES } from "../normalization/catalogs.ts";

/**
 * Equipment Fit Engine v0.
 *
 * The first integration of three existing pieces, answering ONE question:
 *
 *   for this ship and this slot, how well does this equipment fit, from its
 *   stat contribution measured against the ship's stat demand?
 *
 *     compatibility gate  (existing src/account/compatibility.ts)
 *   + equipment stat contribution  (src/equipment/equipment-stats.ts)
 *   + ship demand profile          (src/ship-state/demand.ts)
 *   = a stat-fit analysis for ONE slot.
 *
 * It is NOT an allocation engine, an optimizer, or an advisor. It ranks
 * candidate equipment for ONE ship slot; it does not allocate copies across
 * ships, enforce cross-ship uniqueness, or read personal inventory.
 *
 * STAT FIT ONLY. It deliberately does NOT model weapon DPS, aircraft payload /
 * performance, or gear skills — those are unnormalized (see
 * docs/equipment-data-inventory.md). A weapon still scores from its normalized
 * FP/TRP/AVI stat lines, but the analysis says plainly that its damage, reload
 * and armor modifiers were NOT evaluated.
 *
 * It reads ship data ONLY through Applied Ship State — never the legacy
 * `baseStats` / `skillIds` / `equipmentSlots`.
 */

/* ---------------------------------------------------------------------------
 * Stat scaling — so raw magnitudes are comparable and HP cannot dominate.
 * ------------------------------------------------------------------------- */

/**
 * Points of a stat that count as "full strength" (a normalized 1.0).
 *
 * `strength = min(1, value / SCALE[stat])`. This is a DELIBERATELY coarse
 * normalization, NOT game math: HP is given a large denominator so a +130 HP aux
 * does not outweigh a +45 AVI plane, and small-magnitude stats (rld/hit) get a
 * small denominator so their real value is not rounded away. It is not a DPS
 * model and is not presented as one. A stat missing here is not scored.
 */
const STAT_SCALE: Record<string, number> = {
  hp: 250,
  fp: 60,
  trp: 70,
  avi: 55,
  aa: 45,
  rld: 10,
  hit: 25,
  eva: 35,
  asw: 35,
  spd: 12,
  oxygen: 40,
  luck: 12,
  crit_rate: 15,
  crit_damage: 30,
};

const W_MATCH = 0.65;
const W_COVER = 0.35;
const CONFIDENCE_PENALTY: Record<DemandFitConfidence, number> = {
  high: 0,
  medium: 4,
  low: 8,
  unknown: 12,
};

const clamp01to100 = (n: number): number =>
  Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
const round1 = (n: number): number => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
const round3 = (n: number): number => (Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0);

/** value -> 0..1 strength, bounded and never NaN. Missing scale -> 0. */
function statStrength(stat: string, value: number): number {
  const scale = STAT_SCALE[stat];
  if (scale === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value / scale));
}

/* ---------------------------------------------------------------------------
 * Result shapes.
 * ------------------------------------------------------------------------- */

export type DemandFitConfidence = "high" | "medium" | "low" | "unknown";

export type FitWarningCode =
  | "incompatible"
  | "weapon-performance-not-modeled"
  | "aircraft-performance-not-modeled"
  | "equipment-skills-not-modeled"
  | "demand-profile-warning"
  | "equipment-stat-warning";

export interface FitWarning {
  readonly code: FitWarningCode;
  readonly message: string;
}

/** A contribution the ship actually wants, with the demand it matched. */
export interface MatchedContribution {
  readonly stat: string;
  readonly value: number;
  readonly enhancementLevel: number;
  /** The ship's demand weight for this stat (0..1). */
  readonly demandWeight: number;
  /** Normalized 0..1 strength of the raw value (see STAT_SCALE). */
  readonly strength: number;
  /** strength × demandWeight — the matched signal, 0..1. */
  readonly matchedValue: number;
  /** Why the ship wants this stat (from the demand profile). */
  readonly demandReason: readonly string[];
}

/** A contribution the ship has no demand for. Recorded, never scored. */
export interface UnmatchedContribution {
  readonly stat: string;
  readonly value: number;
  readonly enhancementLevel: number;
  readonly note: string;
}

export interface FitScoreBreakdown {
  readonly compatibilityScore: number;
  readonly statMatchScore: number;
  readonly demandCoverageScore: number;
  readonly unsupportedPerformancePenalty: number;
  readonly confidencePenalty: number;
  readonly totalFitScore: number;
}

export interface EquipmentFitAnalysis {
  readonly shipId: string;
  readonly shipName: string;
  readonly slotId: string;
  readonly equipmentId: string;
  readonly equipmentName: string;
  readonly equipmentRarity: string;
  /** rarity id — higher is rarer. Ranking tie-break only. */
  readonly rarityRank: number;
  readonly enhancementLevel: number;
  readonly compatible: boolean;
  /** null on a legal fit; the placement side otherwise from compatibility. */
  readonly placement: "main" | "sub" | null;
  readonly fitScore: number;
  readonly scoreBreakdown: FitScoreBreakdown;
  readonly matchedContributions: readonly MatchedContribution[];
  readonly unmatchedContributions: readonly UnmatchedContribution[];
  readonly warnings: readonly FitWarning[];
  readonly explanation: readonly string[];
  readonly confidence: DemandFitConfidence;
}

export interface EquipmentFitError {
  readonly code: "invalid-enhancement-level";
  readonly message: string;
  readonly received: number;
  readonly maxLevel: number;
}

export type EquipmentFitResult =
  | { readonly ok: true; readonly analysis: EquipmentFitAnalysis }
  | { readonly ok: false; readonly error: EquipmentFitError };

/* ---------------------------------------------------------------------------
 * Compatibility adapter — reuses the EXISTING authority, unchanged.
 *
 * `evaluateAssignment` is the single source-backed compatibility check. It reads
 * account-shaped views, so we build those views from the applied state + the
 * normalized equipment (the same id->code mapping master.ts uses) and hand it a
 * PROBE copy with an empty assignment set and `inDock: true`. With those neutral,
 * only the three LEGAL reasons can fire — equipment-type-not-allowed,
 * hull-not-compatible, hull-restricted — so the rule logic is never duplicated
 * here and never weakened there.
 * ------------------------------------------------------------------------- */

const AUXILIARY_TYPE_ID = 10;

function hullCodes(ids: readonly number[]): string[] {
  return ids.map((id) => HULL_TYPES[id] ?? String(id));
}

function legalCompatibility(
  state: AppliedShipState,
  slot: ShipSlot,
  equipment: Equipment,
): { ok: boolean; reasons: readonly Incompatibility[]; placement: "main" | "sub" | null } {
  const slotView: MasterShipSlot = {
    slotId: String(slot.slotIndex),
    position: slot.slotIndex,
    role: slot.equipmentTypes.includes(AUXILIARY_TYPE_ID) ? "auxiliary" : "weapon",
    allowedTypeIds: [...slot.equipmentTypes].sort((a, b) => a - b),
    allowedTypes: [...slot.equipmentTypes]
      .sort((a, b) => a - b)
      .map((id) => EQUIPMENT_TYPES[id] ?? String(id)),
    efficiency: slot.efficiency,
  };

  const shipView: MasterShipView = {
    id: state.shipId,
    name: state.name,
    rarity: state.rarity.code,
    faction: state.faction.code,
    hullType: state.hullType.code,
    formationSide: state.formationSide,
    skills: [],
    slots: [slotView],
  };

  const equipmentView: MasterEquipmentView = {
    id: equipment.id,
    name: equipment.names.en ?? equipment.id,
    aliases: [...equipment.aliases],
    rarity: equipment.rarity.code,
    faction: equipment.faction.code,
    type: equipment.type.code,
    maxEnhancement: equipment.maxLevel,
    equippableMain: hullCodes(equipment.equippableMain),
    equippableSub: hullCodes(equipment.equippableSub),
    hullRestriction: hullCodes(equipment.hullRestriction),
    stats: equipment.stats.map((s) => ({
      stat: s.stat,
      base: s.values[0] ?? 0,
      max: s.values[s.values.length - 1] ?? 0,
    })),
  };

  // A probe copy: identity only. Never stored; enhancement/timestamps are
  // irrelevant to legality, which is why the fit engine can stay account-free.
  const copy = { copyId: "fit-probe", equipmentId: equipment.id } as unknown as EquipmentCopy;

  const result = evaluateAssignment({
    ship: shipView,
    slot: slotView,
    copy,
    equipment: equipmentView,
    inDock: true,
    assignments: [],
  });

  return { ok: result.ok, reasons: result.reasons, placement: result.placement };
}

/* ---------------------------------------------------------------------------
 * The analysis.
 * ------------------------------------------------------------------------- */

export interface EquipmentFitOptions extends ShipDemandContext {}

export function analyzeEquipmentFit(
  state: AppliedShipState,
  slot: ShipSlot,
  equipment: Equipment,
  enhancementLevel: number,
  options: EquipmentFitOptions = {},
): EquipmentFitResult {
  const slotId = String(slot.slotIndex);
  const equipmentName = equipment.names.en ?? equipment.id;

  // 1. Enhancement level is a caller contract. An invalid level is an error,
  //    not a zero fit — surfaced through the stat-contribution model's validator.
  const contribResult = getEquipmentStatContributions(equipment, enhancementLevel);
  if (!contribResult.ok) {
    return {
      ok: false,
      error: {
        code: "invalid-enhancement-level",
        message: contribResult.error.message,
        received: contribResult.error.received,
        maxLevel: contribResult.error.maxLevel,
      },
    };
  }

  const warnings: FitWarning[] = [];
  const explanation: string[] = [];

  // 2. Hard compatibility gate.
  const compat = legalCompatibility(state, slot, equipment);

  const rarityRank = equipment.rarity.id;
  const base = {
    shipId: state.shipId,
    shipName: state.name,
    slotId,
    equipmentId: equipment.id,
    equipmentName,
    equipmentRarity: equipment.rarity.code,
    rarityRank,
    enhancementLevel,
    placement: compat.placement,
  };

  if (!compat.ok) {
    for (const r of compat.reasons) {
      warnings.push({ code: "incompatible", message: r.detail });
    }
    explanation.push(
      `Not compatible with slot ${slotId} on ${state.name}: ${compat.reasons
        .map((r) => r.reason)
        .join(", ")}.`,
    );
    const breakdown: FitScoreBreakdown = {
      compatibilityScore: 0,
      statMatchScore: 0,
      demandCoverageScore: 0,
      unsupportedPerformancePenalty: 0,
      confidencePenalty: 0,
      totalFitScore: 0,
    };
    return {
      ok: true,
      analysis: {
        ...base,
        compatible: false,
        fitScore: 0,
        scoreBreakdown: breakdown,
        matchedContributions: [],
        unmatchedContributions: [],
        warnings,
        explanation,
        confidence: "low",
      },
    };
  }

  explanation.push(
    `Compatible with slot ${slotId}${compat.placement ? ` as a ${compat.placement} armament` : ""}.`,
  );

  // 3. Stat contribution × ship demand.
  const demand = getShipDemandProfile(state, options);
  const demandByStat = new Map<string, StatDemand>(demand.statDemands.map((d) => [d.stat, d]));
  const totalDemandWeight = demand.statDemands.reduce((sum, d) => sum + d.weight, 0);

  const matched: MatchedContribution[] = [];
  const unmatched: UnmatchedContribution[] = [];

  for (const c of contribResult.contributions) {
    const d = demandByStat.get(c.stat);
    if (d === undefined) {
      unmatched.push({
        stat: c.stat,
        value: c.value,
        enhancementLevel: c.enhancementLevel,
        note: `${state.name} has no demand for ${c.stat.toUpperCase()}.`,
      });
      continue;
    }
    const strength = statStrength(c.stat, c.value);
    matched.push({
      stat: c.stat,
      value: c.value,
      enhancementLevel: c.enhancementLevel,
      demandWeight: d.weight,
      strength: round3(strength),
      matchedValue: round3(strength * d.weight),
      demandReason: d.reason,
    });
  }

  // Deterministic order: strongest match first.
  matched.sort(
    (a, b) => b.matchedValue - a.matchedValue || a.stat.localeCompare(b.stat),
  );
  unmatched.sort((a, b) => a.stat.localeCompare(b.stat));

  const matchSum = matched.reduce((sum, m) => sum + m.strength * m.demandWeight, 0);
  const statMatchScore = round1(100 * Math.min(1, matchSum));

  const coveredWeight = matched
    .filter((m) => m.strength > 0)
    .reduce((sum, m) => sum + m.demandWeight, 0);
  const demandCoverageScore =
    totalDemandWeight > 0 ? round1(100 * Math.min(1, coveredWeight / totalDemandWeight)) : 0;

  // 4. Unsupported performance — warns and withholds; never adds positive score.
  let perfPenalty = 0;
  if (equipment.hasWeapon) {
    warnings.push({
      code: "weapon-performance-not-modeled",
      message: "Weapon damage / reload / armor modifiers are not modeled in v0; only stat lines are scored.",
    });
    explanation.push("Weapon damage/reload is NOT modeled in v0 — only its stat contribution is scored.");
    perfPenalty += 6;
  }
  if (equipment.hasAircraft) {
    warnings.push({
      code: "aircraft-performance-not-modeled",
      message: "Aircraft payload / plane performance is not modeled in v0.",
    });
    explanation.push("Aircraft payload/performance is NOT modeled in v0.");
    perfPenalty += 6;
  }
  if (equipment.skillIds.length > 0) {
    warnings.push({
      code: "equipment-skills-not-modeled",
      message: "This equipment has skills/special effects that are not modeled in v0.",
    });
    explanation.push("Equipment skill/special effect is NOT modeled in v0.");
    perfPenalty += 3;
  }
  const unsupportedPerformancePenalty = Math.min(15, perfPenalty);

  // Surface demand-profile and stat-contribution warnings (preserved, not hidden).
  for (const w of demand.warnings) {
    warnings.push({ code: "demand-profile-warning", message: `${w.code}: ${w.message}` });
  }
  for (const w of contribResult.warnings) {
    warnings.push({ code: "equipment-stat-warning", message: `${w.code}: ${w.message}` });
  }

  // 5. Confidence, then its (small) penalty.
  const confidence = deriveConfidence({
    demandConfidence: demand.confidence,
    hasContributions: contribResult.contributions.length > 0,
    matchedCount: matched.length,
    demandCoverageScore,
    hasPerfFlag: unsupportedPerformancePenalty > 0,
  });
  const confidencePenalty = CONFIDENCE_PENALTY[confidence];

  const totalFitScore = clamp01to100(
    W_MATCH * statMatchScore +
      W_COVER * demandCoverageScore -
      unsupportedPerformancePenalty -
      confidencePenalty,
  );

  // Explanations for the strongest matched stats.
  for (const m of matched.slice(0, 3)) {
    explanation.push(
      `Gives +${m.value} ${m.stat.toUpperCase()} at +${m.enhancementLevel}; ${state.name} has ${demandBand(
        m.demandWeight,
      )} ${m.stat.toUpperCase()} demand (${m.demandReason.join("; ")}).`,
    );
  }
  if (matched.length === 0 && contribResult.contributions.length > 0) {
    explanation.push(`None of this item's stats match a demand of ${state.name}.`);
  }
  if (contribResult.contributions.length === 0) {
    explanation.push("This item provides no normalized stat contribution.");
  }

  const breakdown: FitScoreBreakdown = {
    compatibilityScore: 100,
    statMatchScore,
    demandCoverageScore,
    unsupportedPerformancePenalty,
    confidencePenalty,
    totalFitScore: round1(totalFitScore),
  };

  return {
    ok: true,
    analysis: {
      ...base,
      compatible: true,
      fitScore: round1(totalFitScore),
      scoreBreakdown: breakdown,
      matchedContributions: matched,
      unmatchedContributions: unmatched,
      warnings,
      explanation,
      confidence,
    },
  };
}

function demandBand(weight: number): string {
  if (weight >= 0.75) return "high";
  if (weight >= 0.4) return "medium";
  return "low";
}

function deriveConfidence(input: {
  demandConfidence: DemandFitConfidence;
  hasContributions: boolean;
  matchedCount: number;
  demandCoverageScore: number;
  hasPerfFlag: boolean;
}): DemandFitConfidence {
  // No stat signal at all, or a ship whose demand could not be derived: there is
  // not enough to judge a stat fit.
  if (input.demandConfidence === "unknown") return "unknown";
  if (!input.hasContributions) return "unknown";
  // Compatible but nothing the ship wants.
  if (input.matchedCount === 0) return "low";
  // A clear match with no caveats is high; anything uncertain drops to medium.
  if (input.hasPerfFlag || input.demandCoverageScore < 20) return "medium";
  // An unmapped/uncertain hull demand (demand confidence "low") is not a firm
  // basis for a "high" fit even when a stat matches.
  if (input.demandConfidence === "low") return "medium";
  return "high";
}

/* ---------------------------------------------------------------------------
 * Ranking — candidate equipment for ONE ship slot. No allocation.
 * ------------------------------------------------------------------------- */

const CONFIDENCE_ORDER: Record<DemandFitConfidence, number> = {
  high: 0,
  medium: 1,
  low: 2,
  unknown: 3,
};

/**
 * Rank candidate fits for one slot. Deterministic and total: compatible first,
 * then higher fit score, then better confidence, then rarer, then name, then id.
 *
 * This ranks CANDIDATES for one slot. It does not allocate physical copies and
 * does not enforce uniqueness across ships — that is a later engine.
 */
export function rankEquipmentFits(
  analyses: readonly EquipmentFitAnalysis[],
): readonly EquipmentFitAnalysis[] {
  return [...analyses].sort((a, b) => {
    if (a.compatible !== b.compatible) return a.compatible ? -1 : 1;
    if (a.fitScore !== b.fitScore) return b.fitScore - a.fitScore;
    const conf = CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence];
    if (conf !== 0) return conf;
    if (a.rarityRank !== b.rarityRank) return b.rarityRank - a.rarityRank;
    return a.equipmentName.localeCompare(b.equipmentName) || a.equipmentId.localeCompare(b.equipmentId);
  });
}
