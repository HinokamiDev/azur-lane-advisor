import type { FormationSide, StatBlock } from "../normalization/schemas.ts";
import type { RetrofitMode } from "../ship-state/applied.ts";

/**
 * Advisor v0 — a HEURISTIC, EXPLAINABLE fleet advisor.
 *
 * It is deliberately NOT an optimizer. It does not simulate damage, rank
 * equipment, or generate fleets. It reads the data layers that already exist and
 * says, in sentences a human can check, what looks worth improving.
 *
 * Every number it produces is a v0 heuristic, not a game rule. That is why the
 * score is broken into named parts rather than handed over as one opaque total:
 * a user who disagrees with a recommendation must be able to see WHICH part of
 * the reasoning they disagree with.
 */

/** How much of the ship's behaviour we actually understand. */
export type AdvisorConfidence = "high" | "medium" | "low" | "unknown";

export type AdvisorWarningCode =
  /** The Dock stores no limit-break / retrofit state, so v0 assumed one. */
  | "progression-assumed"
  /** The Dock has no level for this ship. */
  | "level-unknown"
  /** Applied state could not be derived — the ship is NOT recommended. */
  | "applied-state-failed"
  /** Some equipment slots are empty. */
  | "loadout-incomplete"
  /** No equipment at all. */
  | "loadout-empty"
  /** Skills carry recognized-but-unextracted effects. Lowers confidence only. */
  | "skill-effects-deferred"
  /** Skills carry clauses we could not classify at all. Lowers confidence only. */
  | "skill-effects-unclassified"
  /** The coverage ledger is not available, so confidence cannot be judged. */
  | "skill-coverage-unknown"
  /** An assigned ship looks under-invested relative to what the Dock says. */
  | "underbuilt"
  /** A stored fleet member no longer resolves. */
  | "fleet-member-unresolved"
  /** The fleet has empty positions. */
  | "fleet-incomplete";

export interface AdvisorWarning {
  readonly code: AdvisorWarningCode;
  readonly message: string;
}

/**
 * The score, in visible parts. Each is 0..100.
 *
 * `compatibilityScore` is a GATE, not a gradient: an incompatible ship is never
 * recommended at all, so every candidate that reaches a breakdown scores 100.
 * It is kept in the breakdown so the reasoning is complete rather than implied.
 */
export interface AdvisorScoreBreakdown {
  readonly compatibilityScore: number;
  readonly levelScore: number;
  readonly appliedStatScore: number;
  readonly loadoutScore: number;
  readonly selfBuffScore: number;
  readonly supportBuffScore: number;
  readonly receivedBuffScore: number;
  /** Not a score — the confidence that the parts above are the whole story. */
  readonly coverageConfidence: AdvisorConfidence;
  /** The weighted total of the numeric parts above. Never NaN. */
  readonly totalScore: number;
}

export interface AdvisorLoadoutSummary {
  readonly equippedSlots: number;
  readonly totalSlots: number;
  /** Enhancement levels of the equipped copies, in slot order. */
  readonly enhancements: readonly number[];
}

export interface AdvisorCandidate {
  readonly shipId: string;
  readonly name: string;
  readonly hullType: string;
  readonly formationSide: FormationSide;
  /** From the Dock. Null when the user has not recorded it. */
  readonly level: number | null;
  /** What Applied Ship State was asked for. v0 always assumes these. */
  readonly retrofitMode: RetrofitMode;
  readonly limitBreakStage: string;
  /** The stats the score was actually computed from. SPARSE — never NaN. */
  readonly appliedStats: StatBlock | null;
  readonly loadoutSummary: AdvisorLoadoutSummary;
  readonly scoreBreakdown: AdvisorScoreBreakdown;
  readonly totalScore: number;
  readonly confidence: AdvisorConfidence;
  /** Why this candidate appears, in plain sentences. Never empty. */
  readonly explanation: readonly string[];
  readonly warnings: readonly AdvisorWarning[];
}

export interface AdvisorPositionAnalysis {
  readonly positionId: string;
  readonly side: "main" | "vanguard";
  readonly isFlagship: boolean;
  /** The ship standing here now, analyzed. Null when the position is empty. */
  readonly assigned: AdvisorCandidate | null;
  /**
   * Recommendations. For an EMPTY position: the top 5 compatible Dock ships.
   * For an OCCUPIED one: up to 3 higher-scoring alternatives.
   *
   * Ships already standing elsewhere in this fleet are excluded — the advisor
   * never recommends a ship the fleet cannot actually use.
   */
  readonly candidates: readonly AdvisorCandidate[];
  readonly warnings: readonly AdvisorWarning[];
}

export interface AdvisorFleetAnalysis {
  readonly fleetId: string;
  readonly name: string;
  readonly status: string;
  readonly filledPositions: number;
  readonly missingPositions: readonly string[];
  readonly unresolvedMembers: readonly string[];
  readonly positionAnalyses: readonly AdvisorPositionAnalysis[];
  readonly fleetWarnings: readonly AdvisorWarning[];
  /** The assumptions v0 made, stated once for the whole fleet. */
  readonly assumptions: readonly string[];
}
