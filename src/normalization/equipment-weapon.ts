import type { EquipmentWeaponPerformance } from "./schemas.ts";

/**
 * Build normalized weapon combat facts from a raw MrLar `weapon` object.
 *
 * SOURCE FACTS ONLY — no formulas, no DPS. Measured source shape (534 gun
 * weapons, all `aircraft === false`):
 *   - `damage` / `reload` / `coefficient`  per-enhancement arrays, length maxLevel+1
 *   - `range` / `volley_info`              fixed `[min, max]` / `[a, b]` pairs
 *   - `armor_mod`                          fixed `[light, medium, heavy]` triple
 *   - `count` / `ammo` / `bullet_type` / `barrage_id` / `weapon_type`  scalars
 *   - `stat` / `spread_angle`              strings
 *
 * Aircraft `weapon` objects (plane body stats: hp/speed/dodge) are NOT handled
 * here — this returns null for them, so the caller omits `weaponPerformance`.
 *
 * Nothing here can produce NaN: non-finite numbers are dropped from a series and
 * warned, and a field that is malformed is set to null with a warning rather than
 * guessed.
 */
export function buildWeaponPerformance(
  rawWeapon: unknown,
  maxLevel: number,
): EquipmentWeaponPerformance | null {
  if (!isRecord(rawWeapon)) return null;
  // Aircraft weapon objects are plane body stats, not gun performance.
  if (rawWeapon.aircraft === true) return null;

  const warnings: string[] = [];

  const damage = normalizeEnhancementSeries(rawWeapon.damage, maxLevel, "damage", warnings);
  const reload = normalizeEnhancementSeries(rawWeapon.reload, maxLevel, "reload", warnings);
  const coefficient = normalizeEnhancementSeries(
    rawWeapon.coefficient,
    maxLevel,
    "coefficient",
    warnings,
  );

  // If this object carries none of the gun-performance fields, it is not a gun
  // weapon we can describe — signal "not applicable" rather than an empty shell.
  if (damage === null && reload === null && coefficient === null && rawWeapon.armor_mod === undefined) {
    return null;
  }

  const aligned =
    damage !== null &&
    reload !== null &&
    coefficient !== null &&
    damage.length === maxLevel + 1 &&
    reload.length === maxLevel + 1 &&
    coefficient.length === maxLevel + 1;

  const barrageIds: string[] = [];
  const rawRefs: EquipmentWeaponPerformance["rawRefs"] = {};
  if (isId(rawWeapon.barrage_id)) {
    const id = String(rawWeapon.barrage_id);
    barrageIds.push(id);
    rawRefs.barrageId = id;
  }
  if (isId(rawWeapon.bullet_id)) rawRefs.bulletId = String(rawWeapon.bullet_id);
  if (isId(rawWeapon.id)) rawRefs.weaponId = String(rawWeapon.id);

  return {
    source: "mrlar-azur-lane-data:equipments[].weapon",
    weaponType: intOrNull(rawWeapon.weapon_type),
    scalingStat: typeof rawWeapon.stat === "string" ? rawWeapon.stat : null,
    damage,
    reload,
    coefficient,
    count: finiteOrNull(rawWeapon.count),
    ammo: finiteOrNull(rawWeapon.ammo),
    bulletType: intOrNull(rawWeapon.bullet_type),
    range: numberPair(rawWeapon.range, "weapon.range", warnings),
    armorModifiers: armorTriple(rawWeapon.armor_mod, warnings, "weapon.armor_mod"),
    volley: numberPair(rawWeapon.volley_info, "weapon.volley_info", warnings),
    barrageIds,
    rawRefs,
    aligned,
    warnings,
  };
}

/**
 * Normalize a per-enhancement number series.
 *
 * Returns null when the field is absent or not an array. Drops any non-finite
 * element (warning once), and warns when the surviving length is not
 * `maxLevel + 1` — but NEVER pads or truncates to force alignment.
 */
export function normalizeEnhancementSeries(
  raw: unknown,
  maxLevel: number,
  field: string,
  warnings: string[],
): number[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`weapon.${field} is not an array`);
    return null;
  }
  const clean = raw.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (clean.length !== raw.length) {
    warnings.push(`weapon.${field} had ${raw.length - clean.length} non-finite value(s) dropped`);
  }
  if (clean.length === 0) return null;
  if (clean.length !== maxLevel + 1) {
    warnings.push(
      `weapon.${field} length ${clean.length} != maxLevel+1 (${maxLevel + 1}); kept as-is`,
    );
  }
  return clean;
}

/** Label an `armor_mod` triple as `{light, medium, heavy}`, or null. Reusable. */
export function armorTriple(
  raw: unknown,
  warnings: string[],
  label = "armor_mod",
): EquipmentWeaponPerformance["armorModifiers"] {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${label} is not an array`);
    return null;
  }
  const nums = raw.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (nums.length !== 3) {
    warnings.push(`${label} length ${raw.length} != 3; not labelled`);
    return null;
  }
  return { light: nums[0]!, medium: nums[1]!, heavy: nums[2]! };
}

/** Read a fixed `[min, max]` (or `[a, b]`) numeric pair, or null. Reusable. */
export function numberPair(raw: unknown, field: string, warnings: string[]): [number, number] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push(`${field} is not an array`);
    return null;
  }
  const nums = raw.filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  if (nums.length !== 2) {
    warnings.push(`weapon.${field} length ${raw.length} != 2; dropped`);
    return null;
  }
  return [nums[0]!, nums[1]!];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function isId(v: unknown): v is string | number {
  return (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length > 0);
}
function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function intOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}
