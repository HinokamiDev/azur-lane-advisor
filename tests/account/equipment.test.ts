import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AccountService } from "../../src/account/service.ts";
import { loadMasterData, type MasterData } from "../../src/account/master.ts";
import { AccountError } from "../../src/account/errors.ts";
import type { AccountDocument } from "../../src/account/schemas.ts";
import type { AccountStorage } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Real canonical equipment, verified against generated master data.
const TWIN_410 = "34100"; // Twin 410mm Naval Gun Mount, maxLevel 3
const TWIN_410_SR = "34160"; // the super-rare variant, maxLevel 13
const BELFAST = "20212";

class MemoryStorage implements AccountStorage {
  readonly location = "memory://account";
  doc: AccountDocument | null = null;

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
    newId: () => `copy-${++idCounter}`,
  });
}

beforeEach(async () => {
  master = loadMasterData(projectRoot);
  storage = new MemoryStorage();
  clock = new Date("2026-07-11T10:00:00.000Z");
  idCounter = 0;
  await makeService().init();
});

describe("master equipment facts this slice relies on", () => {
  it("exposes the item's REAL per-item enhancement cap", () => {
    // These caps are read from master data, not assumed. They differ per item —
    // which is exactly why no fixed +10/+13 may be hard-coded.
    expect(master.getEquipment(TWIN_410)!.maxEnhancement).toBe(3);
    expect(master.getEquipment(TWIN_410_SR)!.maxEnhancement).toBe(13);
    expect(master.getEquipment(TWIN_410)!.name).toBe("Twin 410mm Naval Gun Mount");
  });

  it("exposes hull compatibility as an allow-list", () => {
    const gun = master.getEquipment(TWIN_410)!;
    // A BB gun goes in a battleship-class main slot.
    expect(gun.equippableMain).toContain("bb");
    expect(gun.equippableMain).toContain("bc");
    expect(gun.equippableMain).not.toContain("dd");
  });

  it("returns null for an unknown equipment id", () => {
    expect(master.getEquipment("99999999")).toBeNull();
  });
});

describe("physical copies", () => {
  it("adds one physical copy", async () => {
    const service = makeService();
    const added = await service.addEquipmentCopies(TWIN_410, 3);

    expect(added).toHaveLength(1);
    expect(added[0]!.equipmentId).toBe(TWIN_410);
    expect(added[0]!.enhancement).toBe(3);
    expect(added[0]!.copyId).toBeTruthy();
    expect(storage.doc!.equipment).toHaveLength(1);
  });

  it("adds several copies of the same master equipment, each a distinct record", async () => {
    const service = makeService();
    const added = await service.addEquipmentCopies(TWIN_410_SR, 0, 3);

    expect(added).toHaveLength(3);
    // Distinct stable identities — NOT a quantity of 3 on one record.
    const ids = added.map((c) => c.copyId);
    expect(new Set(ids).size).toBe(3);
    expect(storage.doc!.equipment).toHaveLength(3);
    expect(storage.doc!.equipment.every((c) => c.equipmentId === TWIN_410_SR)).toBe(true);
  });

  it("lets the same equipment coexist at different enhancement levels", async () => {
    const service = makeService();
    // The canonical example: one gun owned three times, +10 / +6 / +0.
    await service.addEquipmentCopies(TWIN_410_SR, 10);
    await service.addEquipmentCopies(TWIN_410_SR, 6);
    await service.addEquipmentCopies(TWIN_410_SR, 0);

    const copies = await service.equipmentCopies(TWIN_410_SR);
    expect(copies).toHaveLength(3);
    expect(copies.map((c) => c.enhancement).sort((a, b) => a - b)).toEqual([0, 6, 10]);
    expect(new Set(copies.map((c) => c.copyId)).size).toBe(3);
  });

  it("editing one copy never alters another", async () => {
    const service = makeService();
    const [a, b, c] = await service.addEquipmentCopies(TWIN_410_SR, 0, 3);

    await service.updateEquipmentCopy(a!.copyId, 13);

    const copies = await service.equipmentCopies(TWIN_410_SR);
    const byId = new Map(copies.map((x) => [x.copyId, x]));
    expect(byId.get(a!.copyId)!.enhancement).toBe(13);
    // Siblings untouched.
    expect(byId.get(b!.copyId)!.enhancement).toBe(0);
    expect(byId.get(c!.copyId)!.enhancement).toBe(0);
  });

  it("removing one exact copy leaves the others intact", async () => {
    const service = makeService();
    const [a, b, c] = await service.addEquipmentCopies(TWIN_410_SR, 5, 3);

    const removed = await service.removeEquipmentCopy(b!.copyId);
    expect(removed.copyId).toBe(b!.copyId);

    const copies = await service.equipmentCopies(TWIN_410_SR);
    expect(copies.map((x) => x.copyId).sort()).toEqual([a!.copyId, c!.copyId].sort());
    expect(copies.every((x) => x.enhancement === 5)).toBe(true);
  });

  it("rejects removing an unknown copy", async () => {
    const service = makeService();
    await expect(service.removeEquipmentCopy("no-such-copy")).rejects.toMatchObject({
      code: "equipment-copy-not-found",
    });
  });

  it("rejects updating an unknown copy", async () => {
    const service = makeService();
    await expect(service.updateEquipmentCopy("no-such-copy", 1)).rejects.toMatchObject({
      code: "equipment-copy-not-found",
    });
  });
});

describe("validation", () => {
  it("rejects an invalid canonical equipment identity", async () => {
    const service = makeService();
    await expect(service.addEquipmentCopies("99999999", 0)).rejects.toMatchObject({
      code: "equipment-not-found",
    });
    expect(storage.doc!.equipment).toHaveLength(0);
  });

  it("rejects a negative enhancement level", async () => {
    const service = makeService();
    await expect(service.addEquipmentCopies(TWIN_410, -1)).rejects.toMatchObject({
      code: "invalid-enhancement",
    });
    await expect(service.addEquipmentCopies(TWIN_410, 1.5)).rejects.toMatchObject({
      code: "invalid-enhancement",
    });
  });

  it("enforces the item's REAL maximum, not an assumed +10/+13", async () => {
    const service = makeService();
    // The common Twin 410mm caps at +3 — so +10 must be rejected for THIS item...
    await expect(service.addEquipmentCopies(TWIN_410, 10)).rejects.toThrow(/enhances to \+3 at most/);
    // ...while the super-rare variant of the same gun accepts +13.
    const ok = await service.addEquipmentCopies(TWIN_410_SR, 13);
    expect(ok[0]!.enhancement).toBe(13);
  });

  it("accepts +0 as a valid enhancement", async () => {
    const service = makeService();
    const added = await service.addEquipmentCopies(TWIN_410, 0);
    expect(added[0]!.enhancement).toBe(0);
  });

  it("rejects a nonsensical copy count", async () => {
    const service = makeService();
    await expect(service.addEquipmentCopies(TWIN_410, 0, 0)).rejects.toMatchObject({
      code: "invalid-copy-count",
    });
    await expect(service.addEquipmentCopies(TWIN_410, 0, 999)).rejects.toMatchObject({
      code: "invalid-copy-count",
    });
  });
});

describe("account file boundaries", () => {
  it("copies store canonical identity only — no copied master display data", async () => {
    const service = makeService();
    await service.addEquipmentCopies(TWIN_410, 3);

    const copy = storage.doc!.equipment[0]!;
    expect(Object.keys(copy).sort()).toEqual([
      "addedAt",
      "copyId",
      "enhancement",
      "equipmentId",
      "updatedAt",
    ]);

    const serialized = JSON.stringify(storage.doc);
    expect(serialized).not.toContain("Twin 410mm");
    expect(serialized).not.toContain("bb_gun");
    expect(serialized).not.toContain("sakura_empire");
    expect(serialized).not.toContain("githubusercontent"); // no icon URL
  });

  it("preserves a stored copy whose equipment is no longer in master data", async () => {
    // e.g. the item was removed upstream after the user recorded it.
    const orphanId = "99999999";
    expect(master.getEquipment(orphanId)).toBeNull();

    storage.doc = {
      schemaVersion: 1,
      createdAt: "2026-07-11T10:00:00.000Z",
      ships: [],
      reviews: [],
      equipment: [
        {
          copyId: "orphan-1",
          equipmentId: orphanId,
          enhancement: 7,
          addedAt: "2026-07-11T10:00:00.000Z",
          updatedAt: "2026-07-11T10:00:00.000Z",
        },
      ],
      assignments: [],
      fleets: [],
    };

    const service = makeService();
    const copies = await service.listEquipmentCopies();

    // Still loadable, still present, still intact.
    expect(copies).toHaveLength(1);
    expect(copies[0]!.equipmentId).toBe(orphanId);
    expect(copies[0]!.enhancement).toBe(7);
    expect(master.getEquipment(copies[0]!.equipmentId)).toBeNull();
  });

  it("does not disturb existing ship data", async () => {
    const service = makeService();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });
    const shipsBefore = structuredClone(storage.doc!.ships);

    await service.addEquipmentCopies(TWIN_410, 3, 2);
    await service.updateEquipmentCopy(storage.doc!.equipment[0]!.copyId, 1);
    await service.removeEquipmentCopy(storage.doc!.equipment[1]!.copyId);

    expect(storage.doc!.ships).toEqual(shipsBefore);
  });
});

describe("backward compatibility", () => {
  it("loads a pre-equipment account document (no `equipment` key)", async () => {
    // Exactly what the previous implementation wrote.
    const legacy = {
      schemaVersion: 1,
      createdAt: "2026-07-01T10:00:00.000Z",
      ships: [
        {
          recordId: "r1",
          shipId: BELFAST,
          level: 100,
          skills: [],
          addedAt: "2026-07-01T10:00:00.000Z",
          observedAt: "2026-07-01T10:00:00.000Z",
          recordedAt: "2026-07-01T10:00:00.000Z",
          lastConfirmedAt: null,
          history: [],
        },
      ],
      reviews: [],
    };

    const { AccountDocument } = await import("../../src/account/schemas.ts");
    const parsed = AccountDocument.parse(legacy);

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.ships).toHaveLength(1);
    expect(parsed.ships[0]!.level).toBe(100);
    expect(parsed.equipment).toEqual([]); // defaulted, not rejected
  });
});
