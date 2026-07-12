import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AccountService, nextDefaultFleetName } from "../../src/account/service.ts";
import { loadMasterData, type MasterData } from "../../src/account/master.ts";
import { AccountError } from "../../src/account/errors.ts";
import { MAX_FLEET_NAME_LENGTH, type AccountDocument } from "../../src/account/schemas.ts";
import type { AccountStorage } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Real canonical identities, verified against the generated master data.
const BELFAST = "20212"; // CL -> vanguard
const AYANAMI = "30105"; // DD -> vanguard
const BREMERTON = "10324"; // CA -> vanguard
const WARSPITE = "20502"; // BB -> main
const ENTERPRISE = "10706"; // CV -> main
const NAGATO = "30505"; // BB -> main
const U81 = "40801"; // SS -> submarine
const HOOD = "20501"; // BC -> main (real, deliberately NOT added to the Dock)

const MAIN_1 = "main-wing-1";
const FLAGSHIP = "main-flagship";
const MAIN_2 = "main-wing-2";
const VAN_1 = "vanguard-lead";
const VAN_2 = "vanguard-middle";
const VAN_3 = "vanguard-rear";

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

/**
 * Loaded ONCE per file. Master data is a read-only view and nothing here mutates
 * it, so re-parsing 877 ships and 928 items for every test only made the suite
 * slow enough to time out under load.
 */
const master: MasterData = loadMasterData(projectRoot);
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

beforeEach(async () => {
  storage = new MemoryStorage();
  clock = new Date("2026-07-12T10:00:00.000Z");
  idCounter = 0;
  const service = makeService();
  await service.init();
  // A real Dock: three vanguard ships, three main ships, and a submarine.
  for (const [id, level] of [
    [BELFAST, 100],
    [AYANAMI, 90],
    [BREMERTON, 80],
    [WARSPITE, 110],
    [ENTERPRISE, 120],
    [NAGATO, 70],
    [U81, 60],
  ] as const) {
    await service.addShip(id, { level, skills: [], observedAt: clock });
  }
});

/** Fill a fleet with a valid, complete six-ship surface line-up. */
async function fillComplete(service: AccountService, fleetId: string): Promise<void> {
  await service.assignShipToPosition(fleetId, MAIN_1, WARSPITE);
  await service.assignShipToPosition(fleetId, FLAGSHIP, ENTERPRISE);
  await service.assignShipToPosition(fleetId, MAIN_2, NAGATO);
  await service.assignShipToPosition(fleetId, VAN_1, BELFAST);
  await service.assignShipToPosition(fleetId, VAN_2, AYANAMI);
  await service.assignShipToPosition(fleetId, VAN_3, BREMERTON);
}

describe("creating, naming and deleting fleets", () => {
  it("creates fleets with unique, stable ids that do not depend on the name", async () => {
    const service = makeService();
    const a = await service.createFleet("Alpha");
    const b = await service.createFleet("Alpha"); // names need NOT be unique

    expect(a.fleetId).not.toBe(b.fleetId);
    expect(a.name).toBe("Alpha");
    expect(b.name).toBe("Alpha");

    // Renaming never changes identity.
    const renamed = await service.renameFleet(a.fleetId, "Omega");
    expect(renamed.fleetId).toBe(a.fleetId);
    expect(renamed.name).toBe("Omega");
  });

  it("generates the first FREE default name", async () => {
    const service = makeService();
    expect((await service.createFleet()).name).toBe("Fleet 1");
    expect((await service.createFleet()).name).toBe("Fleet 2");
    const third = await service.createFleet();
    expect(third.name).toBe("Fleet 3");

    // Deleting Fleet 2 frees the number rather than counting ever upwards.
    const fleets = await service.listFleets();
    const second = fleets.find((f) => f.name === "Fleet 2")!;
    await service.deleteFleet(second.fleetId);
    expect((await service.createFleet()).name).toBe("Fleet 2");
    void third;
  });

  it("picks the first free number regardless of insertion order", () => {
    const at = (name: string) => ({
      fleetId: name,
      name,
      members: [],
      createdAt: "2026-07-12T10:00:00.000Z",
      updatedAt: "2026-07-12T10:00:00.000Z",
    });
    expect(nextDefaultFleetName([])).toBe("Fleet 1");
    expect(nextDefaultFleetName([at("Fleet 3"), at("Fleet 1")])).toBe("Fleet 2");
    expect(nextDefaultFleetName([at("Custom"), at("Fleet 1")])).toBe("Fleet 2");
  });

  it("trims a name and rejects empty or oversized ones", async () => {
    const service = makeService();
    expect((await service.createFleet("  Main Push  ")).name).toBe("Main Push");

    // A whitespace-only name is treated as "no name given", not as an error.
    expect((await service.createFleet("   ")).name).toMatch(/^Fleet \d+$/);

    const f = await service.createFleet("X");
    await expect(service.renameFleet(f.fleetId, "   ")).rejects.toMatchObject({
      code: "invalid-fleet-name",
    });
    await expect(
      service.renameFleet(f.fleetId, "z".repeat(MAX_FLEET_NAME_LENGTH + 1)),
    ).rejects.toMatchObject({ code: "invalid-fleet-name" });

    // Exactly at the limit is fine.
    const max = "z".repeat(MAX_FLEET_NAME_LENGTH);
    expect((await service.renameFleet(f.fleetId, max)).name).toBe(max);
  });

  it("renaming touches only the name and updatedAt", async () => {
    const service = makeService();
    const f = await service.createFleet("Before");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);

    clock = new Date("2026-07-13T10:00:00.000Z");
    const renamed = await service.renameFleet(f.fleetId, "After");

    expect(renamed.name).toBe("After");
    expect(renamed.createdAt).toBe(f.createdAt);
    expect(renamed.updatedAt).toBe("2026-07-13T10:00:00.000Z");
    expect(renamed.members).toEqual([{ positionId: VAN_1, shipId: BELFAST }]);
  });

  it("rejects operations on a fleet that does not exist", async () => {
    const service = makeService();
    await expect(service.getFleet("nope")).rejects.toMatchObject({ code: "fleet-not-found" });
    await expect(service.fleetView("nope")).rejects.toMatchObject({ code: "fleet-not-found" });
    await expect(service.deleteFleet("nope")).rejects.toMatchObject({ code: "fleet-not-found" });
    await expect(
      service.assignShipToPosition("nope", VAN_1, BELFAST),
    ).rejects.toMatchObject({ code: "fleet-not-found" });
  });
});

describe("assigning ships to positions", () => {
  it("assigns an eligible Dock ship", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);

    const view = await service.fleetView(f.fleetId);
    const lead = view.slots.find((s) => s.position.positionId === VAN_1)!;
    expect(lead.shipId).toBe(BELFAST);
    expect(lead.ship!.name).toBe("Belfast");
    expect(lead.dock!.level).toBe(100);
  });

  it("rejects a ship that is not in the Dock", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    // Hood is a real main-fleet ship, but this Dock does not have her.
    const r = await service.evaluateFleetPlacement(f.fleetId, MAIN_1, HOOD);
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.reason)).toContain("ship-not-in-dock");

    await expect(service.assignShipToPosition(f.fleetId, MAIN_1, HOOD)).rejects.toMatchObject({
      code: "ship-not-in-dock",
    });
    expect(storage.doc!.fleets[0]!.members).toEqual([]);
  });

  it("rejects a main-fleet ship from every vanguard position", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    for (const pos of [VAN_1, VAN_2, VAN_3]) {
      const r = await service.evaluateFleetPlacement(f.fleetId, pos, WARSPITE);
      expect(r.ok, pos).toBe(false);
      expect(r.reasons.map((x) => x.reason)).toContain("vanguard-required");
      await expect(service.assignShipToPosition(f.fleetId, pos, WARSPITE)).rejects.toMatchObject({
        code: "vanguard-required",
      });
    }
  });

  it("rejects a vanguard ship from every main position, flagship included", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    for (const pos of [MAIN_1, FLAGSHIP, MAIN_2]) {
      const r = await service.evaluateFleetPlacement(f.fleetId, pos, BELFAST);
      expect(r.ok, pos).toBe(false);
      expect(r.reasons.map((x) => x.reason)).toContain("main-fleet-required");
      await expect(service.assignShipToPosition(f.fleetId, pos, BELFAST)).rejects.toMatchObject({
        code: "main-fleet-required",
      });
    }
  });

  it("rejects a submarine from every surface position", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    for (const pos of [MAIN_1, FLAGSHIP, MAIN_2, VAN_1, VAN_2, VAN_3]) {
      const r = await service.evaluateFleetPlacement(f.fleetId, pos, U81);
      expect(r.ok, pos).toBe(false);
      expect(r.reasons.map((x) => x.reason)).toContain("submarine-not-supported");
      await expect(service.assignShipToPosition(f.fleetId, pos, U81)).rejects.toMatchObject({
        code: "submarine-not-supported",
      });
    }
    expect(storage.doc!.fleets[0]!.members).toEqual([]);
  });

  it("rejects a position that is not canonical", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await expect(
      service.assignShipToPosition(f.fleetId, "submarine-1", BELFAST),
    ).rejects.toMatchObject({ code: "position-not-found" });
  });

  it("refuses to put one ship in two positions of the SAME fleet", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);

    const r = await service.evaluateFleetPlacement(f.fleetId, VAN_2, BELFAST);
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.reason)).toContain("ship-already-in-fleet");
    await expect(service.assignShipToPosition(f.fleetId, VAN_2, BELFAST)).rejects.toMatchObject({
      code: "ship-already-in-fleet",
    });
    expect(storage.doc!.fleets[0]!.members).toHaveLength(1);
  });

  it("never silently replaces an occupied position", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);

    const r = await service.evaluateFleetPlacement(f.fleetId, VAN_1, AYANAMI);
    expect(r.ok).toBe(false);
    expect(r.reasons.map((x) => x.reason)).toContain("position-occupied");
    await expect(service.assignShipToPosition(f.fleetId, VAN_1, AYANAMI)).rejects.toMatchObject({
      code: "position-occupied",
    });

    // The original occupant is untouched.
    const view = await service.fleetView(f.fleetId);
    expect(view.slots.find((s) => s.position.positionId === VAN_1)!.shipId).toBe(BELFAST);
  });

  it("lets the SAME ship stand in two DIFFERENT saved fleets", async () => {
    const service = makeService();
    const a = await service.createFleet("A");
    const b = await service.createFleet("B");

    await service.assignShipToPosition(a.fleetId, VAN_1, BELFAST);
    // Cross-fleet exclusivity is explicitly out of scope: templates are independent.
    await service.assignShipToPosition(b.fleetId, VAN_2, BELFAST);

    const va = await service.fleetView(a.fleetId);
    const vb = await service.fleetView(b.fleetId);
    expect(va.slots.find((s) => s.position.positionId === VAN_1)!.shipId).toBe(BELFAST);
    expect(vb.slots.find((s) => s.position.positionId === VAN_2)!.shipId).toBe(BELFAST);
  });
});

describe("removing members and deleting fleets", () => {
  it("removing one member leaves every other member untouched", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await fillComplete(service, f.fleetId);

    const removed = await service.removeShipFromPosition(f.fleetId, VAN_2);
    expect(removed).toEqual({ positionId: VAN_2, shipId: AYANAMI });

    const view = await service.fleetView(f.fleetId);
    const at = (p: string) => view.slots.find((s) => s.position.positionId === p)!.shipId;
    expect(at(VAN_2)).toBeNull();
    expect(at(VAN_1)).toBe(BELFAST);
    expect(at(VAN_3)).toBe(BREMERTON);
    expect(at(MAIN_1)).toBe(WARSPITE);
    expect(at(FLAGSHIP)).toBe(ENTERPRISE);
    expect(at(MAIN_2)).toBe(NAGATO);
  });

  it("rejects removing from an already-empty position", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await expect(service.removeShipFromPosition(f.fleetId, VAN_1)).rejects.toMatchObject({
      code: "position-not-found",
    });
  });

  it("removing a member does not touch the Dock or its loadout", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies("12000", 3); // CL gun
    await service.assignEquipment(BELFAST, "slot-1", copy!.copyId);

    const f = await service.createFleet("A");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);
    await service.removeShipFromPosition(f.fleetId, VAN_1);

    expect(await service.get(BELFAST)).not.toBeNull();
    expect((await service.get(BELFAST))!.level).toBe(100);
    const loadout = await service.shipLoadout(BELFAST);
    expect(loadout.slots[0]!.copy!.copyId).toBe(copy!.copyId);
  });

  it("deleting one fleet leaves every other account field unchanged", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies("12000", 3);
    await service.assignEquipment(BELFAST, "slot-1", copy!.copyId);

    const a = await service.createFleet("A");
    const b = await service.createFleet("B");
    await fillComplete(service, a.fleetId);
    await service.assignShipToPosition(b.fleetId, VAN_1, BELFAST);

    const before = structuredClone(storage.doc!);
    await service.deleteFleet(a.fleetId);
    const after = storage.doc!;

    // Only `fleets` changed, and only by removing the one fleet.
    expect(after.ships).toEqual(before.ships);
    expect(after.equipment).toEqual(before.equipment);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.reviews).toEqual(before.reviews);
    expect(after.fleets.map((f) => f.fleetId)).toEqual([b.fleetId]);
    expect(after.fleets[0]!.members).toEqual([{ positionId: VAN_1, shipId: BELFAST }]);
  });
});

describe("structural status", () => {
  it("reports an empty fleet as empty", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    const { status } = await service.fleetView(f.fleetId);

    expect(status.status).toBe("empty");
    expect(status.filledPositions).toBe(0);
    expect(status.emptyPositions).toBe(6);
    expect(status.complete).toBe(false);
    expect(status.valid).toBe(true); // an empty fleet is a normal, savable state
    expect(status.flagshipPresent).toBe(false);
  });

  it("reports a partially filled fleet as incomplete, and persists it", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);
    await service.assignShipToPosition(f.fleetId, MAIN_1, WARSPITE);

    const { status } = await service.fleetView(f.fleetId);
    expect(status.status).toBe("incomplete");
    expect(status.filledPositions).toBe(2);
    expect(status.emptyPositions).toBe(4);
    expect(status.mainCount).toBe(1);
    expect(status.vanguardCount).toBe(1);
    expect(status.complete).toBe(false);
    expect(status.valid).toBe(true);

    // It really is saved.
    expect(storage.doc!.fleets[0]!.members).toHaveLength(2);
  });

  it("reports a fleet with no flagship as incomplete", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await fillComplete(service, f.fleetId);
    await service.removeShipFromPosition(f.fleetId, FLAGSHIP);

    const { status } = await service.fleetView(f.fleetId);
    expect(status.flagshipPresent).toBe(false);
    expect(status.filledPositions).toBe(5);
    expect(status.complete).toBe(false);
    expect(status.status).toBe("incomplete");
  });

  it("reports a valid six-ship fleet as complete", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await fillComplete(service, f.fleetId);

    const { status } = await service.fleetView(f.fleetId);
    expect(status.status).toBe("complete");
    expect(status.filledPositions).toBe(6);
    expect(status.emptyPositions).toBe(0);
    expect(status.mainCount).toBe(3);
    expect(status.vanguardCount).toBe(3);
    expect(status.flagshipPresent).toBe(true);
    expect(status.complete).toBe(true);
    expect(status.valid).toBe(true);
    expect(status.unresolvedCount).toBe(0);
  });

  it("returns all six canonical positions in deployment order, filled or not", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    const view = await service.fleetView(f.fleetId);

    expect(view.slots.map((s) => s.position.positionId)).toEqual([
      MAIN_1,
      FLAGSHIP,
      MAIN_2,
      VAN_1,
      VAN_2,
      VAN_3,
    ]);
    expect(view.slots.map((s) => s.position.order)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("historical unresolved members", () => {
  /** Write a member straight into storage, bypassing validation — as a stale file would. */
  async function withStoredMember(positionId: string, shipId: string): Promise<string> {
    const service = makeService();
    const f = await service.createFleet("Legacy");
    const doc = storage.doc!;
    storage.doc = {
      ...doc,
      fleets: doc.fleets.map((x) =>
        x.fleetId === f.fleetId ? { ...x, members: [{ positionId, shipId }] } : x,
      ),
    };
    return f.fleetId;
  }

  it("preserves a member whose ship left the Dock", async () => {
    const service = makeService();
    const fleetId = await withStoredMember(VAN_1, BELFAST);
    // Simulate the ship leaving the Dock without touching the fleet.
    storage.doc = { ...storage.doc!, ships: storage.doc!.ships.filter((s) => s.shipId !== BELFAST) };

    const view = await service.fleetView(fleetId);
    expect(view.unresolved).toHaveLength(1);
    expect(view.unresolved[0]!.problems).toContain("ship-not-in-dock");
    expect(view.status.status).toBe("needs-attention");
    expect(view.status.valid).toBe(false);
    expect(view.status.unresolvedCount).toBe(1);

    // The stored record still exists, exactly as written.
    expect(storage.doc!.fleets[0]!.members).toEqual([{ positionId: VAN_1, shipId: BELFAST }]);
  });

  it("preserves a member whose ship is not in master data", async () => {
    const service = makeService();
    const fleetId = await withStoredMember(VAN_1, "99999999");

    const view = await service.fleetView(fleetId);
    expect(view.unresolved[0]!.problems).toContain("ship-not-found");
    expect(view.status.status).toBe("needs-attention");
    expect(storage.doc!.fleets[0]!.members[0]!.shipId).toBe("99999999");
  });

  it("preserves a member stored at a position that no longer exists", async () => {
    const service = makeService();
    const fleetId = await withStoredMember("submarine-1", BELFAST);

    const view = await service.fleetView(fleetId);
    expect(view.unresolved[0]!.problems).toContain("position-not-found");
    // It occupies none of the six canonical slots, but it is NOT deleted.
    expect(view.slots.every((s) => s.shipId === null)).toBe(true);
    expect(storage.doc!.fleets[0]!.members).toHaveLength(1);
  });

  it("preserves a member whose formation side no longer suits its position", async () => {
    const service = makeService();
    // A vanguard ship stored in a main position — as a reclassification would leave it.
    const fleetId = await withStoredMember(MAIN_1, BELFAST);

    const view = await service.fleetView(fleetId);
    expect(view.unresolved[0]!.problems).toContain("main-fleet-required");
    expect(view.status.status).toBe("needs-attention");
    expect(storage.doc!.fleets[0]!.members).toHaveLength(1);
  });

  it("still rejects NEW invalid assignments when unresolved members exist", async () => {
    const service = makeService();
    const fleetId = await withStoredMember(MAIN_1, BELFAST); // already invalid

    // A bad new write is refused all the same.
    await expect(
      service.assignShipToPosition(fleetId, MAIN_2, AYANAMI),
    ).rejects.toMatchObject({ code: "main-fleet-required" });
    // And a good one still works.
    await service.assignShipToPosition(fleetId, VAN_1, AYANAMI);
    expect(storage.doc!.fleets[0]!.members).toHaveLength(2);
  });
});

describe("candidates for a position", () => {
  it("offers only Dock ships, grouped and with structured reasons", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);

    const c = await service.fleetCandidates(f.fleetId, VAN_2);
    const ids = (xs: readonly { shipId: string }[]) => xs.map((x) => x.shipId);

    // Compatible: the vanguard ships still free.
    expect(ids(c.compatible).sort()).toEqual([AYANAMI, BREMERTON].sort());
    // Already standing elsewhere in THIS fleet.
    expect(ids(c.alreadyUsed)).toEqual([BELFAST]);
    // Everything else in the Dock, each keeping its own reason.
    const incompatibleIds = c.incompatible.map((i) => i.candidate.shipId);
    expect(incompatibleIds.sort()).toEqual([WARSPITE, ENTERPRISE, NAGATO, U81].sort());

    const sub = c.incompatible.find((i) => i.candidate.shipId === U81)!;
    expect(sub.reasons.map((r) => r.reason)).toContain("submarine-not-supported");
    const bb = c.incompatible.find((i) => i.candidate.shipId === WARSPITE)!;
    expect(bb.reasons.map((r) => r.reason)).toContain("vanguard-required");

    // Hood is a real, eligible main ship — but she is not in the Dock, so she is
    // not offered at all, in any group.
    const everyone = [...ids(c.compatible), ...ids(c.alreadyUsed), ...incompatibleIds];
    expect(everyone).not.toContain(HOOD);
    expect(everyone).toHaveLength(7); // exactly the Dock
  });

  it("orders compatible candidates by level desc, then name, then id", async () => {
    const service = makeService();
    const f = await service.createFleet("A");

    const c = await service.fleetCandidates(f.fleetId, MAIN_1);
    // Enterprise 120, Warspite 110, Nagato 70.
    expect(c.compatible.map((x) => x.shipId)).toEqual([ENTERPRISE, WARSPITE, NAGATO]);
    expect(c.compatible.map((x) => x.dock.level)).toEqual([120, 110, 70]);
  });

  it("breaks a level tie by English name, then canonical id", async () => {
    const service = makeService();
    // Give all three main ships the same level.
    for (const id of [WARSPITE, ENTERPRISE, NAGATO]) {
      await service.updateShip(id, { level: 100, skills: [], observedAt: clock });
    }
    const f = await service.createFleet("A");
    const c = await service.fleetCandidates(f.fleetId, MAIN_1);
    expect(c.compatible.map((x) => x.ship.name)).toEqual(["Enterprise", "Nagato", "Warspite"]);
  });

  it("resolves the live level and equipped count of a candidate", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies("12000", 3);
    await service.assignEquipment(BELFAST, "slot-1", copy!.copyId);

    const f = await service.createFleet("A");
    const c = await service.fleetCandidates(f.fleetId, VAN_1);
    const belfast = c.compatible.find((x) => x.shipId === BELFAST)!;
    expect(belfast.dock.level).toBe(100);
    expect(belfast.equippedCount).toBe(1);
    expect(c.compatible.find((x) => x.shipId === AYANAMI)!.equippedCount).toBe(0);
  });

  it("rejects candidates for a position that is not canonical", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    await expect(service.fleetCandidates(f.fleetId, "submarine-1")).rejects.toMatchObject({
      code: "position-not-found",
    });
  });
});

describe("account file boundaries", () => {
  it("loads an old account file that has no `fleets` key", async () => {
    // Exactly what a pre-fleet account file looks like on disk.
    storage.doc = {
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      ships: [
        {
          recordId: "r1",
          shipId: BELFAST,
          level: 70,
          skills: [],
          addedAt: "2026-01-01T00:00:00.000Z",
          observedAt: "2026-01-01T00:00:00.000Z",
          recordedAt: "2026-01-01T00:00:00.000Z",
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
    expect(await service.listFleets()).toEqual([]);

    // And the account still works: a fleet can be created on top of it.
    const f = await service.createFleet();
    expect(f.name).toBe("Fleet 1");
    expect((await service.get(BELFAST))!.level).toBe(70);
  });

  it("stores ONLY ids and timestamps — no master or display data", async () => {
    const service = makeService();
    const f = await service.createFleet("Main Push");
    await fillComplete(service, f.fleetId);

    const stored = storage.doc!.fleets[0]!;
    expect(Object.keys(stored).sort()).toEqual([
      "createdAt",
      "fleetId",
      "members",
      "name",
      "updatedAt",
    ]);
    for (const m of stored.members) {
      expect(Object.keys(m).sort()).toEqual(["positionId", "shipId"]);
    }

    // The only master-derived strings present are the CANONICAL position ids,
    // which are stored identities — not display data.
    for (const m of stored.members) {
      expect(m.positionId).toMatch(/^(main-wing-[12]|main-flagship|vanguard-(lead|middle|rear))$/);
    }

    // No RESOLVED display data may leak into personal storage.
    const json = JSON.stringify(storage.doc!.fleets);
    for (const leak of [
      "Belfast", // ship name
      "Warspite",
      "Enterprise",
      "Main — Flagship", // position display label
      "Vanguard — Lead",
      "Super Rare", // rarity
      "Light Cruiser", // hull label
      "Royal Navy", // faction
      "level",
      "http", // portrait reference
    ]) {
      expect(json, `leaked ${leak}`).not.toContain(leak);
    }
  });

  it("persists fleets and members in a deterministic order", async () => {
    const service = makeService();
    const f = await service.createFleet("A");
    // Assign out of deployment order.
    await service.assignShipToPosition(f.fleetId, VAN_3, BREMERTON);
    await service.assignShipToPosition(f.fleetId, MAIN_1, WARSPITE);
    await service.assignShipToPosition(f.fleetId, VAN_1, BELFAST);

    // Stored in canonical deployment order regardless of insertion order.
    expect(storage.doc!.fleets[0]!.members.map((m) => m.positionId)).toEqual([
      MAIN_1,
      VAN_1,
      VAN_3,
    ]);
  });
});
