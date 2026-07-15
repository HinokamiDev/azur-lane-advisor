import type { Equipment } from "../normalization/schemas.ts";

/**
 * Equipment Stat Contribution Model v0.
 *
 * Turns a normalized equipment record + an enhancement level into the structured
 * stat contribution that item provides at that level. Nothing more:
 *
 *   - it does NOT model weapon DPS (damage / reload / coefficient / armor_mod
 *     live only in the unnormalized MrLar `weapon` object — see
 *     docs/equipment-data-inventory.md);
 *   - it does NOT model aircraft performance or plane payloads;
 *   - it does NOT model equipment skills or special effects;
 *   - it does NOT read account inventory, and it allocates nothing.
 *
 * It rests on the one equipment fact the audit proved reliable: `stats[].values`
 * is a per-enhancement array with `values.length === maxLevel + 1` (verified,
 * zero exceptions), so the contribution at a level is an exact array lookup.
 *
 * Conventions borrowed from the rest of the project:
 *   - a MISSING stat is `null`, never `0`. Zero would claim "this item gives 0
 *     firepower" where the truth is "this item gives no firepower stat at all".
 *     A source-stated zero (e.g. Rammer `fp` at +0) IS kept as `0`.
 *   - nothing here can produce `NaN`. A value that is not a finite number is
 *     dropped with a warning rather than returned.
 *   - invalid input is REJECTED (result-style `{ ok: false }`), never silently
 *     clamped. The repo validates-or-nulls; it does not clamp.
 */

/**
 * The stat codes the normalized equipment blocks actually use.
 *
 * MEASURED from `data/generated/master/equipment.json`, not assumed. Note this
 * differs from the ship stat codes: equipment carries `oxygen` and never carries
 * `range` or `armor`. `avi` is aviation (carrier/plane power).
 */
export const EQUIPMENT_STAT_CODES = [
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
  "oxygen",
] as const;

export type EquipmentStatCode = (typeof EQUIPMENT_STAT_CODES)[number];

const KNOWN_CODES = new Set<string>(EQUIPMENT_STAT_CODES);

/** Deterministic sort key: known codes in declared order, unknown ones after. */
function statOrder(stat: string): [number, string] {
  const idx = EQUIPMENT_STAT_CODES.indexOf(stat as EquipmentStatCode);
  return idx >= 0 ? [idx, stat] : [EQUIPMENT_STAT_CODES.length, stat];
}

/* ---------------------------------------------------------------------------
 * Result shapes.
 * ------------------------------------------------------------------------- */

/** One stat an item grants at one enhancement level. A structured fact. */
export interface EquipmentStatContribution {
  /** The item this came from, so a merged list across items stays traceable. */
  readonly equipmentId: string;
  /** The stat code, verbatim. Never remapped. */
  readonly stat: string;
  /** Whether `stat` is a recognized equipment stat code. */
  readonly known: boolean;
  /** The additive contribution at this level. Finite; may be a source-stated 0. */
  readonly value: number;
  readonly enhancementLevel: number;
  /** The normalized field the value was read from. Not UI text. */
  readonly source: string;
}

export type EquipmentStatWarningCode =
  /** The stat code is not one this model recognizes. Reported, never guessed. */
  | "unknown-stat-code"
  /** A present stat whose values array does not cover the level. Value dropped. */
  | "stat-value-missing-at-level"
  /** A present stat whose value at the level is not a finite number. Dropped. */
  | "stat-value-not-finite";

export interface EquipmentStatWarning {
  readonly code: EquipmentStatWarningCode;
  readonly stat: string;
  readonly message: string;
}

export type EquipmentEnhancementErrorCode =
  | "enhancement-level-not-integer"
  | "enhancement-level-out-of-range";

export interface EquipmentEnhancementError {
  readonly code: EquipmentEnhancementErrorCode;
  readonly message: string;
  readonly received: number;
  readonly maxLevel: number;
}

export type EnhancementValidation =
  | { readonly ok: true; readonly enhancementLevel: number; readonly maxLevel: number }
  | { readonly ok: false; readonly error: EquipmentEnhancementError };

export type EquipmentStatContributionsResult =
  | {
      readonly ok: true;
      readonly equipmentId: string;
      readonly enhancementLevel: number;
      readonly maxLevel: number;
      readonly contributions: readonly EquipmentStatContribution[];
      readonly warnings: readonly EquipmentStatWarning[];
    }
  | { readonly ok: false; readonly error: EquipmentEnhancementError };

/* ---------------------------------------------------------------------------
 * Enhancement-level validation.
 * ------------------------------------------------------------------------- */

/**
 * Validate an enhancement level against an item's real cap.
 *
 * The level must be an integer in `[0, equipment.maxLevel]`. Out-of-range and
 * non-integer inputs are REJECTED rather than clamped: clamping would silently
 * turn a caller's `+13` request on a `+10` item into a different, wrong answer.
 * Account copy enhancement is validated here too when the fit engine later hands
 * it in — this module never reads it itself.
 */
export function validateEnhancementLevel(
  equipment: Equipment,
  enhancementLevel: number,
): EnhancementValidation {
  const maxLevel = equipment.maxLevel;
  if (!Number.isInteger(enhancementLevel)) {
    return {
      ok: false,
      error: {
        code: "enhancement-level-not-integer",
        message: `enhancement level must be an integer, got ${enhancementLevel}`,
        received: enhancementLevel,
        maxLevel,
      },
    };
  }
  if (enhancementLevel < 0 || enhancementLevel > maxLevel) {
    return {
      ok: false,
      error: {
        code: "enhancement-level-out-of-range",
        message: `enhancement level ${enhancementLevel} is outside [0, ${maxLevel}]`,
        received: enhancementLevel,
        maxLevel,
      },
    };
  }
  return { ok: true, enhancementLevel, maxLevel };
}

/* ---------------------------------------------------------------------------
 * Contributions.
 * ------------------------------------------------------------------------- */

const STAT_SOURCE = "equipment.stats[].values";

/**
 * Every stat contribution an item provides at a level.
 *
 * Returns `{ ok: false, error }` for an invalid level. Otherwise returns
 * `{ ok: true, contributions, warnings }` — an EMPTY `contributions` list when
 * the item simply has no stat block (34 items do not), which is not an error.
 *
 * Contributions are sorted deterministically (known codes in declared order,
 * then any unknown code alphabetically). A stat is only emitted when its value
 * at the level is a finite number; anything else is dropped with a warning, so
 * the result can never carry `NaN`.
 */
export function getEquipmentStatContributions(
  equipment: Equipment,
  enhancementLevel: number,
): EquipmentStatContributionsResult {
  const validation = validateEnhancementLevel(equipment, enhancementLevel);
  if (!validation.ok) return { ok: false, error: validation.error };

  const contributions: EquipmentStatContribution[] = [];
  const warnings: EquipmentStatWarning[] = [];

  for (const line of equipment.stats) {
    const known = KNOWN_CODES.has(line.stat);
    if (!known) {
      warnings.push({
        code: "unknown-stat-code",
        stat: line.stat,
        message: `unrecognized equipment stat code "${line.stat}" — reported, not mapped`,
      });
    }

    if (enhancementLevel >= line.values.length) {
      warnings.push({
        code: "stat-value-missing-at-level",
        stat: line.stat,
        message: `stat "${line.stat}" has no value at level ${enhancementLevel} (values length ${line.values.length})`,
      });
      continue;
    }

    const value = line.values[enhancementLevel];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      warnings.push({
        code: "stat-value-not-finite",
        stat: line.stat,
        message: `stat "${line.stat}" value at level ${enhancementLevel} is not a finite number`,
      });
      continue;
    }

    contributions.push({
      equipmentId: equipment.id,
      stat: line.stat,
      known,
      value,
      enhancementLevel,
      source: STAT_SOURCE,
    });
  }

  contributions.sort((a, b) => {
    const [ao, as] = statOrder(a.stat);
    const [bo, bs] = statOrder(b.stat);
    return ao - bo || as.localeCompare(bs);
  });

  return {
    ok: true,
    equipmentId: equipment.id,
    enhancementLevel,
    maxLevel: equipment.maxLevel,
    contributions,
    warnings,
  };
}

/**
 * One stat's value for an item at a level, or `null`.
 *
 * The null-safe convenience accessor, matching `getShipStat`'s contract: it
 * NEVER throws and NEVER returns `NaN`. `null` means "not applicable" — the item
 * does not grant this stat, OR the level is out of range / not an integer. A
 * source-stated `0` (e.g. Rammer's `fp` at +0) is returned as `0`, not null.
 *
 * For the reason a level was rejected, use `validateEnhancementLevel` or the
 * result-style `getEquipmentStatContributions`.
 */
export function getEquipmentStatValue(
  equipment: Equipment,
  statCode: string,
  enhancementLevel: number,
): number | null {
  if (validateEnhancementLevel(equipment, enhancementLevel).ok === false) return null;
  const line = equipment.stats.find((s) => s.stat === statCode);
  if (line === undefined) return null;
  const value = line.values[enhancementLevel];
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}
