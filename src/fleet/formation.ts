import { FormationSide } from "../normalization/schemas.ts";

/**
 * Surface fleet formation rules.
 *
 * This module is the single authority on WHERE a ship may stand. It is pure:
 * no I/O, no account state, no storage, no scoring, no recommendations. It
 * knows nothing about Docks, ownership, duplicates, or which positions are
 * already taken — those are fleet-instance concerns and belong to the layer
 * that persists fleets.
 *
 * Eligibility is NOT inferred from the hull code and NOT from game knowledge.
 * It comes from master `ship.formationSide`, which normalization reads from the
 * game's own `team_type` in `EN/ShareCfg/ship_data_by_type.json` (keyed by hull
 * type id). See `src/normalization/schemas.ts`.
 */

export type { FormationSide };

/** The two sides a SURFACE fleet has. Submarines form their own fleet. */
export type SurfaceSide = "main" | "vanguard";

/**
 * Stable, machine-readable position identities.
 *
 * Order is the deployment order used everywhere: the three main-fleet positions
 * first, then the three vanguard positions. The flagship sits in the middle of
 * the main fleet, which is where the game places it.
 *
 * These are STORED ids. Display text is derived separately (`positionLabel`) so
 * a label change can never invalidate a saved fleet.
 */
export const FLEET_POSITION_IDS = [
  "main-wing-1",
  "main-flagship",
  "main-wing-2",
  "vanguard-lead",
  "vanguard-middle",
  "vanguard-rear",
] as const;
export type FleetPositionId = (typeof FLEET_POSITION_IDS)[number];

export interface FleetPosition {
  readonly positionId: FleetPositionId;
  /** Deterministic 1-based deployment order. Unique across all positions. */
  readonly order: number;
  /** The formation side a ship MUST have to stand here. */
  readonly side: SurfaceSide;
  /**
   * Exactly one position is the flagship.
   *
   * The flagship carries no extra eligibility rule: no source data gives the
   * flagship slot its own `team_type` or restriction, so it follows ordinary
   * main-fleet eligibility. Flagship-specific behaviour (skill effects, fleet
   * rules) is deliberately NOT modelled here.
   */
  readonly isFlagship: boolean;
}

/** The canonical six positions of a normal surface fleet, in deployment order. */
export const SURFACE_POSITIONS: readonly FleetPosition[] = Object.freeze([
  { positionId: "main-wing-1", order: 1, side: "main", isFlagship: false },
  { positionId: "main-flagship", order: 2, side: "main", isFlagship: true },
  { positionId: "main-wing-2", order: 3, side: "main", isFlagship: false },
  { positionId: "vanguard-lead", order: 4, side: "vanguard", isFlagship: false },
  { positionId: "vanguard-middle", order: 5, side: "vanguard", isFlagship: false },
  { positionId: "vanguard-rear", order: 6, side: "vanguard", isFlagship: false },
] as const satisfies readonly FleetPosition[]);

const POSITIONS_BY_ID = new Map<string, FleetPosition>(
  SURFACE_POSITIONS.map((p) => [p.positionId, p]),
);

/** Null when the id is not one of the canonical positions. Never throws. */
export function getSurfacePosition(positionId: string): FleetPosition | null {
  return POSITIONS_BY_ID.get(positionId) ?? null;
}

/** The single flagship position. */
export function flagshipPosition(): FleetPosition {
  // Guaranteed by `SURFACE_POSITIONS`; asserted by the formation tests.
  return SURFACE_POSITIONS.find((p) => p.isFlagship)!;
}

/**
 * Display text, derived from the canonical id — never stored alongside it.
 * Kept deliberately separate so a saved fleet holds ids only.
 */
export function positionLabel(positionId: FleetPositionId): string {
  switch (positionId) {
    case "main-wing-1":
      return "Main — Left";
    case "main-flagship":
      return "Main — Flagship";
    case "main-wing-2":
      return "Main — Right";
    case "vanguard-lead":
      return "Vanguard — Lead";
    case "vanguard-middle":
      return "Vanguard — Middle";
    case "vanguard-rear":
      return "Vanguard — Rear";
  }
}

/* -------------------------------------------------------------------------
 * Can this ship stand in this position?
 * ---------------------------------------------------------------------- */

/**
 * Why a ship cannot occupy a position.
 *
 * Structured, never collapsed to a bare `false` — the UI and API both need to
 * say WHY. Deliberately absent: Dock ownership, duplicate-ship rules, and
 * occupied-position rules. Those depend on a fleet INSTANCE, which this module
 * does not model.
 */
export type PlacementReasonCode =
  | "ship-not-found"
  | "position-not-found"
  | "main-fleet-required"
  | "vanguard-required"
  | "submarine-not-supported"
  | "formation-side-unsupported"
  | "formation-side-unknown";

export interface PlacementIssue {
  readonly reason: PlacementReasonCode;
  /** Human-readable, resolved from CURRENT master data. Never stored. */
  readonly detail: string;
}

export interface PlacementResult {
  readonly ok: boolean;
  readonly reasons: readonly PlacementIssue[];
  /**
   * The ship's resolved formation side, or null when it could not be resolved
   * at all (unknown ship, or a side value master data does not define).
   */
  readonly side: FormationSide | null;
}

/**
 * The minimum a ship must expose to be placed. `MasterShipView` satisfies this
 * structurally, so the account layer can pass one straight in without this
 * module having to depend on it.
 */
export interface PlacementShip {
  readonly id: string;
  readonly name: string;
  /**
   * Typed as a plain string ON PURPOSE. Master data is validated, but a value
   * reaching this boundary from a stored fleet or an API payload may not be —
   * an unrecognised side must produce `formation-side-unknown`, not a crash.
   */
  readonly formationSide: string;
}

export interface PlacementContext {
  /** Null when the ship id is not in current master data. */
  readonly ship: PlacementShip | null;
  /** Null when the position id is not one of the canonical six. */
  readonly position: FleetPosition | null;
}

const SIDE_LABEL: Readonly<Record<SurfaceSide, string>> = {
  main: "main fleet",
  vanguard: "vanguard",
};

/**
 * The single authority on "may this ship stand in this position?".
 *
 * Pure. Every rule below reduces to the ship's own `formationSide` (the game's
 * `team_type`) versus the position's required side.
 */
export function evaluatePlacement(ctx: PlacementContext): PlacementResult {
  if (ctx.ship === null) {
    return {
      ok: false,
      reasons: [{ reason: "ship-not-found", detail: "This ship is not in current master data." }],
      side: null,
    };
  }
  if (ctx.position === null) {
    return {
      ok: false,
      reasons: [
        { reason: "position-not-found", detail: "That is not a surface fleet position." },
      ],
      side: null,
    };
  }

  const ship = ctx.ship;
  const position = ctx.position;

  const parsed = FormationSide.safeParse(ship.formationSide);
  if (!parsed.success) {
    // A side master data does not define. Never guessed into a real side.
    return {
      ok: false,
      reasons: [
        {
          reason: "formation-side-unknown",
          detail: `${ship.name} has an unrecognised formation side (${ship.formationSide}).`,
        },
      ],
      side: null,
    };
  }
  const side = parsed.data;

  if (side === "submarine") {
    return {
      ok: false,
      reasons: [
        {
          reason: "submarine-not-supported",
          detail: `${ship.name} is a submarine and deploys in a submarine fleet, not a surface one.`,
        },
      ],
      side,
    };
  }

  if (side === "unsupported") {
    return {
      ok: false,
      reasons: [
        {
          reason: "formation-side-unsupported",
          detail: `${ship.name}'s hull has no fleet side in master data, so it cannot be placed.`,
        },
      ],
      side,
    };
  }

  // `side` is now exactly a SurfaceSide, and matching it against the position's
  // required side is the whole rule.
  if (side !== position.side) {
    const reason: PlacementReasonCode =
      position.side === "main" ? "main-fleet-required" : "vanguard-required";
    return {
      ok: false,
      reasons: [
        {
          reason,
          detail: `${positionLabel(position.positionId)} takes a ${SIDE_LABEL[position.side]} ship; ${ship.name} is a ${SIDE_LABEL[side]} ship.`,
        },
      ],
      side,
    };
  }

  return { ok: true, reasons: [], side };
}

/** Convenience: resolve the position id, then evaluate. */
export function evaluatePlacementById(
  ship: PlacementShip | null,
  positionId: string,
): PlacementResult {
  return evaluatePlacement({ ship, position: getSurfacePosition(positionId) });
}

/** The canonical positions a ship is eligible for. Empty for submarines. */
export function eligiblePositions(ship: PlacementShip | null): readonly FleetPosition[] {
  return SURFACE_POSITIONS.filter((p) => evaluatePlacement({ ship, position: p }).ok);
}
