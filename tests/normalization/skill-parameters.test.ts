import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildSkillParameters,
  classifyToken,
  numericValueOf,
  placeholderIndices,
  referencedLevelOf,
} from "../../src/normalization/skill-parameters.ts";
import { Skill } from "../../src/normalization/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Loaded once. Read-only; nothing here mutates it. */
const skills = z
  .array(Skill)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/skills.json"), "utf8")),
  );

const skill = (id: string) => {
  const found = skills.find((s) => s.id === id);
  if (found === undefined) throw new Error(`fixture skill ${id} missing from master data`);
  return found;
};

/* ---------------------------------------------------------------------------
 * Placeholder binding.
 * ------------------------------------------------------------------------- */

describe("placeholder binding", () => {
  it("binds $1 to values[0]", () => {
    const { parameters } = buildSkillParameters("Increases FP by $1.", [["5%", "10%"]], 2);
    expect(parameters).toHaveLength(1);
    expect(parameters[0]!.index).toBe(1);
    expect(parameters[0]!.placeholder).toBe("$1");
    expect(parameters[0]!.referenced).toBe(true);
    expect(parameters[0]!.levels.map((l) => l.raw)).toEqual(["5%", "10%"]);
  });

  it("binds several placeholders to their own slots", () => {
    const { parameters } = buildSkillParameters(
      "Increases FP by $1 and RLD by $2, for $3s.",
      [["5%"], ["10%"], ["8"]],
      1,
    );
    expect(parameters.map((p) => p.placeholder)).toEqual(["$1", "$2", "$3"]);
    expect(parameters.map((p) => p.levels[0]!.raw)).toEqual(["5%", "10%", "8"]);
  });

  it("does not duplicate a parameter when a placeholder repeats", () => {
    // 287 real skills reference the same placeholder more than once.
    const { parameters } = buildSkillParameters("$1 now, then $1 again.", [["5%"]], 1);
    expect(parameters).toHaveLength(1);
    expect(parameters[0]!.index).toBe(1);
    expect(placeholderIndices("$1 now, then $1 again.")).toEqual([1]);
  });

  it("keeps parameter identity independent of the order in the prose", () => {
    // $2 is mentioned FIRST, but it is still slot 2.
    const { parameters } = buildSkillParameters("First $2, then $1.", [["a-val"], ["b-val"]], 1);
    expect(parameters[0]!.placeholder).toBe("$1");
    expect(parameters[0]!.levels[0]!.raw).toBe("a-val");
    expect(parameters[1]!.placeholder).toBe("$2");
    expect(parameters[1]!.levels[0]!.raw).toBe("b-val");
  });

  it("handles a non-contiguous placeholder set without shifting slots", () => {
    // 8 real skills reference $1 and $3 with no $2. $2 must stay slot 2, unreferenced.
    const { parameters, warnings } = buildSkillParameters(
      "Uses $1 and $3.",
      [["a"], ["b"], ["c"]],
      1,
    );
    expect(parameters.map((p) => p.referenced)).toEqual([true, false, true]);
    expect(parameters[2]!.levels[0]!.raw).toBe("c");
    expect(warnings.some((w) => w.includes("$2") && w.includes("not referenced"))).toBe(true);
  });

  it("supports multi-digit placeholder indices", () => {
    // None occur today, but the syntax permits them and a future sync must not
    // silently read $12 as $1.
    expect(placeholderIndices("a $12 b $2")).toEqual([2, 12]);
  });
});

/* ---------------------------------------------------------------------------
 * Token classification.
 * ------------------------------------------------------------------------- */

describe("token classification", () => {
  it("accepts only a whole-token percent", () => {
    expect(classifyToken("10%")).toBe("percent");
    expect(classifyToken("12.5%")).toBe("percent");
    expect(classifyToken("-5%")).toBe("percent");
    expect(classifyToken("+0.8%")).toBe("percent");
    expect(classifyToken("  7.0%  ")).toBe("percent"); // surrounding whitespace only
  });

  it("accepts only a whole-token scalar", () => {
    expect(classifyToken("10")).toBe("scalar");
    expect(classifyToken("-3")).toBe("scalar");
    expect(classifyToken("1.5")).toBe("scalar");
  });

  it("keeps Lv.N a level reference, never a magnitude", () => {
    expect(classifyToken("Lv.3")).toBe("level-reference");
    expect(classifyToken("Lv.10")).toBe("level-reference");
    expect(referencedLevelOf("Lv.3", "level-reference")).toBe(3);
    // Crucially: it has NO numeric value, so it can never be summed as points.
    expect(numericValueOf("Lv.3", "level-reference")).toBeNull();
  });

  it("keeps prose containing numbers as prose", () => {
    // The whole point: never extract an embedded number.
    expect(classifyToken(" and Crit Rate by 3.0%")).toBe("prose");
    expect(numericValueOf(" and Crit Rate by 3.0%", "prose")).toBeNull();
    expect(classifyToken("Also increases their Torpedo Crit DMG by 5.0%.")).toBe("prose");
    expect(classifyToken("90/115/90")).toBe("prose");
    expect(classifyToken("(Power++)")).toBe("prose");
    expect(classifyToken("AP")).toBe("prose");
  });

  it("keeps a number with trailing punctuation as prose", () => {
    // Real token from skill 10890: sentence punctuation bleeds into the slot.
    // Trimming it would be text surgery, so it stays prose and is reported.
    expect(classifyToken("6.6%. ")).toBe("prose");
  });

  it("classifies an empty token explicitly", () => {
    // 58 real tokens are empty: the slot contributes nothing at that level.
    expect(classifyToken("")).toBe("empty");
    expect(classifyToken("   ")).toBe("empty");
    expect(numericValueOf("", "empty")).toBeNull();
  });

  it("is deterministic", () => {
    for (const token of ["10%", "Lv.3", " and more", "", "40", "6.6%. "]) {
      expect(classifyToken(token)).toBe(classifyToken(token));
    }
  });
});

describe("numeric representation", () => {
  it("stores a percent AS WRITTEN, never as a fraction", () => {
    // "10%" -> 10, never 0.10. The `kind` carries the unit.
    expect(numericValueOf("10%", "percent")).toBe(10);
    expect(numericValueOf("12.5%", "percent")).toBe(12.5);
    expect(numericValueOf("-5%", "percent")).toBe(-5);
  });

  it("parses signed and decimal scalars", () => {
    expect(numericValueOf("40", "scalar")).toBe(40);
    expect(numericValueOf("-3", "scalar")).toBe(-3);
    expect(numericValueOf("1.5", "scalar")).toBe(1.5);
  });

  it("gives no number to a non-numeric kind", () => {
    expect(numericValueOf("Lv.3", "level-reference")).toBeNull();
    expect(numericValueOf("prose here", "prose")).toBeNull();
    expect(numericValueOf("", "empty")).toBeNull();
  });
});

/* ---------------------------------------------------------------------------
 * Warnings — irregularities are reported, never repaired.
 * ------------------------------------------------------------------------- */

describe("warnings", () => {
  it("warns when a placeholder has no structured values at all", () => {
    const { parameters, warnings } = buildSkillParameters("Increases FP by $1.", [], 10);
    expect(parameters).toEqual([]);
    expect(warnings).toContain("description references $1 but the skill has no structured values");
  });

  it("warns when a placeholder points past the end of the slot list", () => {
    const { warnings } = buildSkillParameters("Uses $1 and $5.", [["a"], ["b"]], 1);
    expect(warnings.some((w) => w.includes("$5") && w.includes("only 2 value slot"))).toBe(true);
  });

  it("warns about, and preserves, an unreferenced slot", () => {
    const { parameters, warnings } = buildSkillParameters("Only $1.", [["a"], ["b"]], 1);
    expect(parameters).toHaveLength(2);
    // The slot is KEPT, with its raw token intact.
    expect(parameters[1]!.referenced).toBe(false);
    expect(parameters[1]!.levels[0]!.raw).toBe("b");
    expect(warnings).toContain("value slot $2 is not referenced by the description");
  });

  it("warns when the level count disagrees with maxLevel", () => {
    const { warnings } = buildSkillParameters("$1", [["a", "b"]], 5);
    expect(warnings).toContain("parameter $1 has 2 level entries but maxLevel is 5");
  });

  it("warns when a token's kind changes across levels", () => {
    const { warnings } = buildSkillParameters("$1", [["5%", "not a number"]], 2);
    expect(warnings.some((w) => w.includes("changes token kind across levels"))).toBe(true);
  });

  it("emits no warning for a clean skill", () => {
    const { warnings } = buildSkillParameters("Increases FP by $1.", [["5%", "10%"]], 2);
    expect(warnings).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * Against the real generated data.
 * ------------------------------------------------------------------------- */

describe("real master data", () => {
  it("gives every skill with values a parameter per slot", () => {
    const withValues = skills.filter((s) => s.values.length > 0);
    expect(withValues.length).toBe(1784);
    for (const s of withValues) {
      expect(s.parameters, s.id).toHaveLength(s.values.length);
      for (const [i, p] of s.parameters.entries()) {
        expect(p.index).toBe(i + 1);
        expect(p.placeholder).toBe(`$${i + 1}`);
        // The raw token is ALWAYS preserved, verbatim.
        expect(p.levels.map((l) => l.raw)).toEqual(s.values[i]);
      }
    }
  });

  it("emits one level entry per skill level", () => {
    for (const s of skills) {
      for (const p of s.parameters) {
        expect(p.levels).toHaveLength(s.maxLevel);
        expect(p.levels.map((l) => l.level)).toEqual(
          Array.from({ length: s.maxLevel }, (_, i) => i + 1),
        );
      }
    }
  });

  it("binds a real multi-parameter skill correctly", () => {
    // Skyslayer's Edge+ — percent, percent, percent, level-reference, prose.
    const s = skill("1012840");
    expect(s.parameters).toHaveLength(5);

    const p1 = s.parameters[0]!.levels[9]!;
    expect(p1.raw).toBe("15.0%");
    expect(p1.kind).toBe("percent");
    expect(p1.numericValue).toBe(15);

    // A barrage level, NOT a magnitude.
    const p4 = s.parameters[3]!.levels[2]!;
    expect(p4.raw).toBe("Lv.3");
    expect(p4.kind).toBe("level-reference");
    expect(p4.numericValue).toBeNull();
    expect(p4.referencedLevel).toBe(3);

    // A sentence fragment. Its embedded "3.0%" must NOT become a magnitude.
    const p5 = s.parameters[4]!.levels[6]!;
    expect(p5.raw).toBe(" and Crit Rate by 3.0%");
    expect(p5.kind).toBe("prose");
    expect(p5.numericValue).toBeNull();
  });

  it("keeps the known mismatch population measurable", () => {
    const mismatched = skills.filter((s) => {
      const indices = placeholderIndices(s.description);
      return indices.length > 0 && indices.length !== s.values.length;
    });
    // The audit's headline figure, unchanged by this layer.
    expect(mismatched).toHaveLength(61);

    // And each one still carries an explicit warning rather than vanishing.
    for (const s of mismatched) {
      expect(s.warnings.length, `${s.id} must warn`).toBeGreaterThan(0);
    }
  });

  it("preserves every unreferenced slot", () => {
    const unreferenced = skills.flatMap((s) => s.parameters.filter((p) => !p.referenced));
    expect(unreferenced).toHaveLength(55);
    for (const p of unreferenced) {
      // Preserved with its tokens, not emptied.
      expect(p.levels.length).toBeGreaterThan(0);
    }
  });

  it("never produces a numeric kind without a number", () => {
    for (const s of skills) {
      for (const p of s.parameters) {
        for (const l of p.levels) {
          if (l.kind === "percent" || l.kind === "scalar") {
            expect(l.numericValue, `${s.id} $${p.index} L${l.level}`).not.toBeNull();
          } else {
            expect(l.numericValue, `${s.id} $${p.index} L${l.level}`).toBeNull();
          }
        }
      }
    }
  });

  it("carries provenance for the derived parameters", () => {
    const s = skill("1012840");
    const entries = s.provenance["parameters"];
    expect(entries).toBeDefined();
    expect(entries![0]!.source).toBe("mrlar-azur-lane-data");
    expect(entries![0]!.transformation).toContain("placeholders bound");
  });

  it("does not identify effects, stats, targets or roles", () => {
    // The parameter layer is deliberately semantics-free: nothing on it names a
    // stat, a target, a trigger or a role.
    const s = skill("1012840");
    const keys = new Set(s.parameters.flatMap((p) => Object.keys(p)));
    expect([...keys].sort()).toEqual(["index", "levels", "placeholder", "referenced"]);
    const levelKeys = new Set(s.parameters.flatMap((p) => p.levels.flatMap(Object.keys)));
    expect([...levelKeys].sort()).toEqual([
      "kind",
      "level",
      "numericValue",
      "raw",
      "referencedLevel",
    ]);
  });
});
