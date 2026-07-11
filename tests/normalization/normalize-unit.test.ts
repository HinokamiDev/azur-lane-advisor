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
        faction: { id: 1, code: "eagle_union" },
        rarity: { id: 3, code: "rare" },
        className: null,
        subClassName: null,
        releaseTimestampMs: 0,
        servers: [],
        skillIds: [777777],
        equipmentSlots: [],
        baseStats: null,
        fleetTech: null,
        retrofit: { hasRetrofit: false },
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
