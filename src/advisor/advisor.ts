import type { AccountDocument, DockShip, SavedFleet } from "../account/schemas.ts";
import type { MasterData } from "../account/master.ts";
import {
  evaluatePlacement,
  SURFACE_POSITIONS,
  type FleetPosition,
} from "../fleet/formation.ts";
import { shipAtAppliedState } from "../ship-state/applied.ts";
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

/** How many candidates to offer. Empty positions get more: there is more to say. */
const CANDIDATES_FOR_EMPTY = 5;
const CANDIDATES_FOR_OCCUPIED = 3;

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

  const positionAnalyses: AdvisorPositionAnalysis[] = [];
  const missingPositions: string[] = [];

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
    const candidates = rankCandidates({
      doc,
      master,
      ctx,
      position,
      // A ship already standing anywhere in this fleet is never offered — the
      // fleet could not actually use it. The ship assigned HERE is excluded too:
      // it is already analyzed above, as the incumbent.
      excluded: shipsInFleet,
      limit: assigned === null ? CANDIDATES_FOR_EMPTY : CANDIDATES_FOR_OCCUPIED,
      // For an occupied position, only a HIGHER-scoring ship is worth showing.
      minimumScore: assigned?.totalScore ?? null,
      fleetHullCodes,
      fleetMemberSkillIds,
    });

    positionAnalyses.push({
      positionId: position.positionId,
      side,
      isFlagship: position.isFlagship,
      assigned,
      candidates,
      warnings,
    });
  }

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
  readonly limit: number;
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

  const ranked = scored
    .filter((c) => input.minimumScore === null || c.totalScore > input.minimumScore)
    // Deterministic: score first, then ship id, so equal scores never reorder.
    .sort((a, b) => b.totalScore - a.totalScore || a.shipId.localeCompare(b.shipId));

  return ranked.slice(0, input.limit);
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
