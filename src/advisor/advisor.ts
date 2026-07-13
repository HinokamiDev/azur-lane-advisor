import type { AccountDocument, DockShip, SavedFleet } from "../account/schemas.ts";
import type { MasterData } from "../account/master.ts";
import {
  evaluatePlacement,
  SURFACE_POSITIONS,
  type FleetPosition,
} from "../fleet/formation.ts";
import { shipAtAppliedState } from "../ship-state/applied.ts";
import { LEVEL_PROJECTION_UNAVAILABLE_MESSAGE } from "../normalization/level-formula.ts";
import {
  ASSUMED_LIMIT_BREAK_STAGE,
  ASSUMED_RETROFIT_MODE,
  buildCoverageIndex,
  buildStatReferences,
  evaluateCandidate,
  PROGRESSION_ASSUMPTION,
  underbuiltWarning,
  type AdvisorContext,
} from "./scoring.ts";
import type {
  AdvisorCandidate,
  AdvisorFleetAnalysis,
  AdvisorPositionAnalysis,
  AdvisorWarning,
} from "./types.ts";

/**
 * Advisor v0 — read-only fleet analysis.
 *
 * Every function here is PURE over an already-loaded `AccountDocument`. Nothing
 * can write: the advisor never receives a service it could mutate the account
 * with, which is a stronger guarantee than a promise not to.
 *
 * It reads progression-sensitive facts ONLY through `shipAtAppliedState()`. The
 * ship's top-level `baseStats` / `skillIds` / `equipmentSlots` are a legacy
 * compatibility view with a mixed limit-break basis, and scoring off them would
 * score a ship that does not exist.
 */

/**
 * How many RUNNERS-UP to offer, beyond the single primary recommendation.
 * Empty positions get more: there is more to say about a slot with nobody in it.
 */
const ALTERNATIVES_FOR_EMPTY = 4;
const ALTERNATIVES_FOR_OCCUPIED = 3;

export function advisorContext(master: MasterData): AdvisorContext {
  return {
    references: buildStatReferences(master.allShipRecords()),
    getSkill: (id) => master.getSkillRecord(id),
    coverage: buildCoverageIndex(master.skillCoverage()),
    hulls: master.hullTypes(),
  };
}

/** The skills a ship ACTUALLY has, at the applied state v0 assumes. */
function appliedSkillIds(shipId: string, master: MasterData, ctx: AdvisorContext): string[] {
  const record = master.getShipRecord(shipId);
  if (record === null) return [];
  const applied = shipAtAppliedState(record, {
    limitBreakStage: ASSUMED_LIMIT_BREAK_STAGE,
    retrofitMode: ASSUMED_RETROFIT_MODE,
    hulls: ctx.hulls,
  });
  return applied.ok ? applied.state.skillIds.map(String) : [];
}

function equippedSlotsOf(doc: AccountDocument, shipId: string): number {
  return doc.assignments.filter((a) => a.shipId === shipId).length;
}

/** Enhancement levels of the copies equipped on this ship. */
function enhancementsOf(doc: AccountDocument, shipId: string): number[] {
  const copyIds = new Set(
    doc.assignments.filter((a) => a.shipId === shipId).map((a) => a.copyId),
  );
  return doc.equipment.filter((c) => copyIds.has(c.copyId)).map((c) => c.enhancement);
}

export function analyzeFleet(
  doc: AccountDocument,
  master: MasterData,
  fleet: SavedFleet,
  ctx: AdvisorContext,
): AdvisorFleetAnalysis {
  const dockById = new Map<string, DockShip>(doc.ships.map((s) => [s.shipId, s]));
  const fleetWarnings: AdvisorWarning[] = [];

  // Who is actually standing in this fleet right now.
  const assignedByPosition = new Map<string, string>();
  const unresolvedMembers: string[] = [];
  for (const member of fleet.members) {
    const inMaster = master.getShipRecord(member.shipId) !== null;
    const inDock = dockById.has(member.shipId);
    const knownPosition = SURFACE_POSITIONS.some((p) => p.positionId === member.positionId);
    if (!inMaster || !inDock || !knownPosition) {
      // PRESERVED and reported. A stored member that no longer resolves is the
      // user's record of intent, and the advisor must not quietly ignore it.
      unresolvedMembers.push(member.shipId);
      fleetWarnings.push({
        code: "fleet-member-unresolved",
        message: `A stored member (ship ${member.shipId}, position ${member.positionId}) no longer resolves and was skipped.`,
      });
      continue;
    }
    assignedByPosition.set(member.positionId, member.shipId);
  }
  const shipsInFleet = new Set(assignedByPosition.values());

  const missingPositions: string[] = [];

  /**
   * Pass 1 — score every position independently.
   *
   * The full ranked candidate list is kept, unfiltered: WHICH ship each position
   * finally recommends is a fleet-wide decision, and it cannot be made one
   * position at a time.
   */
  interface Scored {
    readonly position: FleetPosition;
    readonly assigned: AdvisorCandidate | null;
    readonly ranked: readonly AdvisorCandidate[];
    readonly warnings: AdvisorWarning[];
  }
  const scored: Scored[] = [];

  for (const position of SURFACE_POSITIONS) {
    const side = position.side;
    const assignedShipId = assignedByPosition.get(position.positionId) ?? null;
    const warnings: AdvisorWarning[] = [];

    // Context the buffs are judged against: who ELSE is in this fleet.
    const others = [...shipsInFleet].filter((id) => id !== assignedShipId);
    const fleetHullCodes = others
      .map((id) => master.getShip(id)?.hullType)
      .filter((h): h is string => h !== undefined);
    const fleetMemberSkillIds = others.flatMap((id) => appliedSkillIds(id, master, ctx));

    /* -- the ship standing here now ------------------------------------- */
    let assigned: AdvisorCandidate | null = null;
    if (assignedShipId !== null) {
      const record = master.getShipRecord(assignedShipId);
      const dock = dockById.get(assignedShipId) ?? null;
      if (record !== null) {
        const result = evaluateCandidate(
          {
            ship: record,
            dock,
            side,
            equippedSlots: equippedSlotsOf(doc, assignedShipId),
            enhancements: enhancementsOf(doc, assignedShipId),
            fleetHullCodes,
            fleetMemberSkillIds,
          },
          ctx,
        );
        if (result.ok) {
          assigned = result.candidate;
          const underbuilt = underbuiltWarning(result.candidate);
          if (underbuilt !== null) warnings.push(underbuilt);
        } else {
          warnings.push(result.failure.warning);
        }
      }
    } else {
      missingPositions.push(position.positionId);
      warnings.push({
        code: "fleet-incomplete",
        message: `${position.positionId} is empty.`,
      });
    }

    /* -- candidates ------------------------------------------------------ */
    const ranked = rankCandidates({
      doc,
      master,
      ctx,
      position,
      // A ship already standing anywhere in this fleet is never offered — the
      // fleet could not actually use it. The ship assigned HERE is excluded too:
      // it is already analyzed above, as the incumbent.
      excluded: shipsInFleet,
      // For an occupied position, only a HIGHER-scoring ship is worth showing.
      minimumScore: assigned?.totalScore ?? null,
      fleetHullCodes,
      fleetMemberSkillIds,
    });

    scored.push({ position, assigned, ranked, warnings });
  }

  /**
   * Pass 2 — hand out the PRIMARY recommendations, greedily, in canonical
   * position order.
   *
   * A ship is a physical thing: it can stand in exactly one slot. Ranking each
   * position on its own recommended the same strong ship into every empty slot,
   * which read as five recommendations but was really one — and following all of
   * them was impossible. A primary is therefore CLAIMED, and no other position
   * may claim it.
   *
   * Greedy, not optimal: the first empty position takes the best ship available,
   * the next takes the best of what is left. A better global assignment may
   * exist. Searching for it is an optimizer, which this is deliberately not.
   */
  const claimed = new Map<string, string>(); // shipId -> positionId that took it
  for (const entry of scored) {
    if (entry.assigned !== null) continue; // a filled position claims nothing
    const primary = entry.ranked.find((c) => !claimed.has(c.shipId));
    if (primary !== undefined) claimed.set(primary.shipId, entry.position.positionId);
  }

  /**
   * Pass 3 — alternatives.
   *
   * They exclude EVERY position's primary, so an alternative can never quietly
   * point at a ship the user has already been told to put somewhere else. They
   * may repeat across positions: the same runner-up genuinely does suit two
   * slots, and saying so is more useful than hiding it.
   */
  const positionAnalyses: AdvisorPositionAnalysis[] = scored.map((entry) => {
    const primaryHere = entry.ranked.find(
      (c) => claimed.get(c.shipId) === entry.position.positionId,
    );
    const primaryCandidate = entry.assigned === null ? (primaryHere ?? null) : null;

    const alternativeCandidates = entry.ranked
      .filter((c) => !claimed.has(c.shipId))
      .slice(0, entry.assigned === null ? ALTERNATIVES_FOR_EMPTY : ALTERNATIVES_FOR_OCCUPIED);

    return {
      positionId: entry.position.positionId,
      side: entry.position.side,
      isFlagship: entry.position.isFlagship,
      assigned: entry.assigned,
      primaryCandidate,
      alternativeCandidates,
      warnings: entry.warnings,
    };
  });

  const filledPositions = assignedByPosition.size;
  if (missingPositions.length > 0) {
    fleetWarnings.push({
      code: "fleet-incomplete",
      message: `${missingPositions.length} of ${SURFACE_POSITIONS.length} positions are empty.`,
    });
  }

  return {
    fleetId: fleet.fleetId,
    name: fleet.name,
    status:
      filledPositions === 0
        ? "empty"
        : filledPositions === SURFACE_POSITIONS.length
          ? "complete"
          : "incomplete",
    filledPositions,
    missingPositions,
    unresolvedMembers,
    positionAnalyses,
    fleetWarnings,
    assumptions: [
      PROGRESSION_ASSUMPTION,
      LEVEL_PROJECTION_UNAVAILABLE_MESSAGE,
      "Each position's primary recommendation is a DIFFERENT ship: a ship can only stand in one slot. They are picked greedily in position order, which is not a search for the best overall fleet.",
      "Equipment is scored on READINESS (how many slots are filled), not on what the equipment does. Advisor v0 does not model equipment damage.",
      "Only ACCEPTED inferred skill effects add score. Deferred or unclassified effects lower confidence and add nothing — a ship may be better than it scores.",
    ],
  };
}

interface RankInput {
  readonly doc: AccountDocument;
  readonly master: MasterData;
  readonly ctx: AdvisorContext;
  readonly position: FleetPosition;
  readonly excluded: ReadonlySet<string>;
  readonly minimumScore: number | null;
  readonly fleetHullCodes: readonly string[];
  readonly fleetMemberSkillIds: readonly string[];
}

function rankCandidates(input: RankInput): AdvisorCandidate[] {
  const { doc, master, ctx, position } = input;
  const scored: AdvisorCandidate[] = [];

  for (const dock of doc.ships) {
    if (input.excluded.has(dock.shipId)) continue;

    const view = master.getShip(dock.shipId);
    const record = master.getShipRecord(dock.shipId);
    if (view === null || record === null) continue;

    // The formation domain is the ONE authority on whether a ship may stand
    // here. An incompatible ship is never recommended — not ranked low, not
    // shown with a caveat. It simply cannot go there.
    if (!evaluatePlacement({ ship: view, position }).ok) continue;

    const result = evaluateCandidate(
      {
        ship: record,
        dock,
        side: position.side,
        equippedSlots: equippedSlotsOf(doc, dock.shipId),
        enhancements: enhancementsOf(doc, dock.shipId),
        fleetHullCodes: input.fleetHullCodes,
        fleetMemberSkillIds: input.fleetMemberSkillIds,
      },
      ctx,
    );
    // A ship whose applied state cannot be derived is not recommended.
    if (!result.ok) continue;
    scored.push(result.candidate);
  }

  // Deterministic: score first, then ship id, so equal scores never reorder — and
  // so the greedy claim order above is stable run to run.
  return scored
    .filter((c) => input.minimumScore === null || c.totalScore > input.minimumScore)
    .sort((a, b) => b.totalScore - a.totalScore || a.shipId.localeCompare(b.shipId));
}

export function analyzeFleets(
  doc: AccountDocument,
  master: MasterData,
): AdvisorFleetAnalysis[] {
  const ctx = advisorContext(master);
  return doc.fleets.map((fleet) => analyzeFleet(doc, master, fleet, ctx));
}

export function analyzeOneFleet(
  doc: AccountDocument,
  master: MasterData,
  fleetId: string,
): AdvisorFleetAnalysis | null {
  const fleet = doc.fleets.find((f) => f.fleetId === fleetId);
  if (fleet === undefined) return null;
  return analyzeFleet(doc, master, fleet, advisorContext(master));
}
