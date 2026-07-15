import type { ArmorModifiers, Equipment, EquipmentWeaponPerformance } from "../normalization/schemas.ts";
import { validateEnhancementLevel, type EquipmentEnhancementError } from "./equipment-stats.ts";

/**
 * Safe access to normalized weapon combat FACTS at a given enhancement level.
 *
 * This reads the source-backed `weaponPerformance` block; it does NOT compute
 * DPS, apply armor modifiers, or resolve barrages. Enhancement-aligned series
 * (`damage` / `reload` / `coefficient`) are indexed by level; scalar and pair
 * fields (`count`, `ammo`, `range`, `armorModifiers`, …) are returned as-is.
 *
 * Every accessor returns `null` for "not applicable / not stated" and can never
 * return `NaN`. A missing field is `null`, never `0`.
 */

export interface WeaponPerformanceAtLevel {
  readonly enhancementLevel: number;
  readonly weaponType: number | null;
  readonly scalingStat: string | null;
  /** The damage value at this level, or null. */
  readonly damage: number | null;
  /** The reload value at this level (higher is slower), or null. */
  readonly reload: number | null;
  /** The coefficient at this level, or null. */
  readonly coefficient: number | null;
  readonly count: number | null;
  readonly ammo: number | null;
  readonly bulletType: number | null;
  readonly range: readonly [number, number] | null;
  readonly armorModifiers: ArmorModifiers | null;
  readonly volley: readonly [number, number] | null;
  readonly barrageIds: readonly string[];
  /** True when the requested level is out of range for an enhancement series. */
  readonly outOfRange: boolean;
}

export type WeaponPerformanceResult =
  | { readonly ok: true; readonly performance: WeaponPerformanceAtLevel }
  | {
      readonly ok: false;
      readonly error:
        | { readonly code: "no-weapon-performance"; readonly message: string }
        | EquipmentEnhancementError;
    };

const seriesAt = (series: readonly number[] | null, level: number): number | null => {
  if (series === null) return null;
  const v = series[level];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

/**
 * Weapon facts for an item at one enhancement level.
 *
 * Returns `{ ok: false }` when the item has no `weaponPerformance` (non-weapon
 * gear or aircraft), or when the level is invalid. When a series does not cover
 * the level, its value is `null` and `outOfRange` is `true` — never `NaN`.
 */
export function getEquipmentWeaponPerformanceAtLevel(
  equipment: Equipment,
  enhancementLevel: number,
): WeaponPerformanceResult {
  const wp = equipment.weaponPerformance;
  if (wp === undefined) {
    return {
      ok: false,
      error: {
        code: "no-weapon-performance",
        message: `equipment ${equipment.id} has no normalized weapon performance`,
      },
    };
  }

  const validation = validateEnhancementLevel(equipment, enhancementLevel);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const damage = seriesAt(wp.damage, enhancementLevel);
  const reload = seriesAt(wp.reload, enhancementLevel);
  const coefficient = seriesAt(wp.coefficient, enhancementLevel);
  const outOfRange =
    (wp.damage !== null && damage === null) ||
    (wp.reload !== null && reload === null) ||
    (wp.coefficient !== null && coefficient === null);

  return {
    ok: true,
    performance: {
      enhancementLevel,
      weaponType: wp.weaponType,
      scalingStat: wp.scalingStat,
      damage,
      reload,
      coefficient,
      count: wp.count,
      ammo: wp.ammo,
      bulletType: wp.bulletType,
      range: wp.range,
      armorModifiers: wp.armorModifiers,
      volley: wp.volley,
      barrageIds: wp.barrageIds,
      outOfRange,
    },
  };
}

/** Alias matching the task's suggested name. */
export const getWeaponPerformanceAtEnhancement = getEquipmentWeaponPerformanceAtLevel;

/** The whole normalized block, or null. Convenience for callers that want it raw. */
export function getEquipmentWeaponPerformance(
  equipment: Equipment,
): EquipmentWeaponPerformance | null {
  return equipment.weaponPerformance ?? null;
}
