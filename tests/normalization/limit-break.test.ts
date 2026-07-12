import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Ship } from "../../src/normalization/schemas.ts";
import {
  getEquipmentSlotsAtStage,
  getOilCost,
  getShipStat,
  getSkillIdsAtStage,
  getStatBlock,
  hasShipStat,
  resolveStage,
  shipAtStage,
} from "../../src/normalization/ship-stats.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const ships = z
  .array(Ship)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/ships.json"), "utf8")),
  );

const ship = (name: string) => {
  const found = ships.find((s) => s.names.en === name);
  if (found === undefined) throw new Error(`fixture ship ${name} missing from master data`);
  return found;
};

/* ---------------------------------------------------------------------------
 * The stages themselves.
 * ------------------------------------------------------------------------- */

describe("limit-break stages", () => {
  it("keeps the corpus at 877 ships", () => {
    expect(ships.length).toBe(877);
  });

  it("gives every ship at least one stage", () => {
    for (const s of ships) {
      expect(s.limitBreakStages.length, s.id).toBeGreaterThan(0);
    }
  });

  it("orders stages deterministically, with explicit non-positional identity", () => {
    for (const s of ships) {
      s.limitBreakStages.forEach((st, i) => {
        expect(st.stage, s.id).toBe(i);
        expect(st.code, s.id).toBe(`lb${i}`);
        expect(st.isBase, s.id).toBe(i === 0);
        expect(st.isMax, s.id).toBe(i === s.limitBreakStages.length - 1);
      });
      // The source's own stage id, unique within the ship. A consumer never has
      // to infer which stage it is holding from where it sat in an array.
      const ids = s.limitBreakStages.map((st) => st.sourceStageId);
      expect(new Set(ids).size, s.id).toBe(ids.length);
    }
  });

  it("preserves the source's stage counts, including the ships that cannot limit break", () => {
    const counts = new Map<number, number>();
    for (const s of ships) {
      const n = s.limitBreakStages.length;
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    // Source truth: 874 ships have four stages; the three training Bulins have
    // one, because they cannot limit break at all.
    expect(counts.get(4)).toBe(874);
    expect(counts.get(1)).toBe(3);

    const single = ships.filter((s) => s.limitBreakStages.length === 1);
    for (const s of single) {
      expect(s.classification.isBulin, s.names.en).toBe(true);
      // With one stage, base IS max.
      expect(s.limitBreakStages[0]!.isBase).toBe(true);
      expect(s.limitBreakStages[0]!.isMax).toBe(true);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Per-stage stats, skills, slots and oil are all preserved.
 * ------------------------------------------------------------------------- */

describe("per-stage data", () => {
  const laffey = () => ship("Laffey");

  it("preserves the LB0 stat block", () => {
    const s = laffey();
    const base = resolveStage(s, "base")!;
    expect(base.stage).toBe(0);
    expect(base.stats!["hp"]).toBe(319);
    expect(base.stats!["fp"]).toBe(19);
    // And the legacy top-level field still IS the LB0 block.
    expect(s.baseStats).toEqual(base.stats);
  });

  it("preserves the max-LB stat block, which is a different block entirely", () => {
    const s = laffey();
    const max = resolveStage(s, "max")!;
    expect(max.stage).toBe(3);
    expect(max.stats!["hp"]).toBe(786);
    expect(getShipStat(s, "hp", "max")).toBe(786);
    expect(getShipStat(s, "hp", "base")).toBe(319);
    // The whole point: these are NOT the same ship-state.
    expect(getShipStat(s, "hp", "max")).not.toBe(getShipStat(s, "hp", "base"));
  });

  it("lets SKILLS differ by stage", () => {
    const s = laffey();
    expect(getSkillIdsAtStage(s, 0)).toEqual([10410]);
    expect(getSkillIdsAtStage(s, 1)).toEqual([10410, 29051]);
    expect(getSkillIdsAtStage(s, 3)).toEqual([10410, 29052]);
    // Corpus-wide: a skill unlock really is a limit-break event.
    const gained = ships.filter((x) => {
      const st = x.limitBreakStages;
      return st.length > 1 && st[st.length - 1]!.skillIds.length !== st[0]!.skillIds.length;
    });
    expect(gained.length).toBeGreaterThan(400);
  });

  it("lets EQUIPMENT SLOTS differ by stage — efficiency grows with limit break", () => {
    const s = laffey();
    const base = getEquipmentSlotsAtStage(s, "base");
    const max = getEquipmentSlotsAtStage(s, "max");
    expect(base[0]!.efficiency).toBe(1.2);
    expect(max[0]!.efficiency).toBe(1.4);
    expect(max[0]!.efficiency).toBeGreaterThan(base[0]!.efficiency);

    // This is precisely the old hazard: LB0 stats paired with LB3 slots.
    expect(s.equipmentSlots).toEqual(max);
    expect(s.baseStats).toEqual(resolveStage(s, "base")!.stats);
  });

  it("preserves oil cost per stage, verbatim", () => {
    const s = laffey();
    expect(getOilCost(s, 0)).toEqual({ start: 1, end: 3 });
    expect(getOilCost(s, 3)).toEqual({ start: 1, end: 9 });
    // Every ship, every stage, carries it — and none of it is inferred.
    for (const x of ships) {
      for (const st of x.limitBreakStages) {
        expect(st.oilCost, `${x.id} ${st.code}`).not.toBeNull();
        expect(st.oilCost!.end).toBeGreaterThan(0);
      }
    }
  });

  it("translates the level-cap sentinel once, and never propagates a zero cap", () => {
    const s = laffey();
    expect(resolveStage(s, 0)!.levelCap).toBe(70);
    // The source writes a literal 0 at the final stage for "no further cap". A
    // ship capped at level zero is not a thing.
    expect(resolveStage(s, 3)!.levelCap).toBeNull();
    for (const x of ships) {
      for (const st of x.limitBreakStages) {
        expect(st.levelCap === null || st.levelCap > 0, `${x.id} ${st.code}`).toBe(true);
      }
    }
  });
});

/* ---------------------------------------------------------------------------
 * The basis metadata — the whole point of preserving the legacy fields.
 * ------------------------------------------------------------------------- */

describe("top-level basis", () => {
  it("declares which stage each legacy field came from", () => {
    for (const s of ships) {
      expect(s.basis.baseStats).toBe("limit-break-0");
      expect(s.basis.equipmentSlots).toBe("max-limit-break");
      expect(s.basis.skillIds).toBe("max-limit-break");
    }
  });

  it("marks the mixed-basis ships, and only those", () => {
    for (const s of ships) {
      expect(s.basis.mixed, s.id).toBe(s.limitBreakStages.length > 1);
    }
    // The three Bulins have a single stage, so LB0 IS max: nothing is mixed.
    expect(ships.filter((s) => !s.basis.mixed).length).toBe(3);
    expect(ships.filter((s) => s.basis.mixed).length).toBe(874);
  });

  it("keeps the legacy fields as an exact VIEW of the stages they claim", () => {
    // If these ever drift, `basis` becomes a lie — which is worse than no basis.
    for (const s of ships) {
      const base = s.limitBreakStages[0]!;
      const max = s.limitBreakStages[s.limitBreakStages.length - 1]!;
      expect(s.baseStats, s.id).toEqual(base.stats);
      expect(s.equipmentSlots, s.id).toEqual(max.equipmentSlots);
      expect(s.skillIds, s.id).toEqual(max.skillIds);
    }
  });

  it("reads a ship coherently at ONE stage", () => {
    const s = ship("Laffey");
    const at = shipAtStage(s, "base")!;
    expect(at.stage.code).toBe("lb0");
    expect(at.stats!["hp"]).toBe(319);
    expect(at.equipmentSlots[0]!.efficiency).toBe(1.2); // NOT the LB3 1.4
    expect(at.skillIds).toEqual([10410]);
    expect(at.oilCost).toEqual({ start: 1, end: 3 });
  });
});

/* ---------------------------------------------------------------------------
 * Sparse stats: null, never zero, never NaN.
 * ------------------------------------------------------------------------- */

describe("sparse stats", () => {
  it("does not turn a stat a hull lacks into a zero", () => {
    // A carrier has no firepower. That is NOT "zero firepower".
    const carrier = ships.find(
      (s) => s.hullType.code === "cv" && s.limitBreakStages[0]?.stats?.["fp"] === undefined,
    )!;
    expect(carrier).toBeDefined();
    for (const st of carrier.limitBreakStages) {
      expect(st.stats).not.toBeNull();
      expect(st.stats!["fp"]).toBeUndefined(); // absent, not 0 and not null
    }
    expect(getShipStat(carrier, "fp", "max")).toBeNull();
    expect(getShipStat(carrier, "fp", "max")).not.toBe(0);
    expect(hasShipStat(carrier, "fp")).toBe(false);
    // And it DOES have aviation.
    expect(getShipStat(carrier, "avi", "max")).toBeGreaterThan(0);
  });

  it("never produces NaN — for any ship, any stat, any stage", () => {
    const stats = ["hp", "fp", "trp", "avi", "aa", "rld", "hit", "eva", "asw", "spd", "luck", "range"] as const;
    for (const s of ships) {
      for (const st of s.limitBreakStages) {
        for (const code of stats) {
          const value = getShipStat(s, code, st.stage);
          expect(value === null || Number.isFinite(value), `${s.id} ${st.code} ${code}`).toBe(true);
          expect(Number.isNaN(value as number), `${s.id} ${st.code} ${code}`).toBe(false);
        }
      }
    }
  });

  it("returns null rather than NaN for a stage that does not exist", () => {
    const bulin = ships.find((s) => s.limitBreakStages.length === 1)!;
    expect(getShipStat(bulin, "hp", 3)).toBeNull();
    expect(getStatBlock(bulin, 3)).toBeNull();
    expect(getSkillIdsAtStage(bulin, 3)).toEqual([]);
    expect(getEquipmentSlotsAtStage(bulin, 3)).toEqual([]);
    expect(getOilCost(bulin, 3)).toBeNull();
    expect(shipAtStage(bulin, 3)).toBeNull();
    // "max" still resolves — for a single-stage ship, base IS max.
    expect(getShipStat(bulin, "hp", "max")).toBe(getShipStat(bulin, "hp", "base"));
  });

  it("validates fine despite sparse stats — the schema does not demand every key", () => {
    // Parsing already happened at the top of this file; if the schema required a
    // full stat block, 126 carriers would have failed to parse.
    const carriers = ships.filter((s) => s.hullType.code === "cv");
    expect(carriers.length).toBeGreaterThan(0);
    expect(carriers.some((s) => s.baseStats?.["fp"] === undefined)).toBe(true);
  });
});

/* ---------------------------------------------------------------------------
 * Armor: a code, deliberately unlabelled.
 * ------------------------------------------------------------------------- */

describe("armor", () => {
  it("is a code, and the label is deferred rather than guessed", () => {
    for (const s of ships) {
      if (s.armor === null) continue;
      expect([0, 1, 2]).toContain(s.armor.code);
      // No local source names the armor classes. Naming them would be game
      // knowledge, not data.
      expect(s.armor.label).toBeNull();
    }
    expect(ships.filter((s) => s.armor !== null).length).toBe(877);
  });

  it("is not a stat code — it must never be scaled or summed", () => {
    // `armor` lives in baseStats for source fidelity, but it is a CATEGORY.
    const s = ship("Laffey");
    expect(s.baseStats!["armor"]).toBe(0);
    expect(s.armor).toEqual({ code: 0, label: null });
  });
});

/* ---------------------------------------------------------------------------
 * Research ships: identical stats across stages. Source truth, not a bug.
 * ------------------------------------------------------------------------- */

describe("research ships", () => {
  it("keeps their identical per-stage stats rather than 'fixing' them", () => {
    const unchanged = ships.filter(
      (s) =>
        s.limitBreakStages.length > 1 &&
        JSON.stringify(s.limitBreakStages[0]!.stats) ===
          JSON.stringify(s.limitBreakStages[s.limitBreakStages.length - 1]!.stats),
    );
    expect(unchanged.length).toBeGreaterThan(0);
    // Every single one is a research/PR ship — a clean, explainable pattern, so
    // this is source truth being preserved rather than a parse that lost data.
    for (const s of unchanged) {
      expect(s.classification.isResearch, s.names.en).toBe(true);
    }
  });
});
