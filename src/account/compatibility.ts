import type { MasterEquipmentView, MasterShipSlot, MasterShipView } from "./master.ts";
import type { EquipmentAssignment, EquipmentCopy } from "./schemas.ts";

/**
 * Why an exact copy cannot go into an exact slot of an exact ship.
 *
 * Structured, and never collapsed into a single generic `false` — the UI and the
 * API both need to say WHY. Several reasons can apply at once.
 */
export type IncompatibilityReason =
  | "ship-not-found"
  | "ship-not-in-dock"
  | "slot-not-found"
  | "copy-not-found"
  | "equipment-unresolved"
  | "equipment-type-not-allowed"
  | "hull-not-compatible"
  | "hull-restricted"
  | "copy-already-assigned"
  | "slot-already-occupied";

export interface Incompatibility {
  readonly reason: IncompatibilityReason;
  /** Human-readable, resolved from CURRENT master data. Never stored. */
  readonly detail: string;
}

export interface CompatibilityResult {
  readonly ok: boolean;
  readonly reasons: readonly Incompatibility[];
  /**
   * Which of the equipment's own hull lists accepted this ship:
   *   main — the item is this hull's primary armament (e.g. a CL gun on a CL)
   *   sub  — the item is a secondary (e.g. a DD gun on a CA)
   * Null when the hull is not accepted at all. Display only.
   */
  readonly placement: "main" | "sub" | null;
}

export interface AssignmentContext {
  /** Null when the ship id is not in current master data. */
  readonly ship: MasterShipView | null;
  /** Null when the slot id is not one of the ship's real slots. */
  readonly slot: MasterShipSlot | null;
  /** Null when the copy is not in the personal inventory. */
  readonly copy: EquipmentCopy | null;
  /** Null when the copy's equipmentId does not resolve in current master data. */
  readonly equipment: MasterEquipmentView | null;
  /** Whether the ship is in the user's personal Dock. */
  readonly inDock: boolean;
  /** Every existing assignment, used for the two uniqueness invariants. */
  readonly assignments: readonly EquipmentAssignment[];
}

/**
 * The single authority on "can this exact copy go in this exact slot?".
 *
 * Every rule below is derived from real master data:
 *   - the slot's `allowedTypes` is master's own `equipmentTypes` list;
 *   - `equippableMain` / `equippableSub` are the equipment's own hull ALLOW-lists
 *     (a DD gun lists `dd` under main and `cl,ca,bb,…` under sub — that is how a
 *     CA's secondary slot legitimately takes a DD gun);
 *   - `hullRestriction` is the equipment's own hull EXCLUSION list.
 *
 * Pure: no I/O, no storage, no scoring, no recommendations.
 */
export function evaluateAssignment(ctx: AssignmentContext): CompatibilityResult {
  const reasons: Incompatibility[] = [];

  if (ctx.ship === null) {
    return {
      ok: false,
      reasons: [{ reason: "ship-not-found", detail: "This ship is not in current master data." }],
      placement: null,
    };
  }
  if (!ctx.inDock) {
    reasons.push({
      reason: "ship-not-in-dock",
      detail: `${ctx.ship.name} is not in your Dock. Add it before equipping it.`,
    });
  }
  if (ctx.slot === null) {
    reasons.push({
      reason: "slot-not-found",
      detail: `That slot does not exist on ${ctx.ship.name}.`,
    });
  }
  if (ctx.copy === null) {
    reasons.push({
      reason: "copy-not-found",
      detail: "That equipment copy is not in your inventory.",
    });
  }
  if (ctx.copy !== null && ctx.equipment === null) {
    reasons.push({
      reason: "equipment-unresolved",
      detail: `Equipment ${ctx.copy.equipmentId} is not in current master data.`,
    });
  }

  // Without a real slot AND a resolved item there is nothing further to check.
  if (ctx.slot === null || ctx.equipment === null || ctx.copy === null) {
    return { ok: false, reasons, placement: null };
  }

  const slot = ctx.slot;
  const item = ctx.equipment;
  const hull = ctx.ship.hullType;

  // 1. Slot type allow-list.
  if (!slot.allowedTypes.includes(item.type)) {
    reasons.push({
      reason: "equipment-type-not-allowed",
      detail: `Slot ${slot.position} accepts ${slot.allowedTypes.join(" or ")}, not ${item.type}.`,
    });
  }

  // 2. Hull allow-list (the equipment's own main/sub lists).
  const asMain = item.equippableMain.includes(hull);
  const asSub = item.equippableSub.includes(hull);
  const placement: "main" | "sub" | null = asMain ? "main" : asSub ? "sub" : null;
  if (placement === null) {
    reasons.push({
      reason: "hull-not-compatible",
      detail: `${item.name} cannot be equipped on a ${hull.toUpperCase()} hull.`,
    });
  }

  // 3. Hull exclusion list.
  if (item.hullRestriction.includes(hull)) {
    reasons.push({
      reason: "hull-restricted",
      detail: `${item.name} is explicitly restricted from ${hull.toUpperCase()} hulls.`,
    });
  }

  // 4. One physical copy may be equipped in at most ONE place.
  const copyAssignment = ctx.assignments.find((a) => a.copyId === ctx.copy!.copyId);
  if (copyAssignment !== undefined) {
    const sameSlot =
      copyAssignment.shipId === ctx.ship.id && copyAssignment.slotId === slot.slotId;
    if (!sameSlot) {
      reasons.push({
        reason: "copy-already-assigned",
        detail: "This exact copy is already equipped elsewhere. Unequip it first.",
      });
    }
  }

  // 5. One slot may hold at most ONE copy.
  const slotAssignment = ctx.assignments.find(
    (a) => a.shipId === ctx.ship!.id && a.slotId === slot.slotId,
  );
  if (slotAssignment !== undefined && slotAssignment.copyId !== ctx.copy.copyId) {
    reasons.push({
      reason: "slot-already-occupied",
      detail: `Slot ${slot.position} already holds an item. Remove it first.`,
    });
  }

  return { ok: reasons.length === 0, reasons, placement };
}

/** A label the UI can show, derived only from canonical slot/type codes. */
export function slotLabel(
  slot: MasterShipSlot,
  typeDisplay: (code: string) => string,
): string {
  return slot.allowedTypes.map(typeDisplay).join(" / ");
}
