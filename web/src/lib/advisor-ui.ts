import type {
  ApiAdvisorCandidate,
  ApiAdvisorConfidence,
  ApiAdvisorFleet,
  ApiAdvisorPosition,
  ApiAdvisorScoreBreakdown,
} from "../../../src/web-api/schemas.ts";

/**
 * Pure display logic for the Advisor view.
 *
 * Kept out of the component so it can be tested without a DOM, which is how the
 * rest of this app is tested.
 */

export const CONFIDENCE_LABEL: Readonly<Record<ApiAdvisorConfidence, string>> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
  unknown: "Confidence unknown",
};

/**
 * Never "best". The advisor is a v0 heuristic, and the wording has to keep
 * saying so — a user who reads "best" will stop checking the reasoning.
 */
export function candidateHeading(candidate: ApiAdvisorCandidate, isAlternative: boolean): string {
  return isAlternative
    ? `Higher-scoring candidate: ${candidate.name}`
    : `Recommended candidate: ${candidate.name}`;
}

export function positionLabel(position: ApiAdvisorPosition): string {
  const base = position.positionId
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  return position.isFlagship ? `${base} (flagship)` : base;
}

/** The named parts of the score, in a stable display order. */
export function scoreRows(
  breakdown: ApiAdvisorScoreBreakdown,
): readonly { readonly label: string; readonly value: number }[] {
  return [
    { label: "Applied stats", value: breakdown.appliedStatScore },
    { label: "Level", value: breakdown.levelScore },
    { label: "Loadout readiness", value: breakdown.loadoutScore },
    { label: "Self buffs", value: breakdown.selfBuffScore },
    { label: "Support buffs", value: breakdown.supportBuffScore },
    { label: "Received buffs", value: breakdown.receivedBuffScore },
    { label: "Compatibility", value: breakdown.compatibilityScore },
  ];
}

export function loadoutLabel(candidate: ApiAdvisorCandidate): string {
  const { equippedSlots, totalSlots } = candidate.loadoutSummary;
  return `${equippedSlots}/${totalSlots} slots equipped`;
}

/** A one-line summary for a fleet card. */
export function fleetSummaryLine(fleet: ApiAdvisorFleet): string {
  const missing = fleet.missingPositions.length;
  if (missing === 0) return `All ${fleet.filledPositions} positions filled`;
  return `${fleet.filledPositions}/6 positions filled — ${missing} need a ship`;
}

/** The positions that still need a candidate, in deployment order. */
export function emptyPositions(fleet: ApiAdvisorFleet): readonly ApiAdvisorPosition[] {
  return fleet.positionAnalyses.filter((p) => p.assigned === null);
}

/** Assigned ships the advisor flagged as under-invested. */
export function underbuiltPositions(fleet: ApiAdvisorFleet): readonly ApiAdvisorPosition[] {
  return fleet.positionAnalyses.filter(
    (p) => p.assigned !== null && p.warnings.some((w) => w.code === "underbuilt"),
  );
}
