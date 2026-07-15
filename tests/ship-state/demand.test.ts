import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HullType, Ship, Skill, type InferredEffect } from "../../src/normalization/schemas.ts";
import { shipAtAppliedState, type AppliedShipState } from "../../src/ship-state/applied.ts";
import {
  getShipDemandProfile,
  getShipStatDemand,
  type ShipDemandContext,
} from "../../src/ship-state/demand.ts";

/**
 * Ship Demand Profile v0.
 *
 * Real ships drive the hull / formation / slot behavior; synthetic skills drive
 * the accepted-effect behavior, so each rule is exercised deterministically. The
 * profile reads ONLY Applied Ship State, never the legacy top-level fields.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string): unknown =>
  JSON.parse(readFileSync(resolve(projectRoot, rel), "utf8"));

const ships = z.array(Ship).parse(read("data/generated/master/ships.json"));
const hulls = z.array(HullType).parse(read("data/generated/master/hulls.json"));

const byName = (name: string): Ship => {
  const ship = ships.find((s) => s.names.en === name);
  if (ship === undefined) throw new Error(`fixture ship not found: ${name}`);
  return ship;
};

const applied = (name: string): AppliedShipState => {
  const r = shipAtAppliedState(byName(name), {
    limitBreakStage: "max",
    retrofitMode: "none",
    hulls,
  });
  if (!r.ok) throw new Error(`applied state failed for ${name}: ${r.error.code}`);
  return r.state;
};

const enterprise = applied("Enterprise"); // cv, main, aircraft slots
const warspite = applied("Warspite"); // bb, main, gun+aa slots
const ayanami = applied("Ayanami"); // dd, vanguard, torpedo slots
const u81 = applied("U-81"); // ss, submarine, sub-torpedo slot

const weightOf = (p: ReturnType<typeof getShipDemandProfile>, stat: string): number | null =>
  p.statDemands.find((d) => d.stat === stat)?.weight ?? null;

/* ---------------------------------------------------------------------------
 * Synthetic skill helpers — for the accepted-effect rules.
 * ------------------------------------------------------------------------- */

function selfBuff(stat: InferredEffect["stat"]): InferredEffect {
  return {
    family: "stat-buff",
    target: { kind: "self" },
    stat,
    parameterIndex: 1,
    conditionality: "unresolved",
    confidence: "high",
    source: "description-text",
    evidence: `increases this ship's ${stat}`,
  };
}

function fleetAllBuff(stat: InferredEffect["stat"]): InferredEffect {
  return {
    family: "stat-buff",
    target: { kind: "fleet-all", selfInclusion: "unresolved" },
    stat,
    parameterIndex: 1,
    conditionality: "unresolved",
    confidence: "high",
    source: "description-text",
    evidence: `increases the fleet's ${stat}`,
  };
}

function makeSkill(id: string, effects: InferredEffect[]): Skill {
  return {
    id,
    sourceIds: { mrlar: id },
    name: `Test Skill ${id}`,
    description: "",
    opsiDescription: null,
    type: { id: 1, code: "offensive" },
    maxLevel: 10,
    values: [],
    opsiValues: null,
    parameters: [],
    inferredEffects: effects,
    iconRef: null,
    provenance: {},
    warnings: [],
  };
}

/** A synthetic state carrying the given skill ids, based on a real ship. */
const withSkills = (base: AppliedShipState, skillIds: number[]): AppliedShipState => ({
  ...base,
  skillIds,
});

/* ---------------------------------------------------------------------------
 * Hull demand.
 * ------------------------------------------------------------------------- */

describe("hull demand", () => {
  it("gives a carrier top AVI demand and a carrier role hint", () => {
    const p = getShipDemandProfile(enterprise);
    expect(p.statDemands[0]?.stat).toBe("avi");
    expect(weightOf(p, "avi")).toBeGreaterThan(0);
    expect(p.roleHints).toContain("carrier");
  });

  it("gives a battleship top FP demand", () => {
    const p = getShipDemandProfile(warspite);
    expect(p.statDemands[0]?.stat).toBe("fp");
  });

  it("gives a destroyer TRP and EVA demand", () => {
    const p = getShipDemandProfile(ayanami);
    expect(weightOf(p, "trp")).toBeGreaterThan(0);
    expect(weightOf(p, "eva")).toBeGreaterThan(0);
  });

  it("gives a submarine TRP and OXYGEN demand and a submarine role hint", () => {
    const p = getShipDemandProfile(u81);
    expect(weightOf(p, "trp")).toBeGreaterThan(0);
    expect(weightOf(p, "oxygen")).toBeGreaterThan(0);
    expect(p.roleHints).toContain("submarine");
  });

  it("never lets oxygen demand appear on a non-submarine", () => {
    for (const p of [getShipDemandProfile(enterprise), getShipDemandProfile(warspite)]) {
      expect(weightOf(p, "oxygen")).toBeNull();
    }
  });
});

/* ---------------------------------------------------------------------------
 * Formation side.
 * ------------------------------------------------------------------------- */

describe("formation side", () => {
  it("raises survival demand for a vanguard ship", () => {
    const p = getShipDemandProfile(ayanami);
    const eva = p.statDemands.find((d) => d.stat === "eva");
    expect(eva).toBeDefined();
    expect(eva!.reason.some((r) => r.includes("vanguard"))).toBe(true);
    expect(eva!.source).toContain("formation");
  });

  it("weights HP for a main-fleet ship via the main-fleet adjustment", () => {
    const p = getShipDemandProfile(warspite);
    const hp = p.statDemands.find((d) => d.stat === "hp");
    expect(hp).toBeDefined();
    expect(hp!.reason.some((r) => r.includes("main fleet"))).toBe(true);
  });
});

/* ---------------------------------------------------------------------------
 * Equipment slots.
 * ------------------------------------------------------------------------- */

describe("equipment slots", () => {
  it("adds AVI demand from aircraft slots", () => {
    const avi = getShipDemandProfile(enterprise).statDemands.find((d) => d.stat === "avi");
    expect(avi).toBeDefined();
    expect(avi!.source).toContain("slots");
    expect(avi!.reason.some((r) => r.includes("AVI-type slot"))).toBe(true);
    expect(getShipDemandProfile(enterprise).roleHints).toContain("aviation");
  });

  it("adds TRP demand from torpedo slots", () => {
    const trp = getShipDemandProfile(ayanami).statDemands.find((d) => d.stat === "trp");
    expect(trp).toBeDefined();
    expect(trp!.source).toContain("slots");
    expect(getShipDemandProfile(ayanami).roleHints).toContain("torpedo");
  });
});

/* ---------------------------------------------------------------------------
 * Accepted skill effects.
 * ------------------------------------------------------------------------- */

describe("accepted skill effects", () => {
  it("raises the demanded stat for an accepted SELF buff", () => {
    const ctx: ShipDemandContext = { getSkill: (id) => (id === "9001" ? makeSkill("9001", [selfBuff("hit")]) : null) };
    const state = withSkills(warspite, [9001]);
    const base = weightOf(getShipDemandProfile(warspite), "hit") ?? 0;
    const p = getShipDemandProfile(state, ctx);
    const hit = p.statDemands.find((d) => d.stat === "hit")!;
    expect(hit.weight).toBeGreaterThan(base);
    expect(hit.source).toContain("accepted-effects");
    expect(hit.reason.some((r) => r.includes("accepted self HIT buff"))).toBe(true);
  });

  it("turns a fleet-all buff into a support-buffer hint, not self demand", () => {
    // AVI is not a battleship hull/slot demand, so any AVI demand could only come
    // from the effect. A fleet-all buff must NOT create it.
    const ctx: ShipDemandContext = { getSkill: (id) => (id === "9002" ? makeSkill("9002", [fleetAllBuff("avi")]) : null) };
    const p = getShipDemandProfile(withSkills(warspite, [9002]), ctx);
    expect(p.roleHints).toContain("support-buffer");
    expect(weightOf(p, "avi")).toBeNull();
  });

  it("does not add demand for a deferred-known skill, but warns it is unmodeled", () => {
    // The skill has NO inferred effect (its clause was deferred), and coverage
    // marks it deferred-known. Demand must be unchanged and a warning raised.
    const ctx: ShipDemandContext = {
      getSkill: (id) => (id === "9003" ? makeSkill("9003", []) : null),
      skillCoverage: [{ skillId: "9003", disposition: "deferred-known" }],
    };
    const withCtx = getShipDemandProfile(withSkills(warspite, [9003]), ctx);
    const without = getShipDemandProfile(warspite);
    expect(withCtx.statDemands).toEqual(without.statDemands);
    expect(withCtx.warnings.some((w) => w.code === "deferred-skill-effects-not-modeled")).toBe(true);
  });

  it("warns when a demanded stat cannot be supplied by equipment (crit)", () => {
    const ctx: ShipDemandContext = { getSkill: (id) => (id === "9004" ? makeSkill("9004", [selfBuff("crit_rate")]) : null) };
    const p = getShipDemandProfile(withSkills(warspite, [9004]), ctx);
    expect(weightOf(p, "crit_rate")).toBeGreaterThan(0);
    expect(p.warnings.some((w) => w.code === "stat-not-supplied-by-equipment")).toBe(true);
  });
});

/* ---------------------------------------------------------------------------
 * Weights, confidence, warnings.
 * ------------------------------------------------------------------------- */

describe("weights and safety", () => {
  it("caps every weight at 1.0 and never produces NaN, over a corpus sample", () => {
    const sample = ships.slice(0, 120);
    for (const ship of sample) {
      const r = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "none", hulls });
      if (!r.ok) continue;
      const p = getShipDemandProfile(r.state);
      for (const d of p.statDemands) {
        expect(Number.isNaN(d.weight)).toBe(false);
        expect(d.weight).toBeGreaterThan(0);
        expect(d.weight).toBeLessThanOrEqual(1.0);
      }
    }
  });

  it("does not let repeated sources explode a single stat past the cap", () => {
    // Contrived: many aircraft slots + carrier hull + a self AVI buff all push AVI.
    const ctx: ShipDemandContext = { getSkill: (id) => (id === "9005" ? makeSkill("9005", [selfBuff("avi")]) : null) };
    const p = getShipDemandProfile(withSkills(enterprise, [9005]), ctx);
    expect(weightOf(p, "avi")).toBeLessThanOrEqual(1.0);
  });

  it("returns low/unknown confidence and a warning for an unmapped hull", () => {
    const special: AppliedShipState = { ...warspite, hullType: { id: 12, code: "ar" } };
    const p = getShipDemandProfile(special);
    expect(p.confidence === "low" || p.confidence === "unknown").toBe(true);
    expect(p.confidence).not.toBe("high");
    expect(p.warnings.some((w) => w.code === "unsupported-hull-demand")).toBe(true);
  });

  it("reports high confidence for a common hull with stats and slots", () => {
    expect(getShipDemandProfile(enterprise).confidence).toBe("high");
  });
});

/* ---------------------------------------------------------------------------
 * Determinism and the single-stat accessor.
 * ------------------------------------------------------------------------- */

describe("determinism and accessor", () => {
  it("produces a byte-identical profile on repeated calls", () => {
    expect(JSON.stringify(getShipDemandProfile(ayanami))).toBe(
      JSON.stringify(getShipDemandProfile(ayanami)),
    );
  });

  it("orders stat demands by descending weight", () => {
    const w = getShipDemandProfile(ayanami).statDemands.map((d) => d.weight);
    expect(w).toEqual([...w].sort((a, b) => b - a));
  });

  it("getShipStatDemand returns the matching demand or null", () => {
    expect(getShipStatDemand(enterprise, "avi")?.stat).toBe("avi");
    expect(getShipStatDemand(enterprise, "oxygen")).toBeNull();
  });
});
