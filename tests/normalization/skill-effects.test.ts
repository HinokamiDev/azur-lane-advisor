import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  extractStatBuffs,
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
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      family: "stat-buff",
      target: { kind: "self" },
      stat: "fp",
      parameterIndex: 1,
      // Activation is NOT resolved, and the record says so outright.
      conditionality: "unresolved",
      confidence: "high",
      source: "description-text",
    });
  });

  it("extracts \"own TRP by $1\"", () => {
    const d = "Increases own TRP by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    expect(effects[0]!.stat).toBe("trp");
    expect(effects[0]!.target).toEqual({ kind: "self" });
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
      const { effects } = extractStatBuffs(d, onePercent(d));
      expect(effects.map((e) => e.stat), phrase).toEqual([code]);
    }
  });

  it("binds to the parameter index the clause actually names", () => {
    const d = "Increases this ship's EVA by $3.";
    const p = params(d, [["1%"], ["2%"], ["9.0%"]], 1);
    const { effects } = extractStatBuffs(d, p);
    expect(effects[0]!.parameterIndex).toBe(3);
    // The magnitude is NOT copied into the effect — it is resolved through the
    // parameter, so the two can never drift.
    expect(Object.keys(effects[0]!)).not.toContain("numericValue");
    expect(p[2]!.levels[0]!.numericValue).toBe(9);
  });

  it("emits one effect per stat when a list shares one placeholder", () => {
    // The ONLY multi-stat form in real data: every listed stat binds to $1.
    const d = "Increases this ship's FP, AA, and RLD by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects.map((e) => e.stat)).toEqual(["fp", "aa", "rld"]);
    expect(effects.every((e) => e.parameterIndex === 1)).toBe(true);
  });

  it("does not duplicate an effect when a placeholder repeats", () => {
    const d = "Increases this ship's FP by $1. Increases this ship's FP by $1 again.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
  });

  it("preserves the exact matched clause as evidence", () => {
    const d = "When attacked: increases this ship's RLD by $1 for 8s.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects[0]!.evidence).toBe("increases this ship's RLD by $1");
  });

  it("accepts a scalar-valued parameter", () => {
    const d = "Increases this ship's Speed by $1.";
    const { effects } = extractStatBuffs(d, params(d, [["3", "5"]], 2));
    expect(effects[0]!.stat).toBe("spd");
  });

  it("accepts the proven self ALIASES — `this boat's`, `this unit's`", () => {
    // Extra self grammar, not a new target. `boat` is proven by hull (all 64
    // skills that say it are carried only by SS/SSV) and by the prose corefering
    // it with `her`; `unit` by the same coreference in the 115xxx collab skills.
    for (const marker of ["this boat's", "this unit's"]) {
      const d = `Increases ${marker} TRP by $1.`;
      const { effects } = extractStatBuffs(d, onePercent(d));
      expect(effects.map((e) => e.stat), marker).toEqual(["trp"]);
      expect(effects[0]!.target, marker).toEqual({ kind: "self" });
    }
  });

  it("rejects an unproven noun behind the same demonstrative", () => {
    // The demonstrative is not enough: the NOUN has to be the ship.
    for (const marker of ["this barrage's", "this vessel's", "this drone's"]) {
      const d = `Increases ${marker} FP by $1.`;
      expect(extractStatBuffs(d, onePercent(d)).effects, marker).toEqual([]);
    }
  });

  it("rejects `that`/`those` — the demonstrative points at somebody else", () => {
    // 151580 proves it: "increases your SSs' and SSVs' Crit Rate by $1; if the
    // SS or SSV is from the Sakura Empire, also increases THAT BOAT'S TRP by $2"
    // — that boat is a fleet member, not the caster.
    for (const marker of ["that boat's", "that ship's", "those ship's"]) {
      const d = `Increases ${marker} FP by $1.`;
      expect(extractStatBuffs(d, onePercent(d)).effects, marker).toEqual([]);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Accepted GROUP targets: fleet-all and fleet-hull.
 * ------------------------------------------------------------------------- */

describe("accepted fleet targets", () => {
  it("extracts a fleet-all buff", () => {
    const d = "Increases the FP of your entire fleet by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    expect(effects[0]!.target).toEqual({ kind: "fleet-all", selfInclusion: "unresolved" });
    expect(effects[0]!.stat).toBe("fp");
  });

  it("extracts a fleet-hull buff, storing the canonical CODE, never the wording", () => {
    for (const phrase of ["all DDs in your fleet", "all Destroyers in your fleet"]) {
      const d = `Increases the FP of ${phrase} by $1.`;
      const { effects } = extractStatBuffs(d, onePercent(d));
      expect(effects.map((e) => e.target), phrase).toEqual([
        { kind: "fleet-hull", hullTypes: ["dd"], selfInclusion: "unresolved" },
      ]);
    }
  });

  it("extracts the possessive form", () => {
    const d = "Increases your CVs' AVI by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects[0]!.target).toEqual({
      kind: "fleet-hull",
      hullTypes: ["cv"],
      selfInclusion: "unresolved",
    });
  });

  it("reads EVERY hull in a multi-hull possessive, not just the first", () => {
    // The recipient runs to the LAST apostrophe. A lazy read would stop at
    // "your DDs" and silently drop the CLs — a recipient quietly narrowed.
    const d = "Increases your DDs' and CLs' TRP and RLD by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(2);
    for (const e of effects) {
      expect(e.target).toEqual({
        kind: "fleet-hull",
        hullTypes: ["cl", "dd"], // a SET: sorted, so order of mention cannot matter
        selfInclusion: "unresolved",
      });
    }
    expect(effects.map((e) => e.stat).sort()).toEqual(["rld", "trp"]);
  });

  it("treats a hull target as a SET — order of mention is not identity", () => {
    const a = extractStatBuffs("Increases your DDs' and CLs' FP by $1.", []);
    const b = extractStatBuffs("Increases your CLs' and DDs' FP by $1.", []);
    const hulls = (r: typeof a) => r.clauses[0]!.evidence && r.clauses[0]!.targetKind;
    expect(hulls(a)).toBe("fleet-hull");
    expect(hulls(b)).toBe("fleet-hull");
  });

  it("marks self-inclusion `excluded` ONLY when the text says \"other\"", () => {
    const other = "Increases your other CLs' AA by $1.";
    const { effects } = extractStatBuffs(other, onePercent(other));
    expect(effects[0]!.target).toEqual({
      kind: "fleet-hull",
      hullTypes: ["cl"],
      selfInclusion: "excluded",
    });

    // And leaves it UNRESOLVED otherwise. The prose does not say whether the
    // caster is among the recipients, and silence is not consent.
    const plain = "Increases your CLs' AA by $1.";
    const p = extractStatBuffs(plain, onePercent(plain));
    expect((p.effects[0]!.target as { selfInclusion: string }).selfInclusion).toBe("unresolved");
  });

  it("requires the fleet to be the PLAYER's", () => {
    // "all DDs" with no owner does not say whose DDs.
    const d = "Increases the FP of all DDs by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * Rejections. Reject rather than guess.
 * ------------------------------------------------------------------------- */

describe("rejections", () => {
  const reasons = (d: string, p: SkillParameter[] = onePercent(d)): string[] =>
    extractStatBuffs(d, p).rejected.map((r) => r.reason);

  it("rejects a faction-targeted buff — a recognized family, still not emitted", () => {
    const d = "Increases the FP of all Sakura Empire ships in your fleet by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-faction-unsupported");
  });

  it("rejects a formation-side target", () => {
    const d = "Increases the FP of your Vanguard by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-position-unsupported");
  });

  it("rejects an ambiguous hull collective rather than guessing which hulls", () => {
    // "Cruisers" could be CL, CA, CB or CAV. Picking any subset would be an
    // invention, and the game text does not state one.
    const d = "Increases the FP of all Cruisers in your fleet by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-hull-ambiguous");
  });

  it("rejects a ship-class target", () => {
    const d = "Increases the FP of all Fletcher-class DDs in your fleet by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-named-ship-unsupported");
  });

  it("rejects a bare 'the fleet' — the text does not say whose", () => {
    const d = "Increases the fleet's FP by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-group-ambiguous");
  });

  it("rejects an enemy debuff", () => {
    const d = "Decreases the FP of all enemies by $1.";
    // "Decreases" is not even a candidate: the extractor only reads "increase".
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
  });

  it("rejects decrease wording on a self clause — and still SEES the clause", () => {
    // A verb-shaped adjective. It must be rejected, not skipped: a clause that
    // is never scanned cannot be counted, and an uncounted clause is exactly the
    // silent disappearance the ledger exists to catch.
    const d = "Increases this ship's decreased FP by $1.";
    const { effects, clauses } = extractStatBuffs(d, onePercent(d));
    expect(effects).toEqual([]);
    expect(clauses).toHaveLength(1);
    expect(reasons(d)).toContain("negative-modifier");
  });

  it("yields to the tighter clause when two verbs share one placeholder", () => {
    // "by 5" is the first clause's own magnitude; $1 belongs to the second. The
    // outer verb must NOT swallow the span, or the fleet buff is lost outright.
    const d = "Heals this ship, increases its Speed by 5, and increases your fleet's AA by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    expect(effects[0]!.target).toEqual({ kind: "fleet-all", selfInclusion: "unresolved" });
    expect(effects[0]!.stat).toBe("aa");
  });

  it("rejects an unstated target — absence of another target is not self", () => {
    const d = "Increases FP by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-ambiguous");
  });

  it("rejects an anaphoric 'its', which has no certain antecedent", () => {
    const d = "Increases its FP by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("target-ambiguous");
  });

  it("rejects vague 'damage' wording", () => {
    for (const phrase of ["damage", "DMG dealt", "damage taken", "combat effectiveness"]) {
      const d = `Increases own ${phrase} by $1.`;
      expect(extractStatBuffs(d, onePercent(d)).effects, phrase).toEqual([]);
      expect(reasons(d), phrase).toContain("stat-unrecognized");
    }
  });

  it("rejects a weapon-qualified stat, whose scope is not modelled", () => {
    for (const phrase of ["Main Gun Crit Rate", "torpedo Crit DMG"]) {
      const d = `Increases this ship's ${phrase} by $1.`;
      expect(extractStatBuffs(d, onePercent(d)).effects, phrase).toEqual([]);
      expect(reasons(d), phrase).toContain("unsupported-pattern");
    }
  });

  it("rejects a whole candidate when ONE stat in the list is unrecognized", () => {
    // Conservative by design: a single unknown token kills the clause.
    const d = "Increases this ship's FP and Spread Range by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
  });

  it("rejects a missing parameter", () => {
    const d = "Increases this ship's FP by $2.";
    // Only one slot exists, so $2 has no magnitude behind it.
    expect(extractStatBuffs(d, params(d, [["5%"]], 1)).effects).toEqual([]);
    expect(reasons(d, params(d, [["5%"]], 1))).toContain("parameter-missing");
  });

  it("rejects a prose-valued parameter", () => {
    const d = "Increases this ship's FP by $1.";
    const p = params(d, [[" and Crit Rate by 3.0%", "5.0%"]], 2);
    expect(extractStatBuffs(d, p).effects).toEqual([]);
    expect(reasons(d, p)).toContain("parameter-nonnumeric");
  });

  it("rejects a level-reference parameter — a barrage level is not a magnitude", () => {
    const d = "Increases this ship's FP by $1.";
    const p = params(d, [["Lv.1", "Lv.2"]], 2);
    expect(extractStatBuffs(d, p).effects).toEqual([]);
    expect(reasons(d, p)).toContain("parameter-nonnumeric");
  });

  it("rejects an ambiguous binding when the clause already bound another value", () => {
    const d = "Increases this ship's Speed by 5 and FP by $1.";
    expect(extractStatBuffs(d, onePercent(d)).effects).toEqual([]);
    expect(reasons(d)).toContain("binding-ambiguous");
  });

  it("rejects the ambiguous multi-placeholder form", () => {
    // Does not occur in current data; rejected so it can never be mis-bound.
    const d = "Increases this ship's FP and TRP by $1 and $2.";
    const p = params(d, [["5%"], ["6%"]], 1);
    expect(extractStatBuffs(d, p).effects).toEqual([]);
    expect(extractStatBuffs(d, p).rejected.map((r) => r.reason)).toContain(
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

  it("accepts a real fleet-hull buff", () => {
    // "Increases the FP of all DDs in your fleet by $1"
    const s = skill("1001");
    expect(s.inferredEffects).toHaveLength(1);
    expect(s.inferredEffects[0]!.target).toEqual({
      kind: "fleet-hull",
      hullTypes: ["dd"],
      selfInclusion: "unresolved",
    });
    expect(s.inferredEffects[0]!.stat).toBe("fp");
  });

  it("accepts a real fleet-all buff", () => {
    // "Increases the FP of your entire fleet by $1"
    const s = skills.find((x) =>
      x.inferredEffects.some((e) => e.target.kind === "fleet-all"),
    )!;
    expect(s).toBeDefined();
    const fleet = s.inferredEffects.find((e) => e.target.kind === "fleet-all")!;
    expect(fleet.evidence.toLowerCase()).toContain("fleet");
  });

  it("rejects a real faction-targeted buff", () => {
    // "increases the FP and RLD of all Sakura Empire ships in your fleet by $2"
    const s = skill("10910");
    const { rejected } = extractStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("target-faction-unsupported");
    expect(s.inferredEffects).toEqual([]);
  });

  it("rejects a real vague 'own damage' buff", () => {
    const s = skill("101010");
    expect(s.inferredEffects).toEqual([]);
    const { rejected } = extractStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("stat-unrecognized");
  });

  it("rejects a real weapon-qualified crit buff", () => {
    // "Increases this ship's torpedo DMG dealt by $1"
    const s = skill("1010730");
    const { rejected } = extractStatBuffs(s.description, s.parameters);
    expect(rejected.map((r) => r.reason)).toContain("unsupported-pattern");
  });

  it("rejects a real clause whose parameter does not exist", () => {
    // "increases this ship's ACC and EVA by $2" — but $2 has no value slot.
    const s = skill("14985");
    const { rejected } = extractStatBuffs(s.description, s.parameters);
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
      // Only the three extracted recipient kinds ever reach the master data.
      expect(["self", "fleet-all", "fleet-hull"]).toContain(e.target.kind);
      expect(e.evidence.length).toBeGreaterThan(0);
    }
  });

  it("never stores a magnitude on an effect — only a parameter reference", () => {
    const keys = new Set(skills.flatMap((s) => s.inferredEffects.flatMap(Object.keys)));
    expect([...keys].sort()).toEqual([
      "conditionality",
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
      const a = extractStatBuffs(s.description, s.parameters);
      const b = extractStatBuffs(s.description, s.parameters);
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
    const { effects } = extractStatBuffs(d, onePercent(d));
    // The editorial note must not contribute a stat or a placeholder.
    expect(effects.map((e) => e.stat)).toEqual(["fp"]);
    expect(effects[0]!.parameterIndex).toBe(1);
  });
});

/* ---------------------------------------------------------------------------
 * Unresolved activation semantics.
 * ------------------------------------------------------------------------- */

describe("unresolved conditionality", () => {
  it("marks every inferred effect as having unresolved activation", () => {
    const all = skills.flatMap((s) => s.inferredEffects);
    expect(all.length).toBeGreaterThan(1000);
    for (const e of all) expect(e.conditionality).toBe("unresolved");
  });

  it("says so even for a buff whose text looks permanent", () => {
    // No trigger, no chance, no duration in the sentence — and STILL unresolved,
    // because this extractor does not read triggers at all. A consumer must not
    // conclude "permanent" from the plainness of the prose.
    const d = "Increases this ship's FP by $1.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects[0]!.conditionality).toBe("unresolved");
  });

  it("says so for a buff that is plainly conditional and temporary", () => {
    const d = "When this ship fires its Main Guns: 20% chance to increase this ship's EVA by $1 for 8s.";
    const { effects } = extractStatBuffs(d, onePercent(d));
    expect(effects).toHaveLength(1);
    // The 20% / 8s are visible in the text and are DELIBERATELY not extracted.
    expect(effects[0]!.conditionality).toBe("unresolved");
  });

  it("invents no trigger, probability, duration, cooldown or uptime field", () => {
    const invented = [
      "trigger",
      "probability",
      "chance",
      "duration",
      "cooldown",
      "uptime",
      "permanent",
      "stacks",
    ];
    const keys = new Set(skills.flatMap((s) => s.inferredEffects.flatMap(Object.keys)));
    for (const field of invented) expect([...keys]).not.toContain(field);
  });

  it("cannot be mistaken for an unconditional buff by absence of fields", () => {
    // The two skills below differ enormously in real uptime. Structurally they
    // are IDENTICAL apart from evidence — which is exactly why the uncertainty
    // must be an explicit assertion rather than a missing field.
    const permanentLooking = "Increases this ship's FP by $1.";
    const conditional = "Every 20s: 15% chance to increase this ship's FP by $1 for 5s.";

    const a = extractStatBuffs(permanentLooking, onePercent(permanentLooking)).effects[0]!;
    const b = extractStatBuffs(conditional, onePercent(conditional)).effects[0]!;

    const shape = (e: typeof a) => ({ ...e, evidence: undefined });
    expect(shape(a)).toEqual(shape(b));
    // Both are honest about knowing nothing about activation.
    expect(a.conditionality).toBe("unresolved");
    expect(b.conditionality).toBe("unresolved");
  });
});

/* ---------------------------------------------------------------------------
 * Possessive-pronoun safety.
 * ------------------------------------------------------------------------- */

describe("possessive-pronoun safety", () => {
  it("accepts an explicitly ship-referential possessive", () => {
    for (const marker of ["this ship's", "own"]) {
      const d = `Increases ${marker} FP by $1.`;
      const { effects } = extractStatBuffs(d, onePercent(d));
      expect(effects.map((e) => e.stat), marker).toEqual(["fp"]);
    }
  });

  it("rejects an anaphoric 'its own', whose antecedent is not guaranteed", () => {
    // Real corpus: every "its own" belongs to a SUMMON, never the ship —
    //   111070 "the alien plant friend ... attacks enemies using its own equipment"
    //   801810 "the Bloody Shadow acts independently and attacks using its own weapons"
    const d = "Increases its own FP by $1.";
    const { effects, rejected } = extractStatBuffs(d, onePercent(d));
    expect(effects).toEqual([]);
    expect(rejected.map((r) => r.reason)).toContain("target-ambiguous");
  });

  it("rejects 'her own' and 'his own' for the same reason", () => {
    for (const marker of ["her own", "his own"]) {
      const d = `Increases ${marker} FP by $1.`;
      const { effects } = extractStatBuffs(d, onePercent(d));
      expect(effects, marker).toEqual([]);
    }
  });

  it("rejects a non-ship subject buffing its own stat", () => {
    // A summon, barrage, aircraft or shield modifying ITS OWN stat is not a
    // self buff on the ship, and must never be read as one.
    const subjects = [
      "Summons a drone. The drone increases its own FP by $1.",
      "The barrage increases its own FP by $1.",
      "Launched aircraft increase their own FP by $1.",
      "The shield increases its own FP by $1.",
    ];
    for (const d of subjects) {
      const { effects } = extractStatBuffs(d, onePercent(d));
      expect(effects, d).toEqual([]);
    }
  });

  it("draws every real SELF effect from an owner-referential phrase", () => {
    // The proven owner markers, and nothing else. `this boat's` and `this unit's`
    // are aliases for the SAME recipient \u2014 they are not a new target.
    const OWNER_MARKERS = [
      "this ship's ",
      "this ship\u2019s ",
      "this boat's ",
      "this boat\u2019s ",
      "this unit's ",
      "this unit\u2019s ",
      "own ",
    ];
    for (const s of skills) {
      for (const e of s.inferredEffects) {
        if (e.target.kind !== "self") continue;
        const lowered = e.evidence.toLowerCase();
        const ownerReferential = OWNER_MARKERS.some((m) => lowered.includes(m));
        expect(ownerReferential, `${s.id}: ${e.evidence}`).toBe(true);
        // Never from an anaphoric pronoun...
        expect(lowered).not.toContain("its own");
        expect(lowered).not.toContain("her own");
        expect(lowered).not.toContain("his own");
        // ...and never from a demonstrative that points somewhere else.
        expect(lowered).not.toContain("that ship's");
        expect(lowered).not.toContain("that boat's");
        expect(lowered).not.toContain("those ship's");
      }
    }
  });

  it("never lets a pronoun license a GROUP effect either", () => {
    // A group recipient must be stated as the player's. "her DDs" is not.
    for (const d of ["Increases her DDs' FP by $1.", "Increases their fleet's FP by $1."]) {
      expect(extractStatBuffs(d, onePercent(d)).effects, d).toEqual([]);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Counting units: clauses vs stat bindings.
 * ------------------------------------------------------------------------- */

describe("counting units", () => {
  it("counts a multi-stat clause as ONE clause and SEVERAL effects", () => {
    const d = "Increases this ship's FP, TRP, and RLD by $2.";
    const p = params(d, [["1%"], ["5.0%"]], 1);
    const { effects, clauses } = extractStatBuffs(d, p);

    expect(clauses).toHaveLength(1); // one clause
    expect(clauses[0]!.accepted).toBe(true);
    expect(clauses[0]!.statTokenCount).toBe(3); // three bindings
    expect(clauses[0]!.emitted).toBe(3);
    expect(effects).toHaveLength(3); // three effects
  });

  it("keeps clause and binding counts distinct", () => {
    const d = "Increases this ship's FP and TRP by $1. Increases this ship's EVA by $1.";
    const { effects, clauses } = extractStatBuffs(d, onePercent(d));
    expect(clauses).toHaveLength(2);
    expect(clauses.reduce((n, c) => n + c.statTokenCount, 0)).toBe(3);
    expect(effects).toHaveLength(3);
  });

  it("counts stat tokens on REJECTED clauses too, so the units reconcile", () => {
    const d = "Increases the FP and TRP of all Cruisers in your fleet by $1.";
    const { clauses } = extractStatBuffs(d, onePercent(d));
    expect(clauses).toHaveLength(1);
    expect(clauses[0]!.accepted).toBe(false);
    expect(clauses[0]!.reason).toBe("target-hull-ambiguous");
    // The bindings it WOULD have carried are still counted.
    expect(clauses[0]!.statTokenCount).toBe(2);
  });

  it("attributes a rejection to a whole CLAUSE, never to one stat", () => {
    const d = "Increases this ship's FP, TRP, and Spread Range by $1.";
    const { effects, clauses, rejected } = extractStatBuffs(d, onePercent(d));
    // One unrecognized token rejects the ENTIRE clause — not just that stat.
    expect(effects).toEqual([]);
    expect(clauses).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it("reports a suppressed duplicate as an accepted binding with no effect", () => {
    const d = "Increases this ship's FP by $1. Increases this ship's FP by $1 again.";
    const { effects, clauses } = extractStatBuffs(d, onePercent(d));
    expect(clauses).toHaveLength(2);
    expect(clauses.every((c) => c.accepted)).toBe(true);
    expect(clauses[0]!.emitted).toBe(1);
    expect(clauses[1]!.emitted).toBe(0); // suppressed duplicate
    expect(effects).toHaveLength(1);
  });

  it("reconciles across the whole catalog", () => {
    let clauses = 0;
    let acceptedClauses = 0;
    let rejectedClauses = 0;
    let bindings = 0;
    let acceptedBindings = 0;
    let rejectedBindings = 0;
    let emitted = 0;

    for (const s of skills) {
      for (const c of extractStatBuffs(s.description, s.parameters).clauses) {
        clauses += 1;
        bindings += c.statTokenCount;
        if (c.accepted) {
          acceptedClauses += 1;
          acceptedBindings += c.statTokenCount;
          emitted += c.emitted;
        } else {
          rejectedClauses += 1;
          rejectedBindings += c.statTokenCount;
        }
      }
    }

    // Clauses reconcile.
    expect(acceptedClauses + rejectedClauses).toBe(clauses);
    // Bindings reconcile.
    expect(acceptedBindings + rejectedBindings).toBe(bindings);
    // Effects are accepted bindings minus suppressed duplicates.
    expect(emitted).toBeLessThanOrEqual(acceptedBindings);
    // And equal what normalization actually stored.
    expect(emitted).toBe(skills.flatMap((s) => s.inferredEffects).length);
    // The two units are genuinely different: more bindings than clauses.
    expect(bindings).toBeGreaterThan(clauses);
  });
});
