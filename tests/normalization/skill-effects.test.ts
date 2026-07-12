import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  extractSelfStatBuffs,
  flattenAnnotations,
  statVocabulary,
} from "../../src/normalization/skill-effects.ts";
import { buildSkillParameters } from "../../src/normalization/skill-parameters.ts";
import { Skill, type SkillParameter } from "../../src/normalization/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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

/** Build parameters the same way normalization does, so fixtures stay honest. */
const params = (description: string, values: string[][], maxLevel: number): SkillParameter[] =>
  buildSkillParameters(description, values, maxLevel).parameters;

/** A single percent parameter, referenced by the given description. */
const onePercent = (description: string): SkillParameter[] =>
  params(description, [["5.0%", "10.0%"]], 2);

/* ---------------------------------------------------------------------------
 * Accepted grammar.
 * ------------------------------------------------------------------------- */

describe("accepted self stat buffs", () => {
  it("extracts \"this ship's FP by $1\"", () => {
    const d = "Increases this ship's FP by $1.";
    const { effects } = extractSelfStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      family: "stat-buff",
      target: "self",
      stat: "fp",
      parameterIndex: 1,
      confidence: "high",
      source: "description-text",
    });
  });

  it("extracts \"own TRP by $1\"", () => {
    const d = "Increases own TRP by $1.";
    const { effects } = extractSelfStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    expect(effects[0]!.stat).toBe("trp");
    expect(effects[0]!.target).toBe("self");
  });

  it("recognizes the documented stat synonyms", () => {
    const cases: [string, string][] = [
      ["FP", "fp"],
      ["Firepower", "fp"],
      ["TRP", "trp"],
      ["AVI", "avi"],
      ["Aviation", "avi"],
      ["AA", "aa"],
      ["RLD", "rld"],
      ["Reload", "rld"],
      ["EVA", "eva"],
      ["Evasion Rate", "eva"],
      // Project convention: accuracy is `hit`, matching ship.baseStats.
      ["ACC", "hit"],
      ["Accuracy", "hit"],
      ["ASW", "asw"],
      ["Speed", "spd"],
      ["Crit Rate", "crit_rate"],
      ["Crit DMG", "crit_damage"],
    ];
    for (const [phrase, code] of cases) {
      const d = `Increases this ship's ${phrase} by $1.`;
      const { effects } = extractSelfStatBuffs(d, onePercent(d));
      expect(effects.map((e) => e.stat), phrase).toEqual([code]);
    }
  });

  it("binds to the parameter index the clause actually names", () => {
    const d = "Increases this ship's EVA by $3.";
    const p = params(d, [["1%"], ["2%"], ["9.0%"]], 1);
    const { effects } = extractSelfStatBuffs(d, p);
    expect(effects[0]!.parameterIndex).toBe(3);
    // The magnitude is NOT copied into the effect — it is resolved through the
    // parameter, so the two can never drift.
    expect(Object.keys(effects[0]!)).not.toContain("numericValue");
    expect(p[2]!.levels[0]!.numericValue).toBe(9);
  });

  it("emits one effect per stat when a list shares one placeholder", () => {
    // The ONLY multi-stat form in real data: every listed stat binds to $1.
    const d = "Increases this ship's FP, AA, and RLD by $1.";
    const { effects } = extractSelfStatBuffs(d, onePercent(d));
    expect(effects.map((e) => e.stat)).toEqual(["fp", "aa", "rld"]);
    expect(effects.every((e) => e.parameterIndex === 1)).toBe(true);
  });

  it("does not duplicate an effect when a placeholder repeats", () => {
    const d = "Increases this ship's FP by $1. Increases this ship's FP by $1 again.";
    const { effects } = extractSelfStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
  });

  it("preserves the exact matched clause as evidence", () => {
    const d = "When attacked: increases this ship's RLD by $1 for 8s.";
    const { effects } = extractSelfStatBuffs(d, onePercent(d));
    expect(effects[0]!.evidence).toBe("increases this ship's RLD by $1");
  });

  it("accepts a scalar-valued parameter", () => {
    const d = "Increases this ship's Speed by $1.";
    const { effects } = extractSelfStatBuffs(d, params(d, [["3", "5"]], 2));
    expect(effects[0]!.stat).toBe("spd");
  });
});

/* ---------------------------------------------------------------------------
 * Rejections. Reject rather than guess.
 * ------------------------------------------------------------------------- */

describe("rejections", () => {
  const reasons = (d: string, p: SkillParameter[] = onePercent(d)): string[] =>
    extractSelfStatBuffs(d, p).rejected.map((r) => r.reason);

  it("rejects an ally / fleet target", () => {
    const d = "Increases the FP of all DDs in your fleet by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("non-self-target");
  });

  it("rejects a faction-targeted buff", () => {
    const d = "Increases the FP of all Sakura Empire ships in your fleet by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("non-self-target");
  });

  it("rejects an enemy debuff", () => {
    const d = "Decreases the FP of all enemies by $1.";
    // "Decreases" is not even a candidate: the extractor only reads "increase".
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
  });

  it("rejects decrease wording on a self clause", () => {
    const d = "Increases this ship's decreased FP by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("negative-modifier");
  });

  it("rejects an unstated target — absence of another target is not self", () => {
    const d = "Increases FP by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-ambiguous");
  });

  it("rejects an anaphoric 'its', which has no certain antecedent", () => {
    const d = "Increases its FP by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-ambiguous");
  });

  it("rejects vague 'damage' wording", () => {
    for (const phrase of ["damage", "DMG dealt", "damage taken", "combat effectiveness"]) {
      const d = `Increases own ${phrase} by $1.`;
      expect(extractSelfStatBuffs(d, onePercent(d)).effects, phrase).toEqual([]);
      expect(reasons(d), phrase).toContain("stat-unrecognized");
    }
  });

  it("rejects a weapon-qualified stat, whose scope is not modelled", () => {
    for (const phrase of ["Main Gun Crit Rate", "torpedo Crit DMG"]) {
      const d = `Increases this ship's ${phrase} by $1.`;
      expect(extractSelfStatBuffs(d, onePercent(d)).effects, phrase).toEqual([]);
      expect(reasons(d), phrase).toContain("unsupported-pattern");
    }
  });

  it("rejects a whole candidate when ONE stat in the list is unrecognized", () => {
    // Conservative by design: a single unknown token kills the clause.
    const d = "Increases this ship's FP and Spread Range by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
  });

  it("rejects a missing parameter", () => {
    const d = "Increases this ship's FP by $2.";
    // Only one slot exists, so $2 has no magnitude behind it.
    expect(extractSelfStatBuffs(d, params(d, [["5%"]], 1)).effects).toEqual([]);
    expect(reasons(d, params(d, [["5%"]], 1))).toContain("parameter-missing");
  });

  it("rejects a prose-valued parameter", () => {
    const d = "Increases this ship's FP by $1.";
    const p = params(d, [[" and Crit Rate by 3.0%", "5.0%"]], 2);
    expect(extractSelfStatBuffs(d, p).effects).toEqual([]);
    expect(reasons(d, p)).toContain("parameter-nonnumeric");
  });

  it("rejects a level-reference parameter — a barrage level is not a magnitude", () => {
    const d = "Increases this ship's FP by $1.";
    const p = params(d, [["Lv.1", "Lv.2"]], 2);
    expect(extractSelfStatBuffs(d, p).effects).toEqual([]);
    expect(reasons(d, p)).toContain("parameter-nonnumeric");
  });

  it("rejects an ambiguous binding when the clause already bound another value", () => {
    const d = "Increases this ship's Speed by 5 and FP by $1.";
    expect(extractSelfStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("binding-ambiguous");
  });

  it("rejects the ambiguous multi-placeholder form", () => {
    // Does not occur in current data; rejected so it can never be mis-bound.
    const d = "Increases this ship's FP and TRP by $1 and $2.";
    const p = params(d, [["5%"], ["6%"]], 1);
    expect(extractSelfStatBuffs(d, p).effects).toEqual([]);
    expect(extractSelfStatBuffs(d, p).rejected.map((r) => r.reason)).toContain(
      "binding-ambiguous",
    );
  });
});

/* ---------------------------------------------------------------------------
 * Real fixtures, accepted and rejected.
 * ------------------------------------------------------------------------- */

describe("real skills", () => {
  it("accepts a real single-stat self buff", () => {
    // Vengeance+ — "Increases this ship's AVI by $3"
    const s = skill("1010190");
    const avi = s.inferredEffects.find((e) => e.stat === "avi")!;
    expect(avi).toBeDefined();
    expect(avi.parameterIndex).toBe(3);
    expect(avi.evidence).toContain("this ship's AVI by $3");
    // The magnitude is resolved THROUGH the parameter, never copied.
    const p = s.parameters.find((x) => x.index === avi.parameterIndex)!;
    expect(p.levels.every((l) => l.kind === "percent")).toBe(true);
  });

  it("accepts a real multi-stat list sharing one placeholder", () => {
    // "increases this ship's FP, TRP, and RLD by $2"
    const s = skill("11480");
    const stats = s.inferredEffects.map((e) => e.stat).sort();
    expect(stats).toEqual(["fp", "rld", "trp"]);
    expect(new Set(s.inferredEffects.map((e) => e.parameterIndex)).size).toBe(1);
  });

  it("rejects a real fleet-targeted buff", () => {
    // "Increases the FP of all DDs in your fleet by $1"
    const s = skill("1001");
    expect(s.inferredEffects).toEqual([]);
    const { rejected } = extractSelfStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("non-self-target");
  });

  it("rejects a real vague 'own damage' buff", () => {
    const s = skill("101010");
    expect(s.inferredEffects).toEqual([]);
    const { rejected } = extractSelfStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("stat-unrecognized");
  });

  it("rejects a real weapon-qualified crit buff", () => {
    // "Increases this ship's torpedo DMG dealt by $1"
    const s = skill("1010730");
    const { rejected } = extractSelfStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("unsupported-pattern");
  });

  it("rejects a real clause whose parameter does not exist", () => {
    // "increases this ship's ACC and EVA by $2" — but $2 has no value slot.
    const s = skill("14985");
    const { rejected } = extractSelfStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("parameter-missing");
    expect(s.inferredEffects).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * Invariants across the whole catalog.
 * ------------------------------------------------------------------------- */

describe("catalog invariants", () => {
  it("marks every inferred effect as text-derived and high confidence", () => {
    const all = skills.flatMap((s) => s.inferredEffects);
    expect(all.length).toBeGreaterThan(1000);
    for (const e of all) {
      expect(e.source).toBe("description-text");
      expect(e.confidence).toBe("high");
      expect(e.family).toBe("stat-buff");
      expect(e.target).toBe("self");
      expect(e.evidence.length).toBeGreaterThan(0);
    }
  });

  it("never stores a magnitude on an effect — only a parameter reference", () => {
    const keys = new Set(skills.flatMap((s) => s.inferredEffects.flatMap(Object.keys)));
    expect([...keys].sort()).toEqual([
      "confidence",
      "evidence",
      "family",
      "parameterIndex",
      "source",
      "stat",
      "target",
    ]);
  });

  it("always points at a real, referenced, numeric parameter", () => {
    for (const s of skills) {
      for (const e of s.inferredEffects) {
        const p = s.parameters.find((x) => x.index === e.parameterIndex);
        expect(p, `${s.id} $${e.parameterIndex}`).toBeDefined();
        expect(p!.referenced).toBe(true);
        for (const level of p!.levels) {
          expect(["percent", "scalar"]).toContain(level.kind);
          expect(level.numericValue).not.toBeNull();
        }
      }
    }
  });

  it("carries explicit description-text provenance", () => {
    const s = skill("1010190");
    const entries = s.provenance["inferredEffects"];
    expect(entries).toBeDefined();
    expect(entries![0]!.transformation).toContain("inferred from English description text");
    expect(entries![0]!.source).toBe("mrlar-azur-lane-data");
  });

  it("adds no provenance entry to a skill with no inferred effects", () => {
    const none = skills.find((s) => s.inferredEffects.length === 0)!;
    expect(none.provenance["inferredEffects"]).toBeUndefined();
  });

  it("is deterministic", () => {
    for (const s of skills.slice(0, 300)) {
      const a = extractSelfStatBuffs(s.description, s.parameters);
      const b = extractSelfStatBuffs(s.description, s.parameters);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      // And it reproduces exactly what normalization generated.
      expect(a.effects).toEqual(s.inferredEffects);
    }
  });

  it("keeps a documented vocabulary with no duplicate phrases", () => {
    const phrases = statVocabulary().map(([p]) => p);
    expect(new Set(phrases).size).toBe(phrases.length);
    expect(phrases.every((p) => p === p.toLowerCase())).toBe(true);
  });
});

describe("annotation handling", () => {
  it("flattens a {claim|note} annotation to the game's claim", () => {
    expect(flattenAnnotations("{Increases FP|Game says otherwise.} by $1")).toBe(
      "Increases FP by $1",
    );
  });

  it("never matches a clause across an annotation boundary", () => {
    const d = "{Increases this ship's FP|the note mentions TRP by $9} by $1.";
    const { effects } = extractSelfStatBuffs(d, onePercent(d));
    // The editorial note must not contribute a stat or a placeholder.
    expect(effects.map((e) => e.stat)).toEqual(["fp"]);
    expect(effects[0]!.parameterIndex).toBe(1);
  });
});
