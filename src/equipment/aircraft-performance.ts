import type {
  AircraftArmament,
  ArmorModifiers,
  Equipment,
  EquipmentAircraftPerformance,
} from "../normalization/schemas.ts";
import { validateEnhancementLevel, type EquipmentEnhancementError } from "./equipment-stats.ts";

/**
 * Safe access to normalized aircraft FACTS at a given enhancement level.
 *
 * Reads the source-backed `aircraftPerformance` block; it does NOT compute
 * airstrike damage, an interception score, or DPS. Enhancement-aligned series
 * (`hp` / `hpGrowth` / plane `reload`, and each armament's `damage` / `reload` /
 * `coefficient`) are indexed by level; scalar fields are returned as-is.
 *
 * Every field is `null` for "not applicable / not stated" and can never be
 * `NaN`. A missing field is `null`, never `0`.
 */

export interface ArmamentAtLevel {
  readonly sourceIndex: number;
  readonly kind: AircraftArmament["kind"];
  readonly name: string | null;
  readonly damage: number | null;
  readonly reload: number | null;
  readonly coefficient: number | null;
  readonly count: number | null;
  readonly ammo: number | null;
  readonly bulletType: number | null;
  readonly weaponType: number | null;
  readonly armorModifiers: ArmorModifiers | null;
  readonly range: readonly [number, number] | null;
  readonly airdrop: boolean | null;
  readonly barrageIds: readonly string[];
}

export interface AircraftPerformanceAtLevel {
  readonly enhancementLevel: number;
  readonly aircraftType: string | null;
  readonly planeStats: {
    readonly hp: number | null;
    readonly hpGrowth: number | null;
    readonly reload: number | null;
    readonly speed: number | null;
    readonly dodge: number | null;
    readonly dodgeLimit: number | null;
    readonly crashDamage: number | null;
    readonly count: number | null;
  };
  readonly interceptor: {
    readonly available: boolean;
    readonly count: number | null;
    readonly reload: number | null;
  };
  readonly armaments: readonly ArmamentAtLevel[];
  /** True when a requested level fell outside an enhancement series. */
  readonly outOfRange: boolean;
}

export type AircraftPerformanceResult =
  | { readonly ok: true; readonly performance: AircraftPerformanceAtLevel }
  | {
      readonly ok: false;
      readonly error:
        | { readonly code: "no-aircraft-performance"; readonly message: string }
        | EquipmentEnhancementError;
    };

const seriesAt = (series: readonly number[] | null, level: number): number | null => {
  if (series === null) return null;
  const v = series[level];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

/**
 * Aircraft facts for an item at one enhancement level.
 *
 * Returns `{ ok: false }` when the item has no `aircraftPerformance` (non-
 * aircraft gear), or when the level is invalid. When a series does not cover the
 * level, its value is `null` and `outOfRange` is `true` — never `NaN`.
 */
export function getEquipmentAircraftPerformanceAtLevel(
  equipment: Equipment,
  enhancementLevel: number,
): AircraftPerformanceResult {
  const ap = equipment.aircraftPerformance;
  if (ap === undefined) {
    return {
      ok: false,
      error: {
        code: "no-aircraft-performance",
        message: `equipment ${equipment.id} has no normalized aircraft performance`,
      },
    };
  }

  const validation = validateEnhancementLevel(equipment, enhancementLevel);
  if (!validation.ok) return { ok: false, error: validation.error };

  let outOfRange = false;
  const level = (series: readonly number[] | null): number | null => {
    const v = seriesAt(series, enhancementLevel);
    if (series !== null && v === null) outOfRange = true;
    return v;
  };

  const armaments: ArmamentAtLevel[] = ap.armaments.map((a) => ({
    sourceIndex: a.sourceIndex,
    kind: a.kind,
    name: a.name,
    damage: level(a.damage),
    reload: level(a.reload),
    coefficient: level(a.coefficient),
    count: a.count,
    ammo: a.ammo,
    bulletType: a.bulletType,
    weaponType: a.weaponType,
    armorModifiers: a.armorModifiers,
    range: a.range,
    airdrop: a.airdrop,
    barrageIds: a.barrageIds,
  }));

  return {
    ok: true,
    performance: {
      enhancementLevel,
      aircraftType: ap.aircraftType,
      planeStats: {
        hp: level(ap.planeStats.hp),
        hpGrowth: level(ap.planeStats.hpGrowth),
        reload: level(ap.planeStats.reload),
        speed: ap.planeStats.speed,
        dodge: ap.planeStats.dodge,
        dodgeLimit: ap.planeStats.dodgeLimit,
        crashDamage: ap.planeStats.crashDamage,
        count: ap.planeStats.count,
      },
      interceptor: {
        available: ap.interceptor.available,
        count: ap.interceptor.count,
        reload: level(ap.interceptor.reload),
      },
      armaments,
      outOfRange,
    },
  };
}

/** The whole normalized block, or null. Convenience for callers that want it raw. */
export function getEquipmentAircraftPerformance(
  equipment: Equipment,
): EquipmentAircraftPerformance | null {
  return equipment.aircraftPerformance ?? null;
}
