import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  auditSkills,
  formatAudit,
  placeholderCount,
  SkillAuditError,
  type SkillAudit,
} from "../../src/skill-audit/audit.ts";
import { classifyToken } from "../../src/normalization/skill-parameters.ts";
import { Ship, Skill } from "../../src/normalization/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Loaded once — the audit is read-only and this file never mutates it. */
const audit: SkillAudit = auditSkills(projectRoot);

const skills = z
  .array(Skill)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/skills.json"), "utf8")),
  );
const ships = z
  .array(Ship)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/ships.json"), "utf8")),
  );

describe("determinism", () => {
  it("produces identical results on repeated runs", () => {
    const a = auditSkills(projectRoot);
    const b = auditSkills(projectRoot);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("renders a byte-identical report", () => {
    expect(formatAudit(auditSkills(projectRoot))).toBe(formatAudit(auditSkills(projectRoot)));
  });

  it("formats counts without locale-dependent separators", () => {
    const text = formatAudit(audit);
    // `toLocaleString()` renders 3103 as "3.103" under a tr-TR locale, which
    // would make the report machine-dependent. Plain digits only.
    expect(text).toContain(String(audit.counts.totalSkills));
    expect(text).not.toMatch(/\d\.\d{3}\b(?!%)/);
  });
});

describe("counts match validated master data", () => {
  it("counts every normalized skill and ship", () => {
    expect(audit.counts.totalSkills).toBe(skills.length);
    expect(audit.counts.totalShips).toBe(ships.length);
    // Guard against a silently empty master data set.
    expect(audit.counts.totalSkills).toBeGreaterThan(3000);
    expect(audit.counts.totalShips).toBeGreaterThan(800);
  });

  it("partitions ships by whether they have skills", () => {
    expect(audit.counts.shipsWithSkills + audit.counts.shipsWithZeroSkills).toBe(ships.length);
    const expectedZero = ships.filter((s) => s.skillIds.length === 0).length;
    expect(audit.counts.shipsWithZeroSkills).toBe(expectedZero);
  });

  it("measures ship -> skill references independently", () => {
    const byId = new Set(skills.map((s) => s.id));
    let refs = 0;
    let unresolved = 0;
    const attached = new Set<string>();
    for (const ship of ships) {
      for (const n of ship.skillIds) {
        refs += 1;
        const id = String(n);
        if (byId.has(id)) attached.add(id);
        else unresolved += 1;
      }
    }
    expect(audit.counts.shipSkillReferences).toBe(refs);
    expect(audit.counts.unresolvedShipSkillReferences).toBe(unresolved);
    expect(audit.counts.skillsAttachedToShips).toBe(attached.size);
    expect(audit.counts.orphanSkills).toBe(skills.length - attached.size);
  });

  it("accounts for every skill as attached or orphaned", () => {
    expect(audit.counts.skillsAttachedToShips + audit.counts.orphanSkills).toBe(skills.length);
  });
});

describe("structured fields are not confused with description text", () => {
  it("classifies the prose fields as tier C, never A", () => {
    const byField = new Map(audit.structuredFields.map((f) => [f.field, f]));
    expect(byField.get("description")!.tier).toBe("C");
    expect(byField.get("opsiDescription")!.tier).toBe("C");
  });

  it("classifies only real record fields as tier A", () => {
    const tierA = audit.structuredFields.filter((f) => f.tier === "A").map((f) => f.field);
    // Every tier-A field must exist on the normalized Skill record itself.
    const recordKeys = Object.keys(skills[0]!);
    for (const field of tierA) {
      expect(recordKeys, `${field} must be a real record field`).toContain(field);
    }
    // And none of them may be the prose.
    expect(tierA).not.toContain("description");
    expect(tierA).not.toContain("opsiDescription");
  });

  it("treats every text-matched effect family as tier C", () => {
    expect(audit.textSignals.length).toBeGreaterThan(10);
    for (const signal of audit.textSignals) {
      expect(signal.tier, `${signal.family} is matched on prose`).toBe("C");
    }
  });

  it("never counts a number inside a description as structured data", () => {
    // A skill whose magnitudes live ONLY in its prose has NO `values` entry.
    const proseOnly = skills.filter(
      (s) => s.values.length === 0 && /\d/.test(s.description),
    );
    expect(proseOnly.length).toBeGreaterThan(0);
    // Those skills are therefore excluded from the structured `values` count.
    const withValues = skills.filter((s) => s.values.length > 0).length;
    const byField = new Map(audit.structuredFields.map((f) => [f.field, f]));
    expect(byField.get("values")!.present).toBe(withValues);
    expect(byField.get("values")!.present).toBeLessThan(skills.length);
  });
});

describe("magnitude measurement", () => {
  it("counts distinct $N placeholders, not repeats", () => {
    expect(placeholderCount("increases FP by $1 and RLD by $2")).toBe(2);
    // The same slot referenced twice is still ONE parameter.
    expect(placeholderCount("$1 now, and $1 again")).toBe(1);
    expect(placeholderCount("no placeholders here")).toBe(0);
  });

  it("confirms every value slot holds exactly maxLevel entries", () => {
    // Verified independently: this held for every skill with values, no exceptions.
    const withValues = skills.filter((s) => s.values.length > 0);
    const aligned = withValues.filter((s) => s.values.every((v) => v.length === s.maxLevel));
    expect(audit.parameterisation.valueSlotsMatchMaxLevel).toBe(aligned.length);
    expect(audit.parameterisation.valueSlotsMismatchMaxLevel).toBe(0);
  });

  it("separates real magnitudes from level refs and embedded prose", () => {
    // The audit reuses the PRODUCTION classifier, so the report can never
    // disagree with the data it describes.
    expect(classifyToken("12.0%")).toBe("percent");
    expect(classifyToken("+0.8%")).toBe("percent");
    expect(classifyToken("40")).toBe("scalar");
    // A barrage level reference is NOT a magnitude.
    expect(classifyToken("Lv.3")).toBe("level-reference");
    // Prose really does appear inside value slots — it must not pass as a number.
    expect(classifyToken("and Crit Rate by 5%")).toBe("prose");
    expect(classifyToken("(Power++)")).toBe("prose");

    const kinds = audit.parameterisation.tokenKinds;
    expect(kinds.percent).toBeGreaterThan(0);
    expect(kinds["level-reference"]).toBeGreaterThan(0);
    // The audit's central caveat: `values` is a text-substitution table.
    expect(kinds.prose).toBeGreaterThan(0);
    expect(kinds.empty).toBeGreaterThan(0);
  });
});

describe("tier classification is deterministic", () => {
  it("assigns every field and signal exactly one tier from the fixed set", () => {
    const allowed = new Set(["A", "B", "C", "D"]);
    for (const f of audit.structuredFields) expect(allowed.has(f.tier)).toBe(true);
    for (const t of audit.textSignals) expect(allowed.has(t.tier)).toBe(true);
  });

  it("gives a field the same tier on every run", () => {
    const a = new Map(auditSkills(projectRoot).structuredFields.map((f) => [f.field, f.tier]));
    const b = new Map(auditSkills(projectRoot).structuredFields.map((f) => [f.field, f.tier]));
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
  });
});

describe("missing local sources fail clearly", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "azur-skill-audit-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("fails with a clear message when master data is absent", () => {
    expect(() => auditSkills(dir)).toThrow(SkillAuditError);
    expect(() => auditSkills(dir)).toThrow(/master data not found/);
    // It names the command that fixes it, and never a stack-level detail.
    expect(() => auditSkills(dir)).toThrow(/data:sync/);
  });

  it("fails clearly when master data is present but malformed", async () => {
    const master = join(dir, "data/generated/master");
    await mkdir(master, { recursive: true });
    await writeFile(join(master, "skills.json"), "{ not json", "utf8");
    expect(() => auditSkills(dir)).toThrow(SkillAuditError);
    expect(() => auditSkills(dir)).toThrow(/not valid JSON/);
  });

  it("fails clearly when master data does not match the normalized schema", async () => {
    const master = join(dir, "data/generated/master");
    await mkdir(master, { recursive: true });
    await writeFile(join(master, "skills.json"), JSON.stringify([{ id: 1 }]), "utf8");
    await writeFile(join(master, "ships.json"), "[]", "utf8");
    expect(() => auditSkills(dir)).toThrow(/does not match the normalized schema/);
  });
});

describe("boundaries", () => {
  it("makes no network request", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(resolve(projectRoot, "src/skill-audit/audit.ts"), "utf8"),
    );
    expect(source).not.toMatch(/\bfetch\s*\(|node:https?|axios|undici|XMLHttpRequest/);
  });

  it("never writes, and never touches generated master data", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(resolve(projectRoot, "src/skill-audit/audit.ts"), "utf8"),
    );
    expect(source).not.toMatch(/writeFileSync|writeFile\(|mkdirSync|rmSync|unlink/);
  });

  it("reads no personal account data", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(resolve(projectRoot, "src/skill-audit/audit.ts"), "utf8"),
    );
    // Match actual account access, not any word containing "local"
    // (`localeCompare` tripped a looser pattern).
    expect(source).not.toMatch(/\.local\/|account\.json|src\/account|AZUR_LANE_ACCOUNT/i);
  });

  it("lists the empty effect-config stubs, which is the central negative finding", () => {
    const buffCfg = audit.sources.find((s) => s.label === "raw EN buffCfg");
    const skillCfg = audit.sources.find((s) => s.label === "raw EN skillCfg");
    expect(buffCfg).toBeDefined();
    expect(skillCfg).toBeDefined();
    // They exist on disk but hold nothing: the game's real effect tables are
    // NOT in this repository.
    expect(buffCfg!.records).toBe(0);
    expect(skillCfg!.records).toBe(0);
  });
});

/* ---------------------------------------------------------------------------
 * Inferred-effect counting units.
 * ------------------------------------------------------------------------- */

describe("inferred-effect counting units", () => {
  const ie = audit.inferredEffects;

  it("reconciles clauses", () => {
    expect(ie.acceptedClauses + ie.rejectedClauses).toBe(ie.candidateClauses);
  });

  it("reconciles stat bindings", () => {
    expect(ie.acceptedStatBindings + ie.rejectedStatBindings).toBe(ie.candidateStatBindings);
  });

  it("reconciles effects against accepted bindings", () => {
    expect(ie.acceptedStatBindings - ie.duplicateBindingsSuppressed).toBe(ie.acceptedEffects);
    expect(ie.acceptedEffects).toBe(skills.flatMap((s) => s.inferredEffects).length);
  });

  it("keeps clauses and bindings as genuinely DIFFERENT units", () => {
    // The bug this fixes: the old report added accepted EFFECTS to rejected
    // CLAUSES and called the sum "candidate clauses". A multi-stat clause emits
    // several effects, so the two counts cannot be the same number.
    expect(ie.candidateStatBindings).toBeGreaterThan(ie.candidateClauses);
    expect(ie.acceptedEffects).toBeGreaterThan(ie.acceptedClauses);
    expect(ie.effectsPerAcceptedClause).toBeGreaterThan(1);
  });

  it("ties every rejection reason to the CLAUSE unit", () => {
    const total = Object.values(ie.rejectionsByReason).reduce((a, b) => a + b, 0);
    // Rejections are clause-level decisions: they must sum to rejected CLAUSES,
    // not to rejected bindings.
    expect(total).toBe(ie.rejectedClauses);
  });

  it("sums effects-by-stat to the accepted effect count", () => {
    const total = Object.values(ie.effectsByStat).reduce((a, b) => a + b, 0);
    expect(total).toBe(ie.acceptedEffects);
  });

  it("draws every SELF effect from a ship-referential self phrase", () => {
    // Group effects have no self phrase, so this reconciles against the SELF
    // effects, not against every accepted effect.
    const total = Object.values(ie.acceptedBySelfPhrase).reduce((a, b) => a + b, 0);
    expect(total).toBe(ie.acceptedEffectsByTargetKind["self"]);
    // No anaphoric pronoun licenses an effect.
    for (const phrase of Object.keys(ie.acceptedBySelfPhrase)) {
      expect(phrase).not.toContain("its own");
      expect(phrase).not.toContain("her own");
      expect(phrase).not.toContain("his own");
      expect(phrase).not.toBe("(unknown)");
    }
  });

  it("states that activation is unresolved, prominently", () => {
    const text = formatAudit(audit);
    expect(text).toContain('conditionality="unresolved"');
    expect(text).toContain("NOT extracted");
    expect(text).toContain("candidate stat bindings");
    expect(text).toContain("reconciliation");
  });
});
