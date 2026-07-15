import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Equipment } from "../../src/normalization/schemas.ts";
import {
  EQUIPMENT_STAT_CODES,
  getEquipmentStatContributions,
  getEquipmentStatValue,
  validateEnhancementLevel,
} from "../../src/equipment/equipment-stats.ts";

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

/** Any real item that grants at least one stat. Deterministic (lowest id). */
const withStats = [...equipment]
  .filter((e) => e.stats.length > 0)
  .sort((a, b) => a.id.localeCompare(b.id))[0]!;

/* ---------------------------------------------------------------------------
 * Stat codes are measured, not assumed.
 * ------------------------------------------------------------------------- */

describe("stat codes", () => {
  it("declares exactly the codes present in normalized equipment", () => {
    const real = new Set<string>();
    for (const e of equipment) for (const s of e.stats) real.add(s.stat);
    // Every real code is declared, and every declared code is real.
    for (const code of real) expect(EQUIPMENT_STAT_CODES).toContain(code);
    for (const code of EQUIPMENT_STAT_CODES) expect(real.has(code)).toBe(true);
  });
});

/* ---------------------------------------------------------------------------
 * Contribution values at each enhancement level.
 * ------------------------------------------------------------------------- */

describe("contributions", () => {
  it("returns the +0 value for each stat", () => {
    const res = getEquipmentStatContributions(withStats, 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const c of res.contributions) {
      const line = withStats.stats.find((s) => s.stat === c.stat)!;
      expect(c.value).toBe(line.values[0]);
      expect(c.enhancementLevel).toBe(0);
      expect(c.equipmentId).toBe(withStats.id);
    }
  });

  it("returns the value at MAX enhancement", () => {
    const res = getEquipmentStatContributions(withStats, withStats.maxLevel);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const c of res.contributions) {
      const line = withStats.stats.find((s) => s.stat === c.stat)!;
      expect(c.value).toBe(line.values[withStats.maxLevel]);
      expect(c.enhancementLevel).toBe(withStats.maxLevel);
    }
  });

  it("returns an intermediate value distinct from the endpoints where the source grows", () => {
    // 6CRH AP Shell (1060): fp grows 12 -> 57 across +0..+13.
    const item = get("1060");
    const mid = Math.floor(item.maxLevel / 2);
    const fpLine = item.stats.find((s) => s.stat === "fp")!;
    expect(getEquipmentStatValue(item, "fp", mid)).toBe(fpLine.values[mid]);
    // The mid value sits strictly between the endpoints for this growing stat.
    expect(fpLine.values[mid]!).toBeGreaterThan(fpLine.values[0]!);
    expect(fpLine.values[mid]!).toBeLessThan(fpLine.values[item.maxLevel]!);
  });

  it("returns every stat for a multi-stat item", () => {
    // 6CRH AP Shell (1060) grants both fp and hit.
    const item = get("1060");
    expect(item.stats.length).toBeGreaterThan(1);
    const res = getEquipmentStatContributions(item, item.maxLevel);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.contributions.map((c) => c.stat).sort()).toEqual(
      item.stats.map((s) => s.stat).sort(),
    );
  });

  it("returns an empty contribution list (not an error) for a statless item", () => {
    const statless = equipment.find((e) => e.stats.length === 0);
    expect(statless).toBeDefined();
    const res = getEquipmentStatContributions(statless!, 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.contributions).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it("orders contributions deterministically", () => {
    const item = get("1060");
    const a = getEquipmentStatContributions(item, item.maxLevel);
    const b = getEquipmentStatContributions(item, item.maxLevel);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    if (!a.ok) return;
    // Sorted by the declared stat-code order (fp before hit).
    const order = a.contributions.map((c) => EQUIPMENT_STAT_CODES.indexOf(c.stat as never));
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });
});

/* ---------------------------------------------------------------------------
 * Enhancement-level validation.
 * ------------------------------------------------------------------------- */

describe("enhancement-level validation", () => {
  it("rejects a negative level", () => {
    const res = getEquipmentStatContributions(withStats, -1);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("enhancement-level-out-of-range");
  });

  it("rejects a level above the item's max", () => {
    const res = getEquipmentStatContributions(withStats, withStats.maxLevel + 1);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("enhancement-level-out-of-range");
    expect(res.error.maxLevel).toBe(withStats.maxLevel);
  });

  it("rejects a non-integer level", () => {
    const res = getEquipmentStatContributions(withStats, 2.5);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("enhancement-level-not-integer");
  });

  it("accepts the boundary levels 0 and maxLevel", () => {
    expect(validateEnhancementLevel(withStats, 0).ok).toBe(true);
    expect(validateEnhancementLevel(withStats, withStats.maxLevel).ok).toBe(true);
  });

  it("does not clamp — an out-of-range level never resolves to a value", () => {
    // The convenience accessor returns null (never the max-level value) for an
    // out-of-range request, so nothing is silently clamped.
    expect(getEquipmentStatValue(withStats, withStats.stats[0]!.stat, withStats.maxLevel + 5)).toBe(
      null,
    );
  });
});

/* ---------------------------------------------------------------------------
 * Missing / sparse / zero behavior.
 * ------------------------------------------------------------------------- */

describe("missing and zero handling", () => {
  it("returns null for a stat the item does not grant", () => {
    // 6CRH AP Shell grants fp/hit, never avi.
    const item = get("1060");
    expect(item.stats.some((s) => s.stat === "avi")).toBe(false);
    expect(getEquipmentStatValue(item, "avi", 0)).toBeNull();
  });

  it("keeps a source-stated zero as 0, not null", () => {
    // Rammer (1600): fp is explicitly [0,1,1,2] — +0 is a real zero.
    const rammer = get("1600");
    const fp = rammer.stats.find((s) => s.stat === "fp")!;
    expect(fp.values[0]).toBe(0);
    expect(getEquipmentStatValue(rammer, "fp", 0)).toBe(0);
    const res = getEquipmentStatContributions(rammer, 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.contributions.find((c) => c.stat === "fp")?.value).toBe(0);
  });

  it("never produces NaN across every item at every valid level", () => {
    for (const e of equipment) {
      for (let lvl = 0; lvl <= e.maxLevel; lvl++) {
        const res = getEquipmentStatContributions(e, lvl);
        expect(res.ok).toBe(true);
        if (!res.ok) continue;
        for (const c of res.contributions) expect(Number.isNaN(c.value)).toBe(false);
      }
    }
  });
});

/* ---------------------------------------------------------------------------
 * Unknown stat code is reported, not guessed.
 * ------------------------------------------------------------------------- */

describe("unknown stat code", () => {
  it("warns on an unknown code and never remaps it", () => {
    // A synthetic item carrying a stat code this model does not recognize. The
    // value is preserved verbatim (known:false) and a warning is emitted — no
    // guess at what "cannon" maps to.
    const synthetic: Equipment = {
      ...withStats,
      id: "test-unknown",
      stats: [{ stat: "cannon", values: [1, 2, 3] }],
      maxLevel: 2,
    };
    const res = getEquipmentStatContributions(synthetic, 2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings.some((w) => w.code === "unknown-stat-code" && w.stat === "cannon")).toBe(
      true,
    );
    const c = res.contributions.find((x) => x.stat === "cannon");
    expect(c).toBeDefined();
    expect(c!.known).toBe(false);
    expect(c!.value).toBe(3);
  });

  it("marks recognized codes as known", () => {
    const res = getEquipmentStatContributions(get("1060"), 0);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const c of res.contributions) expect(c.known).toBe(true);
  });
});
