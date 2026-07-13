import { describe, expect, it } from "vitest";
import {
  normalizeShips,
  validateReferences,
} from "../../src/normalization/normalize.ts";
import type { LoadedSources, MrLarShip } from "../../src/normalization/loaders.ts";
import type { Augment, Equipment, Ship, Skill } from "../../src/normalization/schemas.ts";

// A tiny in-memory LoadedSources fixture. We deliberately keep the shapes
// minimal — only the fields the normalizer reads.

function baseSources(overrides: Partial<LoadedSources["mrlar"]> = {}): LoadedSources {
  const mrlarBase: LoadedSources["mrlar"] = {
    ships: {},
    equipments: {},
    skills: {},
    augments: {},
    shipAliases: {},
    equipAliases: {},
    shipRetroCost: {},
    techGroups: {},
    commit: "0".repeat(40),
    ...overrides,
  };
  return {
    manifest: {
      version: 1,
      generatedAt: new Date().toISOString(),
      sources: [],
    },
    mrlar: mrlarBase,
    rawEn: {
      shipTemplate: {},
      shipStatistics: {},
      shipBreakout: {},
      shipDataGroup: {},
      shipDataTrans: {},
      // Keyed by HULL TYPE id, exactly like the real EN config. Hull 1 (dd) is
      // what `fakeMrLarShip` uses; the game's own team_type says `vanguard`.
      shipDataByType: {
        "1": { ship_type: 1, type_name: "Destroyer", team_type: "vanguard", team_limit: 3 },
        "5": { ship_type: 5, type_name: "Battleship", team_type: "main", team_limit: 3 },
        "8": { ship_type: 8, type_name: "Submarine", team_type: "submarine", team_limit: 3 },
      },
      equipTemplate: {},
      equipStatistics: {},
      skill: {},
      commit: "0".repeat(40),
    },
    fernando: null,
    lycoris: {
      shipList: [],
      ships: {},
      packageVersion: "0.0.0",
    },
  };
}

function fakeMrLarShip(overrides: Partial<MrLarShip>): MrLarShip {
  return {
    global_name: "Test Ship",
    id: 1,
    gid: 10000,
    flags: 0,
    name: "Test",
    rarity: 3,
    tags: [],
    nation: 1,
    hull: 1,
    skills: [[]],
    slots: [[]],
    stats: [{}],
    date: 1_000_000_000_000,
    ...overrides,
  };
}

describe("normalization — duplicate canonical id detection", () => {
  it("records a duplicate-canonical-id conflict when two MrLar entries share a gid", () => {
    const sources = baseSources({
      ships: {
        // Two MrLar records with different local ids but the same gid.
        "1": fakeMrLarShip({ id: 1, gid: 99999, name: "First" }),
        "2": fakeMrLarShip({ id: 2, gid: 99999, name: "Second" }),
      },
    });
    const { ships, conflicts } = normalizeShips(sources);
    expect(ships).toHaveLength(1);
    expect(conflicts.some((c) => c.kind === "duplicate-canonical-id")).toBe(true);
  });
});

describe("normalization — classification is structural", () => {
  it("μ tag → isMuSeries even if name contains no μ character", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10001, name: "Nameless", tags: ["μ"] }),
      },
    });
    const { ships } = normalizeShips(sources);
    expect(ships[0]?.classification.isMuSeries).toBe(true);
  });

  it("name containing 'μ' but tag missing → not μ-series", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10001, name: "Fake μ name", tags: [] }),
      },
    });
    const { ships } = normalizeShips(sources);
    expect(ships[0]?.classification.isMuSeries).toBe(false);
  });

  it("META flag → isMeta true even if name lacks META substring", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10002, name: "Anon", flags: 16, nation: 97 }),
      },
    });
    const { ships } = normalizeShips(sources);
    expect(ships[0]?.classification.isMeta).toBe(true);
  });

  it("name substring 'META' without the META flag → not classified as META", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10003, name: "META-ish Ship", flags: 0 }),
      },
    });
    const { ships } = normalizeShips(sources);
    expect(ships[0]?.classification.isMeta).toBe(false);
  });

  it("collab nation (>=101) → isCollab true", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10004, nation: 104 }),
      },
    });
    const { ships } = normalizeShips(sources);
    expect(ships[0]?.classification.isCollab).toBe(true);
  });

  it("research flag → isResearch true", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10005, flags: 4 }),
      },
    });
    const { ships } = normalizeShips(sources);
    expect(ships[0]?.classification.isResearch).toBe(true);
  });
});

/**
 * `formationSide` comes from the game's own per-hull `team_type`
 * (`EN/ShareCfg/ship_data_by_type.json`) — never from the hull code.
 */
describe("normalization — formation side", () => {
  it("takes the side from the hull's team_type", () => {
    const sources = baseSources({
      ships: {
        "1": fakeMrLarShip({ id: 1, gid: 10001, hull: 1 }), // dd  -> vanguard
        "2": fakeMrLarShip({ id: 2, gid: 10002, hull: 5 }), // bb  -> main
        "3": fakeMrLarShip({ id: 3, gid: 10003, hull: 8 }), // ss  -> submarine
      },
    });
    const { ships } = normalizeShips(sources);
    const side = (gid: string): string => ships.find((s) => s.id === gid)!.formationSide;
    expect(side("10001")).toBe("vanguard");
    expect(side("10002")).toBe("main");
    expect(side("10003")).toBe("submarine");
  });

  it("marks a hull with no team_type entry unsupported, and warns", () => {
    const sources = baseSources({
      // Hull 25 ("special") has no entry in the fixture, exactly as hull 25 has
      // none in the real EN config.
      ships: { "1": fakeMrLarShip({ id: 1, gid: 10009, hull: 25 }) },
    });
    const { ships } = normalizeShips(sources);
    const ship = ships[0]!;
    // Never silently defaults into main or vanguard.
    expect(ship.formationSide).toBe("unsupported");
    expect(ship.warnings.some((w) => w.includes("team_type"))).toBe(true);
  });

  it("records provenance pointing at the hull's entry in the EN config", () => {
    const sources = baseSources({
      ships: { "1": fakeMrLarShip({ id: 1, gid: 10001, hull: 5 }) },
    });
    const { ships } = normalizeShips(sources);
    const p = ships[0]!.provenance["formationSide"]![0]!;
    expect(p.source).toBe("azur-lane-tools-data");
    expect(p.sourcePath).toBe("EN/ShareCfg/ship_data_by_type.json");
    expect(p.sourceId).toBe("5"); // the HULL id, not the ship id
    expect(p.transformation).toContain("team_type");
  });
});

describe("normalization — broken references", () => {
  it("flags a ship referencing an unknown skill id", () => {
    const ships: Ship[] = [
      {
        id: "50000",
        sourceIds: { mrlar: "1" },
        names: { en: "T" },
        aliases: [],
        classification: {
          isBase: true,
          hasRetrofit: false,
          isBulin: false,
          isResearch: false,
          isFate: false,
          isMeta: false,
          isCollab: false,
          isMuSeries: false,
          isLittleForm: false,
        },
        hullType: { id: 1, code: "dd" },
        formationSide: "vanguard",
        faction: { id: 1, code: "eagle_union" },
        rarity: { id: 3, code: "rare" },
        className: null,
        subClassName: null,
        releaseTimestampMs: 0,
        servers: [],
        skillIds: [777777],
        equipmentSlots: [],
        baseStats: null,
        basis: {
          baseStats: "limit-break-0",
          equipmentSlots: "max-limit-break",
          skillIds: "max-limit-break",
          mixed: false,
          retrofitApplied: false,
        },
        limitBreakStages: [],
        armor: null,
        fleetTech: null,
        retrofit: { hasRetrofit: false, effects: null },
        uniqueAugmentId: null,
        skinIds: [],
        iconRef: null,
        hasOathSkin: false,
        provenance: {
          id: [{ source: "mrlar-azur-lane-data", sourcePath: "data/ships.json" }],
        },
        warnings: [],
      },
    ];
    const problems = validateReferences(ships, [] as Equipment[], [] as Skill[], [] as Augment[]);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.targetType).toBe("skill");
    expect(problems[0]?.targetId).toBe("777777");
  });
});
