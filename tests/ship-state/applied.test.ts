import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HullType, Ship, Skill } from "../../src/normalization/schemas.ts";
import {
  getAppliedShipStat,
  listAppliedEquipmentSlots,
  listAppliedSkills,
  shipAtAppliedState,
  validateAppliedSkills,
  type AppliedShipState,
} from "../../src/ship-state/applied.ts";

/**
 * Applied Ship State v0, against the REAL generated corpus.
 *
 * The contract is that applied state is a COHERENT ship: one limit-break stage,
 * with the retrofit deltas layered on only when asked. Several tests exist
 * purely to fail if a future change starts reading the legacy mixed-basis
 * top-level fields, or starts mutating the ship it was handed.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string): unknown =>
  JSON.parse(readFileSync(resolve(projectRoot, rel), "utf8"));

const ships = z.array(Ship).parse(read("data/generated/master/ships.json"));
const hulls = z.array(HullType).parse(read("data/generated/master/hulls.json"));
const skills = z.array(Skill).parse(read("data/generated/master/skills.json"));

const byName = (name: string): Ship => {
  const ship = ships.find((s) => s.names.en === name);
  if (ship === undefined) throw new Error(`fixture ship not found: ${name}`);
  return ship;
};

const ok = (r: ReturnType<typeof shipAtAppliedState>): AppliedShipState => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.state;
};

/** An Shan: changes hull (dd -> ddgv), replaces skills, changes slots. */
const anShan = byName("An Shan");
/** Comet: a plain retrofit — stats, skills, slots, but no hull change. */
const comet = byName("Comet");
/** Fusou: bb -> bbv, and GAINS `avi`, a stat a battleship does not have. */
const fusou = byName("Fusou");
const noRetrofit = ships.find((s) => !s.retrofit.hasRetrofit)!;

describe("applied state — stage selection", () => {
  it("returns exactly the selected limit-break stage when retrofit is none", () => {
    for (const ship of [comet, anShan, byName("Laffey")]) {
      for (const selector of [0, 1, 2, 3] as const) {
        const state = ok(
          shipAtAppliedState(ship, { limitBreakStage: selector, retrofitMode: "none", hulls }),
        );
        const stage = ship.limitBreakStages.find((s) => s.stage === selector)!;
        expect(state.stats).toEqual(stage.stats);
        expect(state.skillIds).toEqual(stage.skillIds);
        expect(state.equipmentSlots).toEqual(stage.equipmentSlots);
        expect(state.oilCost).toEqual(stage.oilCost);
        expect(state.appliedSources.limitBreakStage.sourceStageId).toBe(stage.sourceStageId);
        // No retrofit was asked for, so nothing about the hull may move.
        expect(state.hullType).toEqual(ship.hullType);
        expect(state.formationSide).toBe(ship.formationSide);
      }
    }
  });

  it("does NOT read the legacy mixed-basis top-level fields", () => {
    // The proof: take a ship whose top-level fields genuinely disagree with the
    // stage we ask for, and show the applied state matches the STAGE, not them.
    // `baseStats` is LB0 while `equipmentSlots`/`skillIds` are max-LB, so at LB0
    // the slots must NOT equal the top-level ones, and at max the stats must not.
    const ship = ships.find(
      (s) =>
        s.basis.mixed &&
        s.limitBreakStages.length > 1 &&
        JSON.stringify(s.limitBreakStages[0]!.equipmentSlots) !==
          JSON.stringify(s.equipmentSlots),
    )!;
    expect(ship).toBeDefined();

    const atBase = ok(
      shipAtAppliedState(ship, { limitBreakStage: "base", retrofitMode: "none", hulls }),
    );
    // Slots come from LB0, so they differ from the max-LB top-level slots.
    expect(atBase.equipmentSlots).toEqual(ship.limitBreakStages[0]!.equipmentSlots);
    expect(atBase.equipmentSlots).not.toEqual(ship.equipmentSlots);

    const atMax = ok(
      shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "none", hulls }),
    );
    const maxStage = ship.limitBreakStages[ship.limitBreakStages.length - 1]!;
    expect(atMax.stats).toEqual(maxStage.stats);
    // And the max-LB stats are NOT the LB0 top-level `baseStats`.
    expect(atMax.stats).not.toEqual(ship.baseStats);
  });

  it("differs between LB0 and max where the source says it differs", () => {
    const base = ok(shipAtAppliedState(comet, { limitBreakStage: "base", retrofitMode: "none" }));
    const max = ok(shipAtAppliedState(comet, { limitBreakStage: "max", retrofitMode: "none" }));
    expect(base.stats).not.toEqual(max.stats);
    expect(base.equipmentSlots).not.toEqual(max.equipmentSlots);
    expect(getAppliedShipStat(max, "hp")!).toBeGreaterThan(getAppliedShipStat(base, "hp")!);
  });

  it("rejects an unknown limit-break stage clearly, instead of falling back", () => {
    const r = shipAtAppliedState(comet, { limitBreakStage: 99, retrofitMode: "none" });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.error.code).toBe("unknown-limit-break-stage");
    expect(r.error.message).toContain("99");
  });
});

describe("applied state — retrofit mode", () => {
  it("rejects retrofit `full` for a ship that has no retrofit", () => {
    expect(noRetrofit.retrofit.effects).toBeNull();
    const r = shipAtAppliedState(noRetrofit, { limitBreakStage: "max", retrofitMode: "full" });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.error.code).toBe("ship-has-no-retrofit");
    // ...while `none` still works fine for that ship.
    expect(
      shipAtAppliedState(noRetrofit, { limitBreakStage: "max", retrofitMode: "none" }).ok,
    ).toBe(true);
  });

  it("applies structured stat bonuses on top of the selected stage", () => {
    const none = ok(shipAtAppliedState(comet, { limitBreakStage: "max", retrofitMode: "none" }));
    const full = ok(shipAtAppliedState(comet, { limitBreakStage: "max", retrofitMode: "full" }));
    const bonuses = comet.retrofit.effects!.summary.totalStatBonuses;

    for (const [stat, bonus] of Object.entries(bonuses)) {
      const before = (none.stats as Record<string, number>)[stat] ?? 0;
      const after = (full.stats as Record<string, number>)[stat];
      expect(after).toBeCloseTo(before + bonus, 6);
    }
    expect(full.appliedSources.applied.statBonuses).toBe(comet.retrofit.effects!.statBonuses.length);
  });

  it("keeps stats SPARSE and never produces NaN, across the whole corpus", () => {
    for (const ship of ships) {
      for (const mode of ["none", "full"] as const) {
        const r = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: mode, hulls });
        if (!r.ok) continue;
        const stats = r.state.stats;
        if (stats === null) continue;
        for (const value of Object.values(stats)) {
          expect(Number.isNaN(value as number)).toBe(false);
        }
        // A carrier still has no `fp`: the key stays ABSENT, not 0.
        if (!("fp" in (ship.limitBreakStages.at(-1)!.stats ?? {}))) {
          const grantsFp = ship.retrofit.effects?.statBonuses.some((b) => b.stat === "fp") ?? false;
          if (!grantsFp) expect(getAppliedShipStat(r.state, "fp")).toBeNull();
        }
      }
    }
  });

  it("adds a stat the hull lacked ONLY when the source explicitly grants it", () => {
    // Fusou is a battleship: no `avi` at any stage. Her retrofit turns her into a
    // BBV and the source explicitly grants avi, so applied state gains it — and
    // says so with a warning rather than silently inventing the stat.
    const maxStage = fusou.limitBreakStages.at(-1)!;
    expect("avi" in (maxStage.stats ?? {})).toBe(false);

    const full = ok(shipAtAppliedState(fusou, { limitBreakStage: "max", retrofitMode: "full", hulls }));
    const granted = fusou.retrofit.effects!.statBonuses.find((b) => b.stat === "avi")!;
    expect(granted).toBeDefined();
    expect(getAppliedShipStat(full, "avi")).toBe(granted.value);
    expect(full.warnings.some((w) => w.code === "retrofit-stat-absent-at-stage")).toBe(true);

    // Without the retrofit she still has no avi at all.
    const none = ok(shipAtAppliedState(fusou, { limitBreakStage: "max", retrofitMode: "none" }));
    expect(getAppliedShipStat(none, "avi")).toBeNull();
  });
});

describe("applied state — skills", () => {
  it("appends an added retrofit skill", () => {
    const stage = comet.limitBreakStages.at(-1)!;
    const full = ok(shipAtAppliedState(comet, { limitBreakStage: "max", retrofitMode: "full" }));
    const added = comet.retrofit.effects!.skillChanges.filter((c) => c.kind === "added");
    expect(added.length).toBeGreaterThan(0);
    for (const c of added) expect(full.skillIds).toContain(c.skillId);
    // Nothing the ship already had was lost.
    for (const id of stage.skillIds) expect(full.skillIds).toContain(id);
  });

  it("removes the displaced skill and adds the new one on a replacement", () => {
    const replacements = anShan.retrofit.effects!.skillChanges.filter(
      (c) => c.kind === "replaced",
    );
    expect(replacements.length).toBeGreaterThan(0);

    const stage = anShan.limitBreakStages.at(-1)!;
    const full = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls }));

    for (const c of replacements) {
      expect(c.replacesSkillId).not.toBeNull();
      // The OLD skill was on the ship, and is gone from the applied state.
      expect(stage.skillIds).toContain(c.replacesSkillId!);
      expect(full.skillIds).not.toContain(c.replacesSkillId!);
      // The NEW skill is there.
      expect(full.skillIds).toContain(c.skillId);
    }
  });

  it("never mutates ship.skillIds or the stage it read", () => {
    const before = JSON.stringify(anShan.skillIds);
    const stageBefore = JSON.stringify(anShan.limitBreakStages);
    shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls });
    expect(JSON.stringify(anShan.skillIds)).toBe(before);
    expect(JSON.stringify(anShan.limitBreakStages)).toBe(stageBefore);
    // The legacy top-level list stays PRE-retrofit — applied state is a view.
    const full = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls }));
    expect(full.skillIds).not.toEqual(anShan.skillIds);
  });

  it("resolves every applied skill against the skill catalog", () => {
    for (const ship of ships.filter((s) => s.retrofit.hasRetrofit)) {
      const state = ok(
        shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "full", hulls, skills }),
      );
      expect(validateAppliedSkills(state, skills)).toEqual([]);
      expect(state.warnings.filter((w) => w.code === "skill-reference-unresolved")).toEqual([]);
      expect(listAppliedSkills(state)).toEqual(state.skillIds);
    }
  });
});

describe("applied state — equipment slots", () => {
  it("applies efficiency, mount, type, preload and default-equipment deltas", () => {
    const none = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "none", hulls }));
    const full = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls }));

    for (const delta of anShan.retrofit.effects!.equipmentSlotChanges) {
      const before = none.equipmentSlots.find((s) => s.slotIndex === delta.slotIndex)!;
      const after = full.equipmentSlots.find((s) => s.slotIndex === delta.slotIndex)!;
      expect(after).toBeDefined();
      if (delta.efficiencyDelta !== null) {
        expect(after.efficiency).toBeCloseTo(before.efficiency + delta.efficiencyDelta, 6);
      }
      if (delta.mountDelta !== null) expect(after.base).toBe(before.base + delta.mountDelta);
      if (delta.preloadDelta !== null) {
        expect(after.preload).toBe(before.preload + delta.preloadDelta);
      }
      // Types are a REPLACEMENT list, not a delta.
      if (delta.equipmentTypes !== null) expect(after.equipmentTypes).toEqual(delta.equipmentTypes);
      if (delta.defaultEquipmentId !== null) {
        expect(after.defaultEquipmentId).toBe(delta.defaultEquipmentId);
      }
    }
    // An Shan really does trade slot-1 efficiency for a mount: a NEGATIVE delta
    // must be applied as stated, not clamped or ignored.
    expect(full.equipmentSlots[0]!.efficiency).toBeLessThan(none.equipmentSlots[0]!.efficiency);
    expect(full.equipmentSlots[0]!.base).toBeGreaterThan(none.equipmentSlots[0]!.base);
    expect(listAppliedEquipmentSlots(full)).toEqual(full.equipmentSlots);
  });

  it("matches slots by stable slotIndex, and never by array position", () => {
    const full = ok(shipAtAppliedState(comet, { limitBreakStage: "max", retrofitMode: "full" }));
    for (const slot of full.equipmentSlots) {
      const source = comet.limitBreakStages
        .at(-1)!
        .equipmentSlots.find((s) => s.slotIndex === slot.slotIndex);
      expect(source).toBeDefined();
    }
  });

  it("warns instead of crashing when a slot delta names a slot the stage lacks", () => {
    // Synthesise the broken case — the real corpus has none, and the value of
    // this branch is precisely that it survives a source that does.
    const broken: Ship = structuredClone(comet);
    broken.retrofit.effects!.equipmentSlotChanges = [
      {
        slotIndex: 99,
        efficiencyDelta: 0.1,
        mountDelta: null,
        preloadDelta: null,
        equipmentTypes: null,
        defaultEquipmentId: null,
      },
    ];
    const state = ok(shipAtAppliedState(broken, { limitBreakStage: "max", retrofitMode: "full" }));
    expect(state.warnings.some((w) => w.code === "retrofit-slot-missing")).toBe(true);
    expect(state.appliedSources.skipped.equipmentSlotChanges).toBe(1);
    // The real slots are untouched and intact.
    expect(state.equipmentSlots).toEqual(comet.limitBreakStages.at(-1)!.equipmentSlots);
  });
});

describe("applied state — hull change and formation side", () => {
  it("updates hullType to the retrofit target", () => {
    const full = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls }));
    const change = anShan.retrofit.effects!.hullChange!;
    expect(change).not.toBeNull();
    expect(full.hullType).toEqual(change.to);
    expect(full.hullType.id).not.toBe(anShan.hullType.id);
    expect(full.appliedSources.applied.hullChange).toBe(true);
  });

  it("RE-DERIVES formationSide from the hull catalog, never carrying it over", () => {
    const change = anShan.retrofit.effects!.hullChange!;
    const target = hulls.find((h) => h.id === change.to.id)!;
    expect(target).toBeDefined();

    const full = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls }));
    // The side is whatever the SOURCE says for the new hull — and `ddgv` is no
    // ship's base hull, so this answer can only have come from hulls.json.
    expect(full.formationSide).toBe(target.formationSide);

    // The proof that it is re-derived and not inherited: take the catalog away
    // and the side collapses to `unsupported` with a warning, rather than
    // silently keeping the pre-retrofit side.
    const noCatalog = ok(shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full" }));
    expect(noCatalog.formationSide).toBe("unsupported");
    expect(noCatalog.formationSide).not.toBe(anShan.formationSide);
    expect(noCatalog.warnings.some((w) => w.code === "hull-catalog-unavailable")).toBe(true);

    // And a hull the source cannot classify stays `unsupported` — never a guess.
    const lying = hulls.map((h) =>
      h.id === change.to.id ? { ...h, formationSide: "unsupported" as const } : h,
    );
    const unclassifiable = ok(
      shipAtAppliedState(anShan, { limitBreakStage: "max", retrofitMode: "full", hulls: lying }),
    );
    expect(unclassifiable.formationSide).toBe("unsupported");
    expect(unclassifiable.warnings.some((w) => w.code === "formation-side-unsupported")).toBe(true);
  });

  it("leaves hull and side alone when the retrofit does not change the hull", () => {
    expect(comet.retrofit.effects!.hullChange).toBeNull();
    const full = ok(shipAtAppliedState(comet, { limitBreakStage: "max", retrofitMode: "full", hulls }));
    expect(full.hullType).toEqual(comet.hullType);
    expect(full.formationSide).toBe(comet.formationSide);
    expect(full.appliedSources.applied.hullChange).toBe(false);
  });
});

describe("applied state — armor, provenance, determinism", () => {
  it("carries armor through unchanged, and never invents a label", () => {
    for (const ship of [comet, anShan, fusou]) {
      for (const mode of ["none", "full"] as const) {
        const state = ok(shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: mode, hulls }));
        expect(state.armor).toEqual(ship.armor);
        if (state.armor !== null) expect(state.armor.label).toBeNull();
      }
    }
  });

  it("reports what was applied and what was skipped", () => {
    const full = ok(shipAtAppliedState(fusou, { limitBreakStage: "max", retrofitMode: "full", hulls }));
    const src = full.appliedSources;
    expect(src.retrofitMode).toBe("full");
    expect(src.limitBreakStage.code).toBe(fusou.limitBreakStages.at(-1)!.code);
    expect(src.applied.statBonuses).toBe(fusou.retrofit.effects!.statBonuses.length);
    // The `retro.stats` REBASE keys are skipped, not folded into the stats.
    expect(src.skipped.statFields).toEqual(fusou.retrofit.effects!.unsupportedStatFields);
    expect(src.skipped.statFields.length).toBeGreaterThan(0);
    expect(full.warnings.some((w) => w.code === "retrofit-stat-field-skipped")).toBe(true);
  });

  it("is deterministic", () => {
    for (const ship of [comet, anShan, fusou]) {
      const a = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "full", hulls, skills });
      const b = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "full", hulls, skills });
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  });

  it("derives a state for every ship in the corpus without throwing", () => {
    let full = 0;
    let rejected = 0;
    for (const ship of ships) {
      expect(shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "none", hulls }).ok).toBe(
        true,
      );
      const r = shipAtAppliedState(ship, { limitBreakStage: "max", retrofitMode: "full", hulls });
      if (r.ok) full += 1;
      else rejected += 1;
    }
    expect(full).toBe(107);
    expect(rejected).toBe(770);
    expect(full + rejected).toBe(877);
  });
});
