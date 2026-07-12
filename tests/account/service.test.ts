import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AccountService } from "../../src/account/service.ts";
import { loadMasterData, type MasterData } from "../../src/account/master.ts";
import { AccountError } from "../../src/account/errors.ts";
import { emptyAccount, type AccountDocument } from "../../src/account/schemas.ts";
import type { AccountStorage } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Real master data. Belfast (20212) has skills 10610 "Burn Order" (max 10),
// 4101 "Smokescreen: Light Cruisers" (max 10) and 29102 "All Out Assault II"
// (max 1). These are read from the generated master files, not invented here.
const BELFAST = "20212";
const BURN_ORDER = "10610";
const AOA_II = "29102";

/** In-memory AccountStorage, so domain tests never touch the filesystem. */
class MemoryStorage implements AccountStorage {
  readonly location = "memory://account";
  doc: AccountDocument | null = null;
  saves = 0;

  exists(): Promise<boolean> {
    return Promise.resolve(this.doc !== null);
  }
  load(): Promise<AccountDocument> {
    if (this.doc === null) {
      return Promise.reject(new AccountError("account-not-found", "no account"));
    }
    return Promise.resolve(structuredClone(this.doc));
  }
  save(doc: AccountDocument): Promise<void> {
    this.saves += 1;
    this.doc = structuredClone(doc);
    return Promise.resolve();
  }
}

let master: MasterData;
let storage: MemoryStorage;
let clock: Date;
let idCounter: number;

function makeService(): AccountService {
  return new AccountService({
    storage,
    master,
    now: () => clock,
    newId: () => `id-${++idCounter}`,
  });
}

beforeEach(() => {
  master = loadMasterData(projectRoot);
  storage = new MemoryStorage();
  clock = new Date("2026-07-11T10:00:00.000Z");
  idCounter = 0;
});

describe("account init", () => {
  it("creates an empty account", async () => {
    const service = makeService();
    const result = await service.init();
    expect(result.created).toBe(true);
    expect(storage.doc).toEqual(emptyAccount("2026-07-11T10:00:00.000Z"));
    expect(storage.doc?.ships).toEqual([]);
  });

  it("does not overwrite an existing account", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });
    const savesBefore = storage.saves;

    const result = await service.init();
    expect(result.created).toBe(false);
    expect(storage.saves).toBe(savesBefore); // nothing written
    expect(storage.doc?.ships).toHaveLength(1);
  });
});

describe("adding ships", () => {
  it("adds a ship by canonical master identity and stores no copied master data", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });

    const entry = storage.doc!.ships[0]!;
    expect(entry.shipId).toBe(BELFAST);

    // The record must reference master data, never duplicate it.
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("Belfast");
    expect(serialized).not.toContain("super_rare");
    expect(Object.keys(entry).sort()).toEqual([
      "addedAt",
      "history",
      "lastConfirmedAt",
      "level",
      "observedAt",
      "recordId",
      "recordedAt",
      "shipId",
      "skills",
    ]);
  });

  it("resolves a ship through existing lookup logic", () => {
    const service = makeService();
    expect(service.resolveShip("Belfast").id).toBe(BELFAST);
    expect(service.resolveShip("20212").id).toBe(BELFAST);
  });

  it("rejects an ambiguous ship name and lists the candidates", () => {
    const service = makeService();
    // "Enterprise" really is ambiguous in master data: 10706 and 20232.
    try {
      service.resolveShip("Enterprise");
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AccountError);
      expect((err as AccountError).code).toBe("ambiguous-ship");
      expect((err as AccountError).message).toContain("10706");
      expect((err as AccountError).message).toContain("20232");
    }
  });

  it("rejects an unknown ship", () => {
    const service = makeService();
    expect(() => service.resolveShip("NotAShipXyz")).toThrow(/no master ship matches/);
  });

  it("prevents a duplicate Dock entry", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });

    await expect(
      service.addShip(BELFAST, { level: 105, skills: [], observedAt: clock }),
    ).rejects.toThrow(/already in your Dock/);
    expect(storage.doc!.ships).toHaveLength(1);
    expect(storage.doc!.ships[0]!.level).toBe(100); // untouched
  });

  it("records the initial values as an 'added' history entry", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: new Date("2026-07-01T00:00:00.000Z"),
    });

    const entry = storage.doc!.ships[0]!;
    expect(entry.history).toHaveLength(1);
    expect(entry.history[0]!.kind).toBe("added");
    expect(entry.history[0]!.changes).toEqual([
      { field: "level", from: null, to: 100 },
      { field: `skill:${BURN_ORDER}`, from: null, to: 5 },
    ]);
    expect(entry.observedAt).toBe("2026-07-01T00:00:00.000Z");
    expect(entry.recordedAt).toBe("2026-07-11T10:00:00.000Z");
    expect(entry.lastConfirmedAt).toBeNull();
  });
});

describe("skill validation", () => {
  it("records valid skill progress", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, {
      level: 120,
      skills: [
        { skillId: BURN_ORDER, level: 10 },
        { skillId: AOA_II, level: 1 },
      ],
      observedAt: clock,
    });
    expect(storage.doc!.ships[0]!.skills).toEqual([
      { skillId: BURN_ORDER, level: 10 },
      { skillId: AOA_II, level: 1 },
    ]);
  });

  it("rejects a skill that does not belong to the ship", async () => {
    const service = makeService();
    await service.init();
    // 4102 is a real skill id in master, but it is not one of Belfast's.
    await expect(
      service.addShip(BELFAST, {
        level: 100,
        skills: [{ skillId: "4102", level: 3 }],
        observedAt: clock,
      }),
    ).rejects.toThrow(/is not one of Belfast's skills/);
    expect(storage.doc!.ships).toHaveLength(0);
  });

  it("rejects a skill level above the master maxLevel", async () => {
    const service = makeService();
    await service.init();
    // All Out Assault II has maxLevel 1 in master data.
    await expect(
      service.addShip(BELFAST, {
        level: 100,
        skills: [{ skillId: AOA_II, level: 10 }],
        observedAt: clock,
      }),
    ).rejects.toThrow(/must be between 1 and 1/);
  });

  it("rejects a negative or zero level", async () => {
    const service = makeService();
    await service.init();
    await expect(
      service.addShip(BELFAST, { level: -5, skills: [], observedAt: clock }),
    ).rejects.toThrow(/positive integer/);
    await expect(
      service.addShip(BELFAST, {
        level: 100,
        skills: [{ skillId: BURN_ORDER, level: 0 }],
        observedAt: clock,
      }),
    ).rejects.toThrow(/positive integer/);
  });

  it("accepts any positive ship level, because master data defines no level cap", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 125, skills: [], observedAt: clock });
    expect(storage.doc!.ships[0]!.level).toBe(125);
  });
});

describe("updates and history", () => {
  it("preserves previous values in change history", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: clock,
    });

    clock = new Date("2026-07-12T10:00:00.000Z");
    const result = await service.updateShip(BELFAST, {
      level: 120,
      skills: [{ skillId: BURN_ORDER, level: 10 }],
      observedAt: new Date("2026-07-12T09:00:00.000Z"),
    });

    expect(result.changed).toBe(true);
    expect(result.changes).toEqual([
      { field: "level", from: 100, to: 120 },
      { field: `skill:${BURN_ORDER}`, from: 5, to: 10 },
    ]);

    const entry = storage.doc!.ships[0]!;
    expect(entry.level).toBe(120);
    expect(entry.history).toHaveLength(2);
    expect(entry.history[1]!.kind).toBe("updated");
    // The old values remain recoverable from history.
    expect(entry.history[1]!.changes[0]).toEqual({ field: "level", from: 100, to: 120 });
    expect(entry.history.every((h) => h.entryId.length > 0)).toBe(true);
  });

  it("does not fabricate an update when nothing changed", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });
    const savesBefore = storage.saves;

    const result = await service.updateShip(BELFAST, {
      level: 100,
      skills: [],
      observedAt: new Date("2026-07-20T00:00:00.000Z"),
    });

    expect(result.changed).toBe(false);
    expect(result.changes).toEqual([]);
    expect(storage.saves).toBe(savesBefore); // nothing written at all
    expect(storage.doc!.ships[0]!.history).toHaveLength(1); // still just "added"
  });

  it("refuses to edit a ship that is not in the Dock", async () => {
    const service = makeService();
    await service.init();
    await expect(
      service.updateShip(BELFAST, { level: 1, skills: [], observedAt: clock }),
    ).rejects.toThrow(/not in your Dock/);
  });
});

describe("confirmation", () => {
  it("records an unchanged confirmation separately from a change", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: clock,
    });

    clock = new Date("2026-07-20T08:00:00.000Z");
    const entry = await service.confirmShip(BELFAST, new Date("2026-07-20T07:00:00.000Z"));

    // Values untouched.
    expect(entry.level).toBe(100);
    expect(entry.skills).toEqual([{ skillId: BURN_ORDER, level: 5 }]);

    // A confirmation entry exists, and it fabricates no change.
    expect(entry.history).toHaveLength(2);
    const confirmEntry = entry.history[1]!;
    expect(confirmEntry.kind).toBe("confirmed");
    expect(confirmEntry.changes).toEqual([]);

    // The three timestamps stay distinguishable.
    expect(entry.observedAt).toBe("2026-07-20T07:00:00.000Z");
    expect(entry.recordedAt).toBe("2026-07-20T08:00:00.000Z");
    expect(entry.lastConfirmedAt).toBe("2026-07-20T08:00:00.000Z");
  });

  it("leaves lastConfirmedAt null while only changes have been recorded", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });
    clock = new Date("2026-07-12T10:00:00.000Z");
    await service.updateShip(BELFAST, { level: 110, skills: [], observedAt: clock });

    // An edit is a change, not an "unchanged confirmation".
    expect(storage.doc!.ships[0]!.lastConfirmedAt).toBeNull();
    expect(storage.doc!.ships[0]!.history.map((h) => h.kind)).toEqual(["added", "updated"]);
  });
});

describe("master-data resolution", () => {
  it("resolves display data from master data rather than account state", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });

    const entry = (await service.get(BELFAST))!;
    const ship = master.getShip(entry.shipId)!;

    // Names/rarity/skills come from master, and the skill list matches the real
    // ship-to-skill association in the generated data.
    expect(ship.name).toBe("Belfast");
    expect(ship.rarity).toBe("super_rare");
    expect(ship.skills.map((s) => s.id).sort()).toEqual(["10610", "29102", "4101"]);
    expect(ship.skills.find((s) => s.id === AOA_II)?.maxLevel).toBe(1);
  });

  it("keeps an unresolved personal record instead of deleting it", async () => {
    // A ship id that is not in current master data — e.g. it was removed
    // upstream after the user recorded it.
    const orphanId = "99999999";
    expect(master.getShip(orphanId)).toBeNull();

    storage.doc = {
      schemaVersion: 1,
      createdAt: "2026-07-11T10:00:00.000Z",
      ships: [
        {
          recordId: "r1",
          shipId: orphanId,
          level: 42,
          skills: [{ skillId: "123456", level: 3 }],
          addedAt: "2026-07-11T10:00:00.000Z",
          observedAt: "2026-07-11T10:00:00.000Z",
          recordedAt: "2026-07-11T10:00:00.000Z",
          lastConfirmedAt: null,
          history: [],
        },
      ],
      reviews: [],
      equipment: [],
      assignments: [],
      fleets: [],
    };

    const service = makeService();
    const ships = await service.list();

    // Still loadable, still present, still intact.
    expect(ships).toHaveLength(1);
    expect(ships[0]!.shipId).toBe(orphanId);
    expect(ships[0]!.level).toBe(42);
    expect(master.getShip(ships[0]!.shipId)).toBeNull();
  });
});
