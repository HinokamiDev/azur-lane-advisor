import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { loadMasterData, type MasterShipView } from "../../src/account/master.ts";
import { Ship } from "../../src/normalization/schemas.ts";
import {
  FLEET_POSITION_IDS,
  SURFACE_POSITIONS,
  eligiblePositions,
  evaluatePlacement,
  evaluatePlacementById,
  flagshipPosition,
  getSurfacePosition,
  positionLabel,
  type FleetPositionId,
  type PlacementShip,
} from "../../src/fleet/formation.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const master = loadMasterData(projectRoot);

const rawShips = z
  .array(Ship)
  .parse(
    JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/ships.json"), "utf8")),
  );

/** Real canonical ids, verified against the generated master data. */
const BELFAST = "20212"; // CL  -> vanguard
const AYANAMI = "30105"; // DD  -> vanguard
const BREMERTON = "10324"; // CA -> vanguard
const WARSPITE = "20502"; // BB -> main
const ENTERPRISE = "10706"; // CV -> main
const U81 = "40801"; // SS -> submarine

const ship = (id: string): MasterShipView => {
  const s = master.getShip(id);
  if (s === null) throw new Error(`fixture ship ${id} missing from master data`);
  return s;
};

/** First real ship carrying a given hull code. */
const shipWithHull = (hull: string): MasterShipView => {
  const found = rawShips.find((s) => s.hullType.code === hull);
  if (found === undefined) throw new Error(`no ship in master data has hull ${hull}`);
  return ship(found.id);
};

const MAIN_POSITIONS = ["main-wing-1", "main-flagship", "main-wing-2"] as const;
const VANGUARD_POSITIONS = ["vanguard-lead", "vanguard-middle", "vanguard-rear"] as const;

describe("canonical surface positions", () => {
  it("has exactly six positions: three main, three vanguard", () => {
    expect(SURFACE_POSITIONS).toHaveLength(6);
    expect(FLEET_POSITION_IDS).toHaveLength(6);
    expect(SURFACE_POSITIONS.filter((p) => p.side === "main")).toHaveLength(3);
    expect(SURFACE_POSITIONS.filter((p) => p.side === "vanguard")).toHaveLength(3);
  });

  it("orders positions deterministically with unique ids", () => {
    expect(SURFACE_POSITIONS.map((p) => p.order)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(SURFACE_POSITIONS.map((p) => p.positionId)).toEqual([
      "main-wing-1",
      "main-flagship",
      "main-wing-2",
      "vanguard-lead",
      "vanguard-middle",
      "vanguard-rear",
    ]);
    expect(new Set(SURFACE_POSITIONS.map((p) => p.positionId)).size).toBe(6);
    expect(new Set(SURFACE_POSITIONS.map((p) => p.order)).size).toBe(6);
  });

  it("has exactly one flagship, and it is a main-fleet position", () => {
    const flags = SURFACE_POSITIONS.filter((p) => p.isFlagship);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.positionId).toBe("main-flagship");
    expect(flags[0]!.side).toBe("main");
    expect(flagshipPosition().positionId).toBe("main-flagship");
  });

  it("requires main eligibility for all three main positions", () => {
    for (const id of MAIN_POSITIONS) {
      expect(getSurfacePosition(id)!.side, id).toBe("main");
    }
  });

  it("requires vanguard eligibility for all three vanguard positions", () => {
    for (const id of VANGUARD_POSITIONS) {
      expect(getSurfacePosition(id)!.side, id).toBe("vanguard");
    }
  });

  it("keeps display labels separate from stored ids", () => {
    for (const p of SURFACE_POSITIONS) {
      const label = positionLabel(p.positionId);
      expect(label.length).toBeGreaterThan(0);
      // The label is never the stored id, so relabelling cannot break a saved fleet.
      expect(label).not.toBe(p.positionId);
    }
    expect(positionLabel("main-flagship")).toContain("Flagship");
  });

  it("returns null for an id that is not a canonical position", () => {
    expect(getSurfacePosition("submarine-1")).toBeNull();
    expect(getSurfacePosition("main-wing-3")).toBeNull();
    expect(getSurfacePosition("")).toBeNull();
  });

  it("defines no submarine positions", () => {
    expect(SURFACE_POSITIONS.some((p) => p.positionId.includes("sub"))).toBe(false);
  });
});

describe("placing real ships", () => {
  it("accepts real main-fleet ships in every main position", () => {
    for (const id of [WARSPITE, ENTERPRISE]) {
      const s = ship(id);
      expect(s.formationSide, s.name).toBe("main");
      for (const pos of MAIN_POSITIONS) {
        const r = evaluatePlacementById(s, pos);
        expect(r.ok, `${s.name} in ${pos}`).toBe(true);
        expect(r.reasons).toEqual([]);
        expect(r.side).toBe("main");
      }
    }
  });

  it("accepts real vanguard ships in every vanguard position", () => {
    for (const id of [BELFAST, AYANAMI, BREMERTON]) {
      const s = ship(id);
      expect(s.formationSide, s.name).toBe("vanguard");
      for (const pos of VANGUARD_POSITIONS) {
        const r = evaluatePlacementById(s, pos);
        expect(r.ok, `${s.name} in ${pos}`).toBe(true);
        expect(r.side).toBe("vanguard");
      }
    }
  });

  it("rejects a main-fleet ship from every vanguard position", () => {
    const s = ship(WARSPITE);
    for (const pos of VANGUARD_POSITIONS) {
      const r = evaluatePlacementById(s, pos);
      expect(r.ok, pos).toBe(false);
      expect(r.reasons.map((x) => x.reason)).toEqual(["vanguard-required"]);
    }
  });

  it("rejects a vanguard ship from every main position, including the flagship", () => {
    const s = ship(BELFAST);
    for (const pos of MAIN_POSITIONS) {
      const r = evaluatePlacementById(s, pos);
      expect(r.ok, pos).toBe(false);
      expect(r.reasons.map((x) => x.reason)).toEqual(["main-fleet-required"]);
    }
  });

  it("rejects submarines from every surface position", () => {
    // A plain submarine and an aviation submarine (submarine carrier).
    for (const s of [ship(U81), shipWithHull("ssv")]) {
      expect(s.formationSide, s.name).toBe("submarine");
      for (const p of SURFACE_POSITIONS) {
        const r = evaluatePlacement({ ship: s, position: p });
        expect(r.ok, `${s.name} in ${p.positionId}`).toBe(false);
        expect(r.reasons.map((x) => x.reason)).toEqual(["submarine-not-supported"]);
      }
      expect(eligiblePositions(s)).toEqual([]);
    }
  });

  it("offers each surface ship exactly its own three positions", () => {
    expect(eligiblePositions(ship(WARSPITE)).map((p) => p.positionId)).toEqual([...MAIN_POSITIONS]);
    expect(eligiblePositions(ship(BELFAST)).map((p) => p.positionId)).toEqual([
      ...VANGUARD_POSITIONS,
    ]);
  });

  it("the flagship carries no eligibility rule beyond main-fleet membership", () => {
    // Any main ship may be flagship; no main ship is excluded from it.
    const mains = rawShips.filter((s) => s.formationSide === "main").slice(0, 40);
    for (const s of mains) {
      expect(evaluatePlacementById(ship(s.id), "main-flagship").ok, s.names.en).toBe(true);
    }
  });
});

/**
 * Every special hull is classified by the game's OWN `team_type`
 * (`EN/ShareCfg/ship_data_by_type.json`), never by a hard-coded hull mapping.
 */
describe("special hulls follow real source data", () => {
  const expected: ReadonlyArray<[string, string]> = [
    ["bc", "main"], // Battlecruiser
    ["bm", "main"], // Monitor
    ["bbv", "main"], // Aviation Battleship
    ["ar", "main"], // Repair ship
    ["cvl", "main"], // Light Carrier
    ["cb", "vanguard"], // Large Cruiser
    ["ae", "vanguard"], // Munition Ship
    ["ss", "submarine"], // Submarine
    ["ssv", "submarine"], // Aviation Submarine / submarine carrier
    // Tempesta "IX" sailing frigates split across ALL THREE sides in the source.
    ["ixm", "main"],
    ["ixv", "vanguard"],
    ["ixs", "submarine"],
  ];

  for (const [hull, side] of expected) {
    it(`classifies ${hull} as ${side}`, () => {
      const s = shipWithHull(hull);
      expect(s.formationSide, `${s.name} (${hull})`).toBe(side);
    });
  }

  it("classifies every ship of a hull consistently", () => {
    const byHull = new Map<string, Set<string>>();
    for (const s of rawShips) {
      const set = byHull.get(s.hullType.code) ?? new Set<string>();
      set.add(s.formationSide);
      byHull.set(s.hullType.code, set);
    }
    for (const [hull, sides] of byHull) {
      expect([...sides], `hull ${hull} has mixed sides`).toHaveLength(1);
    }
  });

  it("never silently defaults an unknown or special hull into a real side", () => {
    // No ship in current master data carries these hulls, so the rule is proven
    // on the resolver itself: an unrecognised side is rejected, not guessed.
    for (const bogus of ["", "unknown", "special", "torpedo_ship", "cargo_ship"]) {
      const s: PlacementShip = { id: "x", name: "Bogus", formationSide: bogus };
      for (const p of SURFACE_POSITIONS) {
        const r = evaluatePlacement({ ship: s, position: p });
        expect(r.ok, bogus).toBe(false);
        expect(r.reasons.map((x) => x.reason)).toEqual(["formation-side-unknown"]);
        expect(r.side).toBeNull();
      }
    }
  });

  it("rejects an explicitly unsupported formation side without guessing", () => {
    const s: PlacementShip = { id: "x", name: "Unsupported", formationSide: "unsupported" };
    for (const p of SURFACE_POSITIONS) {
      const r = evaluatePlacement({ ship: s, position: p });
      expect(r.ok).toBe(false);
      expect(r.reasons.map((x) => x.reason)).toEqual(["formation-side-unsupported"]);
      expect(r.side).toBe("unsupported");
    }
  });
});

describe("whole-catalog classification", () => {
  it("gives every real ship exactly one of the four sides", () => {
    expect(rawShips.length).toBeGreaterThan(800);
    const allowed = new Set(["main", "vanguard", "submarine", "unsupported"]);
    for (const s of rawShips) {
      expect(allowed.has(s.formationSide), `${s.id} ${s.names.en}`).toBe(true);
    }
  });

  it("carries provenance back to the game's own team_type", () => {
    for (const s of rawShips.slice(0, 50)) {
      const entries = s.provenance["formationSide"];
      expect(entries, `${s.id} provenance`).toBeDefined();
      const p = entries![0]!;
      expect(p.source).toBe("azur-lane-tools-data");
      expect(p.sourcePath).toBe("EN/ShareCfg/ship_data_by_type.json");
      // Keyed by HULL type id, not by ship id.
      expect(p.sourceId).toBe(String(s.hullType.id));
    }
  });

  it("gives every surface ship a placeable position, and every sub none", () => {
    for (const s of rawShips) {
      const view = ship(s.id);
      const n = eligiblePositions(view).length;
      if (s.formationSide === "main" || s.formationSide === "vanguard") {
        expect(n, `${s.names.en} (${s.formationSide})`).toBe(3);
      } else {
        expect(n, `${s.names.en} (${s.formationSide})`).toBe(0);
      }
    }
  });
});

describe("unresolved input", () => {
  it("rejects a ship that is not in master data", () => {
    const r = evaluatePlacementById(null, "main-flagship");
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.reason)).toEqual(["ship-not-found"]);
    expect(r.side).toBeNull();
  });

  it("rejects a position that does not exist", () => {
    const r = evaluatePlacementById(ship(BELFAST), "vanguard-4");
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.reason)).toEqual(["position-not-found"]);
  });

  it("reports ship-not-found before position-not-found", () => {
    const r = evaluatePlacementById(null, "not-a-position");
    expect(r.reasons.map((x) => x.reason)).toEqual(["ship-not-found"]);
  });
});

describe("determinism", () => {
  it("re-loading master data produces identical classifications", () => {
    const a = loadMasterData(projectRoot);
    const b = loadMasterData(projectRoot);
    for (const id of [BELFAST, WARSPITE, ENTERPRISE, U81, AYANAMI]) {
      expect(a.getShip(id)!.formationSide).toBe(b.getShip(id)!.formationSide);
    }
  });

  it("keeps position definitions frozen and stable", () => {
    const snapshot = JSON.stringify(SURFACE_POSITIONS);
    expect(() => {
      // The exported table must not be mutable from the outside.
      (SURFACE_POSITIONS as FleetPosition[]).push({
        positionId: "main-wing-1" as FleetPositionId,
        order: 7,
        side: "main",
        isFlagship: false,
      });
    }).toThrow();
    expect(JSON.stringify(SURFACE_POSITIONS)).toBe(snapshot);
  });
});

type FleetPosition = (typeof SURFACE_POSITIONS)[number];
