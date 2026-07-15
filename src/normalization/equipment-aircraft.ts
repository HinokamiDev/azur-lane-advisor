import type {
  AircraftArmament,
  EquipmentAircraftPerformance,
} from "./schemas.ts";
import { armorTriple, normalizeEnhancementSeries, numberPair } from "./equipment-weapon.ts";

/**
 * Build normalized aircraft facts from a raw MrLar aircraft `weapon` object and
 * its `armaments[]` payload.
 *
 * SOURCE FACTS ONLY — no airstrike damage, no interception score, no DPS.
 * Measured source shape (180 aircraft, all `weapon.aircraft === true`):
 *   plane body:  hp / hp_growth / reload  per-enhancement arrays (length maxLevel+1)
 *                speed / dodge / dodge_limit / crash_dmg / count  scalars
 *                is_interceptor (bool), intercept_* (81 planes)
 *   armaments[]: each a weapon-like object with its own damage[] (maxLevel+1),
 *                armor_mod[3], range[2], name, weapon_type, bullet_type, ammo,
 *                barrage_id, airdrop; reload is a series for guns, empty for
 *                single-drop bombs/torpedoes; coefficient is rare.
 *
 * Returns null for a non-aircraft weapon (those get `weaponPerformance`). Never
 * produces NaN: non-finite series elements are dropped + warned, and a malformed
 * field is null + warned, never guessed.
 */
export function buildAircraftPerformance(
  rawWeapon: unknown,
  rawArmaments: unknown,
  aircraftTypeCode: string | null,
  maxLevel: number,
): EquipmentAircraftPerformance | null {
  if (!isRecord(rawWeapon)) return null;
  if (rawWeapon.aircraft !== true) return null;

  const warnings: string[] = [];

  const hp = normalizeEnhancementSeries(rawWeapon.hp, maxLevel, "aircraft.hp", warnings);
  const hpGrowth = normalizeEnhancementSeries(
    rawWeapon.hp_growth,
    maxLevel,
    "aircraft.hp_growth",
    warnings,
  );
  const reload = normalizeEnhancementSeries(rawWeapon.reload, maxLevel, "aircraft.reload", warnings);

  const planeStats = {
    hp,
    hpGrowth,
    reload,
    speed: finiteOrNull(rawWeapon.speed),
    dodge: finiteOrNull(rawWeapon.dodge),
    dodgeLimit: finiteOrNull(rawWeapon.dodge_limit),
    crashDamage: finiteOrNull(rawWeapon.crash_dmg),
    count: finiteOrNull(rawWeapon.count),
  };

  const interceptor = {
    available: rawWeapon.is_interceptor === true,
    count: finiteOrNull(rawWeapon.intercept_count),
    reload: normalizeEnhancementSeries(
      rawWeapon.intercept_reload,
      maxLevel,
      "aircraft.intercept_reload",
      warnings,
    ),
  };

  const armaments: AircraftArmament[] = [];
  const barrageRefs: string[] = [];
  if (Array.isArray(rawArmaments)) {
    rawArmaments.forEach((raw, index) => {
      const arm = buildArmament(raw, index, maxLevel);
      if (arm !== null) {
        armaments.push(arm);
        for (const id of arm.barrageIds) if (!barrageRefs.includes(id)) barrageRefs.push(id);
      }
    });
  }

  const rawRefs: EquipmentAircraftPerformance["rawRefs"] = { barrageIds: barrageRefs };
  if (isId(rawWeapon.id)) rawRefs.weaponId = String(rawWeapon.id);
  if (isId(rawWeapon.intercept_id)) rawRefs.aircraftId = String(rawWeapon.intercept_id);

  const aligned =
    hp !== null &&
    hpGrowth !== null &&
    reload !== null &&
    hp.length === maxLevel + 1 &&
    hpGrowth.length === maxLevel + 1 &&
    reload.length === maxLevel + 1;

  return {
    source: "mrlar-azur-lane-data:equipments[].weapon/armaments",
    aircraftType: aircraftTypeCode,
    planeStats,
    interceptor,
    armaments,
    rawRefs,
    aligned,
    warnings,
  };
}

/**
 * Classify a munition from the SOURCE `weapon_type` (+ `bullet_type` to split
 * torpedo from rocket). Measured plane-armament correlation:
 *   weapon_type 4                 -> gun     (cannons / MGs, bullet_type 6)
 *   weapon_type 2                 -> bomb    (bombs, airdrop)
 *   weapon_type 3 & bullet_type 3 -> torpedo
 *   weapon_type 3 & bullet_type 2 -> rocket  (HVAR / RP-3 / TinyTim)
 * Anything else is `"unknown"` (e.g. depth charges, weapon_type 25) — never a
 * guess. The raw `weaponType` / `bulletType` / `name` are always preserved.
 */
function classifyArmament(
  weaponType: number | null,
  bulletType: number | null,
): AircraftArmament["kind"] {
  if (weaponType === 4) return "gun";
  if (weaponType === 2) return "bomb";
  if (weaponType === 3) {
    if (bulletType === 3) return "torpedo";
    if (bulletType === 2) return "rocket";
  }
  return "unknown";
}

function buildArmament(raw: unknown, index: number, maxLevel: number): AircraftArmament | null {
  if (!isRecord(raw)) return null;
  const warnings: string[] = [];

  const weaponType = intOrNull(raw.weapon_type);
  const bulletType = intOrNull(raw.bullet_type);
  const kind = classifyArmament(weaponType, bulletType);
  if (kind === "unknown") {
    warnings.push(
      `armament[${index}] unmapped weapon_type=${String(raw.weapon_type)} bullet_type=${String(raw.bullet_type)}; kind unknown`,
    );
  }

  const barrageIds: string[] = [];
  const rawRefs: AircraftArmament["rawRefs"] = {};
  if (isId(raw.barrage_id)) {
    const id = String(raw.barrage_id);
    barrageIds.push(id);
    rawRefs.barrageId = id;
  }
  if (isId(raw.bullet_id)) rawRefs.bulletId = String(raw.bullet_id);
  if (isId(raw.id)) rawRefs.weaponId = String(raw.id);

  return {
    sourceIndex: index,
    kind,
    name: typeof raw.name === "string" ? raw.name : null,
    damage: normalizeEnhancementSeries(raw.damage, maxLevel, `armament[${index}].damage`, warnings),
    reload: normalizeEnhancementSeries(raw.reload, maxLevel, `armament[${index}].reload`, warnings),
    coefficient: normalizeEnhancementSeries(
      raw.coefficient,
      maxLevel,
      `armament[${index}].coefficient`,
      warnings,
    ),
    count: finiteOrNull(raw.count),
    ammo: finiteOrNull(raw.ammo),
    bulletType,
    weaponType,
    armorModifiers: armorTriple(raw.armor_mod, warnings, `armament[${index}].armor_mod`),
    range: numberPair(raw.range, `armament[${index}].range`, warnings),
    airdrop: typeof raw.airdrop === "boolean" ? raw.airdrop : null,
    barrageIds,
    rawRefs,
    warnings,
  };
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
