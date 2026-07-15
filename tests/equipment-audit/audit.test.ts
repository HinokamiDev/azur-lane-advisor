import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  auditEquipment,
  EquipmentAuditError,
  formatEquipmentAudit,
} from "../../src/equipment-audit/audit.ts";
import { Equipment } from "../../src/normalization/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const equipment = z
  .array(Equipment)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/equipment.json"), "utf8")),
  );

const audit = auditEquipment(projectRoot);

/* ---------------------------------------------------------------------------
 * It measures the real corpus.
 * ------------------------------------------------------------------------- */

describe("corpus", () => {
  it("counts exactly the equipment in master data", () => {
    expect(audit.totalEquipment).toBe(equipment.length);
    expect(audit.totalEquipment).toBeGreaterThan(900);
  });

  it("fails clearly when required local data is missing", () => {
    // `tests/` has no data/generated/master/equipment.json under it.
    expect(() => auditEquipment(resolve(projectRoot, "tests"))).toThrow(EquipmentAuditError);
    try {
      auditEquipment(resolve(projectRoot, "tests"));
    } catch (err) {
      expect((err as Error).message).toContain("required source missing");
    }
  });

  it("reports the empty raw-EN weapon tables as stubs, not as absent files", () => {
    // weapon_property / aircraft_template / barrage_template / spweapon are all
    // 2-byte `[]`. They EXIST but hold nothing — the distinction matters, because
    // "missing" would send someone re-cloning while "empty stub" tells them the
    // data is simply not in the sparse checkout.
    const stubs = audit.sources.filter((s) => s.exists && s.records === 0);
    expect(stubs.length).toBeGreaterThanOrEqual(4);
    for (const stub of stubs) expect(stub.note.toLowerCase()).toContain("stub");
    // And that fact is reflected in the weapon coverage sub-report.
    expect(audit.weapon.rawWeaponTableStub).toBe(true);
  });

  it("records that AzurAPI carries no equipment catalog", () => {
    const lycoris = audit.sources.find((s) => s.label.includes("Lycoris"));
    expect(lycoris).toBeDefined();
    expect(lycoris!.exists).toBe(false);
  });
});

/* ---------------------------------------------------------------------------
 * Determinism.
 * ------------------------------------------------------------------------- */

describe("determinism", () => {
  it("produces byte-identical audits on repeated runs", () => {
    const a = auditEquipment(projectRoot);
    const b = auditEquipment(projectRoot);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("produces a byte-identical formatted report", () => {
    expect(formatEquipmentAudit(audit)).toBe(formatEquipmentAudit(auditEquipment(projectRoot)));
  });
});

/* ---------------------------------------------------------------------------
 * Every count is probed, not declared.
 * ------------------------------------------------------------------------- */

describe("fact coverage", () => {
  it("classifies every fact as exactly one of the three statuses", () => {
    for (const f of audit.facts) {
      expect(["normalized", "upstream-only", "missing"]).toContain(f.status);
    }
    const total =
      audit.byStatus.normalized + audit.byStatus["upstream-only"] + audit.byStatus.missing;
    expect(total).toBe(audit.facts.length);
  });

  it("matches each normalized fact's coverage to an independent probe of the corpus", () => {
    const byField = new Map(audit.facts.map((f) => [f.fact, f]));

    // id is on every record.
    expect(byField.get("canonical equipment id")!.coverage).toBe(equipment.length);
    // stat block, computed independently here.
    const withStats = equipment.filter((e) => e.stats.length > 0).length;
    expect(byField.get("stat values by enhancement level")!.coverage).toBe(withStats);
    // skill ids.
    const withSkills = equipment.filter((e) => e.skillIds.length > 0).length;
    expect(byField.get("equipment skill ids")!.coverage).toBe(withSkills);
  });

  it("keeps every 'missing' fact at zero coverage", () => {
    for (const f of audit.facts.filter((x) => x.status === "missing")) {
      expect(f.coverage).toBe(0);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Enhancement cap / value coverage is measured correctly.
 * ------------------------------------------------------------------------- */

describe("enhancement coverage", () => {
  it("measures the stat block and its enhancement alignment independently", () => {
    const withStats = equipment.filter((e) => e.stats.length > 0);
    expect(audit.enhancement.itemsWithStats).toBe(withStats.length);

    const aligned = withStats.filter((e) =>
      e.stats.every((s) => s.values.length === e.maxLevel + 1),
    ).length;
    expect(audit.enhancement.valuesAlignedToCap).toBe(aligned);
    // The invariant the whole stat-contribution model rests on: one value per
    // enhance step, no exceptions.
    expect(audit.enhancement.valuesMisaligned).toBe(0);
  });

  it("sees no percent-valued equipment stat lines", () => {
    expect(audit.enhancement.percentStatItems).toBe(0);
  });

  it("distributes caps and stat codes deterministically", () => {
    const capSum = Object.values(audit.enhancement.capDistribution).reduce((a, b) => a + b, 0);
    expect(capSum).toBe(equipment.length);
  });
});

/* ---------------------------------------------------------------------------
 * Weapon performance coverage is measured correctly (now NORMALIZED).
 * ------------------------------------------------------------------------- */

describe("weapon coverage", () => {
  it("counts weapon-bearing items straight from the normalized boolean", () => {
    expect(audit.weapon.normalizedHasWeapon).toBe(equipment.filter((e) => e.hasWeapon).length);
    // Every normalized hasWeapon item traces back to an MrLar weapon object.
    expect(audit.weapon.mrlarWithWeapon).toBe(audit.weapon.normalizedHasWeapon);
    expect(audit.weapon.mrlarWithWeapon).toBeGreaterThan(0);
  });

  it("finds weapon damage arrays aligned to the enhancement cap", () => {
    expect(audit.weapon.damageArraysTotal).toBeGreaterThan(0);
    expect(audit.weapon.damageAlignedToEnhancement).toBe(audit.weapon.damageArraysTotal);
  });

  it("reports normalized weaponPerformance coverage from the master records", () => {
    const withPerf = equipment.filter((e) => e.weaponPerformance !== undefined).length;
    expect(audit.weapon.normalizedWithPerformance).toBe(withPerf);
    expect(withPerf).toBeGreaterThan(0);
    // The gun-like weapons (aircraft excluded) all carry damage.
    expect(audit.weapon.normalizedFieldCoverage.damage).toBe(withPerf);
  });

  it("now classifies the structured weapon-performance facts as normalized", () => {
    const weaponFacts = audit.facts.filter((f) => f.category === "weapon performance");
    // The structured facts (damage/reload/coefficient/armor/count/range/ammo/
    // barrage) are normalized; only the prose `buffs` and the raw-table stub are
    // not. So at least one is normalized, and coverage matches the master data.
    const normalized = weaponFacts.filter((f) => f.status === "normalized");
    expect(normalized.length).toBeGreaterThanOrEqual(6);
    const damage = weaponFacts.find((f) => f.fact.startsWith("weapon damage"));
    expect(damage?.status).toBe("normalized");
    expect(damage?.coverage).toBe(audit.weapon.normalizedWithPerformance);
  });

  it("measures aircraft payload coverage from the armaments array", () => {
    expect(audit.aircraft.withArmaments).toBe(audit.aircraft.mrlarAircraft);
    expect(audit.aircraft.withArmaments).toBeGreaterThan(0);
  });

  it("reports normalized aircraftPerformance coverage from the master records", () => {
    const withPerf = equipment.filter((e) => e.aircraftPerformance !== undefined).length;
    expect(audit.aircraft.normalizedWithPerformance).toBe(withPerf);
    expect(withPerf).toBe(audit.aircraft.mrlarAircraft);
    // Aircraft facts are now normalized, not upstream-only.
    const hp = audit.facts.find((f) => f.category === "aircraft" && f.fact.startsWith("plane HP"));
    expect(hp?.status).toBe("normalized");
    expect(hp?.coverage).toBe(withPerf);
    // Payload kinds are derived and counted; unknown kinds are surfaced.
    expect(audit.aircraft.totalArmaments).toBeGreaterThan(audit.aircraft.mrlarAircraft);
    expect(audit.aircraft.unknownKindArmaments).toBe(audit.aircraft.normalizedWithWarnings);
  });
});

describe("skill/effect coverage", () => {
  it("reports equipment skill resolution, prose-only status, and out-of-scope augments", () => {
    const se = audit.skillEffects;
    const withSkills = equipment.filter((e) => e.skillIds.length > 0).length;
    expect(se.withSkillIds).toBe(withSkills);
    // Every equipment skill ref resolves; none carries an accepted effect today.
    expect(se.unresolvedRefs).toBe(0);
    expect(se.resolvedRefs).toBe(se.totalSkillRefs);
    expect(se.withAcceptedEffects).toBe(0);
    // They are all prose-only / low confidence — the effect text is not modelled.
    expect(se.proseOnly).toBe(withSkills);
    expect(se.confidenceDistribution.low).toBe(withSkills);
    // Augment skill refs are reported but out of scope for the equipment resolver.
    expect(se.augmentSkillRefs).toBeGreaterThan(0);
  });
});

/* ---------------------------------------------------------------------------
 * Compatibility field coverage is measured correctly.
 * ------------------------------------------------------------------------- */

describe("compatibility coverage", () => {
  it("counts hull allow/exclusion lists independently", () => {
    expect(audit.compatibility.withEquippableMain).toBe(
      equipment.filter((e) => e.equippableMain.length > 0).length,
    );
    expect(audit.compatibility.withEquippableSub).toBe(
      equipment.filter((e) => e.equippableSub.length > 0).length,
    );
    expect(audit.compatibility.withHullRestriction).toBe(
      equipment.filter((e) => e.hullRestriction.length > 0).length,
    );
  });

  it("distributes types over the whole corpus", () => {
    const sum = Object.values(audit.compatibility.typeDistribution).reduce((a, b) => a + b, 0);
    expect(sum).toBe(equipment.length);
  });
});

/* ---------------------------------------------------------------------------
 * Sample dossier generation is deterministic.
 * ------------------------------------------------------------------------- */

describe("dossiers", () => {
  it("picks one distinct item per weapon/gear role by the lowest canonical id", () => {
    const ids = audit.dossiers.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length); // all distinct

    // Deterministic pick == lowest id among the (unclaimed) type matches.
    const ddGun = audit.dossiers.find((d) => d.role === "DD gun");
    expect(ddGun).toBeDefined();
    const lowestDdGun = equipment
      .filter((e) => e.type.code === "dd_gun")
      .sort((a, b) => a.id.localeCompare(b.id))[0];
    expect(lowestDdGun).toBeDefined();
    expect(ddGun!.id).toBe(lowestDdGun!.id);
  });

  it("covers the required weapon/gear roles", () => {
    const roles = new Set(audit.dossiers.map((d) => d.role));
    for (const required of [
      "DD gun",
      "CL gun",
      "BB gun",
      "torpedo",
      "AA gun",
      "fighter",
      "torpedo / dive bomber",
      "auxiliary",
      "submarine torpedo",
    ]) {
      expect(roles.has(required)).toBe(true);
    }
    // Augment dossier is generated when augments are present.
    expect(audit.augmentDossier).not.toBeNull();
  });

  it("puts every fact into exactly one dossier bucket", () => {
    for (const d of audit.dossiers) {
      const total =
        d.known.length + d.upstreamOnly.length + d.missing.length + d.notApplicable.length;
      expect(total).toBe(audit.facts.length);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Safety: no network, no account file access.
 * ------------------------------------------------------------------------- */

describe("safety", () => {
  it("declares only non-account, local input paths", () => {
    // Every declared source lives under a known local root and none is a
    // personal account file. The audit reads nothing under `.local/`.
    const allowedPrefixes = [
      "data/generated/",
      "external/",
      "node_modules/@lycoristech/",
    ];
    for (const s of audit.sources) {
      expect(s.path.includes(".local")).toBe(false);
      expect(s.path.includes("account")).toBe(false);
      expect(allowedPrefixes.some((p) => s.path.startsWith(p))).toBe(true);
    }
  });

  it("imports no account layer and reads no account file", () => {
    // ESM namespace objects cannot be spied, so this is a source-level guard.
    // The audit cannot read account state if it neither imports the account
    // module nor names an account file in a real (non-comment) statement. We
    // scan import statements and stripped code — comments may mention `.local/`
    // to STATE the guarantee, but no executable line may reference it.
    for (const rel of [
      "src/equipment-audit/audit.ts",
      "scripts/equipment-data-audit.ts",
    ]) {
      const src = readFileSync(resolve(projectRoot, rel), "utf8");
      const importLines = src.split("\n").filter((l) => /^\s*import\b/.test(l));
      for (const l of importLines) {
        expect(/["']\.\.?\/account/.test(l)).toBe(false);
      }
      // Strip line and block comments, then assert no account-path string literal
      // survives in executable code.
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((l) => l.replace(/\/\/.*$/, ""))
        .join("\n");
      expect(code.includes(".local/")).toBe(false);
      expect(code.includes("account.json")).toBe(false);
    }
  });

  it("does not perform any network access", () => {
    // The audit is pure local file IO. Assert it never calls global fetch.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      auditEquipment(projectRoot);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
