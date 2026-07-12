import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountApi, statusForError } from "../../src/web-api/handlers.ts";
import {
  ApiEquipmentDetailResponse,
  ApiShipLoadoutResponse,
  ApiSlotCandidates,
} from "../../src/web-api/schemas.ts";
import { AccountError } from "../../src/account/errors.ts";
import { JsonFileAccountStorage } from "../../src/account/json-file-storage.ts";
import { ACCOUNT_PATH_ENV_VAR } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const BELFAST = "20212";
const BREMERTON = "10324";
const AYANAMI = "30105"; // real, but deliberately NOT added to the Dock
const CL_GUN = "12000";
const BB_GUN = "14000";
const AUX_RADAR = "1100";

let dir: string;
let accountPath: string;
let previousEnv: string | undefined;

// Temporary account path only. The real .local/account.json is never touched.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-loadout-"));
  accountPath = join(dir, "account.json");
  previousEnv = process.env[ACCOUNT_PATH_ENV_VAR];
  process.env[ACCOUNT_PATH_ENV_VAR] = accountPath;
});

afterEach(async () => {
  if (previousEnv === undefined) delete process.env[ACCOUNT_PATH_ENV_VAR];
  else process.env[ACCOUNT_PATH_ENV_VAR] = previousEnv;
  await rm(dir, { recursive: true, force: true });
});

const api = (): AccountApi => new AccountApi(projectRoot);

async function seed(): Promise<void> {
  await api().saveProgress(BELFAST, { level: 100, skills: [], observedAt: "2026-07-12" });
  await api().saveProgress(BREMERTON, { level: 90, skills: [], observedAt: "2026-07-12" });
}

async function addCopy(equipmentId: string, enhancement: number): Promise<string> {
  const before = ApiEquipmentDetailResponse.parse(
    (await api().equipmentDetail(equipmentId)).body,
  ).equipment.copies.map((c) => c.copyId);
  const after = ApiEquipmentDetailResponse.parse(
    (await api().addEquipmentCopies(equipmentId, { enhancement })).body,
  ).equipment.copies;
  return after.find((c) => !before.includes(c.copyId))!.copyId;
}

const loadout = async (shipId: string) =>
  ApiShipLoadoutResponse.parse((await api().shipLoadout(shipId)).body).loadout;

describe("ship loadout API", () => {
  it("returns the ship's real ordered slots with resolved master display data", async () => {
    await seed();
    const l = await loadout(BELFAST);

    expect(l.shipName).toBe("Belfast");
    expect(l.hull).toBe("CL");
    expect(l.inDock).toBe(true);
    expect(l.slots).toHaveLength(5);
    expect(l.slots.map((s) => s.slot.position)).toEqual([1, 2, 3, 4, 5]);
    expect(l.slots.map((s) => s.slot.slotId)).toEqual([
      "slot-1",
      "slot-2",
      "slot-3",
      "slot-4",
      "slot-5",
    ]);

    // Labels are DERIVED from canonical type codes, not stored strings.
    expect(l.slots[0]!.slot.label).toBe("CL Gun");
    expect(l.slots[1]!.slot.label).toBe("Torpedo");
    expect(l.slots[3]!.slot.role).toBe("auxiliary");
    expect(l.slots.every((s) => s.equipped === null)).toBe(true);
    expect(l.unresolved).toEqual([]);
  });

  it("reports a ship that is not in the Dock, with its real slots still resolved", async () => {
    await seed();
    const l = await loadout(AYANAMI);
    expect(l.inDock).toBe(false);
    expect(l.slots).toHaveLength(5);
    expect(l.slots[0]!.slot.label).toBe("DD Gun");
  });

  it("404s for a ship that is not in master data", async () => {
    await expect(api().shipLoadout("99999999")).rejects.toMatchObject({ code: "ship-not-found" });
  });
});

describe("assign and unassign through the API", () => {
  it("assigns a compatible copy and shows it in the loadout", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 3);

    const after = ApiShipLoadoutResponse.parse(
      (await api().assignEquipment(BELFAST, "slot-1", { copyId })).body,
    ).loadout;

    const s1 = after.slots[0]!;
    expect(s1.equipped).not.toBeNull();
    expect(s1.equipped!.copyId).toBe(copyId);
    expect(s1.equipped!.name).toBe("Twin 152mm Main Gun");
    expect(s1.equipped!.enhancement).toBe(3);
    expect(s1.equipped!.type).toBe("CL Gun");
    expect(after.slots[1]!.equipped).toBeNull();

    // Persisted through the shared account file.
    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.assignments).toHaveLength(1);
    expect(doc.assignments[0]).toMatchObject({ copyId, shipId: BELFAST, slotId: "slot-1" });
  });

  it("reports where an owned copy is equipped, in equipment detail", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 0);

    let detail = ApiEquipmentDetailResponse.parse(
      (await api().equipmentDetail(CL_GUN)).body,
    ).equipment;
    expect(detail.copies[0]!.assignment).toBeNull(); // unassigned

    await api().assignEquipment(BELFAST, "slot-1", { copyId });

    detail = ApiEquipmentDetailResponse.parse((await api().equipmentDetail(CL_GUN)).body).equipment;
    const copy = detail.copies.find((c) => c.copyId === copyId)!;
    expect(copy.assignment).toMatchObject({
      shipId: BELFAST,
      slotId: "slot-1",
      shipName: "Belfast",
      slotLabel: "CL Gun",
      slotPosition: 1,
    });
  });

  it("rejects assigning the same physical copy twice", async () => {
    await seed();
    const copyId = await addCopy(AUX_RADAR, 0);
    await api().assignEquipment(BELFAST, "slot-4", { copyId });

    await expect(
      api().assignEquipment(BELFAST, "slot-5", { copyId }),
    ).rejects.toMatchObject({ code: "incompatible-assignment" });
    await expect(api().assignEquipment(BREMERTON, "slot-4", { copyId })).rejects.toThrow(
      /already equipped elsewhere/i,
    );

    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.assignments).toHaveLength(1);
  });

  it("rejects a second copy in an occupied slot", async () => {
    await seed();
    const a = await addCopy(CL_GUN, 0);
    const b = await addCopy(CL_GUN, 1);
    await api().assignEquipment(BELFAST, "slot-1", { copyId: a });

    await expect(api().assignEquipment(BELFAST, "slot-1", { copyId: b })).rejects.toThrow(
      /already holds an item/i,
    );
  });

  it("rejects an incompatible equipment type with a clear reason", async () => {
    await seed();
    const bb = await addCopy(BB_GUN, 0);

    await expect(api().assignEquipment(BELFAST, "slot-1", { copyId: bb })).rejects.toThrow(
      /accepts cl_gun/i,
    );
    expect(statusForError("incompatible-assignment")).toBe(400);
  });

  it("rejects equipping a ship that is not in the Dock", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 0);
    // Ayanami is real but not in the Dock; its slot 1 takes dd_gun anyway.
    await expect(api().assignEquipment(AYANAMI, "slot-1", { copyId })).rejects.toBeInstanceOf(
      AccountError,
    );
  });

  it("unassigns only that slot", async () => {
    await seed();
    const gun = await addCopy(CL_GUN, 0);
    const aux = await addCopy(AUX_RADAR, 0);
    await api().assignEquipment(BELFAST, "slot-1", { copyId: gun });
    await api().assignEquipment(BELFAST, "slot-4", { copyId: aux });

    const after = ApiShipLoadoutResponse.parse(
      (await api().unassignSlot(BELFAST, "slot-1")).body,
    ).loadout;

    expect(after.slots[0]!.equipped).toBeNull();
    expect(after.slots[3]!.equipped!.copyId).toBe(aux); // untouched

    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.assignments).toHaveLength(1);
    expect(doc.assignments[0]!.copyId).toBe(aux);
  });

  it("404s when unassigning an empty slot", async () => {
    await seed();
    await expect(api().unassignSlot(BELFAST, "slot-1")).rejects.toMatchObject({
      code: "assignment-not-found",
    });
    expect(statusForError("assignment-not-found")).toBe(404);
  });
});

describe("candidate picker API", () => {
  it("splits owned copies into compatible, elsewhere and incompatible with reasons", async () => {
    await seed();
    const a = await addCopy(AUX_RADAR, 0);
    const b = await addCopy(AUX_RADAR, 3);
    const bb = await addCopy(BB_GUN, 0);
    await api().assignEquipment(BELFAST, "slot-4", { copyId: a });

    const c = ApiSlotCandidates.parse((await api().slotCandidates(BELFAST, "slot-5")).body);

    expect(c.slot.slotId).toBe("slot-5");
    expect(c.compatible.map((x) => x.copyId)).toEqual([b]);
    expect(c.compatible[0]!.name).toBe("Air Radar"); // master display resolved
    expect(c.assignedElsewhere.map((x) => x.copyId)).toEqual([a]);

    const bad = c.incompatible.find((x) => x.copy.copyId === bb)!;
    expect(bad.reasons.map((r) => r.reason)).toContain("equipment-type-not-allowed");
    expect(bad.reasons[0]!.detail).toBeTruthy();
  });

  it("returns empty lists when no account exists yet", async () => {
    const c = ApiSlotCandidates.parse((await api().slotCandidates(BELFAST, "slot-1")).body);
    expect(c.compatible).toEqual([]);
    expect(c.assignedElsewhere).toEqual([]);
    expect(c.incompatible).toEqual([]);
  });
});

describe("deletion and enhancement while equipped", () => {
  it("refuses to delete an equipped copy, then allows it after unassigning", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 0);
    await api().assignEquipment(BELFAST, "slot-1", { copyId });

    await expect(api().removeEquipmentCopy(copyId)).rejects.toMatchObject({
      code: "copy-is-equipped",
    });
    expect(statusForError("copy-is-equipped")).toBe(409);

    await api().unassignSlot(BELFAST, "slot-1");
    const detail = ApiEquipmentDetailResponse.parse(
      (await api().removeEquipmentCopy(copyId)).body,
    ).equipment;
    expect(detail.copies).toHaveLength(0);
  });

  it("allows editing enhancement while the copy is equipped", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 0);
    await api().assignEquipment(BELFAST, "slot-1", { copyId });

    const detail = ApiEquipmentDetailResponse.parse(
      (await api().updateEquipmentCopy(copyId, { enhancement: 3 })).body,
    ).equipment;

    const copy = detail.copies.find((c) => c.copyId === copyId)!;
    expect(copy.enhancement).toBe(3);
    expect(copy.assignment).toMatchObject({ shipId: BELFAST, slotId: "slot-1" });

    const l = await loadout(BELFAST);
    expect(l.slots[0]!.equipped!.enhancement).toBe(3);
  });
});

describe("safety and boundaries", () => {
  it("rejects malformed assignment bodies", async () => {
    await seed();
    await expect(api().assignEquipment(BELFAST, "slot-1", {})).rejects.toBeInstanceOf(AccountError);
    await expect(api().assignEquipment(BELFAST, "slot-1", null)).rejects.toBeInstanceOf(
      AccountError,
    );
    await expect(
      api().assignEquipment(BELFAST, "slot-1", { copyId: 42 }),
    ).rejects.toBeInstanceOf(AccountError);
  });

  it("stores no master display data in the account file", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 0);
    await api().assignEquipment(BELFAST, "slot-1", { copyId });

    const raw = await readFile(accountPath, "utf8");
    for (const banned of ["Belfast", "Twin 152mm", "CL Gun", "cl_gun", "githubusercontent"]) {
      expect(raw).not.toContain(banned);
    }
    expect(raw).toContain(`"${BELFAST}"`); // canonical ids only
    expect(raw).toContain(`"slot-1"`);
  });

  it("leaves ship progression and inventory untouched", async () => {
    await seed();
    const copyId = await addCopy(CL_GUN, 0);
    await api().assignEquipment(BELFAST, "slot-1", { copyId });

    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.ships).toHaveLength(2);
    expect(doc.ships.find((s) => s.shipId === BELFAST)!.level).toBe(100);
    expect(doc.equipment).toHaveLength(1);
    expect(doc.assignments).toHaveLength(1);
  });
});
