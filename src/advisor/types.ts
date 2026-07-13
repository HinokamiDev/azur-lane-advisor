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
  /**
   * Stats are the selected limit-break stage's, NOT projected to the ship's
   * level. The growth coefficients exist locally; the formula does not.
   */
  | "level-stat-projection-unavailable"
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
  /**
   * The stats the score was actually computed from. SPARSE — never NaN.
   *
   * These are the SELECTED LIMIT-BREAK STAGE's stats. They are NOT projected to
   * `level`: see `statBasis`.
   */
  readonly appliedStats: StatBlock | null;
  /**
   * What `appliedStats` actually is, said out loud so no consumer can mistake it
   * for a level-adjusted block.
   *
   * `"limit-break-stage"` — the stage's own stats, un-projected.
   * `"level-projected"`  — reserved; only reachable once a SOURCED level formula
   *                        exists. Nothing produces it today.
   */
  readonly statBasis: "limit-break-stage" | "level-projected";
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
   * THE recommendation for this position, and it is GLOBALLY UNIQUE within the
   * fleet analysis: no ship is the primary recommendation for two positions.
   *
   * Null when the position is filled, or when no compatible ship is left.
   *
   * Greedy, in canonical position order — NOT an optimizer. The first position
   * takes the best ship available to it, the next takes the best of what remains,
   * and so on. A globally better assignment may exist; finding it is a search
   * this task deliberately does not do.
   */
  readonly primaryCandidate: AdvisorCandidate | null;
  /**
   * Runners-up for this position. They never collide with ANY position's primary
   * recommendation, so a user can act on a primary without an alternative
   * silently pointing at the same ship.
   *
   * They MAY repeat across positions — the same ship can be a sensible runner-up
   * in two slots, and saying so is more useful than hiding it.
   *
   * For an OCCUPIED position these are the higher-scoring ships that could
   * replace the incumbent.
   */
  readonly alternativeCandidates: readonly AdvisorCandidate[];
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
