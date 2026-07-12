import type { LimitBreakStage, Ship, StatBlock } from "./schemas.ts";

/**
 * Safe access to a ship's stats.
 *
 * Two facts make raw property access on a stat block a bug waiting to happen,
 * and both are properties of the DATA, not of any consumer:
 *
 *   1. The stat block is SPARSE BY HULL. A carrier has no `fp`; only carriers
 *      have `avi`. The key is ABSENT, so `stats.fp` is `undefined` and
 *      `stats.fp + buff` is **NaN** — silently, with no throw and no null.
 *   2. A ship's stats DIFFER BY LIMIT-BREAK STAGE. `ship.baseStats` is the
 *      un-limit-broken block, while `ship.equipmentSlots` is the fully
 *      limit-broken one. Reading them together compares things that never
 *      coexist.
 *
 * Everything here returns `null` for "not applicable / not stated" and NEVER
 * returns NaN. A stat that a hull does not have is not zero — zero would be a
 * claim ("this ship has no firepower") where the truth is a non-claim
 * ("firepower does not apply to this hull"), and downstream those are very
 * different numbers.
 */

/** The stat codes the normalized blocks actually use. `armor` is NOT one. */
export const SHIP_STAT_CODES = [
  "hp",
  "fp",
  "trp",
  "avi",
  "aa",
  "rld",
  "hit",
  "eva",
  "asw",
  "spd",
  "luck",
  "range",
] as const;

export type ShipStatCode = (typeof SHIP_STAT_CODES)[number];

/**
 * Which stage to read.
 *
 * `"base"` and `"max"` are resolved against the ship's own stages, so they stay
 * correct for the three single-stage ships (where base IS max) without a caller
 * special-casing them.
 */
export type StageSelector = "base" | "max" | number;

export function resolveStage(ship: Ship, selector: StageSelector): LimitBreakStage | null {
  const stages = ship.limitBreakStages;
  if (stages.length === 0) return null;
  if (selector === "base") return stages[0] ?? null;
  if (selector === "max") return stages[stages.length - 1] ?? null;
  return stages.find((s) => s.stage === selector) ?? null;
}

/**
 * One stat, at one stage.
 *
 * Returns `null` when the ship has no such stage, when the stage states no stat
 * block, or when the hull simply does not have that stat. It cannot return NaN.
 */
export function getShipStat(
  ship: Ship,
  stat: ShipStatCode,
  stage: StageSelector = "max",
): number | null {
  const resolved = resolveStage(ship, stage);
  const block: StatBlock | null | undefined = resolved?.stats;
  if (block == null) return null;
  const value = block[stat];
  // Absent (hull does not have it) and explicit null (source left it empty) are
  // both "no number". They are stored differently on purpose, but neither is a
  // value a caller can do arithmetic with.
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

/** True when the hull genuinely has this stat at this stage. */
export function hasShipStat(
  ship: Ship,
  stat: ShipStatCode,
  stage: StageSelector = "max",
): boolean {
  return getShipStat(ship, stat, stage) !== null;
}

/** The whole stat block at a stage, or null. Never a partially-invented one. */
export function getStatBlock(ship: Ship, stage: StageSelector = "max"): StatBlock | null {
  return resolveStage(ship, stage)?.stats ?? null;
}

/** The skills the ship actually has at a stage. */
export function getSkillIdsAtStage(ship: Ship, stage: StageSelector = "max"): number[] {
  return resolveStage(ship, stage)?.skillIds ?? [];
}

/** The slots as they are at a stage — efficiency and mounts both grow with LB. */
export function getEquipmentSlotsAtStage(
  ship: Ship,
  stage: StageSelector = "max",
): Ship["equipmentSlots"] {
  return resolveStage(ship, stage)?.equipmentSlots ?? [];
}

/** The sortie oil cost at a stage, or null if the source does not state it. */
export function getOilCost(ship: Ship, stage: StageSelector = "max") {
  return resolveStage(ship, stage)?.oilCost ?? null;
}

/**
 * Read a ship COHERENTLY, at a single stage.
 *
 * The one function that makes the mixed-basis bug impossible: stats, slots and
 * skills all come from the same stage, because they are read from the same
 * stage object. Prefer this over the top-level fields.
 */
export function shipAtStage(ship: Ship, stage: StageSelector = "max"): {
  readonly stage: LimitBreakStage;
  readonly stats: StatBlock | null;
  readonly skillIds: readonly number[];
  readonly equipmentSlots: Ship["equipmentSlots"];
  readonly oilCost: LimitBreakStage["oilCost"];
} | null {
  const resolved = resolveStage(ship, stage);
  if (resolved === null) return null;
  return {
    stage: resolved,
    stats: resolved.stats,
    skillIds: resolved.skillIds,
    equipmentSlots: resolved.equipmentSlots,
    oilCost: resolved.oilCost,
  };
}
