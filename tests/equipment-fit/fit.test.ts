import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Equipment, HullType, Ship } from "../../src/normalization/schemas.ts";
import { shipAtAppliedState, type AppliedShipState } from "../../src/ship-state/applied.ts";
import {
  analyzeEquipmentFit,
  rankEquipmentFits,
  type EquipmentFitAnalysis,
} from "../../src/equipment-fit/fit.ts";

/**
 * Equipment Fit Engine v0.
 *
 * Real ships + real equipment drive the integration; synthetic equipment drives
 * the precise stat-scaling and unmodeled-performance behavior. The engine reads
 * ship data ONLY through Applied Ship State, and compatibility ONLY through the
 * existing authority.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string): unknown =>
  JSON.parse(readFileSync(resolve(projectRoot, rel), "utf8"));

const ships = z.array(Ship).parse(read("data/generated/master/ships.json"));
const hulls = z.array(HullType).parse(read("data/generated/master/hulls.json"));
const equipment = z.array(Equipment).parse(read("data/generated/master/equipment.json"));

const applied = (name: string): AppliedShipState => {
  const ship = ships.find((s) => s.names.en === name);
  if (ship === undefined) throw new Error(`fixture ship not found: ${name}`);
  const r = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "none", hulls });
  if (!r.ok) throw new Error(`applied failed for ${name}`);
  return r.state;
};

const enterprise = applied("Enterprise"); // cv, aircraft slots
const warspite = applied("Warspite"); // bb, gun slots
const ayanami = applied("Ayanami"); // dd, vanguard, aux slots

const byType = (code: string): Equipment =>
  [...equipment]
    .filter((e) => e.type.code === code && e.stats.length > 0)
    .sort((a, b) => a.id.localeCompare(b.id))[0]!;

const fighter = byType("fighter");
const bbGun = byType("bb_gun");

const slotAccepting = (state: AppliedShipState, typeId: number) => {
  const slot = state.equipmentSlots.find((s) => s.equipmentTypes.includes(typeId));
  if (slot === undefined) throw new Error(`no slot accepting type ${typeId}`);
  return slot;
};

const ok = (r: ReturnType<typeof analyzeEquipmentFit>): EquipmentFitAnalysis => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
  return r.analysis;
};

/* ---------------------------------------------------------------------------
 * Synthetic equipment — for precise scaling / warning control.
 * ------------------------------------------------------------------------- */

function makeEquipment(patch: Partial<Equipment> & { id: string }): Equipment {
  return {
    sourceIds: { mrlar: patch.id },
    names: { en: `Test ${patch.id}` },
    aliases: [],
    type: { id: 10, code: "auxiliary" },
    rarity: { id: 3, code: "rare" },
    faction: { id: 0, code: "universal" },
    maxLevel: 0,
    hullRestriction: [],
    equippableMain: [],
    equippableSub: [],
    stats: [],
    skillIds: [],
    hasWeapon: false,
    hasAircraft: false,
    labels: [],
    speciality: "",
    tech: 1,
    limitGroup: 0,
    obtainable: true,
    important: false,
    iconRef: null,
    provenance: {},
    warnings: [],
    ...patch,
  };
}

/** An auxiliary equippable on the given hull id, carrying one stat line. */
const auxWith = (id: string, hullId: number, stat: string, values: number[]): Equipment =>
  makeEquipment({
    id,
    type: { id: 10, code: "auxiliary" },
    equippableMain: [hullId],
    maxLevel: values.length - 1,
    stats: [{ stat, values }],
  });

const ayaHullId = ayanami.hullType.id; // dd == 1
const ayaAuxSlot = slotAccepting(ayanami, 10);

/* ---------------------------------------------------------------------------
 * Compatibility gate.
 * ------------------------------------------------------------------------- */

describe("compatibility gate", () => {
  it("scores a compatible item", () => {
    const a = ok(analyzeEquipmentFit(enterprise, slotAccepting(enterprise, 7), fighter, fighter.maxLevel));
    expect(a.compatible).toBe(true);
    expect(a.scoreBreakdown.compatibilityScore).toBe(100);
  });

  it("returns compatible:false and fitScore 0 for an incompatible item", () => {
    // A fighter cannot go in a battleship's main-gun slot.
    const a = ok(analyzeEquipmentFit(warspite, slotAccepting(warspite, 4), fighter, fighter.maxLevel));
    expect(a.compatible).toBe(false);
    expect(a.fitScore).toBe(0);
    expect(a.scoreBreakdown.totalFitScore).toBe(0);
    expect(a.warnings.some((w) => w.code === "incompatible")).toBe(true);
    expect(a.matchedContributions).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * Stat contribution × demand.
 * ------------------------------------------------------------------------- */

describe("stat matching", () => {
  it("raises the score when a contribution matches ship demand", () => {
    // Ayanami (dd) demands EVA. An EVA aux scores; an aux with no stats does not.
    const evaAux = auxWith("t-eva", ayaHullId, "eva", [10, 20, 30]);
    const emptyAux = makeEquipment({ id: "t-empty", equippableMain: [ayaHullId], maxLevel: 0 });
    const withMatch = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, evaAux, 2));
    const without = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, emptyAux, 0));
    expect(withMatch.matchedContributions.some((m) => m.stat === "eva")).toBe(true);
    expect(withMatch.scoreBreakdown.statMatchScore).toBeGreaterThan(
      without.scoreBreakdown.statMatchScore,
    );
  });

  it("puts a stat the ship does not demand in unmatched, adding no score", () => {
    // No hull demands LUCK, so it can only ever be unmatched.
    const luckAux = auxWith("t-luck", ayaHullId, "luck", [10, 20, 30]);
    const a = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, luckAux, 2));
    expect(a.unmatchedContributions.some((m) => m.stat === "luck")).toBe(true);
    expect(a.matchedContributions).toEqual([]);
    expect(a.scoreBreakdown.statMatchScore).toBe(0);
  });

  it("does not let a large HP number dominate a modest EVA number", () => {
    // HP is scaled with a large denominator: a +250 HP item reaches the same
    // strength as a +35 EVA item, so raw magnitude alone cannot win.
    const bigHp = auxWith("t-hp", ayaHullId, "hp", [250]);
    const modestEva = auxWith("t-eva2", ayaHullId, "eva", [35]);
    const hp = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, bigHp, 0));
    const eva = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, modestEva, 0));
    const hpStrength = hp.matchedContributions.find((m) => m.stat === "hp")!.strength;
    const evaStrength = eva.matchedContributions.find((m) => m.stat === "eva")!.strength;
    // A 7x larger HP number does NOT yield a larger strength than the small EVA.
    expect(hpStrength).toBeLessThanOrEqual(evaStrength + 1e-9);
    expect(hpStrength).toBeLessThanOrEqual(1);
  });
});

/* ---------------------------------------------------------------------------
 * Enhancement level + empty contribution.
 * ------------------------------------------------------------------------- */

describe("enhancement level and empty contributions", () => {
  it("returns a clear error for an invalid enhancement level", () => {
    const r = analyzeEquipmentFit(enterprise, slotAccepting(enterprise, 7), fighter, 999);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("invalid-enhancement-level");
    expect(r.error.maxLevel).toBe(fighter.maxLevel);
  });

  it("gives an item with no stat contribution a low/unknown fit, not an error", () => {
    const emptyAux = makeEquipment({ id: "t-none", equippableMain: [ayaHullId], maxLevel: 0 });
    const a = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, emptyAux, 0));
    expect(a.compatible).toBe(true);
    expect(["low", "unknown"]).toContain(a.confidence);
    expect(a.matchedContributions).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * Unsupported performance warnings.
 * ------------------------------------------------------------------------- */

describe("unsupported performance warnings", () => {
  it("warns weapon-performance-not-modeled for a weapon", () => {
    const gun = makeEquipment({
      id: "t-weapon",
      type: { id: 1, code: "dd_gun" },
      equippableMain: [ayaHullId],
      maxLevel: 1,
      stats: [{ stat: "fp", values: [10, 12] }],
      hasWeapon: true,
    });
    const a = ok(analyzeEquipmentFit(ayanami, slotAccepting(ayanami, 1), gun, 1));
    expect(a.warnings.some((w) => w.code === "weapon-performance-not-modeled")).toBe(true);
    // It still scores from its FP stat line.
    expect(a.matchedContributions.some((m) => m.stat === "fp")).toBe(true);
  });

  it("warns aircraft-performance-not-modeled for aircraft", () => {
    const plane = ok(analyzeEquipmentFit(enterprise, slotAccepting(enterprise, 7), fighter, fighter.maxLevel));
    expect(fighter.hasAircraft).toBe(true);
    expect(plane.warnings.some((w) => w.code === "aircraft-performance-not-modeled")).toBe(true);
  });

  it("warns equipment-skills-not-modeled when the item has skills", () => {
    const skilled = auxWith("t-skill", ayaHullId, "hp", [10, 20]);
    const withSkill = makeEquipment({ ...skilled, skillIds: [6000] });
    const a = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, withSkill, 1));
    expect(a.warnings.some((w) => w.code === "equipment-skills-not-modeled")).toBe(true);
  });

  it("lowers confidence below high when performance is unmodeled", () => {
    const gun = ok(analyzeEquipmentFit(warspite, slotAccepting(warspite, 4), bbGun, bbGun.maxLevel));
    expect(gun.compatible).toBe(true);
    expect(gun.confidence).not.toBe("high");
  });
});

/* ---------------------------------------------------------------------------
 * Demand warnings preserved.
 * ------------------------------------------------------------------------- */

describe("demand warnings", () => {
  it("surfaces demand-profile warnings for an unmapped hull", () => {
    const special: AppliedShipState = { ...ayanami, hullType: { id: 12, code: "ar" } };
    const aux = auxWith("t-ar", 12, "hp", [10, 20]);
    const a = ok(analyzeEquipmentFit(special, ayaAuxSlot, aux, 1));
    expect(a.warnings.some((w) => w.code === "demand-profile-warning")).toBe(true);
    // An unmapped hull's demand is not a firm basis for a high-confidence fit.
    expect(a.confidence).not.toBe("high");
  });
});

/* ---------------------------------------------------------------------------
 * No NaN across a corpus sample.
 * ------------------------------------------------------------------------- */

describe("safety", () => {
  it("never produces NaN or out-of-range scores across a sample", () => {
    const shipSample = [enterprise, warspite, ayanami];
    const equipSample = equipment.slice(0, 60);
    for (const state of shipSample) {
      for (const slot of state.equipmentSlots) {
        for (const e of equipSample) {
          const r = analyzeEquipmentFit(state, slot, e, 0);
          if (!r.ok) continue;
          const a = r.analysis;
          expect(Number.isNaN(a.fitScore)).toBe(false);
          expect(a.fitScore).toBeGreaterThanOrEqual(0);
          expect(a.fitScore).toBeLessThanOrEqual(100);
          for (const v of Object.values(a.scoreBreakdown)) {
            expect(Number.isNaN(v)).toBe(false);
          }
          for (const m of a.matchedContributions) expect(Number.isNaN(m.matchedValue)).toBe(false);
        }
      }
    }
  });
});

/* ---------------------------------------------------------------------------
 * Ranking.
 * ------------------------------------------------------------------------- */

describe("ranking", () => {
  it("ranks compatible-first, then by descending fit score, deterministically", () => {
    const evaAux = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, auxWith("r-eva", ayaHullId, "eva", [10, 20, 30]), 2));
    const emptyAux = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, makeEquipment({ id: "r-empty", equippableMain: [ayaHullId] }), 0));
    const incompat = ok(analyzeEquipmentFit(ayanami, ayaAuxSlot, fighter, fighter.maxLevel));

    const ranked = rankEquipmentFits([incompat, emptyAux, evaAux]);
    expect(ranked[0]!.compatible).toBe(true);
    expect(ranked[ranked.length - 1]!.compatible).toBe(false);
    // Descending fit score among compatibles.
    const scores = ranked.filter((a) => a.compatible).map((a) => a.fitScore);
    expect(scores).toEqual([...scores].sort((x, y) => y - x));
    // Deterministic.
    expect(JSON.stringify(rankEquipmentFits([incompat, emptyAux, evaAux]))).toBe(
      JSON.stringify(rankEquipmentFits([evaAux, incompat, emptyAux])),
    );
  });
});
