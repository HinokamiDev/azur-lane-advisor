import type { HullType, Ship, Skill, StatBlock } from "../normalization/schemas.ts";
import { SHIP_STAT_CODES, type ShipStatCode } from "../normalization/ship-stats.ts";
import { shipAtAppliedState, type RetrofitMode } from "../ship-state/applied.ts";
import {
  isLevelProjectionAvailable,
  LEVEL_PROJECTION_UNAVAILABLE_MESSAGE,
} from "../normalization/level-formula.ts";
import type { DockShip } from "../account/schemas.ts";
import type { SkillCoverageEntry } from "../account/master.ts";
import type {
  AdvisorCandidate,
  AdvisorConfidence,
  AdvisorLoadoutSummary,
  AdvisorScoreBreakdown,
  AdvisorWarning,
} from "./types.ts";

/* ---------------------------------------------------------------------------
 * Advisor v0 progression assumptions.
 *
 * The Dock stores a LEVEL and skill levels. It does NOT store limit-break stage
 * or retrofit status — see docs. So v0 assumes one, states the assumption on
 * every candidate it produces, and never pretends it is the user's real
 * progression.
 * ------------------------------------------------------------------------- */

export const ASSUMED_LIMIT_BREAK_STAGE = "max" as const;
export const ASSUMED_RETROFIT_MODE: RetrofitMode = "none";

export const PROGRESSION_ASSUMPTION =
  'Advisor v0 assumes MAX limit break and NO retrofit: the Dock does not record either. These are ASSUMPTIONS, not your real progression.';

/** The level v0 treats as "fully levelled" when scoring. A heuristic, not a cap. */
const LEVEL_REFERENCE = 120;

/**
 * Which stats matter, per fleet side.
 *
 * v0 HEURISTIC WEIGHTS — not game data, and deliberately crude. They exist to
 * make the ranking explainable, not to be correct: an advisor that cannot say
 * WHY it ranked a ship is worse than one that ranks it roughly.
 *
 * A hull that lacks a stat is NOT penalised for it: the weights are renormalized
 * over the stats the ship actually has, so a carrier (no `fp`) is not scored as
 * a battleship with zero firepower.
 */
const SIDE_STAT_WEIGHTS: Record<"main" | "vanguard", Partial<Record<ShipStatCode, number>>> = {
  main: { avi: 0.25, fp: 0.25, rld: 0.15, hit: 0.15, hp: 0.2 },
  vanguard: { fp: 0.2, trp: 0.2, aa: 0.15, eva: 0.15, hp: 0.2, rld: 0.1 },
};

/** How the visible parts combine. v0 heuristic; sums to 1. */
const TOTAL_WEIGHTS = {
  appliedStat: 0.4,
  level: 0.2,
  loadout: 0.2,
  selfBuff: 0.1,
  supportBuff: 0.05,
  receivedBuff: 0.05,
} as const;

/**
 * Per-stat reference values, DERIVED FROM THE CORPUS rather than invented.
 *
 * Each is the highest value any ship reaches for that stat at max limit break.
 * A stat is then scored as a fraction of the best the game actually offers,
 * which puts `hp` (thousands) and `rld` (tens) on one comparable scale without
 * anybody making up a divisor.
 */
export type StatReferences = Readonly<Partial<Record<ShipStatCode, number>>>;

export function buildStatReferences(ships: readonly Ship[]): StatReferences {
  const refs: Partial<Record<ShipStatCode, number>> = {};
  for (const ship of ships) {
    const stage = ship.limitBreakStages.at(-1);
    const stats = stage?.stats;
    if (stats == null) continue;
    for (const stat of SHIP_STAT_CODES) {
      const value = stats[stat];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const current = refs[stat];
      if (current === undefined || value > current) refs[stat] = value;
    }
  }
  return refs;
}

/** Coverage, indexed by skill id. Null when the ledger was not generated. */
export type CoverageIndex = ReadonlyMap<
  string,
  { readonly deferred: number; readonly unclassified: number }
>;

export function buildCoverageIndex(
  entries: readonly SkillCoverageEntry[] | null,
): CoverageIndex | null {
  if (entries === null) return null;
  const index = new Map<string, { deferred: number; unclassified: number }>();
  for (const entry of entries) {
    const row = index.get(entry.skillId) ?? { deferred: 0, unclassified: 0 };
    if (entry.disposition === "deferred-known") row.deferred += 1;
    if (entry.disposition === "unclassified") row.unclassified += 1;
    index.set(entry.skillId, row);
  }
  return index;
}

export interface AdvisorContext {
  readonly references: StatReferences;
  readonly getSkill: (skillId: string) => Skill | null;
  readonly coverage: CoverageIndex | null;
  readonly hulls: readonly HullType[];
}

export interface CandidateInput {
  readonly ship: Ship;
  /** Null when the ship is not in the Dock (it then cannot be recommended). */
  readonly dock: DockShip | null;
  readonly side: "main" | "vanguard";
  readonly equippedSlots: number;
  readonly enhancements: readonly number[];
  /** Hull codes of the OTHER ships in this fleet — for fleet-hull buff relevance. */
  readonly fleetHullCodes: readonly string[];
  /** Skills of the OTHER ships in this fleet — the buffs this candidate RECEIVES. */
  readonly fleetMemberSkillIds: readonly string[];
}

/** A candidate that could not be analyzed. It is REPORTED, never silently dropped. */
export interface CandidateFailure {
  readonly shipId: string;
  readonly warning: AdvisorWarning;
}

export type CandidateResult =
  | { readonly ok: true; readonly candidate: AdvisorCandidate }
  | { readonly ok: false; readonly failure: CandidateFailure };

/**
 * The magnitude of a skill's buff parameter, at the level the user actually has.
 *
 * Falls back to the skill's MAX level when the Dock does not record a level for
 * it — and the caller says so. A missing level is not a zero buff.
 */
function magnitudeOf(skill: Skill, parameterIndex: number, skillLevel: number | null): number {
  const parameter = skill.parameters.find((p) => p.index === parameterIndex);
  if (parameter === undefined || parameter.levels.length === 0) return 0;
  const wanted = skillLevel ?? parameter.levels.length;
  const level =
    parameter.levels.find((l) => l.level === wanted) ?? parameter.levels.at(-1);
  const value = level?.numericValue;
  // `percent` is stored as written (12.5% -> 12.5) and `scalar` as a raw number.
  // Neither is scaled here: v0 treats the magnitude as a comparable signal, not
  // as game math, and says so.
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

const clamp = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0);
const round = (n: number): number => Math.round(n * 10) / 10;

/**
 * Score one candidate for one position.
 *
 * PURE. It reads `shipAtAppliedState()` and never touches the ship's legacy
 * top-level `baseStats` / `skillIds` / `equipmentSlots`, which carry a mixed
 * limit-break basis and would score a ship that does not exist.
 */
export function evaluateCandidate(
  input: CandidateInput,
  ctx: AdvisorContext,
): CandidateResult {
  const { ship, dock, side } = input;

  const applied = shipAtAppliedState(ship, {
    limitBreakStage: ASSUMED_LIMIT_BREAK_STAGE,
    retrofitMode: ASSUMED_RETROFIT_MODE,
    hulls: ctx.hulls,
  });
  if (!applied.ok) {
    // Not recommendable: we could not derive what this ship actually IS.
    return {
      ok: false,
      failure: {
        shipId: ship.id,
        warning: {
          code: "applied-state-failed",
          message: `${ship.names.en ?? ship.id} could not be analyzed (${applied.error.code}); it is not recommended.`,
        },
      },
    };
  }
  const state = applied.state;

  const warnings: AdvisorWarning[] = [];
  const explanation: string[] = [];

  explanation.push(
    `compatible ${side} fleet ${state.hullType.code.toUpperCase()}`,
    `applied state: max limit break, no retrofit (Advisor v0 assumption)`,
  );
  warnings.push({ code: "progression-assumed", message: PROGRESSION_ASSUMPTION });

  /* -- level ------------------------------------------------------------- */
  const level = dock?.level ?? null;
  let levelScore: number;
  if (level === null) {
    // Neutral, not zero: an unrecorded level is not a level-1 ship.
    levelScore = 50;
    warnings.push({
      code: "level-unknown",
      message: "No level recorded in the Dock; a neutral level score was used.",
    });
    explanation.push("level not recorded — neutral level score used");
  } else {
    levelScore = clamp((level / LEVEL_REFERENCE) * 100);
    // Level is a READINESS signal and nothing more. It does NOT touch
    // `appliedStatScore`, because we cannot project stats to a level — see
    // src/normalization/level-formula.ts.
    explanation.push(
      `level ${level} is used as a readiness signal; exact level-adjusted stats are not available from local sources`,
    );
  }

  if (!isLevelProjectionAvailable()) {
    warnings.push({
      code: "level-stat-projection-unavailable",
      message: LEVEL_PROJECTION_UNAVAILABLE_MESSAGE,
    });
  }

  /* -- applied stats ------------------------------------------------------ */
  // Sparse-safe: weights are renormalized over the stats the ship HAS, so an
  // absent stat is "not applicable", never a zero that drags the score down.
  const weights = SIDE_STAT_WEIGHTS[side];
  const stats: StatBlock | null = state.stats;
  let weighted = 0;
  let weightSum = 0;
  const strong: string[] = [];
  for (const [stat, weight] of Object.entries(weights) as [ShipStatCode, number][]) {
    const value = stats?.[stat];
    const reference = ctx.references[stat];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (reference === undefined || reference <= 0) continue;
    const fraction = Math.min(1, value / reference);
    weighted += weight * fraction;
    weightSum += weight;
    if (fraction >= 0.7) strong.push(stat.toUpperCase());
  }
  const appliedStatScore = weightSum > 0 ? clamp((weighted / weightSum) * 100) : 0;
  explanation.push(
    strong.length > 0
      ? `strong ${strong.sort().join("/")} profile for the ${side} fleet (stats at max limit break, NOT projected to level)`
      : `${side}-fleet stat profile scored from the max-limit-break stage's stats, NOT projected to level`,
  );

  /* -- loadout ------------------------------------------------------------ */
  const totalSlots = state.equipmentSlots.length;
  const equippedSlots = Math.min(input.equippedSlots, totalSlots);
  const loadoutScore = totalSlots > 0 ? clamp((equippedSlots / totalSlots) * 100) : 0;
  const loadoutSummary: AdvisorLoadoutSummary = {
    equippedSlots,
    totalSlots,
    enhancements: [...input.enhancements].sort((a, b) => b - a),
  };
  if (equippedSlots === 0) {
    warnings.push({
      code: "loadout-empty",
      message: "Nothing is equipped: every equipment slot is empty.",
    });
    explanation.push(`0/${totalSlots} equipment slots filled`);
  } else if (equippedSlots < totalSlots) {
    warnings.push({
      code: "loadout-incomplete",
      message: `${totalSlots - equippedSlots} equipment slot(s) are empty.`,
    });
    explanation.push(`${equippedSlots}/${totalSlots} equipment slots filled`);
  } else {
    explanation.push(`${equippedSlots}/${totalSlots} equipment slots filled`);
  }
  explanation.push("equipment is scored on READINESS only — v0 does not model equipment damage");

  /* -- skill effects ------------------------------------------------------ */
  // ONLY accepted inferred effects count. A deferred-known or unclassified
  // clause NEVER adds score — it only lowers confidence. Rewarding a ship for a
  // buff we could not read would be inventing an advantage.
  const skillLevelOf = (skillId: string): number | null =>
    dock?.skills.find((s) => s.skillId === skillId)?.level ?? null;

  let selfBuffRaw = 0;
  let supportBuffRaw = 0;
  let deferredClauses = 0;
  let unclassifiedClauses = 0;
  let coverageKnown = ctx.coverage !== null;

  const relevantStats = new Set(Object.keys(weights));

  for (const numericId of state.skillIds) {
    const skillId = String(numericId);
    const skill = ctx.getSkill(skillId);
    if (skill === null) continue;

    const row = ctx.coverage?.get(skillId);
    if (row !== undefined) {
      deferredClauses += row.deferred;
      unclassifiedClauses += row.unclassified;
    }

    for (const effect of skill.inferredEffects) {
      const magnitude = magnitudeOf(skill, effect.parameterIndex, skillLevelOf(skillId));
      if (magnitude <= 0) continue;

      if (effect.target.kind === "self") {
        // Only a buff to a stat this POSITION cares about is a reason to pick
        // the ship for this position.
        if (!relevantStats.has(effect.stat)) continue;
        selfBuffRaw += magnitude;
        explanation.push(
          `accepted self ${effect.stat.toUpperCase()} buff (${skill.name}, +${magnitude})`,
        );
      } else if (effect.target.kind === "fleet-all") {
        supportBuffRaw += magnitude;
        explanation.push(
          `accepted fleet-wide ${effect.stat.toUpperCase()} buff (${skill.name}, +${magnitude})`,
        );
      } else {
        // fleet-hull: it only helps if somebody it targets is (or could be) here.
        const targets: ReadonlySet<string> = new Set<string>(effect.target.hullTypes);
        const benefits = input.fleetHullCodes.some((h) => targets.has(h));
        const fleetEmpty = input.fleetHullCodes.length === 0;
        if (benefits) {
          supportBuffRaw += magnitude;
          explanation.push(
            `accepted ${[...targets].sort().join("/").toUpperCase()} fleet buff (${skill.name}, +${magnitude}) — the fleet has ships it helps`,
          );
        } else if (fleetEmpty) {
          // Potential, not proven. Counted at half, and said so.
          supportBuffRaw += magnitude / 2;
          explanation.push(
            `accepted ${[...targets].sort().join("/").toUpperCase()} fleet buff (${skill.name}) — no fleetmates yet, counted as potential`,
          );
        } else {
          explanation.push(
            `${[...targets].sort().join("/").toUpperCase()} fleet buff (${skill.name}) does not help this fleet's hulls — not scored`,
          );
        }
      }
    }
  }

  /* -- buffs this candidate RECEIVES from its fleetmates ------------------- */
  let receivedBuffRaw = 0;
  const ownHull = state.hullType.code;
  for (const skillId of input.fleetMemberSkillIds) {
    const skill = ctx.getSkill(skillId);
    if (skill === null) continue;
    for (const effect of skill.inferredEffects) {
      if (!relevantStats.has(effect.stat)) continue;
      const magnitude = magnitudeOf(skill, effect.parameterIndex, null);
      if (magnitude <= 0) continue;
      if (effect.target.kind === "fleet-all") {
        receivedBuffRaw += magnitude;
      } else if (
        effect.target.kind === "fleet-hull" &&
        (effect.target.hullTypes as readonly string[]).includes(ownHull)
      ) {
        receivedBuffRaw += magnitude;
      }
    }
  }
  if (receivedBuffRaw > 0) {
    explanation.push(
      `receives an accepted buff from a ship already in this fleet (+${round(receivedBuffRaw)})`,
    );
  }

  /* -- coverage confidence ------------------------------------------------ */
  // The ledger says how much of these skills we actually READ. It can only
  // LOWER confidence — it never adds score.
  let confidence: AdvisorConfidence;
  if (!coverageKnown) {
    confidence = "unknown";
    warnings.push({
      code: "skill-coverage-unknown",
      message:
        "The skill-effect coverage ledger is unavailable, so how much of this ship's skills we understand cannot be judged.",
    });
    explanation.push("skill coverage unknown — confidence cannot be judged");
  } else if (unclassifiedClauses > 0) {
    confidence = "low";
    warnings.push({
      code: "skill-effects-unclassified",
      message: `${unclassifiedClauses} skill clause(s) could not be classified at all. They add no score, and this is a LOW-CONFIDENCE recommendation.`,
    });
    explanation.push(
      `${unclassifiedClauses} unclassified skill clause(s) — no score added, confidence low`,
    );
  } else if (deferredClauses > 0) {
    confidence = "medium";
    warnings.push({
      code: "skill-effects-deferred",
      message: `${deferredClauses} recognized skill effect(s) are not extracted yet. They add no score, so this ship may be better than it scores.`,
    });
    explanation.push(
      `${deferredClauses} deferred-known skill effect(s) — no score added, confidence medium`,
    );
  } else {
    confidence = "high";
    explanation.push("every skill clause is accounted for — confidence high");
  }

  /* -- totals -------------------------------------------------------------- */
  const selfBuffScore = clamp(selfBuffRaw);
  const supportBuffScore = clamp(supportBuffRaw);
  const receivedBuffScore = clamp(receivedBuffRaw);

  const totalScore = round(
    clamp(
      appliedStatScore * TOTAL_WEIGHTS.appliedStat +
        levelScore * TOTAL_WEIGHTS.level +
        loadoutScore * TOTAL_WEIGHTS.loadout +
        selfBuffScore * TOTAL_WEIGHTS.selfBuff +
        supportBuffScore * TOTAL_WEIGHTS.supportBuff +
        receivedBuffScore * TOTAL_WEIGHTS.receivedBuff,
    ),
  );

  const scoreBreakdown: AdvisorScoreBreakdown = {
    // A gate, not a gradient — an incompatible ship never gets this far.
    compatibilityScore: 100,
    levelScore: round(levelScore),
    appliedStatScore: round(appliedStatScore),
    loadoutScore: round(loadoutScore),
    selfBuffScore: round(selfBuffScore),
    supportBuffScore: round(supportBuffScore),
    receivedBuffScore: round(receivedBuffScore),
    coverageConfidence: confidence,
    totalScore,
  };

  const candidate: AdvisorCandidate = {
    shipId: ship.id,
    name: state.name,
    hullType: state.hullType.code,
    formationSide: state.formationSide,
    level,
    retrofitMode: state.retrofitMode,
    limitBreakStage: state.limitBreakStage.code,
    appliedStats: state.stats,
    // Said out loud: these are the STAGE's stats. Nothing here is level-adjusted,
    // and `"level-projected"` is unreachable until a sourced formula exists.
    statBasis: isLevelProjectionAvailable() ? "level-projected" : "limit-break-stage",
    loadoutSummary,
    scoreBreakdown,
    totalScore,
    confidence,
    explanation,
    warnings,
  };
  return { ok: true, candidate };
}

/**
 * Is an ASSIGNED ship under-invested?
 *
 * Deliberately about INVESTMENT, not about the ship: a low score because a ship
 * is weak is not a problem the user can fix, but an empty slot or a low level
 * is. So this fires only on things the user can act on.
 */
export function underbuiltWarning(candidate: AdvisorCandidate): AdvisorWarning | null {
  const reasons: string[] = [];
  const { loadoutSummary, level } = candidate;
  if (loadoutSummary.equippedSlots < loadoutSummary.totalSlots) {
    reasons.push(
      `${loadoutSummary.totalSlots - loadoutSummary.equippedSlots} empty equipment slot(s)`,
    );
  }
  if (level !== null && level < 100) reasons.push(`level ${level}`);
  if (reasons.length === 0) return null;
  return {
    code: "underbuilt",
    message: `${candidate.name} looks underbuilt: ${reasons.join(", ")}.`,
  };
}
