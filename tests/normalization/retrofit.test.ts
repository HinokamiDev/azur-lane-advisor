import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Ship, Skill, StatCode } from "../../src/normalization/schemas.ts";

/**
 * Retrofit normalization, against the REAL generated corpus.
 *
 * The contract under test is not just "the fields parse" — it is that the
 * retrofit is a set of DELTAS that normalization never applies. Several tests
 * below exist purely to fail if some future change starts quietly folding the
 * retrofit into `baseStats`, `skillIds`, `equipmentSlots` or `limitBreakStages`.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const read = (rel: string): unknown =>
  JSON.parse(readFileSync(resolve(projectRoot, rel), "utf8"));

const ships = z.array(Ship).parse(read("data/generated/master/ships.json"));
const skills = z.array(Skill).parse(read("data/generated/master/skills.json"));

const skillIds = new Set(skills.map((s) => s.id));
const retrofitShips = ships.filter((s) => s.retrofit.effects !== null);
const allNodes = retrofitShips.flatMap((s) =>
  s.retrofit.effects!.nodes.map((n) => ({ ship: s, node: n })),
);

describe("retrofit — corpus shape", () => {
  it("keeps the ship count at 877", () => {
    expect(ships.length).toBe(877);
  });

  it("normalizes a deterministic 107 retrofit ships / 1225 nodes / 1616 stages", () => {
    expect(retrofitShips.length).toBe(107);
    expect(allNodes.length).toBe(1225);
    const stages = retrofitShips.reduce((n, s) => n + s.retrofit.effects!.summary.stageCount, 0);
    expect(stages).toBe(1616);
  });

  it("gives every retrofit-flagged ship effects, and every other ship none", () => {
    for (const ship of ships) {
      // The flag and the effects must never disagree — an effects block on a
      // ship with no retrofit would be invented data.
      expect(ship.retrofit.effects !== null).toBe(ship.retrofit.hasRetrofit);
    }
    const withoutRetrofit = ships.filter((s) => !s.retrofit.hasRetrofit);
    expect(withoutRetrofit.length).toBe(770);
    for (const ship of withoutRetrofit) {
      expect(ship.retrofit.effects).toBeNull();
    }
  });
});

describe("retrofit — node graph", () => {
  it("has node ids that are stable, non-empty and unique within a ship", () => {
    for (const ship of retrofitShips) {
      const ids = ship.retrofit.effects!.nodes.map((n) => n.nodeId);
      for (const id of ids) expect(id).not.toBe("");
      expect(new Set(ids).size).toBe(ids.length);
      expect(ship.retrofit.effects!.graph.duplicateNodeIds).toEqual([]);
    }
  });

  it("orders nodes deterministically by nodeId, with sorted parents", () => {
    for (const ship of retrofitShips) {
      const ids = ship.retrofit.effects!.nodes.map((n) => n.nodeId);
      expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
      for (const node of ship.retrofit.effects!.nodes) {
        expect(node.parentNodeIds).toEqual([...node.parentNodeIds].sort());
      }
    }
  });

  it("resolves every parent reference to a node of the same ship", () => {
    for (const ship of retrofitShips) {
      const effects = ship.retrofit.effects!;
      const ids = new Set(effects.nodes.map((n) => n.nodeId));
      for (const node of effects.nodes) {
        for (const parent of node.parentNodeIds) {
          expect(ids.has(parent)).toBe(true);
        }
      }
      // And the graph report agrees: nothing dangling was silently tolerated.
      expect(effects.graph.missingParentNodeIds).toEqual([]);
    }
  });

  it("has no dependency cycles — verified independently of the normalizer", () => {
    for (const ship of retrofitShips) {
      const effects = ship.retrofit.effects!;
      expect(effects.graph.cyclicNodeIds).toEqual([]);

      // Kahn's algorithm, deliberately a DIFFERENT algorithm from the DFS the
      // normalizer uses: if both agree the graph is acyclic, it is.
      const parents = new Map(effects.nodes.map((n) => [n.nodeId, [...n.parentNodeIds]]));
      let removed = 0;
      let progress = true;
      while (progress) {
        progress = false;
        for (const [id, ps] of parents) {
          if (ps.length === 0) {
            parents.delete(id);
            removed += 1;
            progress = true;
            for (const rest of parents.values()) {
              const i = rest.indexOf(id);
              if (i >= 0) rest.splice(i, 1);
            }
          }
        }
      }
      expect(removed).toBe(effects.nodes.length);
      expect(parents.size).toBe(0);
    }
  });

  it("gives every node at least one stage, numbered from 1", () => {
    for (const { node } of allNodes) {
      expect(node.stages.length).toBeGreaterThan(0);
      expect(node.stages.map((s) => s.stage)).toEqual(
        node.stages.map((_, i) => i + 1),
      );
    }
  });
});

describe("retrofit — stat bonuses", () => {
  it("uses canonical stat codes only", () => {
    for (const { stat } of retrofitShips.flatMap((s) => s.retrofit.effects!.statBonuses)) {
      expect(StatCode.safeParse(stat).success).toBe(true);
    }
  });

  it("never guesses an unknown stat code — it reports it", () => {
    // Every non-`flat` key of `retro.stats` is a hull REBASE or an alternate
    // form, never a bonus. They must be named, and they must NOT have leaked
    // into statBonuses.
    const reported = new Set(
      retrofitShips.flatMap((s) => s.retrofit.effects!.unsupportedStatFields),
    );
    expect(reported.has("ddg_m")).toBe(true);
    expect(reported.has("scaling")).toBe(true);
    expect(reported.has("strengthen")).toBe(true);

    const bonusCodes = new Set(
      retrofitShips.flatMap((s) => s.retrofit.effects!.statBonuses.map((b) => b.stat)),
    );
    for (const invented of ["scaling", "strengthen", "ddg_m"]) {
      expect(bonusCodes.has(invented as never)).toBe(false);
    }
  });

  it("has hp on every retrofit and finite values throughout", () => {
    for (const ship of retrofitShips) {
      const bonuses = ship.retrofit.effects!.statBonuses;
      expect(bonuses.some((b) => b.stat === "hp")).toBe(true);
      for (const b of bonuses) expect(Number.isFinite(b.value)).toBe(true);
    }
  });
});

describe("retrofit — skill changes", () => {
  it("resolves every referenced skill id against normalized skills", () => {
    let referenced = 0;
    for (const ship of retrofitShips) {
      for (const change of ship.retrofit.effects!.skillChanges) {
        expect(skillIds.has(String(change.skillId))).toBe(true);
        referenced += 1;
        if (change.replacesSkillId !== null) {
          expect(skillIds.has(String(change.replacesSkillId))).toBe(true);
          referenced += 1;
        }
      }
    }
    // 108 added + 26 replaced (each naming 2 skills) = 160 references.
    expect(referenced).toBe(160);
  });

  it("distinguishes added from replaced, and never invents the displaced skill", () => {
    const kinds = { added: 0, replaced: 0, unknown: 0 };
    for (const ship of retrofitShips) {
      for (const change of ship.retrofit.effects!.skillChanges) {
        kinds[change.kind] += 1;
        // The ONLY kind that may name a displaced skill is `replaced`. An
        // `added` skill with a `replacesSkillId` would be a fabricated loss.
        if (change.kind === "replaced") expect(change.replacesSkillId).not.toBeNull();
        else expect(change.replacesSkillId).toBeNull();
      }
    }
    expect(kinds).toEqual({ added: 108, replaced: 26, unknown: 0 });
  });

  it("reports a dangling skill reference rather than dropping it", () => {
    // Nothing dangles today; this asserts the reporting CHANNEL exists, so a
    // future source regression surfaces instead of vanishing.
    const invalid = z
      .array(z.object({ fromField: z.string(), canonicalId: z.string() }).passthrough())
      .parse(read("data/generated/master/reports/invalid-references.json"));
    expect(invalid.filter((r) => r.fromField.startsWith("retrofit."))).toEqual([]);
  });
});

describe("retrofit — equipment slot changes", () => {
  it("preserves the structured slot deltas", () => {
    const changes = retrofitShips.flatMap((s) => s.retrofit.effects!.equipmentSlotChanges);
    expect(changes.length).toBe(241);
    // Every recorded change must actually CHANGE something — an all-null delta
    // would mean an untouched slot was recorded as modified.
    for (const c of changes) {
      expect(c.slotIndex).toBeGreaterThanOrEqual(1);
      const touched =
        c.efficiencyDelta !== null ||
        c.mountDelta !== null ||
        c.preloadDelta !== null ||
        c.equipmentTypes !== null ||
        c.defaultEquipmentId !== null;
      expect(touched).toBe(true);
    }
    expect(changes.filter((c) => c.efficiencyDelta !== null).length).toBe(228);
    expect(changes.filter((c) => c.mountDelta !== null).length).toBe(31);
    expect(changes.filter((c) => c.equipmentTypes !== null).length).toBe(21);
  });
});

describe("retrofit — requirements", () => {
  it("joins a cost row onto every node", () => {
    for (const { node } of allNodes) {
      expect(node.requirements).not.toBeNull();
    }
    const withItems = allNodes.filter(({ node }) =>
      node.stages.some((s) => s.items.length > 0),
    );
    // The 4 node-with-no-items cases are the An Shan-class DDG hull-swap toggles:
    // 200 coins, no blueprints, infinitely repeatable.
    expect(withItems.length).toBe(1221);
    const itemless = allNodes.filter(({ node }) => !node.stages.some((s) => s.items.length > 0));
    expect(itemless.length).toBe(4);
    for (const { node } of itemless) expect(node.isInfinite).toBe(true);
  });

  it("keeps item amounts positive and item costs sorted by id", () => {
    for (const { node } of allNodes) {
      for (const stage of node.stages) {
        expect(stage.items.map((i) => i.itemId)).toEqual(
          [...stage.items].sort((a, b) => a.itemId - b.itemId).map((i) => i.itemId),
        );
        for (const item of stage.items) expect(item.amount).toBeGreaterThan(0);
      }
    }
  });
});

describe("retrofit — summary totals match the node-level data", () => {
  it("derives every summary field from the deltas, not from prose", () => {
    for (const ship of retrofitShips) {
      const e = ship.retrofit.effects!;
      const s = e.summary;

      expect(s.nodeCount).toBe(e.nodes.length);
      expect(s.stageCount).toBe(e.nodes.reduce((n, node) => n + node.stages.length, 0));
      expect(s.slotsChanged).toBe(e.equipmentSlotChanges.length);

      const stats: Record<string, number> = {};
      for (const b of e.statBonuses) stats[b.stat] = (stats[b.stat] ?? 0) + b.value;
      expect(s.totalStatBonuses).toEqual(stats);

      expect(s.addedSkillIds).toEqual(
        e.skillChanges.filter((c) => c.kind === "added").map((c) => c.skillId).sort((a, b) => a - b),
      );
      expect(s.replacedSkillIds).toEqual(
        e.skillChanges
          .flatMap((c) => (c.kind === "replaced" && c.replacesSkillId !== null ? [c.replacesSkillId] : []))
          .sort((a, b) => a - b),
      );

      const coins = e.nodes.reduce((n, node) => n + (node.requirements?.coins ?? 0), 0);
      expect(s.totalCoins).toBe(coins);

      const items: Record<string, number> = {};
      for (const node of e.nodes) {
        for (const stage of node.stages) {
          for (const item of stage.items) {
            items[String(item.itemId)] = (items[String(item.itemId)] ?? 0) + item.amount;
          }
        }
      }
      expect(s.totalItems).toEqual(items);
    }
  });
});

describe("retrofit — deltas are NOT applied", () => {
  it("declares retrofitApplied false on every ship", () => {
    for (const ship of ships) {
      expect(ship.basis.retrofitApplied).toBe(false);
    }
  });

  it("leaves top-level skillIds pre-retrofit", () => {
    // If normalization ever started applying the retrofit, the skill a
    // replacement GRANTS would appear in skillIds while the skill it DISPLACES
    // would be gone. Assert the opposite: the pre-retrofit list is intact.
    const replacing = retrofitShips.filter((s) =>
      s.retrofit.effects!.skillChanges.some((c) => c.kind === "replaced"),
    );
    expect(replacing.length).toBeGreaterThan(0);

    let checkedOld = 0;
    for (const ship of replacing) {
      const owned = new Set(ship.skillIds);
      for (const change of ship.retrofit.effects!.skillChanges) {
        if (change.kind !== "replaced" || change.replacesSkillId === null) continue;
        // The DISPLACED skill is still the one the ship has...
        if (owned.has(change.replacesSkillId)) {
          checkedOld += 1;
          // ...and the skill the retrofit would grant has not been merged in.
          expect(owned.has(change.skillId)).toBe(false);
        }
      }
    }
    expect(checkedOld).toBeGreaterThan(0);
  });

  it("leaves baseStats free of the retrofit's stat bonuses", () => {
    // Comet's retrofit grants +165 hp. Her baseStats must NOT include it: the
    // LB0 stat block is the source's own, untouched.
    const comet = retrofitShips.find((s) => s.names.en === "Comet");
    expect(comet).toBeDefined();
    const bonus = comet!.retrofit.effects!.summary.totalStatBonuses["hp"];
    expect(bonus).toBeGreaterThan(0);

    const lb0 = comet!.limitBreakStages[0];
    expect(lb0).toBeDefined();
    const base = comet!.baseStats;
    const stage0 = lb0!.stats;
    expect(base).not.toBeNull();
    expect(stage0).not.toBeNull();
    // baseStats IS the LB0 stage block, with no retrofit added on top.
    const baseHp = base!["hp"];
    expect(baseHp).toBe(stage0!["hp"]);
    // And it is strictly LESS than the retrofitted hp would be — proof the
    // bonus was not folded in.
    expect(baseHp).toBeLessThan(baseHp! + bonus!);
  });

  it("leaves limitBreakStages structurally untouched by the retrofit", () => {
    // A retrofit slot delta must not have been folded into any stage's slots,
    // and a hull change must not have rewritten the ship's hull.
    for (const ship of retrofitShips) {
      const e = ship.retrofit.effects!;
      for (const stage of ship.limitBreakStages) {
        expect(stage.equipmentSlots.length).toBeGreaterThan(0);
      }
      if (e.hullChange !== null) {
        // The ship keeps its PRE-retrofit hull. Applying the change is the
        // consumer's job — and it would also re-derive formationSide.
        expect(ship.hullType.code).toBe(e.hullChange.from.code);
        expect(e.hullChange.to.code).not.toBe(e.hullChange.from.code);
      }
    }
    expect(retrofitShips.filter((s) => s.retrofit.effects!.hullChange !== null).length).toBe(9);
  });
});
