import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Equipment } from "../../src/normalization/schemas.ts";
import {
  getEquipmentWeaponPerformanceAtLevel,
  getEquipmentWeaponPerformance,
} from "../../src/equipment/weapon-performance.ts";

/**
 * Normalized weapon performance, against the REAL generated corpus.
 *
 * These facts are source-derived and MUST NOT be presented as DPS: the tests
 * check that damage/reload/coefficient are separate per-enhancement series, that
 * armor modifiers keep the [light,medium,heavy] mapping, and that missing fields
 * are null (never 0 or NaN).
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const equipment = z
  .array(Equipment)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/equipment.json"), "utf8")),
  );

const byId = new Map(equipment.map((e) => [e.id, e]));
const get = (id: string): Equipment => {
  const e = byId.get(id);
  if (e === undefined) throw new Error(`fixture equipment ${id} not in master data`);
  return e;
};

// Fixture weapons named in the task.
const CL_GUN = get("12000"); // Twin 152mm Main Gun
const CA_GUN = get("13000"); // Triple 203mm (Improved)
const DP_GUN = get("11280"); // Twin 127mm Mk 16 DP
const TORPEDO = get("15200"); // 533mm Triple Torpedo Mk 17
const MISSILE = get("96000"); // SY-1 Missile
const AA_GUN = get("16000"); // Single 20mm Oerlikon
const AUX = get("1100"); // Air Radar — non-weapon
const FIGHTER = get("17020"); // aircraft

/* ---------------------------------------------------------------------------
 * Presence.
 * ------------------------------------------------------------------------- */

describe("weaponPerformance presence", () => {
  it("exists on known weapon equipment", () => {
    for (const e of [CL_GUN, CA_GUN, DP_GUN, TORPEDO, MISSILE, AA_GUN]) {
      expect(e.weaponPerformance).toBeDefined();
      expect(e.weaponPerformance!.source).toBe("mrlar-azur-lane-data:equipments[].weapon");
    }
  });

  it("is absent on non-weapon and on aircraft equipment", () => {
    // An auxiliary is not a weapon.
    expect(AUX.weaponPerformance).toBeUndefined();
    expect(getEquipmentWeaponPerformance(AUX)).toBeNull();
    // A fighter has a weapon object, but it is AIRCRAFT — out of scope here.
    expect(FIGHTER.hasWeapon).toBe(true);
    expect(FIGHTER.hasAircraft).toBe(true);
    expect(FIGHTER.weaponPerformance).toBeUndefined();
  });
});

/* ---------------------------------------------------------------------------
 * Series and field normalization.
 * ------------------------------------------------------------------------- */

describe("series and fields", () => {
  it("normalizes damage/reload/coefficient as separate enhancement series", () => {
    const wp = DP_GUN.weaponPerformance!;
    // Each series has one value per enhancement step.
    for (const s of [wp.damage, wp.reload, wp.coefficient]) {
      expect(Array.isArray(s)).toBe(true);
      expect(s!.length).toBe(DP_GUN.maxLevel + 1);
    }
    // They are DISTINCT series, never collapsed into one DPS number.
    expect(wp.damage).not.toEqual(wp.reload);
    expect(wp.aligned).toBe(true);
  });

  it("preserves the armor modifier [light, medium, heavy] mapping", () => {
    const wp = TORPEDO.weaponPerformance!;
    expect(wp.armorModifiers).not.toBeNull();
    // Torpedoes hit heavy armor hardest — a real ordering check of the mapping.
    expect(wp.armorModifiers!.heavy).toBeGreaterThan(wp.armorModifiers!.light);
    // The DP gun is anti-light (light modifier is its highest).
    const dp = DP_GUN.weaponPerformance!.armorModifiers!;
    expect(dp.light).toBeGreaterThanOrEqual(dp.medium);
    expect(dp.light).toBeGreaterThanOrEqual(dp.heavy);
  });

  it("preserves ammo, bullet type, count, range, and barrage references", () => {
    const wp = MISSILE.weaponPerformance!;
    expect(typeof wp.ammo).toBe("number");
    expect(typeof wp.bulletType).toBe("number");
    expect(typeof wp.count).toBe("number");
    expect(wp.range).toHaveLength(2);
    expect(wp.barrageIds.length).toBeGreaterThan(0);
    // Barrage is a REFERENCE (string id), not resolved math.
    expect(typeof wp.barrageIds[0]).toBe("string");
    expect(wp.rawRefs.barrageId).toBe(wp.barrageIds[0]);
  });
});

/* ---------------------------------------------------------------------------
 * Enhancement-level accessor.
 * ------------------------------------------------------------------------- */

describe("getEquipmentWeaponPerformanceAtLevel", () => {
  it("returns the +0 values", () => {
    const r = getEquipmentWeaponPerformanceAtLevel(CL_GUN, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.performance.damage).toBe(CL_GUN.weaponPerformance!.damage![0]);
    expect(r.performance.reload).toBe(CL_GUN.weaponPerformance!.reload![0]);
    expect(r.performance.enhancementLevel).toBe(0);
  });

  it("returns the values at max enhancement", () => {
    const max = CL_GUN.maxLevel;
    const r = getEquipmentWeaponPerformanceAtLevel(CL_GUN, max);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.performance.damage).toBe(CL_GUN.weaponPerformance!.damage![max]);
    expect(r.performance.coefficient).toBe(CL_GUN.weaponPerformance!.coefficient![max]);
  });

  it("rejects an invalid enhancement level", () => {
    const neg = getEquipmentWeaponPerformanceAtLevel(CL_GUN, -1);
    expect(neg.ok).toBe(false);
    if (neg.ok) return;
    expect(neg.error.code).toBe("enhancement-level-out-of-range");

    const frac = getEquipmentWeaponPerformanceAtLevel(CL_GUN, 1.5);
    expect(frac.ok).toBe(false);
    if (frac.ok) return;
    expect(frac.error.code).toBe("enhancement-level-not-integer");
  });

  it("errors for equipment with no weapon performance", () => {
    const r = getEquipmentWeaponPerformanceAtLevel(AUX, 0);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("no-weapon-performance");
  });

  it("returns null (not 0) for a missing field, and never NaN, across the corpus", () => {
    for (const e of equipment) {
      if (e.weaponPerformance === undefined) continue;
      for (let lvl = 0; lvl <= e.maxLevel; lvl++) {
        const r = getEquipmentWeaponPerformanceAtLevel(e, lvl);
        expect(r.ok).toBe(true);
        if (!r.ok) continue;
        const p = r.performance;
        for (const v of [p.damage, p.reload, p.coefficient, p.count, p.ammo]) {
          if (v !== null) expect(Number.isNaN(v)).toBe(false);
        }
        // A series-less field is null, not 0: the accessor never fabricates a
        // zero for a weapon that simply has no such series.
        if (e.weaponPerformance.damage === null) expect(p.damage).toBeNull();
      }
    }
  });
});

/* ---------------------------------------------------------------------------
 * Corpus-level invariants.
 * ------------------------------------------------------------------------- */

describe("corpus invariants", () => {
  it("has no NaN anywhere in normalized weapon series", () => {
    for (const e of equipment) {
      const wp = e.weaponPerformance;
      if (wp === undefined) continue;
      for (const s of [wp.damage, wp.reload, wp.coefficient]) {
        if (s === null) continue;
        for (const x of s) expect(Number.isNaN(x)).toBe(false);
      }
    }
  });

  it("records no malformed weapons in this corpus (0 warnings), but the field exists", () => {
    for (const e of equipment) {
      const wp = e.weaponPerformance;
      if (wp === undefined) continue;
      expect(Array.isArray(wp.warnings)).toBe(true);
      expect(wp.warnings).toEqual([]);
    }
  });
});
