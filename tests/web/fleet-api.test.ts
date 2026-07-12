import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountApi, statusForError } from "../../src/web-api/handlers.ts";
import {
  ApiEquipmentDetailResponse,
  ApiFleetCandidates,
  ApiFleetDetailResponse,
  ApiFleetListResponse,
  ApiShipLoadoutResponse,
} from "../../src/web-api/schemas.ts";
import { AccountError } from "../../src/account/errors.ts";
import { AccountDocument } from "../../src/account/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ACCOUNT_PATH_ENV_VAR = "AZUR_LANE_ACCOUNT_PATH";

const BELFAST = "20212"; // CL -> vanguard
const AYANAMI = "30105"; // DD -> vanguard
const WARSPITE = "20502"; // BB -> main
const ENTERPRISE = "10706"; // CV -> main
const U81 = "40801"; // SS -> submarine
const HOOD = "20501"; // BC -> main, deliberately NOT in the Dock
const CL_GUN = "12000";

const MAIN_1 = "main-wing-1";
const FLAGSHIP = "main-flagship";
const VAN_1 = "vanguard-lead";
const VAN_2 = "vanguard-middle";

let dir: string;
let accountPath: string;
let previousEnv: string | undefined;

// Temporary account path only. The real .local/account.json is never touched.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-fleet-"));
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

async function seedDock(): Promise<void> {
  for (const [id, level] of [
    [BELFAST, 100],
    [AYANAMI, 90],
    [WARSPITE, 110],
    [ENTERPRISE, 120],
    [U81, 60],
  ] as const) {
    await api().saveProgress(id, { level, skills: [], observedAt: "2026-07-12" });
  }
}

const createFleet = async (name?: string): Promise<string> =>
  ApiFleetDetailResponse.parse((await api().createFleet(name === undefined ? {} : { name })).body)
    .fleet.fleetId;

const detail = async (fleetId: string) =>
  ApiFleetDetailResponse.parse((await api().fleetDetail(fleetId)).body).fleet;

const list = async () => ApiFleetListResponse.parse((await api().listFleets()).body).fleets;

const candidates = async (fleetId: string, positionId: string) =>
  ApiFleetCandidates.parse((await api().fleetCandidates(fleetId, positionId)).body);

const storedDoc = async (): Promise<AccountDocument> =>
  AccountDocument.parse(JSON.parse(await readFile(accountPath, "utf8")));

/** Add one physical copy and equip it, so a ship has a non-zero loadout count. */
async function equipOneCopy(shipId: string): Promise<string> {
  await api().addEquipmentCopies(CL_GUN, { enhancement: 3 });
  const copies = ApiEquipmentDetailResponse.parse(
    (await api().equipmentDetail(CL_GUN)).body,
  ).equipment.copies;
  const copyId = copies[0]!.copyId;
  await api().assignEquipment(shipId, "slot-1", { copyId });
  return copyId;
}

describe("fleet CRUD through the API", () => {
  it("returns an empty list when no account exists yet", async () => {
    expect(await list()).toEqual([]);
  });

  it("creates fleets with default incrementing names and unique ids", async () => {
    await seedDock();
    const a = await createFleet();
    const b = await createFleet();

    const fleets = await list();
    expect(fleets.map((f) => f.name)).toEqual(["Fleet 1", "Fleet 2"]);
    expect(a).not.toBe(b);
    expect(fleets.every((f) => f.status.status === "empty")).toBe(true);
  });

  it("trims a supplied name and rejects an empty or oversized one", async () => {
    const id = await createFleet("  Main Push  ");
    expect((await detail(id)).name).toBe("Main Push");

    await expect(api().renameFleet(id, { name: "   " })).rejects.toMatchObject({
      code: "invalid-fleet-name",
    });
    await expect(api().renameFleet(id, { name: "z".repeat(61) })).rejects.toMatchObject({
      code: "invalid-fleet-name",
    });
  });

  it("renames only the name", async () => {
    await seedDock();
    const id = await createFleet("Before");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });

    const renamed = ApiFleetDetailResponse.parse(
      (await api().renameFleet(id, { name: "After" })).body,
    ).fleet;
    expect(renamed.name).toBe("After");
    expect(renamed.fleetId).toBe(id);
    expect(renamed.slots.find((s) => s.position.positionId === VAN_1)!.ship!.shipId).toBe(BELFAST);
  });

  it("deletes only the selected fleet", async () => {
    await seedDock();
    const a = await createFleet("A");
    const b = await createFleet("B");
    await api().assignShipToPosition(b, VAN_1, { shipId: BELFAST });

    await api().deleteFleet(a);
    const fleets = await list();
    expect(fleets.map((f) => f.fleetId)).toEqual([b]);
    expect((await detail(b)).slots.find((s) => s.position.positionId === VAN_1)!.ship!.shipId).toBe(
      BELFAST,
    );
    await expect(api().fleetDetail(a)).rejects.toMatchObject({ code: "fleet-not-found" });
  });

  it("404s for a fleet that does not exist", async () => {
    await seedDock();
    await expect(api().fleetDetail("nope")).rejects.toMatchObject({ code: "fleet-not-found" });
    expect(statusForError("fleet-not-found")).toBe(404);
  });
});

describe("fleet detail", () => {
  it("returns all six canonical positions in order, with labels", async () => {
    const id = await createFleet("A");
    const d = await detail(id);

    expect(d.slots).toHaveLength(6);
    expect(d.slots.map((s) => s.position.positionId)).toEqual([
      MAIN_1,
      FLAGSHIP,
      "main-wing-2",
      VAN_1,
      VAN_2,
      "vanguard-rear",
    ]);
    expect(d.slots.map((s) => s.position.order)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(d.slots.filter((s) => s.position.isFlagship)).toHaveLength(1);
    // Labels are derived, not stored.
    expect(d.slots[1]!.position.label).toContain("Flagship");
    expect(d.slots.every((s) => s.ship === null)).toBe(true);
  });

  it("resolves the assigned member's live level, hull, side and loadout count", async () => {
    await seedDock();
    await equipOneCopy(BELFAST);

    const id = await createFleet("A");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });

    const slot = (await detail(id)).slots.find((s) => s.position.positionId === VAN_1)!;
    expect(slot.ship).not.toBeNull();
    expect(slot.ship!.shipId).toBe(BELFAST);
    expect(slot.ship!.name).toBe("Belfast");
    expect(slot.ship!.level).toBe(100);
    expect(slot.ship!.inDock).toBe(true);
    expect(slot.ship!.formationSide).toBe("vanguard");
    expect(slot.ship!.hull).toBeTruthy();
    expect(slot.ship!.equippedCount).toBe(1);
  });

  it("reports structural status without any subjective wording", async () => {
    await seedDock();
    const id = await createFleet("A");

    expect((await detail(id)).status.status).toBe("empty");

    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });
    const partial = (await detail(id)).status;
    expect(partial.status).toBe("incomplete");
    expect(partial.filledPositions).toBe(1);
    expect(partial.emptyPositions).toBe(5);
    expect(partial.vanguardCount).toBe(1);
    expect(partial.flagshipPresent).toBe(false);
    expect(partial.complete).toBe(false);
    expect(partial.valid).toBe(true);
  });
});

describe("assignment through the API", () => {
  it("assigns eligible main and vanguard ships", async () => {
    await seedDock();
    const id = await createFleet("A");

    await api().assignShipToPosition(id, FLAGSHIP, { shipId: ENTERPRISE });
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });

    const d = await detail(id);
    expect(d.slots.find((s) => s.position.positionId === FLAGSHIP)!.ship!.shipId).toBe(ENTERPRISE);
    expect(d.slots.find((s) => s.position.positionId === VAN_1)!.ship!.shipId).toBe(BELFAST);
    expect(d.status.flagshipPresent).toBe(true);
    expect(d.status.filledPositions).toBe(2);
  });

  it("rejects a main ship in a vanguard position, and vice versa", async () => {
    await seedDock();
    const id = await createFleet("A");

    await expect(
      api().assignShipToPosition(id, VAN_1, { shipId: WARSPITE }),
    ).rejects.toMatchObject({ code: "vanguard-required" });
    await expect(
      api().assignShipToPosition(id, MAIN_1, { shipId: BELFAST }),
    ).rejects.toMatchObject({ code: "main-fleet-required" });

    expect(statusForError("vanguard-required")).toBe(400);
    expect(statusForError("main-fleet-required")).toBe(400);
    expect((await detail(id)).status.filledPositions).toBe(0);
  });

  it("rejects a submarine from a surface position", async () => {
    await seedDock();
    const id = await createFleet("A");
    await expect(api().assignShipToPosition(id, VAN_1, { shipId: U81 })).rejects.toMatchObject({
      code: "submarine-not-supported",
    });
  });

  it("rejects a ship that is not in the Dock", async () => {
    await seedDock();
    const id = await createFleet("A");
    await expect(api().assignShipToPosition(id, MAIN_1, { shipId: HOOD })).rejects.toMatchObject({
      code: "ship-not-in-dock",
    });
  });

  it("rejects the same ship twice in one fleet, and an occupied position", async () => {
    await seedDock();
    const id = await createFleet("A");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });

    await expect(
      api().assignShipToPosition(id, VAN_2, { shipId: BELFAST }),
    ).rejects.toMatchObject({ code: "ship-already-in-fleet" });
    await expect(
      api().assignShipToPosition(id, VAN_1, { shipId: AYANAMI }),
    ).rejects.toMatchObject({ code: "position-occupied" });

    expect(statusForError("ship-already-in-fleet")).toBe(409);
    expect(statusForError("position-occupied")).toBe(409);
  });

  it("lets the same ship stand in two different fleets", async () => {
    await seedDock();
    const a = await createFleet("A");
    const b = await createFleet("B");

    await api().assignShipToPosition(a, VAN_1, { shipId: BELFAST });
    await api().assignShipToPosition(b, VAN_2, { shipId: BELFAST });

    expect((await detail(a)).slots.find((s) => s.position.positionId === VAN_1)!.ship!.shipId).toBe(
      BELFAST,
    );
    expect((await detail(b)).slots.find((s) => s.position.positionId === VAN_2)!.ship!.shipId).toBe(
      BELFAST,
    );
  });

  it("removes only the exact position", async () => {
    await seedDock();
    const id = await createFleet("A");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });
    await api().assignShipToPosition(id, VAN_2, { shipId: AYANAMI });

    await api().removeShipFromPosition(id, VAN_1);

    const d = await detail(id);
    expect(d.slots.find((s) => s.position.positionId === VAN_1)!.ship).toBeNull();
    expect(d.slots.find((s) => s.position.positionId === VAN_2)!.ship!.shipId).toBe(AYANAMI);
  });

  it("404s when removing from an empty position", async () => {
    await seedDock();
    const id = await createFleet("A");
    await expect(api().removeShipFromPosition(id, VAN_1)).rejects.toMatchObject({
      code: "position-not-found",
    });
    expect(statusForError("position-not-found")).toBe(404);
  });
});

describe("candidate API", () => {
  it("offers only Dock ships, grouped, with reasons and deterministic order", async () => {
    await seedDock();
    const id = await createFleet("A");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });

    const c = await candidates(id, VAN_2);
    expect(c.position.positionId).toBe(VAN_2);
    expect(c.compatible.map((s) => s.shipId)).toEqual([AYANAMI]);
    expect(c.alreadyUsed.map((s) => s.shipId)).toEqual([BELFAST]);

    const codes = (shipId: string) =>
      c.incompatible.find((i) => i.ship.shipId === shipId)!.reasons.map((r) => r.reason);
    expect(codes(U81)).toContain("submarine-not-supported");
    expect(codes(WARSPITE)).toContain("vanguard-required");

    // Hood is eligible for main positions but is NOT in the Dock — never offered.
    const everyone = [
      ...c.compatible,
      ...c.alreadyUsed,
      ...c.incompatible.map((i) => i.ship),
    ].map((s) => s.shipId);
    expect(everyone).not.toContain(HOOD);
    expect(everyone).toHaveLength(5); // exactly the Dock
  });

  it("orders compatible candidates by level descending", async () => {
    await seedDock();
    const id = await createFleet("A");
    const c = await candidates(id, MAIN_1);
    // Enterprise 120, Warspite 110.
    expect(c.compatible.map((s) => s.shipId)).toEqual([ENTERPRISE, WARSPITE]);
    expect(c.compatible.map((s) => s.level)).toEqual([120, 110]);
  });
});

describe("safety and boundaries", () => {
  it("rejects malformed request bodies", async () => {
    await seedDock();
    const id = await createFleet("A");

    await expect(api().renameFleet(id, {})).rejects.toBeInstanceOf(AccountError);
    await expect(api().renameFleet(id, { name: 42 })).rejects.toBeInstanceOf(AccountError);
    await expect(api().assignShipToPosition(id, VAN_1, {})).rejects.toBeInstanceOf(AccountError);
    await expect(
      api().assignShipToPosition(id, VAN_1, { shipId: "" }),
    ).rejects.toBeInstanceOf(AccountError);
    await expect(api().createFleet({ name: 7 })).rejects.toBeInstanceOf(AccountError);
  });

  it("never leaks a filesystem path in an error message", async () => {
    await seedDock();
    const id = await createFleet("A");
    try {
      await api().assignShipToPosition(id, VAN_1, { shipId: U81 });
      expect.unreachable();
    } catch (err) {
      const message = (err as AccountError).message;
      expect(message).not.toContain(dir);
      expect(message).not.toContain("/");
    }
  });

  it("stores no master or display data in the account file", async () => {
    await seedDock();
    const id = await createFleet("Main Push");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });
    await api().assignShipToPosition(id, FLAGSHIP, { shipId: ENTERPRISE });

    const doc = await storedDoc();
    expect(doc.fleets).toHaveLength(1);
    expect(doc.fleets[0]!.members).toEqual([
      { positionId: FLAGSHIP, shipId: ENTERPRISE },
      { positionId: VAN_1, shipId: BELFAST },
    ]);

    const json = JSON.stringify(doc.fleets);
    for (const leak of ["Belfast", "Enterprise", "Main — Flagship", "Super Rare", "http"]) {
      expect(json, `leaked ${leak}`).not.toContain(leak);
    }
  });

  it("leaves Dock, inventory and loadouts untouched by fleet operations", async () => {
    await seedDock();
    const copyId = await equipOneCopy(BELFAST);

    const before = await storedDoc();

    const id = await createFleet("A");
    await api().assignShipToPosition(id, VAN_1, { shipId: BELFAST });
    await api().removeShipFromPosition(id, VAN_1);
    await api().deleteFleet(id);

    const after = await storedDoc();
    expect(after.ships).toEqual(before.ships);
    expect(after.equipment).toEqual(before.equipment);
    expect(after.assignments).toEqual(before.assignments);
    expect(after.fleets).toEqual([]);

    // The loadout is still intact.
    const loadout = ApiShipLoadoutResponse.parse((await api().shipLoadout(BELFAST)).body).loadout;
    expect(loadout.slots[0]!.equipped!.copyId).toBe(copyId);
  });

  it("persists everything through the shared account file", async () => {
    await seedDock();
    const id = await createFleet("Persisted");
    await api().assignShipToPosition(id, MAIN_1, { shipId: WARSPITE });

    // A brand-new API instance reads the same file.
    const fresh = new AccountApi(projectRoot);
    const d = ApiFleetDetailResponse.parse((await fresh.fleetDetail(id)).body).fleet;
    expect(d.name).toBe("Persisted");
    expect(d.slots.find((s) => s.position.positionId === MAIN_1)!.ship!.shipId).toBe(WARSPITE);
  });
});
