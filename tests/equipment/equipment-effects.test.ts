import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Equipment, Skill } from "../../src/normalization/schemas.ts";
import {
  getEquipmentEffectSummary,
  getEquipmentSkillSummaries,
  type SkillCoverageEntry,
} from "../../src/equipment/equipment-effects.ts";

/**
 * Equipment skill / special-effect resolver, against the REAL generated corpus.
 *
 * A pure RESOLVER: it surfaces normalized skills, their parameters and any
 * accepted inferred effects, and reports coverage — it must never parse prose
 * into mechanics or score anything.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string): unknown =>
  JSON.parse(readFileSync(resolve(projectRoot, rel), "utf8"));

const equipment = z.array(Equipment).parse(read("data/generated/master/equipment.json"));
const skills = z.array(Skill).parse(read("data/generated/master/skills.json"));
const ledger = z
  .object({ entries: z.array(z.object({ skillId: z.string(), disposition: z.string() }).loose()) })
  .parse(read("data/generated/master/reports/skill-effect-coverage.json"))
  .entries.map((e) => ({ skillId: e.skillId, disposition: e.disposition })) as SkillCoverageEntry[];

const byId = new Map(equipment.map((e) => [e.id, e]));
const get = (id: string): Equipment => {
  const e = byId.get(id);
  if (e === undefined) throw new Error(`fixture equipment ${id} not in master data`);
  return e;
};

// Fixture equipment carrying skills (verified against master data).
const AIR_RADAR = get("1100"); // skill 9709 "Radar"
const AP_SHELL = get("1060"); // skill 6960 "6CRH AP Shell"
const MAINT = get("1000"); // skill 10 "Repair I"
const CL_GUN = get("12000"); // no skillIds

/* ---------------------------------------------------------------------------
 * Resolution.
 * ------------------------------------------------------------------------- */

describe("skill resolution", () => {
  it("resolves equipment skillIds to normalized skills", () => {
    const summary = getEquipmentEffectSummary(AIR_RADAR, skills, ledger);
    expect(summary.skillIds).toEqual(["9709"]);
    expect(summary.resolvedSkills).toHaveLength(1);
    const r = summary.resolvedSkills[0]!;
    expect(r.status).not.toBe("unresolved");
    expect(r.name).toBe("Radar");
    expect(r.type).not.toBeNull();
    // Prose reference text is preserved, never parsed into a mechanic.
    expect(typeof r.description).toBe("string");
    expect(r.source).toBe("master:skills.json");
    expect(summary.unresolvedSkillIds).toEqual([]);
  });

  it("returns an empty summary (not an error) for equipment with no skillIds", () => {
    const summary = getEquipmentEffectSummary(CL_GUN, skills, ledger);
    expect(summary.skillIds).toEqual([]);
    expect(summary.resolvedSkills).toEqual([]);
    expect(summary.acceptedEffects).toEqual([]);
    expect(summary.coverageConfidence).toBe("unknown");
    expect(getEquipmentSkillSummaries(CL_GUN, skills, ledger)).toEqual([]);
  });

  it("reports an unresolved skill id clearly", () => {
    const fake: Equipment = { ...CL_GUN, id: "test-bad-skill", skillIds: [999999] };
    const summary = getEquipmentEffectSummary(fake, skills, ledger);
    expect(summary.unresolvedSkillIds).toEqual(["999999"]);
    expect(summary.resolvedSkills[0]!.status).toBe("unresolved");
    expect(summary.warnings.some((w) => w.includes("999999"))).toBe(true);
    expect(summary.coverageConfidence).toBe("unknown");
  });
});

/* ---------------------------------------------------------------------------
 * Effects and coverage.
 * ------------------------------------------------------------------------- */

describe("effects and coverage", () => {
  it("surfaces accepted inferred effects when a skill carries them", () => {
    // Find any skill in the corpus that actually has an accepted inferred effect
    // and stand up a synthetic item referencing it. Proves the surfacing path
    // even though no *equipment* skill carries one today.
    const withEffect = skills.find((s) => s.inferredEffects.length > 0);
    expect(withEffect).toBeDefined();
    const synthetic: Equipment = {
      ...CL_GUN,
      id: "test-accepted",
      skillIds: [Number(withEffect!.id)],
    };
    const summary = getEquipmentEffectSummary(synthetic, skills, ledger);
    expect(summary.acceptedEffects.length).toBeGreaterThan(0);
    expect(summary.resolvedSkills[0]!.status).toBe("structured-accepted");
    expect(summary.coverageConfidence).toBe("high");
  });

  it("does not treat 'no accepted effects' as 'no effect' when prose exists", () => {
    // Air Radar's skill resolves with real description text but no accepted
    // effect — it must be flagged prose-only, not silently empty.
    const summary = getEquipmentEffectSummary(AIR_RADAR, skills, ledger);
    expect(summary.acceptedEffects).toEqual([]);
    expect(summary.resolvedSkills[0]!.status).toBe("resolved-prose-only");
    expect(summary.resolvedSkills[0]!.description!.length).toBeGreaterThan(0);
    expect(summary.limitations.some((l) => l.toLowerCase().includes("prose only"))).toBe(true);
    expect(summary.limitations.some((l) => l.includes("NOT 'no effect'"))).toBe(true);
    expect(summary.coverageConfidence).toBe("low");
  });

  it("lowers confidence / warns for deferred-known and unclassified coverage", () => {
    const skill = skills.find((s) => s.inferredEffects.length === 0);
    expect(skill).toBeDefined();
    const cov = (d: SkillCoverageEntry["disposition"]): SkillCoverageEntry[] => [
      { skillId: skill!.id, disposition: d },
    ];
    const item: Equipment = { ...CL_GUN, id: "test-cov", skillIds: [Number(skill!.id)] };

    const deferred = getEquipmentEffectSummary(item, skills, cov("deferred-known"));
    expect(deferred.deferredKnownCount).toBe(1);
    expect(deferred.resolvedSkills[0]!.status).toBe("deferred-known");
    expect(deferred.coverageConfidence).toBe("low");

    const unclassified = getEquipmentEffectSummary(item, skills, cov("unclassified"));
    expect(unclassified.unclassifiedCount).toBe(1);
    expect(unclassified.resolvedSkills[0]!.status).toBe("unclassified");
    expect(unclassified.coverageConfidence).toBe("low");
  });

  it("notes when the coverage ledger is not supplied", () => {
    const summary = getEquipmentEffectSummary(AIR_RADAR, skills); // no coverage arg
    expect(summary.limitations.some((l) => l.includes("coverage ledger not supplied"))).toBe(true);
    expect(summary.resolvedSkills[0]!.coverage.inLedger).toBe(false);
  });
});

/* ---------------------------------------------------------------------------
 * Determinism, multi-skill, augment scope.
 * ------------------------------------------------------------------------- */

describe("determinism and scope", () => {
  it("is deterministic and orders multi-skill items by id", () => {
    const multi = equipment.find((e) => e.skillIds.length > 1)!;
    const a = getEquipmentEffectSummary(multi, skills, ledger);
    const b = getEquipmentEffectSummary(multi, skills, ledger);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const ids = a.resolvedSkills.map((r) => r.skillId);
    expect(ids).toEqual([...ids].sort((x, y) => x.localeCompare(y)));
  });

  it("treats augment skill upgrades as OUT OF SCOPE (equipment resolver only)", () => {
    // Augments carry skillUpgrades, not equipment.skillIds — the resolver runs
    // over Equipment records and never pulls them in.
    const augments = z
      .array(z.object({ skillUpgrades: z.array(z.object({ replace: z.number().nullable(), with: z.number() })) }).loose())
      .parse(read("data/generated/master/augments.json"));
    const augHasRefs = augments.some((a) => a.skillUpgrades.length > 0);
    expect(augHasRefs).toBe(true);
    // No equipment record references an augment via skillIds (distinct namespaces).
    for (const e of equipment) {
      const summary = getEquipmentEffectSummary(e, skills, ledger);
      // Every ref either resolves as a skill or is reported unresolved — nothing
      // is pulled from the augment model.
      expect(
        summary.resolvedSkills.length + summary.unresolvedSkillIds.length,
      ).toBe(e.skillIds.length);
    }
  });

  it("resolves every real equipment skill ref (0 unresolved in the corpus)", () => {
    let unresolved = 0;
    for (const e of equipment) {
      unresolved += getEquipmentEffectSummary(e, skills, ledger).unresolvedSkillIds.length;
    }
    expect(unresolved).toBe(0);
  });
});

/* ---------------------------------------------------------------------------
 * Safety — no account, no network, no writes.
 * ------------------------------------------------------------------------- */

describe("safety", () => {
  it("references no account path, network, or file-write in the resolver source", () => {
    const src = readFileSync(resolve(projectRoot, "src/equipment/equipment-effects.ts"), "utf8");
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(code.includes(".local/")).toBe(false);
    expect(code.includes("account.json")).toBe(false);
    expect(/\bfetch\s*\(/.test(code)).toBe(false);
    expect(code.includes("writeFile")).toBe(false);
    // Pure over its inputs — it does no file IO of its own.
    expect(code.includes("readFileSync")).toBe(false);
  });
});
