import {
  MAX_FLEET_NAME_LENGTH,
  type ApiFleetCandidates,
  type ApiFleetDetail,
  type ApiFleetShip,
  type ApiFleetSlot,
  type ApiFleetStatus,
  type ApiFleetStatusCode,
  type ApiUnresolvedFleetMember,
} from "../../../src/web-api/schemas.ts";
import { searchItems, type Searchable } from "./search.ts";

/**
 * Pure presentation logic for the Fleets view.
 *
 * Deliberately holds NO rules: eligibility, ordering, status and rejection
 * reasons all arrive from the API already decided. Everything here is display
 * shaping, so it can be tested without a DOM.
 */

/** Human labels for the server's structural status. Never a quality judgement. */
const STATUS_LABELS: Readonly<Record<ApiFleetStatusCode, string>> = {
  empty: "Empty",
  incomplete: "Incomplete",
  complete: "Complete",
  "needs-attention": "Needs attention",
};

export function statusLabel(code: ApiFleetStatusCode): string {
  return STATUS_LABELS[code];
}

/** e.g. "4/6". */
export function filledLabel(status: ApiFleetStatus): string {
  return `${status.filledPositions}/${status.filledPositions + status.emptyPositions}`;
}

/**
 * The two groups of a surface fleet, in the API's own order.
 *
 * The grouping is read off each slot's `side` — it is never re-derived from the
 * position id or its index, so if the server ever reorders the canonical
 * positions the UI follows without a change here.
 */
export interface PositionGroup {
  readonly title: string;
  readonly side: "main" | "vanguard";
  readonly slots: readonly ApiFleetSlot[];
}

export function positionGroups(slots: readonly ApiFleetSlot[]): PositionGroup[] {
  const groups: PositionGroup[] = [
    { title: "Main Fleet", side: "main", slots: slots.filter((s) => s.position.side === "main") },
    {
      title: "Vanguard",
      side: "vanguard",
      slots: slots.filter((s) => s.position.side === "vanguard"),
    },
  ];
  return groups.filter((g) => g.slots.length > 0);
}

/**
 * Short label for a position within its group: "Main 1", "Flagship", "Lead"…
 *
 * Derived from the server's own label by dropping the group prefix it already
 * carries ("Main — Flagship" -> "Flagship"), so the two never disagree.
 */
export function shortPositionLabel(label: string): string {
  const parts = label.split("—");
  return (parts.length > 1 ? parts[parts.length - 1]! : label).trim();
}

/* ---------------------------------------------------------------------------
 * Candidate picker.
 * ------------------------------------------------------------------------- */

/**
 * Aliases are not part of the fleet API — they come from the public ship catalog
 * the Ships tab already loads. When the catalog is unavailable the picker still
 * searches by name and canonical id; it simply has no aliases to match.
 */
export type AliasLookup = (shipId: string) => readonly string[];

const NO_ALIASES: AliasLookup = () => [];

function searchable(ship: ApiFleetShip, aliases: AliasLookup): Searchable {
  return {
    id: ship.shipId,
    name: ship.name ?? ship.shipId,
    aliases: aliases(ship.shipId),
  };
}

/**
 * Filter the API's COMPATIBLE candidates by name / alias / canonical id, reusing
 * the catalog's whitespace-insensitive matching verbatim ("BEL   fast" finds
 * Belfast).
 *
 * The API's ordering (level desc, then name, then id) is preserved — filtering
 * never reorders.
 */
export function searchCandidates(
  candidates: readonly ApiFleetShip[],
  query: string,
  aliases: AliasLookup = NO_ALIASES,
): ApiFleetShip[] {
  const matched = searchItems(
    candidates.map((c) => ({ ...searchable(c, aliases), ship: c })),
    query,
  );
  return matched.map((m) => m.ship);
}

/**
 * Concise, factual lines about who was NOT offered. Incompatible ships are never
 * shown as selectable, so the user is told they exist and why the count differs.
 */
export function excludedSummary(candidates: ApiFleetCandidates): string[] {
  const lines: string[] = [];
  const used = candidates.alreadyUsed.length;
  const bad = candidates.incompatible.length;

  if (used > 0) {
    lines.push(`${used} ${used === 1 ? "ship" : "ships"} already used in this fleet`);
  }
  if (bad > 0) {
    lines.push(
      `${bad} Dock ${bad === 1 ? "ship" : "ships"} incompatible with this position`,
    );
  }
  return lines;
}

/* ---------------------------------------------------------------------------
 * Needs attention.
 * ------------------------------------------------------------------------- */

export interface UnresolvedLine {
  readonly positionId: string;
  readonly shipId: string;
  /** The server's structured codes, shown as-is. Never repaired or hidden. */
  readonly reasons: string;
}

export function unresolvedLines(
  unresolved: readonly ApiUnresolvedFleetMember[],
): UnresolvedLine[] {
  return unresolved.map((u) => ({
    positionId: u.positionId,
    shipId: u.shipId,
    reasons: u.problems.length > 0 ? u.problems.join(", ") : "unknown",
  }));
}

export function needsAttention(fleet: ApiFleetDetail): boolean {
  return fleet.unresolved.length > 0;
}

/* ---------------------------------------------------------------------------
 * Rename.
 * ------------------------------------------------------------------------- */

/**
 * Client-side pre-check only, so an obviously bad name never costs a round trip.
 * The SERVER remains the authority — its rejection is what the UI displays.
 */
export function validateFleetNameInput(value: string): { ok: true; name: string } | {
  ok: false;
  message: string;
} {
  const trimmed = value.trim();
  if (trimmed === "") return { ok: false, message: "A fleet name cannot be empty." };
  if (trimmed.length > MAX_FLEET_NAME_LENGTH) {
    return {
      ok: false,
      message: `A fleet name may be at most ${MAX_FLEET_NAME_LENGTH} characters.`,
    };
  }
  return { ok: true, name: trimmed };
}

/**
 * Which fleet to select after deleting one: the next in the list, else the
 * previous, else none (the empty state).
 */
export function selectionAfterDelete(
  fleetIds: readonly string[],
  deletedId: string,
): string | null {
  const remaining = fleetIds.filter((id) => id !== deletedId);
  if (remaining.length === 0) return null;
  const index = fleetIds.indexOf(deletedId);
  return remaining[Math.min(index, remaining.length - 1)] ?? null;
}
