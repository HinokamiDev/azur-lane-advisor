import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildShipVocabulary,
  buildSkillEffectLedger,
  classifyClause,
  DEFERRED_FAMILIES,
  PRE_ALIAS_BASELINE,
  SELF_EFFECT_BASELINE,
  type DeferredFamily,
} from "../../src/normalization/skill-effect-ledger.ts";
import {
  extractStatBuffs,
  scanCandidateSpans,
} from "../../src/normalization/skill-effects.ts";
import { buildSkillParameters } from "../../src/normalization/skill-parameters.ts";
import { Ship, Skill, type SkillParameter } from "../../src/normalization/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const master = (file: string) =>
  JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master", file), "utf8"));

const ships = z.array(Ship).parse(master("ships.json"));
const skills = z.array(Skill).parse(master("skills.json"));

const ledger = buildSkillEffectLedger(ships, skills);
const vocab = buildShipVocabulary(ships);

const skill = (id: string) => {
  const found = skills.find((s) => s.id === id);
  if (found === undefined) throw new Error(`fixture skill ${id} missing from master data`);
  return found;
};

/**
 * Classify a single description's clauses, the way the ledger does.
 *
 * Parameters are built the way normalization builds them, and there are enough
 * usable slots that no clause is ever rejected merely for a missing magnitude —
 * otherwise every fixture would collapse into `unusable-parameter` and the test
 * would be asserting nothing about the family it names.
 */
const params = (description: string): SkillParameter[] =>
  buildSkillParameters(
    description,
    Array.from({ length: 8 }, () => ["5.0%", "10.0%"]),
    2,
  ).parameters;

const classify = (description: string) =>
  extractStatBuffs(description, params(description)).clauses.map((c) =>
    classifyClause("test", c, vocab),
  );

/* ---------------------------------------------------------------------------
 * The reconciliation identity. This is the whole point of the ledger.
 * ------------------------------------------------------------------------- */

describe("reconciliation", () => {
  it("classifies every candidate clause as exactly one of the three dispositions", () => {
    const { accepted, deferredKnown, unclassified, candidateClauses } = ledger.totals;
    expect(accepted + deferredKnown + unclassified).toBe(candidateClauses);
    expect(ledger.totals.reconciles).toBe(true);
  });

  it("gives every entry a disposition, and never more than one", () => {
    for (const entry of ledger.entries) {
      expect(["accepted", "deferred-known", "unclassified"]).toContain(entry.disposition);
    }
    const counted =
      ledger.entries.filter((e) => e.disposition === "accepted").length +
      ledger.entries.filter((e) => e.disposition === "deferred-known").length +
      ledger.entries.filter((e) => e.disposition === "unclassified").length;
    expect(counted).toBe(ledger.entries.length);
  });

  it("counts a non-trivial number of clauses — an empty ledger reconciles vacuously", () => {
    expect(ledger.totals.candidateClauses).toBeGreaterThan(1500);
    expect(ledger.totals.accepted).toBeGreaterThan(500);
    expect(ledger.totals.deferredKnown).toBeGreaterThan(500);
  });
});

/* ---------------------------------------------------------------------------
 * PROOF 1: no candidate phrase silently disappears.
 * ------------------------------------------------------------------------- */

describe("no candidate phrase disappears", () => {
  it("puts every scanned span in the ledger, exactly once", () => {
    // The scan is run independently of the extractor: if the extractor ever
    // stops producing a clause for a phrase the scanner still finds, this fails.
    const scanned = skills.reduce((n, s) => n + scanCandidateSpans(s.description).length, 0);
    expect(scanned).toBe(ledger.entries.length);
    expect(scanned).toBeGreaterThan(1500);
  });

  it("keeps every clause the extractor produced, per skill", () => {
    for (const skill of skills.slice(0, 400)) {
      const spans = scanCandidateSpans(skill.description);
      const clauses = extractStatBuffs(skill.description, skill.parameters).clauses;
      expect(clauses.length, skill.id).toBe(spans.length);
      // And every clause keeps the span's exact text as its evidence.
      expect(clauses.map((c) => c.evidence)).toEqual(spans.map((s) => s.evidence));
    }
  });

  it("still sees a clause that no shape can read — it defers it, it does not skip it", () => {
    // A chained tail: real prose, a real stat buff, and NOT extracted today.
    const entries = classify("Increases this ship's AA by $2 and RLD by $1.");
    expect(entries).toHaveLength(2);
    expect(entries[0]!.disposition).toBe("accepted");
    expect(entries[1]!.disposition).toBe("deferred-known");
    expect(entries[1]!.deferredFamily).toBe("chained-binding");
    // The phrase is still there, in full.
    expect(entries[1]!.evidence).toContain("RLD by $1");
  });

  it("sees a postfix clause rather than skipping it", () => {
    const entries = classify("Her FP and ACC increases by $3.");
    expect(entries).toHaveLength(1);
    expect(entries[0]!.deferredFamily).toBe("postfix-phrasing");
    expect(entries[0]!.disposition).toBe("deferred-known");
  });

  it("emits NO effect for any deferred clause", () => {
    for (const entry of ledger.entries) {
      if (entry.disposition === "accepted") continue;
      expect(entry.emitted, entry.evidence).toBe(0);
    }
  });
});

/* ---------------------------------------------------------------------------
 * PROOF 2: self coverage did not regress.
 * ------------------------------------------------------------------------- */

describe("self coverage did not regress", () => {
  it("emits at least the pinned self baseline", () => {
    const self = ledger.acceptedEffectsByTargetKind["self"] ?? 0;
    expect(self).toBeGreaterThanOrEqual(SELF_EFFECT_BASELINE);
  });

  it("did not buy group coverage with self coverage", () => {
    // Growing the fleet patterns must never shrink the self set. The two are
    // extracted by the same code, so this is a real failure mode, not a
    // hypothetical: a wider clause window once swallowed two fleet-all clauses.
    //
    // 1319 is now a FLOOR rather than an equality: the proven self aliases
    // (`this boat's`, `this unit's`) legitimately grow the set. Every effect of
    // that growth is attributed, so the count is still pinned exactly — just to
    // `baseline + alias effects` instead of to the bare baseline.
    const self = skills
      .flatMap((s) => s.inferredEffects)
      .filter((e) => e.target.kind === "self").length;
    expect(self).toBeGreaterThanOrEqual(SELF_EFFECT_BASELINE);
    expect(self).toBe(PRE_ALIAS_BASELINE.selfEffects + ledger.selfAlias.acceptedEffects);
  });
});

/* ---------------------------------------------------------------------------
 * Only the three accepted target kinds are ever emitted.
 * ------------------------------------------------------------------------- */

describe("accepted target kinds", () => {
  it("emits self, fleet-all and fleet-hull — and nothing else", () => {
    const kinds = new Set(skills.flatMap((s) => s.inferredEffects).map((e) => e.target.kind));
    expect([...kinds].sort()).toEqual(["fleet-all", "fleet-hull", "self"]);
  });

  it("emits all three", () => {
    for (const kind of ["self", "fleet-all", "fleet-hull"]) {
      expect(ledger.acceptedEffectsByTargetKind[kind] ?? 0, kind).toBeGreaterThan(0);
    }
  });

  it("never emits an effect for a deferred-known target family", () => {
    const deferredTargets: DeferredFamily[] = [
      "faction",
      "formation-side",
      "named-ship",
      "ship-class",
      "ambiguous-hull-collective",
      "enemy",
      "random-or-nearby-ally",
    ];
    const emitted = ledger.entries.filter(
      (e) => e.disposition === "accepted" && deferredTargets.includes(e.targetFamily as DeferredFamily),
    );
    expect(emitted).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * The deferred-known families the task requires, each backed by real evidence.
 * ------------------------------------------------------------------------- */

describe("deferred-known families", () => {
  /** The target families the task requires the ledger to distinguish. */
  const REQUIRED: DeferredFamily[] = [
    "faction",
    "formation-side",
    "named-ship",
    "ship-class",
    "ambiguous-hull-collective",
    "enemy",
    "random-or-nearby-ally",
    "weapon-scoped-target",
    "non-stat-phrase",
  ];

  it("populates every required family from the real corpus", () => {
    for (const family of REQUIRED) {
      expect(ledger.deferredByFamily[family] ?? 0, family).toBeGreaterThan(0);
    }
  });

  it("records the full deferral record for every deferred clause", () => {
    for (const entry of ledger.entries) {
      if (entry.disposition !== "deferred-known") continue;
      // Everything the task requires a deferred-known record to carry.
      expect(entry.evidence.length, entry.evidence).toBeGreaterThan(0);
      expect(entry.skillId.length).toBeGreaterThan(0);
      expect(entry.deferredFamily).not.toBeNull();
      expect(entry.rejectionReason).not.toBeNull();
      expect(entry.recommendedExtractor).not.toBeNull();
      expect(entry.recommendedExtractor!.length).toBeGreaterThan(20);
      expect(entry.blockers.length).toBeGreaterThan(0);
    }
  });

  it("documents a recommended future extractor for EVERY family", () => {
    for (const [family, def] of Object.entries(DEFERRED_FAMILIES)) {
      expect(def.recommendedExtractor.length, family).toBeGreaterThan(20);
      expect(def.why.length, family).toBeGreaterThan(20);
    }
  });

  it("records EVERY blocker, not just the first — a clause can fail on two axes", () => {
    // Anaphoric recipient AND a weapon-scoped, non-stat quantity. Fixing either
    // alone would still not extract it, so both must be on the record.
    const [entry] = classify("Increases her Main Gun efficiency by $1.");
    expect(entry!.blockers).toContain("anaphoric-pronoun");
    expect(entry!.blockers).toContain("weapon-scoped-target");
  });

  it("names the target family even when the recipient is one we cannot emit", () => {
    const [faction] = classify("Increases the FP of all Sakura Empire ships in your fleet by $1.");
    expect(faction!.targetFamily).toBe("faction");
    expect(faction!.family).toBe("stat-buff"); // it IS a stat buff — just not routable
    expect(faction!.rejectionReason).toBe("target-faction-unsupported");

    const [vanguard] = classify("Increases the FP of your Vanguard by $1.");
    expect(vanguard!.targetFamily).toBe("formation-side");

    const [cruisers] = classify("Increases the FP of all Cruisers in your fleet by $1.");
    expect(cruisers!.targetFamily).toBe("ambiguous-hull-collective");
  });

  it("classifies each required target family from real prose", () => {
    const cases: [string, DeferredFamily][] = [
      ["Increases the FP of all Sakura Empire ships in your fleet by $1.", "faction"],
      ["Increases your Vanguard's FP by $1.", "formation-side"],
      ["Increases your Emden's EVA by $1.", "named-ship"],
      ["Increases the FP of all Fletcher-class DDs in your fleet by $1.", "ship-class"],
      ["Increases the FP of all Cruisers in your fleet by $1.", "ambiguous-hull-collective"],
      ["Increases the DMG taken of enemies hit by $1.", "enemy"],
      ["Increases the FP of a random ship in your fleet by $1.", "random-or-nearby-ally"],
      ["Increases this ship's Main Gun Crit Rate by $1.", "weapon-scoped-target"],
      ["Increases this ship's DMG dealt by $1.", "non-stat-phrase"],
    ];
    for (const [description, family] of cases) {
      const [entry] = classify(description);
      expect(entry!.deferredFamily, description).toBe(family);
      expect(entry!.disposition, description).toBe("deferred-known");
    }
  });

  it("keeps a self-target clause blocked on its STAT out of the recipient families", () => {
    // "enemies" here is a damage SCOPE, not a second audience. The recipient is
    // this ship, and the clause is blocked by the quantity, not by the target.
    const [entry] = classify("Increases this ship's DMG dealt against Burning enemies by $3.");
    expect(entry!.targetFamily).toBe("self");
    expect(entry!.blockers).not.toContain("enemy");
    expect(entry!.deferredFamily).toBe("non-stat-phrase");
  });

  it("catches a CO-recipient the sentence bolts on after the self target", () => {
    const [entry] = classify("Increases this ship's and your Iris Libre DDs' FP by $1.");
    expect(entry!.blockers).toContain("faction");
    expect(entry!.disposition).toBe("deferred-known");
  });
});

/* ---------------------------------------------------------------------------
 * Self-reference aliases: `this boat's`, `this unit's`.
 *
 * These are EXTRA SELF GRAMMAR. They add no target kind, and every effect they
 * license is indistinguishable in shape from a `this ship's` effect.
 * ------------------------------------------------------------------------- */

describe("self-reference aliases", () => {
  const selfEffects = () =>
    skills.flatMap((s) => s.inferredEffects).filter((e) => e.target.kind === "self").length;

  it("accepts `this boat's` — a real corpus clause", () => {
    // 1011370 Fatal Perforation+: "Increases this boat's TRP and ACC by $2"
    const s = skill("1011370");
    const stats = s.inferredEffects.map((e) => e.stat).sort();
    expect(stats).toEqual(["hit", "trp"]);
    for (const e of s.inferredEffects) {
      expect(e.target).toEqual({ kind: "self" }); // EXACTLY self — no new kind
      expect(e.parameterIndex).toBe(2); // bound to the placeholder the text names
      expect(e.conditionality).toBe("unresolved");
      expect(e.confidence).toBe("high");
      expect(e.source).toBe("description-text");
      expect(e.evidence).toContain("this boat's");
      // The magnitude is resolved THROUGH the parameter, never copied onto it.
      expect(Object.keys(e)).not.toContain("numericValue");
      expect(Object.keys(e)).not.toContain("value");
      const p = s.parameters.find((x) => x.index === e.parameterIndex)!;
      expect(p.referenced).toBe(true);
      expect(p.levels.every((l) => l.kind === "percent" || l.kind === "scalar")).toBe(true);
    }
  });

  it("accepts `this unit's` — a real corpus clause", () => {
    // 115140 Time-Eating Castle: "Increases this unit's FP by $1."
    const s = skill("115140");
    const fp = s.inferredEffects.find((e) => e.stat === "fp")!;
    expect(fp).toBeDefined();
    expect(fp.target).toEqual({ kind: "self" });
    expect(fp.parameterIndex).toBe(1);
    expect(fp.conditionality).toBe("unresolved");
    expect(fp.evidence).toContain("this unit's");
  });

  it("never invents a `self-alias` target kind — an alias is just self", () => {
    const kinds = new Set(skills.flatMap((s) => s.inferredEffects).map((e) => e.target.kind));
    expect([...kinds].sort()).toEqual(["fleet-all", "fleet-hull", "self"]);
    // And an alias effect is byte-identical in shape to a `this ship's` effect.
    const alias = extractStatBuffs("Increases this boat's FP by $1.", params("x $1"));
    const canonical = extractStatBuffs("Increases this ship's FP by $1.", params("x $1"));
    const shape = (e: { evidence: string }) => ({ ...e, evidence: undefined });
    expect(shape(alias.effects[0]!)).toEqual(shape(canonical.effects[0]!));
  });

  it("REJECTS the demonstrative that points elsewhere — `that`/`those`", () => {
    // Proven not-self in the corpus:
    //   151580  "if the SS or SSV is from the Sakura Empire, also increases
    //            THAT BOAT'S TRP by $2"          -> a fleet member, not the caster
    //   106430  "When a ship in your Main Fleet readies a Salvo: increases
    //            THAT SHIP'S DMG dealt by $1"    -> an ally
    //   1090480 "If there are OTHER Iron Blood ships ...: increases
    //            THOSE SHIP'S FP ... by $7"      -> other ships
    for (const d of [
      "Increases that boat's TRP by $2.",
      "Increases that ship's FP by $1.",
      "Increases those ship's FP by $1.",
    ]) {
      const { effects } = extractStatBuffs(d, params(d));
      expect(effects, d).toEqual([]);
      const [entry] = classify(d);
      expect(entry!.disposition, d).toBe("deferred-known");
      expect(entry!.blockers, d).toContain("anaphoric-pronoun");
    }
  });

  it("REJECTS a `this <noun>'s` whose noun is not the ship", () => {
    // 12470: "increases the DMG of this barrage's torpedoes by $3". Same
    // demonstrative, but a barrage is not the caster.
    const d = "Increases the DMG of this barrage's torpedoes by $3.";
    expect(extractStatBuffs(d, params(d)).effects).toEqual([]);
    const [entry] = classify(d);
    expect(entry!.blockers).toContain("unsupported-self-alias");
    expect(entry!.disposition).toBe("deferred-known");
  });

  it("REJECTS an UNPROVEN noun rather than guessing it is the ship", () => {
    // None of these occur in the corpus. They are plausible, and that is exactly
    // why they must not be assumed. If a sync introduces one, it surfaces here
    // by name instead of dissolving into `unclassified`.
    for (const noun of ["vessel", "submarine", "shipgirl", "character"]) {
      const d = `Increases this ${noun}'s FP by $1.`;
      expect(extractStatBuffs(d, params(d)).effects, noun).toEqual([]);
      const [entry] = classify(d);
      expect(entry!.deferredFamily, noun).toBe("unsupported-self-alias");
    }
  });

  it("keeps rejecting the anaphoric possessives — the old rule is untouched", () => {
    for (const d of [
      "Increases its own FP by $1.",
      "Increases her own FP by $1.",
      "Increases his own FP by $1.",
      "Increases their own FP by $1.",
    ]) {
      expect(extractStatBuffs(d, params(d)).effects, d).toEqual([]);
    }
  });

  it("does not accept the bare noun without the demonstrative", () => {
    // "the boat's" / "the ship's" never say WHICH boat.
    for (const d of ["Increases the boat's FP by $1.", "Increases the unit's FP by $1."]) {
      expect(extractStatBuffs(d, params(d)).effects, d).toEqual([]);
    }
  });

  it("leaves an alias clause with an unmodelled QUANTITY deferred, not accepted", () => {
    // The recipient is fine; the quantity is not a stat. Recognizing the alias
    // must not smuggle a non-stat buff through.
    const [weapon] = classify("Increases this boat's torpedo DMG dealt by $1.");
    expect(weapon!.disposition).toBe("deferred-known");
    expect(weapon!.targetFamily).toBe("self"); // recipient resolved...
    expect(weapon!.deferredFamily).toBe("weapon-scoped-target"); // ...quantity did not
  });

  it("attributes the ENTIRE self-effect delta to the aliases", () => {
    // A self count that moved for any other reason is not a coverage win — it is
    // an unnoticed bug. This is the assertion that tells the two apart.
    const alias = ledger.selfAlias;
    expect(selfEffects()).toBe(PRE_ALIAS_BASELINE.selfEffects + alias.acceptedEffects);
    expect(ledger.acceptedEffectsByTargetKind["self"]).toBe(
      PRE_ALIAS_BASELINE.selfEffects + alias.acceptedEffects,
    );
    expect(alias.acceptedEffects).toBeGreaterThan(0);
  });

  it("still clears the old self floor of 1319", () => {
    expect(selfEffects()).toBeGreaterThanOrEqual(SELF_EFFECT_BASELINE);
  });

  it("does NOT move the group targets — a self-grammar change must not touch them", () => {
    const byKind = (k: string) =>
      skills.flatMap((s) => s.inferredEffects).filter((e) => e.target.kind === k).length;
    expect(byKind("fleet-all")).toBe(PRE_ALIAS_BASELINE.fleetAllEffects);
    expect(byKind("fleet-hull")).toBe(PRE_ALIAS_BASELINE.fleetHullEffects);
  });

  it("does not change the candidate universe — the scanner was not touched", () => {
    expect(ledger.totals.candidateClauses).toBe(PRE_ALIAS_BASELINE.candidateClauses);
  });

  it("accounts for EVERY alias clause — none was silently dropped", () => {
    const alias = ledger.selfAlias;
    expect(alias.acceptedClauses + alias.deferredClauses + alias.unclassifiedClauses).toBe(
      alias.candidateClauses,
    );
    // The two proven phrases, and only those.
    expect(Object.keys(alias.clausesByPhrase).sort()).toEqual(["this boat's", "this unit's"]);
  });
});

/* ---------------------------------------------------------------------------
 * Unclassified: a real bucket, kept honest.
 * ------------------------------------------------------------------------- */

describe("unclassified", () => {
  it("stays a genuine bucket rather than a swept-up one", () => {
    // It must not be empty (that would mean the classifier is guessing) and must
    // not dominate (that would mean it is not classifying).
    expect(ledger.totals.unclassified).toBeGreaterThan(0);
    expect(ledger.totals.unclassified).toBeLessThan(ledger.totals.candidateClauses * 0.1);
  });

  it("carries no family and no recommended extractor — that is what it MEANS", () => {
    for (const entry of ledger.entries) {
      if (entry.disposition !== "unclassified") continue;
      expect(entry.deferredFamily).toBeNull();
      expect(entry.recommendedExtractor).toBeNull();
      expect(entry.blockers).toEqual([]);
      // But the evidence is still kept. Unclassified is not discarded.
      expect(entry.evidence.length).toBeGreaterThan(0);
      expect(entry.skillId.length).toBeGreaterThan(0);
    }
  });

  it("leaves an unstated recipient unclassified rather than assuming self", () => {
    // "Increases FP by $1" — the prose never says whose FP. Guessing "self"
    // here is exactly the invention the whole extractor refuses to make.
    const [entry] = classify("Increases FP by $1.");
    expect(entry!.disposition).toBe("unclassified");
    expect(entry!.targetFamily).toBeNull();
  });
});

/* ---------------------------------------------------------------------------
 * Ship vocabulary: real names, never invented, never shadowing a hull.
 * ------------------------------------------------------------------------- */

describe("ship vocabulary", () => {
  it("is built from real normalized ships", () => {
    expect(vocab.names.size).toBeGreaterThan(500);
    expect(vocab.classNames.size).toBeGreaterThan(100);
    expect(vocab.names.has("emden")).toBe(true);
    expect(vocab.classNames.has("fletcher")).toBe(true);
  });

  it("never lets a ship name shadow a hull code, a collective, or a formation side", () => {
    // The game really does field a ship called Vanguard and a hull called
    // Monitor. Either one shadowing its homonym would misfile the clause.
    for (const reserved of ["dd", "cl", "cruisers", "carriers", "vanguard", "monitor"]) {
      expect(vocab.names.has(reserved), reserved).toBe(false);
      expect(vocab.classNames.has(reserved), reserved).toBe(false);
    }
  });

  it("does not read a ship named after \"by\" as the recipient", () => {
    // "increases its DMG taken BY JAVELIN" — Javelin deals the damage, it does
    // not receive the buff.
    const [entry] = classify("Increases its DMG taken by Javelin by $2.");
    expect(entry!.blockers).not.toContain("named-ship");
  });

  it("does not read a FACTION name as a ship name", () => {
    // "Eagle" is a real ship AND a real ship class, and it is also a word inside
    // "Eagle Union". Without stripping the faction first, a faction-targeted
    // buff would be filed as naming a specific ship.
    expect(vocab.names.has("eagle")).toBe(true);
    const [entry] = classify("Increases your Eagle Union ships' FP by $1.");
    expect(entry!.deferredFamily).toBe("faction");
    expect(entry!.blockers).toEqual(["faction"]);
    expect(entry!.blockers).not.toContain("named-ship");
    expect(entry!.blockers).not.toContain("ship-class");
  });
});

/* ---------------------------------------------------------------------------
 * Determinism — the ledger is generated data.
 * ------------------------------------------------------------------------- */

describe("determinism", () => {
  it("produces byte-identical output across runs", () => {
    const a = buildSkillEffectLedger(ships, skills);
    const b = buildSkillEffectLedger(ships, skills);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("is written as a generated report", () => {
    const report = master("reports/skill-effect-coverage.json");
    expect(report.totals.reconciles).toBe(true);
    expect(report.totals.candidateClauses).toBe(ledger.totals.candidateClauses);
    expect(report.entries.length).toBe(ledger.entries.length);
  });
});
