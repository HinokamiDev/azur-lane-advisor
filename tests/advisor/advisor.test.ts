import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMasterData, type MasterData } from "../../src/account/master.ts";
import type { AccountDocument, DockShip, SavedFleet } from "../../src/account/schemas.ts";
import { analyzeFleet, analyzeFleets, advisorContext } from "../../src/advisor/advisor.ts";
import { evaluateCandidate, buildStatReferences } from "../../src/advisor/scoring.ts";
import type { AdvisorCandidate } from "../../src/advisor/types.ts";
import {
  isLevelProjectionAvailable,
  LEVEL_FORMULA,
} from "../../src/normalization/level-formula.ts";

/**
 * Advisor v0, against real master data and a synthetic in-memory account.
 *
 * NO account file is ever opened: the document is built in memory here, so these
 * tests cannot touch `.local/account.json` even by accident.
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

let master: MasterData;
beforeAll(() => {
  master = loadMasterData(projectRoot);
});

const ENTERPRISE = "10706"; // CV  -> main
const WARSPITE = "20502"; // BB  -> main
const BELFAST = "20212"; // CL  -> vanguard
const AYANAMI = "30105"; // DD  -> vanguard
const LAFFEY = "10117"; // DD  -> vanguard, accepted SELF stat buffs
const INGRAHAM = "10148"; // DD  -> vanguard, accepted FLEET-ALL buff
const FLETCHER = "10109"; // DD  -> vanguard, accepted FLEET-HULL (dd) buff
const U81 = "40801"; // SS  -> submarine: never placeable on a surface fleet

const T = "2026-07-13T00:00:00.000Z";

function dockShip(shipId: string, level: number | null): DockShip {
  return {
    recordId: `rec-${shipId}`,
    shipId,
    level,
    skills: [],
    addedAt: T,
    observedAt: T,
    recordedAt: T,
    lastConfirmedAt: null,
    history: [],
  };
}

interface DocOptions {
  readonly ships?: readonly DockShip[];
  readonly members?: readonly { positionId: string; shipId: string }[];
  readonly assignments?: readonly { copyId: string; shipId: string; slotId: string }[];
  readonly copies?: readonly { copyId: string; equipmentId: string; enhancement: number }[];
}

function doc(options: DocOptions = {}): AccountDocument {
  const fleet: SavedFleet = {
    fleetId: "fleet-1",
    name: "Test Fleet",
    members: (options.members ?? []).map((m) => ({ ...m })),
    createdAt: T,
    updatedAt: T,
  };
  return {
    schemaVersion: 1,
    createdAt: T,
    ships: [...(options.ships ?? [])],
    reviews: [],
    equipment: (options.copies ?? []).map((c) => ({ ...c, addedAt: T, updatedAt: T })),
    assignments: (options.assignments ?? []).map((a) => ({ ...a, assignedAt: T, updatedAt: T })),
    fleets: [fleet],
  };
}

const analyze = (d: AccountDocument) => analyzeFleets(d, master)[0]!;

/**
 * Everything the advisor recommends for a position: the single primary plus its
 * runners-up. Most assertions below are about the recommended SET, not about
 * which of them is the primary.
 */
const recs = (p: { primaryCandidate: AdvisorCandidate | null; alternativeCandidates: readonly AdvisorCandidate[] }) =>
  [...(p.primaryCandidate === null ? [] : [p.primaryCandidate]), ...p.alternativeCandidates];
const positionOf = (d: AccountDocument, positionId: string) =>
  analyze(d).positionAnalyses.find((p) => p.positionId === positionId)!;

const FULL_DOCK = [
  dockShip(ENTERPRISE, 120),
  dockShip(WARSPITE, 100),
  dockShip(BELFAST, 90),
  dockShip(AYANAMI, 70),
];

describe("advisor — applied state, not the legacy fields", () => {
  it("scores from the applied max-limit-break stats, not ship.baseStats", () => {
    // Primaries are claimed in canonical position order, so the only main-fleet
    // ship in the Dock lands on the FIRST main position, not the flagship.
    const p = positionOf(doc({ ships: [dockShip(ENTERPRISE, 120)] }), "main-wing-1");
    const candidate = recs(p)[0]!;
    expect(candidate.shipId).toBe(ENTERPRISE);

    const record = master.getShipRecord(ENTERPRISE)!;
    const maxStage = record.limitBreakStages.at(-1)!;

    // The stats it scored from ARE the max-limit-break stage's stats...
    expect(candidate.appliedStats).toEqual(maxStage.stats);
    // ...and are NOT the legacy top-level `baseStats`, which is the LB0 block.
    expect(candidate.appliedStats).not.toEqual(record.baseStats);
    expect(candidate.limitBreakStage).toBe(maxStage.code);
    expect(candidate.retrofitMode).toBe("none");
  });

  it("declares the progression it ASSUMED rather than pretending to know it", () => {
    const analysis = analyze(doc({ ships: [dockShip(ENTERPRISE, 120)] }));
    const candidate = recs(analysis.positionAnalyses.find((p) => p.side === "main")!)[0]!;
    expect(candidate.warnings.map((w) => w.code)).toContain("progression-assumed");
    expect(analysis.assumptions.join(" ")).toContain("ASSUMPTIONS, not your real progression");
  });

  it("never produces NaN, and keeps sparse stats sparse", () => {
    // Enterprise is a carrier: she has `avi` and NO `fp`. An absent stat must
    // stay absent — a zero would be a lie, and would drag her score down.
    const d = doc({ ships: [...FULL_DOCK] });
    const all = analyze(d).positionAnalyses.flatMap((p) => recs(p));
    for (const candidate of all) {
      for (const value of Object.values(candidate.appliedStats ?? {})) {
        expect(Number.isNaN(value as number)).toBe(false);
      }
      for (const value of Object.values(candidate.scoreBreakdown)) {
        if (typeof value === "number") expect(Number.isNaN(value)).toBe(false);
      }
      expect(Number.isNaN(candidate.totalScore)).toBe(false);
    }
    const enterprise = all.find((c) => c.shipId === ENTERPRISE)!;
    expect("fp" in (enterprise.appliedStats ?? {})).toBe(false);
    expect(enterprise.appliedStats?.["avi"]).toBeGreaterThan(0);
    // A carrier is still a strong main-fleet candidate despite having no `fp`.
    expect(enterprise.scoreBreakdown.appliedStatScore).toBeGreaterThan(0);
  });
});

describe("advisor — compatibility", () => {
  it("never recommends a ship that cannot stand in the position", () => {
    // A submarine is eligible for NO surface position, and a vanguard ship may
    // not stand in the main fleet.
    const d = doc({ ships: [dockShip(U81, 100), dockShip(BELFAST, 100), dockShip(WARSPITE, 100)] });
    for (const p of analyze(d).positionAnalyses) {
      expect(recs(p).map((c) => c.shipId)).not.toContain(U81);
      if (p.side === "main") {
        expect(recs(p).map((c) => c.shipId)).not.toContain(BELFAST);
        expect(recs(p).every((c) => c.formationSide === "main")).toBe(true);
      } else {
        expect(recs(p).map((c) => c.shipId)).not.toContain(WARSPITE);
        expect(recs(p).every((c) => c.formationSide === "vanguard")).toBe(true);
      }
    }
  });

  it("gives an empty position a primary plus up to 4 runners-up", () => {
    const d = doc({ ships: [...FULL_DOCK] });
    const analysis = analyze(d);
    for (const p of analysis.positionAnalyses) {
      expect(p.assigned).toBeNull();
      // primary + up to 4 runners-up.
      expect(recs(p).length).toBeLessThanOrEqual(5);
      expect(p.alternativeCandidates.length).toBeLessThanOrEqual(4);
      expect(p.warnings.map((w) => w.code)).toContain("fleet-incomplete");
    }
    expect(analysis.missingPositions).toHaveLength(6);

    // The Dock holds 2 main-eligible and 2 vanguard-eligible ships for 3 + 3
    // slots. Because a primary is CLAIMED, the third slot on each side honestly
    // has nobody left — rather than repeating a ship already recommended.
    const mainPrimaries = analysis.positionAnalyses
      .filter((p) => p.side === "main")
      .map((p) => p.primaryCandidate?.shipId ?? null);
    expect(mainPrimaries.filter((id) => id !== null)).toHaveLength(2);
    expect(mainPrimaries[2]).toBeNull();
  });
});

describe("advisor — assigned ships and exclusion", () => {
  it("analyzes the ship currently standing in an occupied position", () => {
    const d = doc({
      ships: [...FULL_DOCK],
      members: [{ positionId: "main-flagship", shipId: ENTERPRISE }],
    });
    const p = positionOf(d, "main-flagship");
    expect(p.assigned).not.toBeNull();
    expect(p.assigned!.shipId).toBe(ENTERPRISE);
    expect(p.assigned!.explanation.length).toBeGreaterThan(0);
    expect(p.assigned!.scoreBreakdown.totalScore).toBe(p.assigned!.totalScore);
    expect(analyze(d).filledPositions).toBe(1);
  });

  it("excludes a ship already used elsewhere in the same fleet", () => {
    const d = doc({
      ships: [...FULL_DOCK],
      members: [{ positionId: "main-flagship", shipId: ENTERPRISE }],
    });
    // Enterprise stands in the flagship slot, so she is not offered for the
    // other main positions — the fleet could not actually use her twice.
    for (const p of analyze(d).positionAnalyses) {
      if (p.positionId === "main-flagship") continue;
      expect(recs(p).map((c) => c.shipId)).not.toContain(ENTERPRISE);
    }
    // Warspite, who is NOT in the fleet, is still offered.
    expect(recs(positionOf(d, "main-wing-1")).map((c) => c.shipId)).toContain(WARSPITE);
  });

  it("offers at most 3 alternatives, and only ones that score HIGHER", () => {
    // Ayanami (level 70) sits in a vanguard slot; Belfast (level 90) is idle.
    const d = doc({
      ships: [...FULL_DOCK],
      members: [{ positionId: "vanguard-lead", shipId: AYANAMI }],
    });
    const p = positionOf(d, "vanguard-lead");
    expect(p.assigned!.shipId).toBe(AYANAMI);
    expect(recs(p).length).toBeLessThanOrEqual(3);
    for (const c of recs(p)) {
      expect(c.totalScore).toBeGreaterThan(p.assigned!.totalScore);
    }
  });

  it("flags an assigned ship as underbuilt when it is under-invested", () => {
    const d = doc({
      ships: [dockShip(AYANAMI, 40)],
      members: [{ positionId: "vanguard-lead", shipId: AYANAMI }],
    });
    const p = positionOf(d, "vanguard-lead");
    const underbuilt = p.warnings.find((w) => w.code === "underbuilt");
    expect(underbuilt).toBeDefined();
    // It names what the user can actually fix: empty slots and a low level.
    expect(underbuilt!.message).toContain("empty equipment slot");
    expect(underbuilt!.message).toContain("level 40");
  });
});

describe("advisor — loadout readiness", () => {
  it("raises the loadout score and the explanation as slots fill", () => {
    const bare = positionOf(doc({ ships: [dockShip(BELFAST, 100)] }), "vanguard-lead");
    const equipped = positionOf(
      doc({
        ships: [dockShip(BELFAST, 100)],
        copies: [
          { copyId: "c1", equipmentId: "12000", enhancement: 10 },
          { copyId: "c2", equipmentId: "12000", enhancement: 3 },
        ],
        assignments: [
          { copyId: "c1", shipId: BELFAST, slotId: "slot-1" },
          { copyId: "c2", shipId: BELFAST, slotId: "slot-2" },
        ],
      }),
      "vanguard-lead",
    );

    const before = recs(bare)[0]!;
    const after = recs(equipped)[0]!;
    expect(before.loadoutSummary.equippedSlots).toBe(0);
    expect(after.loadoutSummary.equippedSlots).toBe(2);
    expect(after.scoreBreakdown.loadoutScore).toBeGreaterThan(
      before.scoreBreakdown.loadoutScore,
    );
    expect(after.totalScore).toBeGreaterThan(before.totalScore);
    expect(after.loadoutSummary.enhancements).toEqual([10, 3]);
    expect(after.explanation.join(" ")).toContain("2/5 equipment slots filled");
    expect(before.warnings.map((w) => w.code)).toContain("loadout-empty");
    // v0 is honest that it does not know what the equipment DOES.
    expect(after.explanation.join(" ")).toContain("v0 does not model equipment damage");
  });
});

describe("advisor — accepted skill effects", () => {
  const candidateFor = (shipId: string, positionId: string): AdvisorCandidate => {
    const p = positionOf(doc({ ships: [dockShip(shipId, 100)] }), positionId);
    return recs(p).find((c) => c.shipId === shipId)!;
  };

  it("counts an accepted SELF stat-buff into selfBuffScore", () => {
    // Laffey carries accepted self stat-buffs. Belfast carries none that a
    // vanguard position cares about, so hers must stay exactly zero — the score
    // comes from real accepted effects, not from having skills at all.
    const laffey = candidateFor(LAFFEY, "vanguard-lead");
    const belfast = candidateFor(BELFAST, "vanguard-lead");
    expect(laffey.scoreBreakdown.selfBuffScore).toBeGreaterThan(0);
    expect(belfast.scoreBreakdown.selfBuffScore).toBe(0);
    expect(laffey.explanation.some((e) => e.includes("accepted self"))).toBe(true);
    expect(belfast.explanation.some((e) => e.includes("accepted self"))).toBe(false);
  });

  it("counts an accepted FLEET-ALL buff into supportBuffScore", () => {
    const ingraham = candidateFor(INGRAHAM, "vanguard-lead");
    expect(ingraham.scoreBreakdown.supportBuffScore).toBeGreaterThan(0);
    expect(ingraham.explanation.some((e) => e.includes("accepted fleet-wide"))).toBe(true);
  });

  it("counts a FLEET-HULL buff only when the fleet has ships it helps", () => {
    // Fletcher buffs DDs. With a DD (Ayanami) already in the fleet, the buff is
    // proven useful and scores in full.
    const withDD = doc({
      ships: [dockShip(FLETCHER, 100), dockShip(AYANAMI, 100)],
      members: [{ positionId: "vanguard-middle", shipId: AYANAMI }],
    });
    const helped = recs(positionOf(withDD, "vanguard-lead")).find(
      (c) => c.shipId === FLETCHER,
    )!;
    expect(helped.scoreBreakdown.supportBuffScore).toBeGreaterThan(0);
    expect(helped.explanation.some((e) => e.includes("the fleet has ships it helps"))).toBe(true);

    // With only a CL in the fleet, the DD buff helps nobody and is NOT scored.
    const withCL = doc({
      ships: [dockShip(FLETCHER, 100), dockShip(BELFAST, 100)],
      members: [{ positionId: "vanguard-middle", shipId: BELFAST }],
    });
    const unhelped = recs(positionOf(withCL, "vanguard-lead")).find(
      (c) => c.shipId === FLETCHER,
    )!;
    expect(unhelped.scoreBreakdown.supportBuffScore).toBe(0);
    expect(unhelped.explanation.some((e) => e.includes("does not help this fleet's hulls"))).toBe(
      true,
    );
  });

  it("credits a buff the candidate RECEIVES from a ship already in the fleet", () => {
    // Ingraham (fleet-all buffer) is already standing in the fleet, so Ayanami
    // benefits from her just by joining.
    const d = doc({
      ships: [dockShip(AYANAMI, 100), dockShip(INGRAHAM, 100)],
      members: [{ positionId: "vanguard-middle", shipId: INGRAHAM }],
    });
    const ayanami = recs(positionOf(d, "vanguard-lead")).find((c) => c.shipId === AYANAMI)!;
    expect(ayanami.scoreBreakdown.receivedBuffScore).toBeGreaterThan(0);
    expect(ayanami.explanation.some((e) => e.includes("receives an accepted buff"))).toBe(true);
  });
});

describe("advisor — coverage confidence", () => {
  it("lowers confidence for deferred / unclassified clauses WITHOUT adding score", () => {
    const d = doc({ ships: [...FULL_DOCK, dockShip(LAFFEY, 100)] });
    const all = analyze(d).positionAnalyses.flatMap((p) => recs(p));
    expect(all.length).toBeGreaterThan(0);

    for (const c of all) {
      const codes = c.warnings.map((w) => w.code);
      if (c.confidence === "low") {
        expect(codes).toContain("skill-effects-unclassified");
      }
      if (c.confidence === "medium") {
        expect(codes).toContain("skill-effects-deferred");
      }
      // A deferred or unclassified clause is NEVER a positive signal: whatever
      // score exists must come from the accepted effects only.
      if (c.scoreBreakdown.selfBuffScore === 0 && c.scoreBreakdown.supportBuffScore === 0) {
        expect(c.explanation.some((e) => e.includes("no score added"))).toBe(
          c.confidence === "medium" || c.confidence === "low",
        );
      }
    }
    // The corpus really does contain both kinds, so this is not a vacuous test.
    const confidences = new Set(all.map((c) => c.confidence));
    expect(confidences.size).toBeGreaterThan(1);
  });

  it("surfaces an unclassified clause as an explicit low-confidence warning", () => {
    const belfast = recs(positionOf(doc({ ships: [dockShip(BELFAST, 100)] }), "vanguard-lead"))[0]!;
    expect(belfast.confidence).toBe("low");
    const warning = belfast.warnings.find((w) => w.code === "skill-effects-unclassified")!;
    expect(warning.message).toContain("add no score");
    expect(warning.message).toContain("LOW-CONFIDENCE");
  });

  it("reports confidence as UNKNOWN when the coverage ledger is unavailable", () => {
    const ctx = {
      references: buildStatReferences(master.allShipRecords()),
      getSkill: (id: string) => master.getSkillRecord(id),
      coverage: null, // the ledger was never generated
      hulls: master.hullTypes(),
    };
    const result = evaluateCandidate(
      {
        ship: master.getShipRecord(BELFAST)!,
        dock: dockShip(BELFAST, 100),
        side: "vanguard",
        equippedSlots: 0,
        enhancements: [],
        fleetHullCodes: [],
        fleetMemberSkillIds: [],
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.candidate.confidence).toBe("unknown");
    expect(result.candidate.warnings.map((w) => w.code)).toContain("skill-coverage-unknown");
  });
});

describe("advisor — missing data and determinism", () => {
  it("warns when the Dock has no level, and uses a neutral score, not zero", () => {
    const c = recs(positionOf(doc({ ships: [dockShip(BELFAST, null)] }), "vanguard-lead"))[0]!;
    expect(c.level).toBeNull();
    expect(c.warnings.map((w) => w.code)).toContain("level-unknown");
    expect(c.scoreBreakdown.levelScore).toBe(50);
    expect(c.explanation.join(" ")).toContain("level not recorded");
  });

  it("is deterministic", () => {
    const d = doc({
      ships: [...FULL_DOCK],
      members: [{ positionId: "main-flagship", shipId: ENTERPRISE }],
    });
    expect(JSON.stringify(analyze(d))).toBe(JSON.stringify(analyze(d)));
  });

  it("preserves an unresolved fleet member instead of silently ignoring it", () => {
    const d = doc({
      ships: [dockShip(BELFAST, 100)],
      // A stored member who is no longer in the Dock.
      members: [{ positionId: "vanguard-lead", shipId: AYANAMI }],
    });
    const analysis = analyze(d);
    expect(analysis.unresolvedMembers).toContain(AYANAMI);
    expect(analysis.fleetWarnings.map((w) => w.code)).toContain("fleet-member-unresolved");
  });

  it("analyzes a fleet without ever touching an account FILE", () => {
    // The whole document is in memory: there is no path, so no account file can
    // be read. This is the guarantee, not a promise.
    const ctx = advisorContext(master);
    const analysis = analyzeFleet(
      doc({ ships: [...FULL_DOCK] }),
      master,
      {
        fleetId: "f",
        name: "In-memory",
        members: [],
        createdAt: T,
        updatedAt: T,
      },
      ctx,
    );
    expect(analysis.positionAnalyses).toHaveLength(6);
    expect(analysis.status).toBe("empty");
  });
});

describe("advisor — level is a readiness signal, NOT projected stats", () => {
  it("does not claim level-adjusted stats while no local source states the formula", () => {
    // The finding this depends on: the growth coefficients are local, the FORMULA
    // is not. See src/normalization/level-formula.ts.
    expect(isLevelProjectionAvailable()).toBe(false);
    expect(LEVEL_FORMULA).toBeNull();

    const c = recs(positionOf(doc({ ships: [dockShip(BELFAST, 80)] }), "vanguard-lead"))[0]!;
    expect(c.statBasis).toBe("limit-break-stage");
    expect(c.warnings.map((w) => w.code)).toContain("level-stat-projection-unavailable");
    expect(c.explanation.join(" ")).toContain(
      "exact level-adjusted stats are not available from local sources",
    );
    // The stat explanation must not imply the stats were level-adjusted.
    expect(c.explanation.join(" ")).toContain("NOT projected to level");

    // The stats really are the stage's own block, untouched by level.
    const maxStage = master.getShipRecord(BELFAST)!.limitBreakStages.at(-1)!;
    expect(c.appliedStats).toEqual(maxStage.stats);
  });

  it("lets level move ONLY levelScore, never appliedStatScore", () => {
    const low = recs(positionOf(doc({ ships: [dockShip(BELFAST, 30)] }), "vanguard-lead"))[0]!;
    const high = recs(positionOf(doc({ ships: [dockShip(BELFAST, 120)] }), "vanguard-lead"))[0]!;

    // Same ship, same limit break: the stats CANNOT differ, because level does
    // not project them. Only the readiness signal moves.
    expect(high.appliedStats).toEqual(low.appliedStats);
    expect(high.scoreBreakdown.appliedStatScore).toBe(low.scoreBreakdown.appliedStatScore);
    expect(high.scoreBreakdown.levelScore).toBeGreaterThan(low.scoreBreakdown.levelScore);
    expect(high.totalScore).toBeGreaterThan(low.totalScore);
  });

  it("states the limitation once for the whole fleet, in assumptions", () => {
    const analysis = analyze(doc({ ships: [...FULL_DOCK] }));
    expect(analysis.assumptions.join(" ")).toContain("Exact level-adjusted stats are NOT available");
    expect(analysis.assumptions.join(" ")).toContain("greedily in position order");
  });
});

describe("advisor — unique recommendations", () => {
  it("never makes the same ship the PRIMARY recommendation for two positions", () => {
    // Four main-eligible ships, six empty positions. Ranked independently, the
    // strongest ship used to be recommended into every main slot at once — which
    // is impossible to act on, because a ship stands in exactly one slot.
    const d = doc({ ships: [...FULL_DOCK, dockShip(LAFFEY, 100), dockShip(INGRAHAM, 100)] });
    const analysis = analyze(d);

    const primaries = analysis.positionAnalyses
      .map((p) => p.primaryCandidate?.shipId)
      .filter((id): id is string => id !== undefined);

    expect(primaries.length).toBeGreaterThan(1);
    expect(new Set(primaries).size).toBe(primaries.length);
  });

  it("never lets an alternative collide with any position's primary", () => {
    const d = doc({ ships: [...FULL_DOCK, dockShip(LAFFEY, 100), dockShip(INGRAHAM, 100)] });
    const analysis = analyze(d);
    const primaries = new Set(
      analysis.positionAnalyses.flatMap((p) =>
        p.primaryCandidate === null ? [] : [p.primaryCandidate.shipId],
      ),
    );
    for (const p of analysis.positionAnalyses) {
      for (const alt of p.alternativeCandidates) {
        expect(primaries.has(alt.shipId)).toBe(false);
      }
    }
  });

  it("hands out primaries greedily in CANONICAL position order", () => {
    // Two main-eligible ships, three main slots. Enterprise (lv120) outscores
    // Warspite (lv100), so the FIRST main position in deployment order takes her.
    const d = doc({ ships: [dockShip(ENTERPRISE, 120), dockShip(WARSPITE, 100)] });
    const analysis = analyze(d);
    const main = analysis.positionAnalyses.filter((p) => p.side === "main");

    expect(main.map((p) => p.positionId)).toEqual([
      "main-wing-1",
      "main-flagship",
      "main-wing-2",
    ]);
    expect(main[0]!.primaryCandidate!.shipId).toBe(ENTERPRISE);
    expect(main[1]!.primaryCandidate!.shipId).toBe(WARSPITE);
    // Only two main ships exist, so the third slot has nobody left to recommend.
    expect(main[2]!.primaryCandidate).toBeNull();
    expect(main[2]!.alternativeCandidates).toEqual([]);
  });

  it("still excludes ships already assigned in the fleet", () => {
    const d = doc({
      ships: [...FULL_DOCK],
      members: [{ positionId: "main-flagship", shipId: ENTERPRISE }],
    });
    const analysis = analyze(d);
    for (const p of analysis.positionAnalyses) {
      expect(recs(p).map((c) => c.shipId)).not.toContain(ENTERPRISE);
    }
    // A filled position recommends nobody as PRIMARY — it already has a ship.
    const flagship = analysis.positionAnalyses.find((p) => p.positionId === "main-flagship")!;
    expect(flagship.primaryCandidate).toBeNull();
    expect(flagship.assigned!.shipId).toBe(ENTERPRISE);
  });

  it("keeps occupied-position alternatives working, and only higher-scoring", () => {
    const d = doc({
      ships: [...FULL_DOCK],
      members: [{ positionId: "vanguard-lead", shipId: AYANAMI }],
    });
    const p = positionOf(d, "vanguard-lead");
    expect(p.assigned!.shipId).toBe(AYANAMI);
    expect(p.primaryCandidate).toBeNull();
    expect(p.alternativeCandidates.length).toBeLessThanOrEqual(3);
    for (const alt of p.alternativeCandidates) {
      expect(alt.totalScore).toBeGreaterThan(p.assigned!.totalScore);
    }
  });

  it("is deterministic across runs", () => {
    const d = doc({ ships: [...FULL_DOCK, dockShip(LAFFEY, 100), dockShip(INGRAHAM, 100)] });
    expect(JSON.stringify(analyze(d))).toBe(JSON.stringify(analyze(d)));
  });
});
