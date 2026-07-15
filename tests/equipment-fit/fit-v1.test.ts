import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Equipment, HullType, Ship, Skill } from "../../src/normalization/schemas.ts";
import { shipAtAppliedState, type AppliedShipState } from "../../src/ship-state/applied.ts";
import { analyzeEquipmentFit } from "../../src/equipment-fit/fit.ts";
import {
  analyzeEquipmentFitV1,
  rankEquipmentFitsV1,
  type EquipmentFitAnalysisV1,
  type EquipmentFitContextV1,
} from "../../src/equipment-fit/fit-v1.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string): unknown =>
  JSON.parse(readFileSync(resolve(projectRoot, rel), "utf8"));
const ships = z.array(Ship).parse(read("data/generated/master/ships.json"));
const hulls = z.array(HullType).parse(read("data/generated/master/hulls.json"));
const equipment = z.array(Equipment).parse(read("data/generated/master/equipment.json"));
const skills = z.array(Skill).parse(read("data/generated/master/skills.json"));

const applied = (name: string): AppliedShipState => {
  const ship = ships.find((s) => s.names.en === name)!;
  const r = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "none", hulls });
  if (!r.ok) throw new Error(name);
  return r.state;
};
const eq = (id: string): Equipment => equipment.find((e) => e.id === id)!;
const slotFor = (s: AppliedShipState, typeId: number) =>
  s.equipmentSlots.find((x) => x.equipmentTypes.includes(typeId))!;
const ok = (r: ReturnType<typeof analyzeEquipmentFitV1>): EquipmentFitAnalysisV1 => {
  if (!r.ok) throw new Error("expected ok");
  return r.analysis;
};

const warspite = applied("Warspite"); // bb
const bremerton = applied("Bremerton"); // ca
const belfast = applied("Belfast"); // cl
const enterprise = applied("Enterprise"); // cv

const DP_GUN = eq("11280"); // Twin 127mm Mk 16 DP (bb secondary)
const CA_GUN = eq("13000"); // Triple 203mm (Improved)
const TORP = eq("15200"); // 533mm Triple Torpedo Mk 17
const F6F = eq("17300"); // F6F Hellcat
const ME155 = eq("47100"); // Messerschmitt Me-155A (interceptor)
const TENZAN = eq("38100"); // Tenzan (torpedo bomber)
const AIR_RADAR = eq("1100"); // prose-only skill

describe("compatibility gate", () => {
  it("incompatible item returns compatible:false and score 0", () => {
    const a = ok(analyzeEquipmentFitV1(warspite, slotFor(warspite, 4), F6F, F6F.maxLevel));
    expect(a.compatible).toBe(false);
    expect(a.fitScore).toBe(0);
  });
  it("v0 behavior remains intact (v1 does not mutate v0 results)", () => {
    const v0 = analyzeEquipmentFit(warspite, slotFor(warspite, 2), DP_GUN, DP_GUN.maxLevel);
    expect(v0.ok).toBe(true);
    if (v0.ok) expect(v0.analysis.scoreBreakdown).not.toHaveProperty("weaponMatchScore");
  });
});

describe("weapon score", () => {
  it("weaponPerformance increases weaponMatchScore for a real weapon", () => {
    const a = ok(analyzeEquipmentFitV1(warspite, slotFor(warspite, 2), DP_GUN, DP_GUN.maxLevel));
    expect(a.scoreBreakdown.weaponMatchScore).toBeGreaterThan(0);
    expect(a.weaponSummary).not.toBeNull();
    expect(a.warnings).toContain("weapon-score-heuristic");
  });
  it("lower reload improves the weapon heuristic when otherwise comparable", () => {
    const ctx: EquipmentFitContextV1 = { targetArmor: "medium" };
    const fast = ok(analyzeEquipmentFitV1(bremerton, slotFor(bremerton, 3), CA_GUN, CA_GUN.maxLevel, {}, ctx));
    // Synthetic: same item but far slower reload -> lower score.
    const slow: Equipment = {
      ...CA_GUN,
      id: "test-slow",
      weaponPerformance: { ...CA_GUN.weaponPerformance!, reload: CA_GUN.weaponPerformance!.reload!.map(() => 9000) },
    };
    const slowA = ok(analyzeEquipmentFitV1(bremerton, slotFor(bremerton, 3), slow, CA_GUN.maxLevel, {}, ctx));
    expect(fast.scoreBreakdown.weaponMatchScore).toBeGreaterThan(slowA.scoreBreakdown.weaponMatchScore);
  });
  it("targetArmor changes score when armorModifiers differ", () => {
    const light = ok(analyzeEquipmentFitV1(belfast, slotFor(belfast, 5), TORP, TORP.maxLevel, {}, { targetArmor: "light" }));
    const heavy = ok(analyzeEquipmentFitV1(belfast, slotFor(belfast, 5), TORP, TORP.maxLevel, {}, { targetArmor: "heavy" }));
    // Torpedoes are anti-heavy — heavy target should score higher.
    expect(heavy.scoreBreakdown.weaponMatchScore).toBeGreaterThan(light.scoreBreakdown.weaponMatchScore);
    expect(light.warnings).not.toContain("no-stage-armor-context");
  });
  it("missing targetArmor emits no-stage-armor-context", () => {
    const a = ok(analyzeEquipmentFitV1(warspite, slotFor(warspite, 2), DP_GUN, DP_GUN.maxLevel));
    expect(a.warnings).toContain("no-stage-armor-context");
  });
  it("surfaces barrage presence without resolving it", () => {
    const a = ok(analyzeEquipmentFitV1(warspite, slotFor(warspite, 2), DP_GUN, DP_GUN.maxLevel));
    expect(a.weaponSummary!.barragePresent).toBe(true);
    expect(a.warnings).toContain("barrage-not-resolved");
  });
});

describe("aircraft score", () => {
  it("aircraftPerformance increases aircraftMatchScore for a real aircraft", () => {
    const a = ok(analyzeEquipmentFitV1(enterprise, slotFor(enterprise, 7), F6F, F6F.maxLevel));
    expect(a.scoreBreakdown.aircraftMatchScore).toBeGreaterThan(0);
    expect(a.aircraftSummary).not.toBeNull();
    expect(a.warnings).toContain("aircraft-score-heuristic");
  });
  it("high aircraftPressure / preferInterception improves interceptor scoring", () => {
    const slot = slotFor(enterprise, 7);
    const plain = ok(analyzeEquipmentFitV1(enterprise, slot, ME155, ME155.maxLevel));
    const pressured = ok(analyzeEquipmentFitV1(enterprise, slot, ME155, ME155.maxLevel, {}, { aircraftPressure: "high" }));
    expect(ME155.aircraftPerformance!.interceptor.available).toBe(true);
    expect(pressured.scoreBreakdown.aircraftMatchScore).toBeGreaterThan(plain.scoreBreakdown.aircraftMatchScore);
  });
  it("missing aircraftPressure emits no-aircraft-pressure-context", () => {
    const a = ok(analyzeEquipmentFitV1(enterprise, slotFor(enterprise, 8), TENZAN, TENZAN.maxLevel));
    expect(a.warnings).toContain("no-aircraft-pressure-context");
  });
});

describe("effects and safety", () => {
  it("prose-only equipment skill adds no positive score and is surfaced", () => {
    const slot = belfast.equipmentSlots.find((s) => s.equipmentTypes.includes(10))!;
    const a = ok(analyzeEquipmentFitV1(belfast, slot, AIR_RADAR, AIR_RADAR.maxLevel, { skills }));
    expect(a.scoreBreakdown.effectAwarenessScore).toBe(0);
    expect(a.warnings).toContain("equipment-skill-prose-only");
    expect(a.effectSummary).not.toBeNull();
  });
  it("produces no NaN and 0..100 scores across a corpus sample", () => {
    const states = [warspite, bremerton, belfast, enterprise];
    for (const s of states) {
      for (const slot of s.equipmentSlots) {
        for (const item of equipment.slice(0, 40)) {
          const r = analyzeEquipmentFitV1(s, slot, item, 0, {}, { targetArmor: "medium" });
          if (!r.ok) continue;
          const b = r.analysis.scoreBreakdown;
          for (const v of Object.values(b)) {
            expect(Number.isNaN(v)).toBe(false);
          }
          expect(r.analysis.fitScore).toBeGreaterThanOrEqual(0);
          expect(r.analysis.fitScore).toBeLessThanOrEqual(100);
        }
      }
    }
  });
});

describe("ranking", () => {
  it("is deterministic, compatible-first then fitScore desc", () => {
    const cands = [DP_GUN, CA_GUN, TORP].map((item) =>
      ok(analyzeEquipmentFitV1(bremerton, slotFor(bremerton, 3), item, item.maxLevel, {}, { targetArmor: "medium" })),
    );
    const r1 = rankEquipmentFitsV1(cands);
    const r2 = rankEquipmentFitsV1([...cands].reverse());
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
    const compatScores = r1.filter((a) => a.compatible).map((a) => a.fitScore);
    expect(compatScores).toEqual([...compatScores].sort((x, y) => y - x));
  });
});
