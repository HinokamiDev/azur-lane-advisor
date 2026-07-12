import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AccountService } from "../../src/account/service.ts";
import { loadMasterData, type MasterData } from "../../src/account/master.ts";
import { AccountError } from "../../src/account/errors.ts";
import { Ship } from "../../src/normalization/schemas.ts";
import type { AccountDocument } from "../../src/account/schemas.ts";
import type { AccountStorage } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Real canonical identities, all verified against the generated master data.
const BELFAST = "20212"; // CL. slots: 1=[cl_gun] 2=[torpedo] 3=[aa_gun] 4,5=[auxiliary,depth_charge]
const BREMERTON = "10324"; // CA. slot 1 = [ca_gun] (main), slot 2 = [dd_gun] (secondary battery)
const AYANAMI = "30105"; // DD. slot 1 = [dd_gun] — a DD's MAIN gun slot
const WARSPITE = "20502"; // BB. slot 1 = [bb_gun], slot 2 = [dd_gun, cl_gun] (secondary battery)

const CL_GUN = "12000"; // Twin 152mm Main Gun (cl_gun) — main=[cl] sub=[bb]
const TORPEDO = "15200"; // 533mm Triple Torpedo Mount Mk 17 (torpedo, max +7)
const AA_GUN = "16000"; // Single 20mm Oerlikon (aa_gun, max +3)
const AUX_RADAR = "1100"; // Air Radar (auxiliary, max +3) — CL-compatible
const AUX_AR_ONLY = "1000"; // Ship Maintenance Facility — AR hull only
const BB_GUN = "14000"; // Triple 305mm MK8 (bb_gun)
const DD_GUN_NO_CA = "11280"; // Twin 127mm Mk 16 — main=[] sub=[bc,bb,bm]; CA excluded
const CA_GUN_MAIN_ONLY = "13000"; // Triple 203mm (Improved) — main=[ca,cb], sub=[] (never a secondary)
const DD_GUN_SUB_ONLY = "11280"; // same record, read as: sub-only — it has NO main hull at all
const MISSILE = "96000"; // SY-1 Missile — allow-list AND restriction both name `dd`
const MISSILE_B = "96020"; // SY-1A — the second conflicting record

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

const slot = (n: number): string => `slot-${n}`;

beforeEach(async () => {
  storage = new MemoryStorage();
  clock = new Date("2026-07-12T10:00:00.000Z");
  idCounter = 0;
  const service = makeService();
  await service.init();
  // Real ships in the Dock: a CL, a CA (with a DD-gun secondary slot) and a BB.
  await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });
  await service.addShip(BREMERTON, { level: 90, skills: [], observedAt: clock });
  await service.addShip(WARSPITE, { level: 80, skills: [], observedAt: clock });
});

describe("real slot data from master", () => {
  it("derives 5 ordered slots for DD, CL, CA, BB, CV and SS ships", () => {
    const check = (shipId: string, hull: string, firstTypes: string[]): void => {
      const ship = master.getShip(shipId)!;
      expect(ship.hullType, `${ship.name} hull`).toBe(hull);
      expect(ship.slots, `${ship.name} slot count`).toHaveLength(5);
      // Deterministic ordering: positions 1..5, stable slot ids.
      expect(ship.slots.map((s) => s.position)).toEqual([1, 2, 3, 4, 5]);
      expect(ship.slots.map((s) => s.slotId)).toEqual([
        "slot-1",
        "slot-2",
        "slot-3",
        "slot-4",
        "slot-5",
      ]);
      expect(ship.slots[0]!.allowedTypes, `${ship.name} slot 1 types`).toEqual(firstTypes);
      // Slots 4 and 5 are the auxiliary slots on every ship.
      expect(ship.slots[3]!.role).toBe("auxiliary");
      expect(ship.slots[4]!.role).toBe("auxiliary");
      expect(ship.slots[0]!.role).toBe("weapon");
    };

    check(AYANAMI, "dd", ["dd_gun"]);
    check(BELFAST, "cl", ["cl_gun"]);
    check(BREMERTON, "ca", ["ca_gun"]);
    check("30505", "bb", ["bb_gun"]); // Nagato
    check("10706", "cv", ["fighter"]); // Enterprise
    check("40801", "ss", ["submarine_torpedo"]); // U-81
  });

  it("carries the slot's real accepted types and efficiency", () => {
    const belfast = master.getShip(BELFAST)!;
    expect(belfast.slots[1]!.allowedTypes).toEqual(["torpedo"]);
    expect(belfast.slots[2]!.allowedTypes).toEqual(["aa_gun"]);
    expect(belfast.slots[3]!.allowedTypes).toEqual(["auxiliary", "depth_charge"]);
    // Efficiency is master's own value, and is display-only.
    expect(belfast.slots[0]!.efficiency).toBeGreaterThan(0);

    // A CA's slot 2 legitimately accepts a DD gun (its secondary battery).
    expect(master.getShip(BREMERTON)!.slots[1]!.allowedTypes).toEqual(["dd_gun"]);
  });

  it("is deterministic across repeated loads", () => {
    const a = loadMasterData(projectRoot).getShip(BELFAST)!.slots;
    const b = loadMasterData(projectRoot).getShip(BELFAST)!.slots;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  /**
   * The whole catalog, not a sample: the account layer must expose each ship's
   * ACTUAL normalized slots — never an invented, padded or truncated set.
   */
  it("exposes exactly the normalized slots of every real ship", () => {
    const raw = z
      .array(Ship)
      .parse(
        JSON.parse(
          readFileSync(resolve(projectRoot, "data/generated/master/ships.json"), "utf8"),
        ),
      );
    expect(raw.length).toBeGreaterThan(800);

    for (const ship of raw) {
      const view = master.getShip(ship.id);
      expect(view, `ship ${ship.id} missing from the account view`).not.toBeNull();

      const expected = [...ship.equipmentSlots].sort((a, b) => a.slotIndex - b.slotIndex);
      const slots = view!.slots;

      expect(slots, `${ship.id} slot count`).toHaveLength(expected.length);
      for (const [i, want] of expected.entries()) {
        const got = slots[i]!;
        expect(got.position, `${ship.id} slot ${i} position`).toBe(want.slotIndex);
        expect(got.slotId, `${ship.id} slot ${i} id`).toBe(`slot-${want.slotIndex}`);
        // Master's own accepted-type list, verbatim (sorted, never rewritten).
        expect(got.allowedTypeIds, `${ship.id} slot ${i} types`).toEqual(
          [...want.equipmentTypes].sort((a, b) => a - b),
        );
        expect(got.efficiency, `${ship.id} slot ${i} efficiency`).toBe(want.efficiency);
      }
    }
  });
});

describe("assigning", () => {
  it("assigns a compatible owned copy to a real slot", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(CL_GUN, 3);

    const assignment = await service.assignEquipment(BELFAST, slot(1), copy!.copyId);

    expect(assignment.copyId).toBe(copy!.copyId);
    expect(assignment.shipId).toBe(BELFAST);
    expect(assignment.slotId).toBe("slot-1");

    const loadout = await service.shipLoadout(BELFAST);
    expect(loadout.slots[0]!.copy!.copyId).toBe(copy!.copyId);
    expect(loadout.slots[0]!.equipment!.name).toBe("Twin 152mm Main Gun");
    expect(loadout.slots[1]!.copy).toBeNull();
    expect(loadout.unresolved).toEqual([]);
  });

  it("stores only copyId, shipId, slotId and timestamps", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);
    await service.assignEquipment(BELFAST, slot(1), copy!.copyId);

    const stored = storage.doc!.assignments[0]!;
    expect(Object.keys(stored).sort()).toEqual([
      "assignedAt",
      "copyId",
      "shipId",
      "slotId",
      "updatedAt",
    ]);

    // No copied master display data anywhere in the account file.
    const raw = JSON.stringify(storage.doc);
    for (const banned of ["Belfast", "Twin 152mm", "cl_gun", "Main Gun", "githubusercontent", "super_rare"]) {
      expect(raw).not.toContain(banned);
    }
  });

  it("reports the placement (main vs sub) from the equipment's own hull lists", async () => {
    const service = makeService();
    const [clGun] = await service.addEquipmentCopies(CL_GUN, 0);
    const main = await service.evaluateAssignment(BELFAST, slot(1), clGun!.copyId);
    expect(main.ok).toBe(true);
    expect(main.placement).toBe("main"); // a CL gun on a CL is its primary armament

    // A DD gun in a CA's slot 2 is a SUB placement — that is how master models it.
    const ddGun = "11000";
    const [dd] = await service.addEquipmentCopies(ddGun, 0);
    const sub = await service.evaluateAssignment(BREMERTON, slot(2), dd!.copyId);
    expect(sub.ok).toBe(true);
    expect(sub.placement).toBe("sub");
  });
});

/**
 * The main-vs-sub distinction is NOT a slot-position rule and NOT a `role` rule.
 *
 * It falls out of two pieces of real master data acting together:
 *   - the SLOT's own `equipmentTypes` list (master `ship.equipmentSlots[].types`),
 *     which is what actually marks a CA's slot 2 as its DD-gun secondary battery;
 *   - the ITEM's own `equippableMain` / `equippableSub` hull allow-lists.
 *
 * Verified against the generated master data: of the 89 (hull, equipment-type)
 * pairs that occur, ZERO are classified inconsistently — every item of a given
 * type agrees on whether a given hull is main, sub or both. So (hull, type)
 * determines placement outright, and no extra slot field needs to be invented.
 */
describe("main vs sub placement comes from real data, not slot position", () => {
  it("accepts a real equippableMain CL gun in Belfast's main CL-gun slot", async () => {
    const service = makeService();
    const gun = master.getEquipment(CL_GUN)!;
    // The accepting list really is `equippableMain`, not `equippableSub`.
    expect(gun.equippableMain).toContain("cl");
    expect(gun.equippableSub).not.toContain("cl");

    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);
    const result = await service.evaluateAssignment(BELFAST, slot(1), copy!.copyId);
    expect(result.ok).toBe(true);
    expect(result.placement).toBe("main");
  });

  it("accepts a DD gun in a CA's secondary DD-gun slot through equippableSub", async () => {
    const service = makeService();
    const gun = master.getEquipment("11000")!; // 76mm AA Gun (dd_gun)
    // A CA is NOT a main hull for a DD gun — it is accepted only as a secondary.
    expect(gun.equippableMain).not.toContain("ca");
    expect(gun.equippableSub).toContain("ca");

    const [copy] = await service.addEquipmentCopies("11000", 0);
    const result = await service.evaluateAssignment(BREMERTON, slot(2), copy!.copyId);
    expect(result.ok).toBe(true);
    expect(result.placement).toBe("sub"); // accepted via equippableSub
  });

  it("rejects a main-only item from a secondary slot", async () => {
    const service = makeService();
    const gun = master.getEquipment(CA_GUN_MAIN_ONLY)!;
    // This gun has NO sub compatibility at all — it can only ever be a main gun.
    expect(gun.equippableMain).toContain("ca");
    expect(gun.equippableSub).toEqual([]);

    const [copy] = await service.addEquipmentCopies(CA_GUN_MAIN_ONLY, 0);

    // It belongs in Bremerton's slot 1 — the CA's main battery.
    const inMain = await service.evaluateAssignment(BREMERTON, slot(1), copy!.copyId);
    expect(inMain.ok).toBe(true);
    expect(inMain.placement).toBe("main");

    // ...and is refused by slot 2, which master marks as the DD-gun secondary.
    const inSecondary = await service.evaluateAssignment(BREMERTON, slot(2), copy!.copyId);
    expect(inSecondary.ok).toBe(false);
    expect(inSecondary.reasons.map((r) => r.reason)).toContain("equipment-type-not-allowed");
    await expect(
      service.assignEquipment(BREMERTON, slot(2), copy!.copyId),
    ).rejects.toBeInstanceOf(AccountError);
  });

  it("rejects a sub-only item from a main slot even when the slot accepts its type", async () => {
    const service = makeService();
    const gun = master.getEquipment(DD_GUN_SUB_ONLY)!;
    // A dd_gun with NO main hull whatsoever: it exists purely as a BB/BC/BM secondary.
    expect(gun.type).toBe("dd_gun");
    expect(gun.equippableMain).toEqual([]);
    expect(gun.equippableSub).toEqual(expect.arrayContaining(["bb"]));

    const [copy] = await service.addEquipmentCopies(DD_GUN_SUB_ONLY, 0);

    // Ayanami's slot 1 is a DD's MAIN gun slot and DOES accept dd_gun — so the
    // slot type gate passes. Only the hull allow-lists can reject it, and do:
    // `dd` appears in neither equippableMain nor equippableSub.
    const ayanamiSlot1 = master.getShip(AYANAMI)!.slots[0]!;
    expect(ayanamiSlot1.allowedTypes).toContain("dd_gun");

    const inMain = await service.evaluateAssignment(AYANAMI, slot(1), copy!.copyId);
    expect(inMain.ok).toBe(false);
    expect(inMain.reasons.map((r) => r.reason)).toContain("hull-not-compatible");
    expect(inMain.reasons.map((r) => r.reason)).not.toContain("equipment-type-not-allowed");
    expect(inMain.placement).toBeNull();

    // The SAME copy is legitimately accepted by a BB's secondary battery slot.
    const inSecondary = await service.evaluateAssignment(WARSPITE, slot(2), copy!.copyId);
    expect(inSecondary.ok).toBe(true);
    expect(inSecondary.placement).toBe("sub");
  });

  it("gives the SAME item a different placement on a different hull", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);

    // Twin 152mm: main=[cl], sub=[bb]. Belfast's main slot -> main.
    const onCl = await service.evaluateAssignment(BELFAST, slot(1), copy!.copyId);
    expect(onCl.placement).toBe("main");

    // Warspite's slot 2 also accepts cl_gun — there the very same gun is a secondary.
    expect(master.getShip(WARSPITE)!.slots[1]!.allowedTypes).toContain("cl_gun");
    const onBb = await service.evaluateAssignment(WARSPITE, slot(2), copy!.copyId);
    expect(onBb.placement).toBe("sub");
    // Placement therefore cannot be a slot-index or `role` rule — it is per (hull, item).
  });

  it("checks auxiliary compatibility with the real hull lists", async () => {
    const service = makeService();
    // Real aux semantics: an aux item lists the hull in BOTH lists, so a hull is
    // either supported or not — there is no main/sub split for auxiliaries.
    const radar = master.getEquipment(AUX_RADAR)!;
    expect(radar.equippableMain).toContain("cl");
    expect(radar.equippableSub).toContain("cl");

    const facility = master.getEquipment(AUX_AR_ONLY)!;
    expect(facility.equippableMain).toEqual(["ar"]);
    expect(facility.equippableSub).toEqual(["ar"]);

    const [ok] = await service.addEquipmentCopies(AUX_RADAR, 0);
    const [bad] = await service.addEquipmentCopies(AUX_AR_ONLY, 0);

    // Belfast slot 4 is an auxiliary slot; both items are `auxiliary`, so the type
    // gate passes for BOTH and only the hull lists separate them.
    const auxSlot = master.getShip(BELFAST)!.slots[3]!;
    expect(auxSlot.role).toBe("auxiliary");
    expect(auxSlot.allowedTypes).toContain("auxiliary");

    expect((await service.evaluateAssignment(BELFAST, slot(4), ok!.copyId)).ok).toBe(true);

    const rejected = await service.evaluateAssignment(BELFAST, slot(4), bad!.copyId);
    expect(rejected.ok).toBe(false);
    expect(rejected.reasons.map((r) => r.reason)).toContain("hull-not-compatible");
    expect(rejected.reasons.map((r) => r.reason)).not.toContain("equipment-type-not-allowed");
  });
});

/**
 * `hullRestriction` is an EXCLUSION list and it OVERRIDES the allow-list.
 *
 * Exactly two records in master data contradict themselves this way: SY-1 Missile
 * and SY-1A both list `dd` in `equippableMain`/`equippableSub` AND in
 * `hullRestriction`. The restriction has to win, or a DD would be told it may
 * carry a missile the game forbids it.
 */
describe("hull restriction overrides the allow-list", () => {
  it("rejects the two self-contradicting missile records on a DD", async () => {
    const service = makeService();
    await service.addShip(AYANAMI, { level: 70, skills: [], observedAt: clock });

    for (const missileId of [MISSILE, MISSILE_B]) {
      const item = master.getEquipment(missileId)!;
      // The genuine data conflict: the SAME hull is both allowed and restricted.
      expect(item.equippableMain, `${missileId} allow-list`).toContain("dd");
      expect(item.hullRestriction, `${missileId} exclusion list`).toContain("dd");

      const [copy] = await service.addEquipmentCopies(missileId, 0);
      const result = await service.evaluateAssignment(AYANAMI, slot(1), copy!.copyId);

      // The allow-list DID accept the hull — placement resolves to "main"...
      expect(result.placement, `${missileId} placement`).toBe("main");
      // ...and the assignment is refused anyway, because the restriction wins.
      expect(result.ok, `${missileId} accepted`).toBe(false);
      expect(result.reasons.map((r) => r.reason), missileId).toContain("hull-restricted");

      await expect(
        service.assignEquipment(AYANAMI, slot(1), copy!.copyId),
      ).rejects.toMatchObject({ code: "incompatible-assignment" });
    }

    expect(storage.doc!.assignments).toHaveLength(0);
  });
});

describe("uniqueness invariants", () => {
  it("refuses to assign the same physical copy twice", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(AUX_RADAR, 0);

    await service.assignEquipment(BELFAST, slot(4), copy!.copyId);

    // The very same copy cannot also go in slot 5.
    const result = await service.evaluateAssignment(BELFAST, slot(5), copy!.copyId);
    expect(result.ok).toBe(false);
    expect(result.reasons.map((r) => r.reason)).toContain("copy-already-assigned");

    await expect(service.assignEquipment(BELFAST, slot(5), copy!.copyId)).rejects.toMatchObject({
      code: "incompatible-assignment",
    });
    expect(storage.doc!.assignments).toHaveLength(1);
  });

  it("refuses to put a second copy into an occupied slot", async () => {
    const service = makeService();
    const [a, b] = await service.addEquipmentCopies(CL_GUN, 0, 2);

    await service.assignEquipment(BELFAST, slot(1), a!.copyId);

    const result = await service.evaluateAssignment(BELFAST, slot(1), b!.copyId);
    expect(result.reasons.map((r) => r.reason)).toContain("slot-already-occupied");
    await expect(service.assignEquipment(BELFAST, slot(1), b!.copyId)).rejects.toBeInstanceOf(
      AccountError,
    );

    expect(storage.doc!.assignments).toHaveLength(1);
    expect(storage.doc!.assignments[0]!.copyId).toBe(a!.copyId);
  });

  it("lets DIFFERENT physical copies of the same equipment occupy different ships/slots", async () => {
    const service = makeService();
    const [a, b] = await service.addEquipmentCopies(AUX_RADAR, 3, 2);

    await service.assignEquipment(BELFAST, slot(4), a!.copyId);
    await service.assignEquipment(BREMERTON, slot(4), b!.copyId);

    expect(storage.doc!.assignments).toHaveLength(2);
    const bel = await service.shipLoadout(BELFAST);
    const bre = await service.shipLoadout(BREMERTON);
    expect(bel.slots[3]!.copy!.copyId).toBe(a!.copyId);
    expect(bre.slots[3]!.copy!.copyId).toBe(b!.copyId);
    expect(a!.copyId).not.toBe(b!.copyId);
  });
});

describe("compatibility rejections", () => {
  it("rejects an equipment type the slot does not accept", async () => {
    const service = makeService();
    const [bb] = await service.addEquipmentCopies(BB_GUN, 0);

    // Belfast slot 1 accepts cl_gun only.
    const result = await service.evaluateAssignment(BELFAST, slot(1), bb!.copyId);
    expect(result.ok).toBe(false);
    expect(result.reasons.map((r) => r.reason)).toContain("equipment-type-not-allowed");
    expect(result.reasons[0]!.detail).toContain("cl_gun");
  });

  it("rejects a hull the equipment does not support", async () => {
    const service = makeService();
    // The type IS allowed (dd_gun in a CA's slot 2) but this gun excludes CA hulls.
    const [dd] = await service.addEquipmentCopies(DD_GUN_NO_CA, 0);
    const result = await service.evaluateAssignment(BREMERTON, slot(2), dd!.copyId);

    expect(result.ok).toBe(false);
    expect(result.reasons.map((r) => r.reason)).toContain("hull-not-compatible");
    expect(result.reasons.map((r) => r.reason)).not.toContain("equipment-type-not-allowed");
    expect(result.placement).toBeNull();
  });

  it("rejects an auxiliary restricted to another hull", async () => {
    const service = makeService();
    // Ship Maintenance Facility is AR-hull only; Belfast is a CL.
    const [aux] = await service.addEquipmentCopies(AUX_AR_ONLY, 0);
    const result = await service.evaluateAssignment(BELFAST, slot(4), aux!.copyId);

    expect(result.ok).toBe(false);
    expect(result.reasons.map((r) => r.reason)).toContain("hull-not-compatible");
  });

  it("rejects a ship that is not in the Dock", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);

    // Ayanami is a real ship, but not in this Dock.
    const result = await service.evaluateAssignment(AYANAMI, slot(1), copy!.copyId);
    expect(result.reasons.map((r) => r.reason)).toContain("ship-not-in-dock");
    await expect(service.assignEquipment(AYANAMI, slot(1), copy!.copyId)).rejects.toBeInstanceOf(
      AccountError,
    );
  });

  it("rejects unknown ship, slot, copy and equipment safely", async () => {
    const service = makeService();

    const noShip = await service.evaluateAssignment("99999999", slot(1), "nope");
    expect(noShip.reasons.map((r) => r.reason)).toEqual(["ship-not-found"]);

    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);
    const noSlot = await service.evaluateAssignment(BELFAST, "slot-99", copy!.copyId);
    expect(noSlot.reasons.map((r) => r.reason)).toContain("slot-not-found");

    const noCopy = await service.evaluateAssignment(BELFAST, slot(1), "no-such-copy");
    expect(noCopy.reasons.map((r) => r.reason)).toContain("copy-not-found");

    expect(storage.doc!.assignments).toHaveLength(0);
  });
});

describe("candidates for a slot", () => {
  it("excludes copies assigned elsewhere and lists incompatible ones with reasons", async () => {
    const service = makeService();
    const [a, b] = await service.addEquipmentCopies(AUX_RADAR, 3, 2);
    const [bb] = await service.addEquipmentCopies(BB_GUN, 0); // wrong type for aux slot

    await service.assignEquipment(BELFAST, slot(4), a!.copyId);

    const candidates = await service.candidatesForSlot(BELFAST, slot(5));

    // b is still free and compatible; a is equipped elsewhere; bb is incompatible.
    expect(candidates.compatible.map((c) => c.copyId)).toEqual([b!.copyId]);
    expect(candidates.assignedElsewhere.map((c) => c.copyId)).toEqual([a!.copyId]);
    expect(candidates.incompatible.map((i) => i.copy.copyId)).toContain(bb!.copyId);

    const reasons = candidates.incompatible
      .find((i) => i.copy.copyId === bb!.copyId)!
      .result.reasons.map((r) => r.reason);
    expect(reasons).toContain("equipment-type-not-allowed");
  });
});

describe("unassigning and deletion", () => {
  it("unassigning one slot leaves every other assignment untouched", async () => {
    const service = makeService();
    const [gun] = await service.addEquipmentCopies(CL_GUN, 0);
    const [torp] = await service.addEquipmentCopies(TORPEDO, 0);
    const [aa] = await service.addEquipmentCopies(AA_GUN, 0);

    await service.assignEquipment(BELFAST, slot(1), gun!.copyId);
    await service.assignEquipment(BELFAST, slot(2), torp!.copyId);
    await service.assignEquipment(BELFAST, slot(3), aa!.copyId);

    await service.unassignSlot(BELFAST, slot(2));

    const loadout = await service.shipLoadout(BELFAST);
    expect(loadout.slots[0]!.copy!.copyId).toBe(gun!.copyId);
    expect(loadout.slots[1]!.copy).toBeNull(); // only this one gone
    expect(loadout.slots[2]!.copy!.copyId).toBe(aa!.copyId);
    expect(storage.doc!.assignments).toHaveLength(2);
  });

  it("rejects unassigning an empty slot", async () => {
    const service = makeService();
    await expect(service.unassignSlot(BELFAST, slot(1))).rejects.toMatchObject({
      code: "assignment-not-found",
    });
  });

  it("refuses to delete an EQUIPPED copy until it is unassigned", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);
    await service.assignEquipment(BELFAST, slot(1), copy!.copyId);

    await expect(service.removeEquipmentCopy(copy!.copyId)).rejects.toMatchObject({
      code: "copy-is-equipped",
    });
    expect(storage.doc!.equipment).toHaveLength(1); // still there

    // Unequip, then delete succeeds.
    await service.unassignSlot(BELFAST, slot(1));
    await service.removeEquipmentCopy(copy!.copyId);
    expect(storage.doc!.equipment).toHaveLength(0);
    expect(storage.doc!.assignments).toHaveLength(0);
  });

  it("allows editing the enhancement of an assigned copy", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(TORPEDO, 0);
    await service.assignEquipment(BELFAST, slot(2), copy!.copyId);

    const updated = await service.updateEquipmentCopy(copy!.copyId, 7);
    expect(updated.enhancement).toBe(7);

    // Still equipped, in the same slot.
    const loadout = await service.shipLoadout(BELFAST);
    expect(loadout.slots[1]!.copy!.enhancement).toBe(7);
    expect(storage.doc!.assignments).toHaveLength(1);
  });

  it("reports where an exact copy is equipped", async () => {
    const service = makeService();
    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);
    expect(await service.isCopyEquipped(copy!.copyId)).toBe(false);

    await service.assignEquipment(BELFAST, slot(1), copy!.copyId);
    expect(await service.isCopyEquipped(copy!.copyId)).toBe(true);
    const where = await service.assignmentForCopy(copy!.copyId);
    expect(where).toMatchObject({ shipId: BELFAST, slotId: "slot-1" });
  });
});

describe("unresolved and backward compatibility", () => {
  it("preserves a stored assignment that no longer resolves", async () => {
    // A copy that no longer exists, and a slot that does not exist.
    storage.doc = {
      ...storage.doc!,
      assignments: [
        {
          copyId: "ghost-copy",
          shipId: BELFAST,
          slotId: "slot-1",
          assignedAt: "2026-07-01T00:00:00.000Z",
          updatedAt: "2026-07-01T00:00:00.000Z",
        },
        {
          copyId: "ghost-copy-2",
          shipId: BELFAST,
          slotId: "slot-99",
          assignedAt: "2026-07-01T00:00:00.000Z",
          updatedAt: "2026-07-01T00:00:00.000Z",
        },
      ],
    };

    const service = makeService();
    const loadout = await service.shipLoadout(BELFAST);

    // Preserved, surfaced as unresolved — never deleted or silently repaired.
    expect(loadout.unresolved).toHaveLength(2);
    expect(loadout.unresolved[0]!.problems).toContain("copy-not-found");
    expect(loadout.unresolved[1]!.problems).toContain("slot-not-found");
    expect(storage.doc!.assignments).toHaveLength(2);
    expect(await service.listAssignments()).toHaveLength(2);
  });

  it("still rejects NEW invalid assignments even when unresolved ones exist", async () => {
    storage.doc = {
      ...storage.doc!,
      assignments: [
        {
          copyId: "ghost",
          shipId: BELFAST,
          slotId: "slot-9",
          assignedAt: "2026-07-01T00:00:00.000Z",
          updatedAt: "2026-07-01T00:00:00.000Z",
        },
      ],
    };
    const service = makeService();
    await expect(service.assignEquipment(BELFAST, slot(1), "nope")).rejects.toBeInstanceOf(
      AccountError,
    );
  });

  it("loads an old account file with no `assignments` key", async () => {
    const { AccountDocument } = await import("../../src/account/schemas.ts");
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
      equipment: [
        {
          copyId: "c1",
          equipmentId: CL_GUN,
          enhancement: 3,
          addedAt: "2026-07-01T10:00:00.000Z",
          updatedAt: "2026-07-01T10:00:00.000Z",
        },
      ],
    };

    const parsed = AccountDocument.parse(legacy);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.ships).toHaveLength(1);
    expect(parsed.equipment).toHaveLength(1); // inventory untouched
    expect(parsed.assignments).toEqual([]); // defaulted, not rejected
  });

  it("leaves ship progression and inventory behaviour unchanged", async () => {
    const service = makeService();
    const shipsBefore = structuredClone(storage.doc!.ships);
    const [copy] = await service.addEquipmentCopies(CL_GUN, 0);

    await service.assignEquipment(BELFAST, slot(1), copy!.copyId);
    await service.unassignSlot(BELFAST, slot(1));

    expect(storage.doc!.ships).toEqual(shipsBefore);
    expect(storage.doc!.equipment).toHaveLength(1);
    expect(storage.doc!.equipment[0]!.copyId).toBe(copy!.copyId);
  });
});
