import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Equipment } from "../../src/normalization/schemas.ts";
import {
  getEquipmentAircraftPerformanceAtLevel,
  getEquipmentAircraftPerformance,
} from "../../src/equipment/aircraft-performance.ts";

/**
 * Normalized aircraft performance, against the REAL generated corpus.
 *
 * These are source facts, NOT airstrike DPS or interception scores: the tests
 * check plane-body series, the armaments payload, kind derivation, and that
 * missing fields are null (never 0/NaN).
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

// Fixture aircraft named in the task (deterministic lowest-id variant).
const F6F = get("17300"); // F6F Hellcat (fighter)
const ZERO52 = get("37200"); // Type 0 Fighter Model 52 (fighter)
const ME155 = get("47100"); // Messerschmitt Me-155A (fighter)
const TENZAN = get("38100"); // Tenzan (torpedo_bomber)
const CL_GUN = get("12000"); // Twin 152mm — a non-aircraft weapon
const AUX = get("1100"); // Air Radar — non-weapon

/* ---------------------------------------------------------------------------
 * Presence.
 * ------------------------------------------------------------------------- */

describe("aircraftPerformance presence", () => {
  it("exists on known aircraft equipment", () => {
    for (const e of [F6F, ZERO52, ME155, TENZAN]) {
      expect(e.aircraftPerformance).toBeDefined();
      expect(e.aircraftPerformance!.source).toBe(
        "mrlar-azur-lane-data:equipments[].weapon/armaments",
      );
      expect(e.hasAircraft).toBe(true);
    }
  });

  it("is absent on non-aircraft weapons and non-weapon gear, with no overlap", () => {
    expect(CL_GUN.aircraftPerformance).toBeUndefined();
    expect(getEquipmentAircraftPerformance(AUX)).toBeNull();
    // Weapon and aircraft performance are mutually exclusive.
    expect(CL_GUN.weaponPerformance).toBeDefined();
    expect(F6F.weaponPerformance).toBeUndefined();
    expect(F6F.aircraftPerformance).toBeDefined();
  });
});

/* ---------------------------------------------------------------------------
 * Plane stats + interceptor.
 * ------------------------------------------------------------------------- */

describe("plane stats", () => {
  it("normalizes hp / hpGrowth / reload as enhancement series and scalars for the rest", () => {
    const ap = F6F.aircraftPerformance!;
    expect(ap.planeStats.hp!.length).toBe(F6F.maxLevel + 1);
    expect(ap.planeStats.hpGrowth!.length).toBe(F6F.maxLevel + 1);
    expect(ap.planeStats.reload!.length).toBe(F6F.maxLevel + 1);
    expect(typeof ap.planeStats.speed).toBe("number");
    expect(typeof ap.planeStats.crashDamage).toBe("number");
    expect(ap.aligned).toBe(true);
  });

  it("marks fighters as interceptors and non-fighters correctly", () => {
    expect(F6F.aircraftPerformance!.interceptor.available).toBe(true);
    expect(ME155.aircraftPerformance!.interceptor.available).toBe(true);
    // A torpedo bomber is not an interceptor.
    expect(TENZAN.aircraftPerformance!.interceptor.available).toBe(false);
    expect(TENZAN.aircraftPerformance!.interceptor.reload).toBeNull();
  });
});

/* ---------------------------------------------------------------------------
 * Armaments payload.
 * ------------------------------------------------------------------------- */

describe("armaments", () => {
  it("preserves aircraft guns where source-backed", () => {
    const guns = ME155.aircraftPerformance!.armaments.filter((a) => a.kind === "gun");
    expect(guns.length).toBeGreaterThan(0);
    expect(guns[0]!.damage!.length).toBe(ME155.maxLevel + 1);
    expect(typeof guns[0]!.name).toBe("string");
  });

  it("preserves bombs where source-backed", () => {
    const bombs = F6F.aircraftPerformance!.armaments.filter((a) => a.kind === "bomb");
    expect(bombs.length).toBeGreaterThan(0);
    expect(bombs[0]!.airdrop).toBe(true);
    expect(bombs[0]!.armorModifiers).not.toBeNull();
  });

  it("preserves torpedoes where source-backed, with the armor mapping", () => {
    const torps = TENZAN.aircraftPerformance!.armaments.filter((a) => a.kind === "torpedo");
    expect(torps.length).toBeGreaterThan(0);
    // Aerial torpedoes hit heavy armor hardest — an ordering check of the mapping.
    const am = torps[0]!.armorModifiers!;
    expect(am.heavy).toBeGreaterThan(am.light);
  });

  it("preserves barrage references and raw weapon/bullet type", () => {
    const arm = TENZAN.aircraftPerformance!.armaments.find((a) => a.kind === "torpedo")!;
    expect(arm.barrageIds.length).toBeGreaterThan(0);
    expect(typeof arm.barrageIds[0]).toBe("string");
    expect(arm.rawRefs.barrageId).toBe(arm.barrageIds[0]);
    expect(typeof arm.weaponType).toBe("number");
    expect(typeof arm.bulletType).toBe("number");
  });

  it("derives kind only from the source, marking unmapped weapon_types unknown + warned", () => {
    // Depth-charge armaments (weapon_type 25) must not be guessed as a bomb.
    const unknownArms = equipment
      .filter((e) => e.aircraftPerformance)
      .flatMap((e) => e.aircraftPerformance!.armaments)
      .filter((a) => a.kind === "unknown");
    expect(unknownArms.length).toBeGreaterThan(0);
    for (const a of unknownArms) {
      expect(a.warnings.length).toBeGreaterThan(0);
      // The raw fields are still preserved — nothing is lost, only unlabelled.
      expect(typeof a.weaponType).toBe("number");
    }
  });
});

/* ---------------------------------------------------------------------------
 * Enhancement-level accessor.
 * ------------------------------------------------------------------------- */

describe("getEquipmentAircraftPerformanceAtLevel", () => {
  it("returns the +0 plane and armament values", () => {
    const r = getEquipmentAircraftPerformanceAtLevel(F6F, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.performance.planeStats.hp).toBe(F6F.aircraftPerformance!.planeStats.hp![0]);
    const gun = r.performance.armaments.find((a) => a.kind === "gun")!;
    const srcGun = F6F.aircraftPerformance!.armaments.find((a) => a.kind === "gun")!;
    expect(gun.damage).toBe(srcGun.damage![0]);
  });

  it("returns the values at max enhancement", () => {
    const max = F6F.maxLevel;
    const r = getEquipmentAircraftPerformanceAtLevel(F6F, max);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.performance.planeStats.hp).toBe(F6F.aircraftPerformance!.planeStats.hp![max]);
  });

  it("rejects an invalid enhancement level", () => {
    const neg = getEquipmentAircraftPerformanceAtLevel(F6F, -1);
    expect(neg.ok).toBe(false);
    if (neg.ok) return;
    expect(neg.error.code).toBe("enhancement-level-out-of-range");

    const frac = getEquipmentAircraftPerformanceAtLevel(F6F, 2.5);
    expect(frac.ok).toBe(false);
    if (frac.ok) return;
    expect(frac.error.code).toBe("enhancement-level-not-integer");
  });

  it("errors for equipment with no aircraft performance", () => {
    const r = getEquipmentAircraftPerformanceAtLevel(CL_GUN, 0);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("no-aircraft-performance");
  });

  it("returns null (not 0) for missing fields and never NaN across the corpus", () => {
    for (const e of equipment) {
      if (e.aircraftPerformance === undefined) continue;
      for (let lvl = 0; lvl <= e.maxLevel; lvl++) {
        const r = getEquipmentAircraftPerformanceAtLevel(e, lvl);
        expect(r.ok).toBe(true);
        if (!r.ok) continue;
        const p = r.performance;
        for (const v of [p.planeStats.hp, p.planeStats.speed, p.interceptor.reload]) {
          if (v !== null) expect(Number.isNaN(v)).toBe(false);
        }
        for (const a of p.armaments) {
          for (const v of [a.damage, a.reload, a.coefficient]) {
            if (v !== null) expect(Number.isNaN(v)).toBe(false);
          }
        }
        if (e.aircraftPerformance.interceptor.available === false) {
          expect(p.interceptor.available).toBe(false);
        }
      }
    }
  });
});

/* ---------------------------------------------------------------------------
 * Corpus invariants.
 * ------------------------------------------------------------------------- */

describe("corpus invariants", () => {
  it("keeps aircraft and weapon performance mutually exclusive", () => {
    for (const e of equipment) {
      if (e.aircraftPerformance !== undefined) expect(e.weaponPerformance).toBeUndefined();
    }
  });

  it("has no NaN anywhere in normalized aircraft series", () => {
    for (const e of equipment) {
      const ap = e.aircraftPerformance;
      if (ap === undefined) continue;
      const series = [ap.planeStats.hp, ap.planeStats.hpGrowth, ap.planeStats.reload];
      for (const a of ap.armaments) series.push(a.damage, a.reload, a.coefficient);
      for (const s of series) {
        if (s === null) continue;
        for (const x of s) expect(Number.isNaN(x)).toBe(false);
      }
    }
  });
});
