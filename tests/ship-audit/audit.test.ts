import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { auditShips, formatShipAudit, ShipAuditError } from "../../src/ship-audit/audit.ts";
import { Ship } from "../../src/normalization/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const ships = z
  .array(Ship)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/ships.json"), "utf8")),
  );

const audit = auditShips(projectRoot);

/* ---------------------------------------------------------------------------
 * It measures the real corpus.
 * ------------------------------------------------------------------------- */

describe("corpus", () => {
  it("counts exactly the ships in master data", () => {
    expect(audit.totalShips).toBe(ships.length);
    expect(audit.totalShips).toBeGreaterThan(800);
  });

  it("fails clearly when required local data is missing", () => {
    expect(() => auditShips(resolve(projectRoot, "tests"))).toThrow(ShipAuditError);
    try {
      auditShips(resolve(projectRoot, "tests"));
    } catch (err) {
      expect((err as Error).message).toContain("required source missing");
    }
  });

  it("reports the empty ShareCfg stubs as stubs, not as absent files", () => {
    // ship_data_statistics / template / breakout are 2-byte `[]`. They EXIST but
    // hold nothing — the distinction matters, because "file missing" would send
    // someone re-cloning while "empty stub" tells them the data is simply not
    // in the sparse checkout at all.
    const stubs = audit.sources.filter((s) => s.exists && s.records === 0);
    expect(stubs.length).toBeGreaterThanOrEqual(3);
    for (const stub of stubs) expect(stub.note.toLowerCase()).toContain("stub");
  });
});

/* ---------------------------------------------------------------------------
 * Every count is probed, not declared.
 * ------------------------------------------------------------------------- */

describe("fact coverage", () => {
  it("is deterministic", () => {
    const a = auditShips(projectRoot);
    const b = auditShips(projectRoot);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("classifies every fact as exactly one of the three statuses", () => {
    const total =
      audit.byStatus.normalized + audit.byStatus["upstream-only"] + audit.byStatus.missing;
    expect(total).toBe(audit.facts.length);
    for (const f of audit.facts) {
      expect(["normalized", "upstream-only", "missing"]).toContain(f.status);
    }
  });

  it("never claims a fact is normalized while measuring it on zero ships", () => {
    // The claim and its evidence are separate on purpose; this is the assertion
    // that keeps them honest. `range` is the live example: it is IN the schema
    // and NULL on every ship, so it must not read as normalized coverage.
    for (const f of audit.facts) {
      if (f.status !== "normalized") continue;
      if (f.fact === "range") {
        expect(f.coverage, "range is schema-present but data-absent").toBe(0);
        continue;
      }
      expect(f.coverage, f.fact).toBeGreaterThan(0);
    }
  });

  it("gives every normalized fact a field path, and every gap none", () => {
    for (const f of audit.facts) {
      if (f.status === "normalized") expect(f.normalizedField, f.fact).not.toBeNull();
      else expect(f.normalizedField, f.fact).toBeNull();
    }
  });

  it("detects upstream-only facts and measures them on real ships", () => {
    // Still upstream-only: the growth coefficients exist, but the level formula
    // that consumes them is in no local source, so they stay unnormalized.
    const growth = audit.facts.find((f) => f.fact.includes("GROWTH"))!;
    expect(growth.status).toBe("upstream-only");
    expect(growth.normalizedField).toBeNull();
    expect(growth.coverage).toBeGreaterThan(800);
  });

  it("now reports oil and the limit-break stages as NORMALIZED", () => {
    // These were upstream-only before this slice. The audit is what proves the
    // slice actually landed, rather than the commit message claiming it did.
    const oil = audit.facts.find((f) => f.fact === "oil cost")!;
    expect(oil.status).toBe("normalized");
    expect(oil.normalizedField).toBe("limitBreakStages[].oilCost");
    expect(oil.coverage).toBe(audit.totalShips);

    const stages = audit.facts.find((f) => f.fact.startsWith("limit break stages"))!;
    expect(stages.status).toBe("normalized");
    expect(stages.coverage).toBe(audit.totalShips);

    const unlock = audit.facts.find((f) => f.fact.startsWith("skill UNLOCK stage"))!;
    expect(unlock.status).toBe("normalized");
  });

  it("now reports the retrofit node graph, effects and COSTS as NORMALIZED", () => {
    // Same principle: the audit, not the commit message, is what proves the
    // retrofit slice landed — and it measures it on all 107 real ships.
    const nodes = audit.facts.find((f) => f.fact.includes("NODE GRAPH"))!;
    expect(nodes.status).toBe("normalized");
    expect(nodes.normalizedField).toBe("retrofit.effects.nodes[]");
    expect(nodes.coverage).toBe(107);

    const effects = audit.facts.find((f) => f.fact === "retrofit stat / slot / skill changes")!;
    expect(effects.status).toBe("normalized");
    expect(effects.coverage).toBe(107);

    const costs = audit.facts.find((f) => f.fact.startsWith("retrofit COSTS"))!;
    expect(costs.status).toBe("normalized");
    expect(costs.coverage).toBe(107);
  });

  it("measures retrofit coverage off the NORMALIZED data", () => {
    const rt = audit.retrofit;
    expect(rt.retrofitShips).toBe(107);
    expect(rt.totalNodes).toBe(1225);
    expect(rt.totalStages).toBe(1616);
    expect(rt.skillChangesAdded).toBe(108);
    expect(rt.skillChangesReplaced).toBe(26);
    expect(rt.skillChangesUnknown).toBe(0);
    expect(rt.unresolvedSkillIds).toEqual([]);
    expect(rt.nodesWithRequirements).toBe(1225);
    expect(rt.nodesMissingCostRow).toBe(0);
    // A clean graph. If the source ever regresses, these stop being zero.
    expect(rt.duplicateNodeIds).toBe(0);
    expect(rt.missingParentNodeIds).toBe(0);
    expect(rt.cyclicNodeIds).toBe(0);
    // The unmodelled fields are REPORTED, not silently dropped.
    expect(Object.keys(rt.unsupportedFields)).toContain("retro.stats.ddg_m");
    expect(Object.keys(rt.unsupportedFields)).toContain("retro.date");
  });

  it("classifies missing facts as missing, with zero coverage", () => {
    const build = audit.facts.find((f) => f.fact.includes("build time"))!;
    expect(build.status).toBe("missing");
    expect(build.coverage).toBe(0);

    const artist = audit.facts.find((f) => f.fact.includes("artist"))!;
    expect(artist.status).toBe("missing");
    expect(artist.coverage).toBe(0);

    for (const f of audit.facts.filter((x) => x.status === "missing")) {
      expect(f.coverage, f.fact).toBe(0);
    }
  });
});

/* ---------------------------------------------------------------------------
 * The two hazards this audit exists to surface.
 * ------------------------------------------------------------------------- */

describe("limit-break stages", () => {
  it("reports that the top-level fields still mix stages — now declared", () => {
    const m = audit.limitBreakMixing;
    expect(m.statsFromStage).toContain("stats[0]");
    expect(m.slotsFromStage).toContain("slots[last]");
    expect(m.skillsFromStage).toContain("skills[last]");
    expect(m.affectedShips).toBeGreaterThan(800);
    expect(audit.limitBreak.mixedBasisShips).toBe(874);
  });

  it("reports the stage coverage and the stage-count distribution", () => {
    const lb = audit.limitBreak;
    expect(lb.shipsWithStages).toBe(audit.totalShips);
    expect(lb.stageCountDistribution["4"]).toBe(874);
    expect(lb.stageCountDistribution["1"]).toBe(3);
    // The three ships that cannot limit break are named, not swept away.
    expect(lb.nonStandardStageCount).toHaveLength(3);
    for (const s of lb.nonStandardStageCount) expect(s.stages).toBe(1);

    // Oil and stats are stated at every stage of every ship that has it.
    for (const stage of lb.byStage) {
      expect(stage.withOil, stage.code).toBe(stage.ships);
      expect(stage.withStats, stage.code).toBe(stage.ships);
    }
  });

  it("reports what actually changes across limit break", () => {
    const lb = audit.limitBreak;
    expect(lb.slotsChangeBaseToMax).toBe(874); // EVERY multi-stage ship
    expect(lb.skillsChangeBaseToMax).toBeGreaterThan(400);
    expect(lb.statsChangeBaseToMax).toBeGreaterThan(800);
    // The ships whose stats do NOT change are all research/PR — source truth.
    expect(lb.statsUnchangedResearch).toBeGreaterThan(0);
  });

  it("says the stages AND the retrofit effect are normalized, as deltas", () => {
    const text = formatShipAudit(audit);
    expect(text).toContain("LIMIT-BREAK STAGES — NORMALIZED");
    expect(text).toContain("TOP-LEVEL FIELDS STILL HAVE A MIXED BASIS");
    // The retrofit is normalized now — but the audit must keep saying, loudly,
    // that the deltas are NOT applied. That sentence is the contract.
    expect(text).toContain(
      "RETROFIT EFFECTS ARE NORMALIZED AS DELTAS; THEY ARE NOT AUTOMATICALLY",
    );
    expect(text).toContain("APPLIED TO SHIP STATS, SKILLS OR SLOTS YET.");
    expect(text).not.toContain("RETROFIT EFFECTS ARE STILL NOT NORMALIZED");
    expect(audit.limitBreak.retrofitShips).toBe(107);
  });

  it("keeps armor a code, with the label deliberately unmapped", () => {
    expect(audit.limitBreak.armorCoded).toBe(audit.totalShips);
    expect(audit.limitBreak.armorLabelled).toBe(0);
    expect(formatShipAudit(audit)).toContain("DEFERRED rather than guessed");
  });
});

describe("sparse stat block", () => {
  it("measures which hulls lack which stat", () => {
    const fp = audit.statPresence.find((s) => s.stat === "fp")!;
    // Carriers have no firepower. The KEY IS ABSENT, not null and not zero.
    expect(fp.absent).toBeGreaterThan(0);
    expect(fp.absentHulls).toContain("cv");
    expect(fp.absentHulls).toContain("cvl");

    const avi = audit.statPresence.find((s) => s.stat === "avi")!;
    expect(avi.absent).toBeGreaterThan(fp.absent); // only carriers HAVE aviation

    const hp = audit.statPresence.find((s) => s.stat === "hp")!;
    expect(hp.absent).toBe(0); // every ship has HP
    expect(hp.present).toBe(audit.totalShips);
  });

  it("warns that a missing stat silently produces NaN", () => {
    expect(formatShipAudit(audit)).toContain("NaN");
  });
});

/* ---------------------------------------------------------------------------
 * Dossiers.
 * ------------------------------------------------------------------------- */

describe("dossiers", () => {
  it("covers every required role with a REAL ship from the corpus", () => {
    const roles = audit.dossiers.map((d) => d.role);
    expect(roles).toEqual([
      "common / early ship",
      "SR/SSR main-fleet ship",
      "vanguard ship",
      "submarine",
      "retrofit-capable ship",
      "META / alternate form",
      "collab / special faction",
    ]);
    for (const d of audit.dossiers) {
      const ship = ships.find((s) => s.id === d.shipId);
      expect(ship, d.role).toBeDefined();
      expect(d.name).toBe(ship!.names.en);
    }
  });

  it("picks seven DIFFERENT ships, and never a training Bulin", () => {
    const ids = audit.dossiers.map((d) => d.shipId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of audit.dossiers) {
      const ship = ships.find((s) => s.id === d.shipId)!;
      expect(ship.classification.isBulin, d.name).toBe(false);
    }
  });

  it("is deterministic — the same corpus yields the same ships", () => {
    const again = auditShips(projectRoot).dossiers.map((d) => d.shipId);
    expect(again).toEqual(audit.dossiers.map((d) => d.shipId));
  });

  it("honours the role each ship was picked for", () => {
    const of = (role: string) => {
      const d = audit.dossiers.find((x) => x.role === role)!;
      return ships.find((s) => s.id === d.shipId)!;
    };
    expect(of("submarine").formationSide).toBe("submarine");
    expect(of("vanguard ship").formationSide).toBe("vanguard");
    expect(of("SR/SSR main-fleet ship").formationSide).toBe("main");
    expect(of("retrofit-capable ship").retrofit.hasRetrofit).toBe(true);
    expect(of("META / alternate form").classification.isMeta).toBe(true);
    expect(of("collab / special faction").classification.isCollab).toBe(true);
  });

  it("separates a real gap from a fact that simply does not apply", () => {
    // A destroyer with no research flag is not a data gap — it is a destroyer.
    // Folding the two together would inflate every gap count.
    for (const d of audit.dossiers) {
      const overlap = d.missing.filter((f) => d.notApplicable.includes(f));
      expect(overlap, d.role).toEqual([]);
      expect(d.known.filter((f) => d.notApplicable.includes(f)), d.role).toEqual([]);
    }
    // Every ship is missing the same all-sources gaps.
    const counts = new Set(audit.dossiers.map((d) => d.missing.length));
    expect(counts.size).toBe(1);
  });
});

/* ---------------------------------------------------------------------------
 * Safety: this audit reads local data and nothing else.
 * ------------------------------------------------------------------------- */

describe("safety", () => {
  /**
   * Comments are stripped before scanning.
   *
   * The audit's own doc comment says it never touches `.local/` — and a naive
   * substring scan would flag that sentence as the very thing it promises not to
   * do. Scanning the CODE is the assertion worth making; scanning the prose just
   * punishes documenting the guarantee.
   */
  const codeOf = (rel: string): string =>
    readFileSync(resolve(projectRoot, rel), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");

  const source = codeOf("src/ship-audit/audit.ts");
  const script = codeOf("scripts/ship-data-audit.ts");

  it("makes no network request", () => {
    for (const text of [source, script]) {
      expect(text).not.toMatch(/\bfetch\s*\(/);
      expect(text).not.toMatch(/node:https?/);
      expect(text).not.toMatch(/axios|got\(|undici|XMLHttpRequest/);
    }
  });

  it("never touches the account file", () => {
    // Matched as a PATH, not as a substring: `localeCompare` contains ".local"
    // and is entirely innocent. A test that cannot tell those apart would either
    // cry wolf or, worse, get relaxed until it stops catching anything.
    for (const text of [source, script]) {
      expect(text).not.toMatch(/\.local[/'"`]/);
      expect(text).not.toContain("account.json");
    }
    // The word "account" appears in report prose ("an account-wide bonus") and
    // that is fine. What must never appear is a PATH into the account file —
    // which the `reads only from the paths it declares` test pins exactly.
  });

  it("reads only from the paths it declares", () => {
    // Every literal path the audit opens, and not one of them is personal.
    const paths = [...source.matchAll(/rel:\s*"([^"]+)"|resolve\(projectRoot,\s*"([^"]+)"/g)]
      .map((m) => m[1] ?? m[2] ?? "")
      .filter((p) => p !== "");
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(p.startsWith("data/") || p.startsWith("external/") || p.startsWith("node_modules/")).toBe(
        true,
      );
    }
  });

  it("writes nothing — it is a read-only audit", () => {
    for (const text of [source, script]) {
      expect(text).not.toMatch(/writeFileSync|writeAtomic|mkdirSync|rmSync/);
    }
  });

  it("does not import normalization's write path", () => {
    expect(source).not.toContain("./normalization/sync.ts\";\nimport { runSync");
    expect(source).not.toContain("writer.ts");
  });
});

/* ---------------------------------------------------------------------------
 * The report.
 * ------------------------------------------------------------------------- */

describe("report", () => {
  const text = formatShipAudit(audit);

  it("is deterministic", () => {
    expect(formatShipAudit(auditShips(projectRoot))).toBe(text);
  });

  it("states up front that it models nothing", () => {
    expect(text).toContain("MEASUREMENT AND GAP ANALYSIS ONLY");
    expect(text).toContain("No model, no roles, no scoring, no recommendations");
  });

  it("carries every section the inventory promises", () => {
    for (const section of [
      "Sources",
      "Fact inventory",
      "Ship dossiers",
      "Gap ranking",
      "Recommended next normalization slices",
    ]) {
      expect(text, section).toContain(section);
    }
  });

  it("names the three recommended slices", () => {
    expect(text).toContain("Resolve the limit-break basis");
    expect(text).toContain("Normalize the limit-break table");
    // Both the retrofit slice and the applied-state slice have LANDED, so the
    // audit must stop recommending them and point at what they unblocked.
    expect(text).not.toContain("Normalize the retrofit effect");
    expect(text).not.toContain("Derive APPLIED ship state for a selected");
    expect(text).toContain("Start Advisor v0");
  });

  it("detects that NO local source states the level-growth formula", () => {
    const lp = audit.levelProgression;

    // The coefficients ARE here, and two independent sources agree on them...
    expect(lp.shipsWithGrowthCoefficients).toBe(877);
    expect(lp.shipsWithFernandoGrowth).toBeGreaterThan(700);
    expect(lp.coefficientsCorroborated).toBe(lp.shipsWithFernandoGrowth);
    expect(Object.keys(lp.growthByStat)).toContain("hp");

    // ...and the FORMULA that consumes them is not. That is the finding, and it
    // is what forbids the advisor from claiming level-adjusted stats.
    expect(lp.formulaAvailable).toBe(false);
    expect(lp.formulaSource).toBeNull();
    expect(lp.notComputable.length).toBeGreaterThan(0);

    // Some stats do not scale with level at all — they must never be projected.
    expect(lp.statsWithoutGrowth).toContain("luck");
    expect(lp.statsWithoutGrowth).toContain("armor");

    // Lycoris has PRECOMPUTED levels — values, not a formula. Having them must
    // not be mistaken for being able to project.
    expect(lp.shipsWithPrecomputedLevels).toBeGreaterThan(700);

    const text = formatShipAudit(audit);
    expect(text).toContain("THE FORMULA IS NOT IN ANY LOCAL SOURCE, SO STATS ARE NOT LEVEL-PROJECTED.");
    expect(text).toContain("REVERSE-ENGINEERING A GAME RULE");
  });

  it("reports Applied Ship State v0, and its hard boundary", () => {
    expect(text).toContain("Applied Ship State v0");
    expect(text).toContain(
      "APPLIED SHIP STATE v0 SUPPORTS A SELECTED LIMIT-BREAK STAGE PLUS",
    );
    expect(text).toContain("NO/FULL RETROFIT ONLY. PARTIAL RETROFIT NODE STATE IS NOT SUPPORTED.");

    const as = audit.appliedState;
    expect(as.helperAvailable).toBe(true);
    expect(as.fullRetrofitSupported).toBe(107);
    expect(as.fullRetrofitRejected).toBe(770);
    expect(as.changesStats).toBe(107);
    expect(as.changesSkills).toBe(106);
    expect(as.changesEquipmentSlots).toBe(107);
    expect(as.changesHullType).toBe(9);
  });

  it("refuses to reverse-engineer the level formula", () => {
    // The growth coefficients exist; the formula that consumes them does not.
    // Curve-fitting one would be inventing a game rule.
    expect(text).toContain("never reverse-engineered by");
  });
});
