import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountService } from "../../src/account/service.ts";
import { JsonFileAccountStorage } from "../../src/account/json-file-storage.ts";
import { loadMasterData, type MasterData } from "../../src/account/master.ts";
import { AccountError } from "../../src/account/errors.ts";
import type { AccountStorage } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const BELFAST = "20212";
const AYANAMI = "30105"; // asserted against real master data by the guard test below
const BURN_ORDER = "10610";

let master: MasterData;
let dir: string;
let storage: AccountStorage;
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

/** Temp account path — never .local/. */
beforeEach(async () => {
  master = loadMasterData(projectRoot);
  dir = await mkdtemp(join(tmpdir(), "azur-review-"));
  storage = new JsonFileAccountStorage(join(dir, "nested", "account.json"));
  clock = new Date("2026-07-11T10:00:00.000Z");
  idCounter = 0;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const at = (iso: string): Date => new Date(iso);

async function seedTwoShips(service: AccountService): Promise<string> {
  await service.init();
  await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });
  const second = master.searchShips("Ayanami")[0]!.id;
  await service.addShip(second, { level: 90, skills: [], observedAt: clock });
  return second;
}

describe("starting a review session", () => {
  it("starts, persists immediately, and snapshots the current Dock", async () => {
    const service = makeService();
    const second = await seedTwoShips(service);

    clock = at("2026-07-12T08:00:00.000Z");
    const session = await service.startReview();

    expect(session.sessionId).toBeTruthy();
    expect(session.status).toBe("active");
    expect(session.startedAt).toBe("2026-07-12T08:00:00.000Z");
    expect(session.finishedAt).toBeNull();
    expect([...session.snapshotShipIds].sort()).toEqual([BELFAST, second].sort());
    expect(session.reviewed).toEqual([]);

    // Survives process death: it is on disk, not in memory.
    const reloaded = await new AccountService({
      storage: new JsonFileAccountStorage(storage.location),
      master,
      now: () => clock,
      newId: () => "x",
    }).getActiveReview();
    expect(reloaded?.sessionId).toBe(session.sessionId);
  });

  it("refuses a second active session and says how to inspect the first", async () => {
    const service = makeService();
    await seedTwoShips(service);
    const first = await service.startReview();

    await expect(service.startReview()).rejects.toMatchObject({
      code: "review-already-active",
    });
    await expect(service.startReview()).rejects.toThrow(/review status/);

    const sessions = await service.listReviews();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessionId).toBe(first.sessionId);
  });

  it("rejects status and finish when no session is active", async () => {
    const service = makeService();
    await service.init();

    await expect(service.reviewStatus()).rejects.toMatchObject({ code: "no-active-review" });
    await expect(service.finishReview()).rejects.toMatchObject({ code: "no-active-review" });
  });
});

describe("associating operations with the active session", () => {
  it("associates an edit with actual changes and counts it as changed", async () => {
    const service = makeService();
    await seedTwoShips(service);
    const session = await service.startReview();

    clock = at("2026-07-12T09:00:00.000Z");
    const result = await service.updateShip(BELFAST, {
      level: 120,
      skills: [],
      observedAt: clock,
    });

    expect(result.changed).toBe(true);
    expect(result.sessionId).toBe(session.sessionId);

    // The history entry is traceable to the session.
    const entry = (await service.get(BELFAST))!;
    const last = entry.history.at(-1)!;
    expect(last.kind).toBe("updated");
    expect(last.sessionId).toBe(session.sessionId);

    const status = await service.reviewStatus();
    expect(status.reviewedCount).toBe(1);
    expect(status.changedCount).toBe(1);
    expect(status.confirmedCount).toBe(0);
  });

  it("associates an unchanged confirmation and counts it separately", async () => {
    const service = makeService();
    const second = await seedTwoShips(service);
    const session = await service.startReview();

    clock = at("2026-07-12T09:30:00.000Z");
    const confirmed = await service.confirmShip(second, clock);

    const last = confirmed.history.at(-1)!;
    expect(last.kind).toBe("confirmed");
    expect(last.changes).toEqual([]);
    expect(last.sessionId).toBe(session.sessionId);

    const status = await service.reviewStatus();
    expect(status.reviewedCount).toBe(1);
    expect(status.confirmedCount).toBe(1);
    expect(status.changedCount).toBe(0);
  });

  it("keeps changed and confirmed-unchanged counts separate", async () => {
    const service = makeService();
    const second = await seedTwoShips(service);
    await service.startReview();

    await service.updateShip(BELFAST, { level: 120, skills: [], observedAt: clock });
    await service.confirmShip(second, clock);

    const status = await service.reviewStatus();
    expect(status.reviewedCount).toBe(2);
    expect(status.changedCount).toBe(1);
    expect(status.confirmedCount).toBe(1);
    expect(status.complete).toBe(true);
    expect(status.pendingShipIds).toEqual([]);
  });

  it("marks a ship reviewed only once, however many times it is touched", async () => {
    const service = makeService();
    await seedTwoShips(service);
    await service.startReview();

    await service.updateShip(BELFAST, { level: 110, skills: [], observedAt: clock });
    await service.updateShip(BELFAST, { level: 120, skills: [], observedAt: clock });
    await service.confirmShip(BELFAST, clock);

    const status = await service.reviewStatus();
    expect(status.reviewedCount).toBe(1); // not 3
    expect(status.session.reviewed).toHaveLength(1);
    // `changed` wins: the session really did alter this ship.
    expect(status.changedCount).toBe(1);
    expect(status.confirmedCount).toBe(0);
  });

  it("does not mark a ship reviewed on a no-op edit", async () => {
    const service = makeService();
    await seedTwoShips(service);
    await service.startReview();

    const result = await service.updateShip(BELFAST, {
      level: 100, // unchanged
      skills: [],
      observedAt: at("2026-07-20T00:00:00.000Z"),
    });

    expect(result.changed).toBe(false);
    expect(result.sessionId).toBeNull();

    const status = await service.reviewStatus();
    expect(status.reviewedCount).toBe(0);
    expect(status.pendingShipIds).toHaveLength(2);
  });

  it("does not mark a ship reviewed when the operation is rejected", async () => {
    const service = makeService();
    await seedTwoShips(service);
    await service.startReview();

    await expect(
      service.updateShip(BELFAST, {
        level: 100,
        skills: [{ skillId: "4102", level: 3 }], // not Belfast's skill
        observedAt: clock,
      }),
    ).rejects.toBeInstanceOf(AccountError);

    const status = await service.reviewStatus();
    expect(status.reviewedCount).toBe(0);
  });

  it("tracks ships that are still not reviewed", async () => {
    const service = makeService();
    const second = await seedTwoShips(service);
    await service.startReview();

    await service.confirmShip(BELFAST, clock);

    const status = await service.reviewStatus();
    expect(status.snapshotCount).toBe(2);
    expect(status.pendingShipIds).toEqual([second]);
    expect(status.complete).toBe(false);
  });

  it("leaves behaviour unchanged when no session is active", async () => {
    const service = makeService();
    await seedTwoShips(service);

    const result = await service.updateShip(BELFAST, {
      level: 120,
      skills: [{ skillId: BURN_ORDER, level: 4 }],
      observedAt: clock,
    });

    expect(result.changed).toBe(true);
    expect(result.sessionId).toBeNull();
    const last = (await service.get(BELFAST))!.history.at(-1)!;
    expect(last.sessionId).toBeUndefined(); // no session key written at all
    expect(await service.listReviews()).toEqual([]);
  });
});

describe("ships added during a session", () => {
  it("counts a newly added ship as reviewed and changed, without inflating the snapshot", async () => {
    const service = makeService();
    await service.init();
    await service.addShip(BELFAST, { level: 100, skills: [], observedAt: clock });

    const session = await service.startReview();
    expect(session.snapshotShipIds).toEqual([BELFAST]);

    const newcomer = master.searchShips("Ayanami")[0]!.id;
    const result = await service.addShip(newcomer, { level: 1, skills: [], observedAt: clock });
    expect(result.sessionId).toBe(session.sessionId);

    const status = await service.reviewStatus();
    // The snapshot is the checklist and does NOT grow retroactively.
    expect(status.snapshotCount).toBe(1);
    // The new ship is reviewed (adding it records values => changed), and is
    // flagged as added mid-session.
    expect(status.reviewedCount).toBe(1);
    expect(status.changedCount).toBe(1);
    expect(status.addedDuringSessionCount).toBe(1);
    expect(
      status.session.reviewed.find((r) => r.shipId === newcomer)?.addedDuringSession,
    ).toBe(true);

    // Crucially, adding a ship does not review the ones already on the
    // checklist: Belfast is still pending, so the session is not complete.
    expect(status.pendingShipIds).toEqual([BELFAST]);
    expect(status.complete).toBe(false);

    // Reviewing the snapshot ship completes it; the mid-session addition is
    // still counted as reviewed but was never part of the checklist.
    await service.confirmShip(BELFAST, clock);
    const done = await service.reviewStatus();
    expect(done.reviewedCount).toBe(2);
    expect(done.changedCount).toBe(1);
    expect(done.confirmedCount).toBe(1);
    expect(done.addedDuringSessionCount).toBe(1);
    expect(done.pendingShipIds).toEqual([]);
    expect(done.complete).toBe(true);
    expect(done.session.reviewed.find((r) => r.shipId === BELFAST)?.addedDuringSession).toBe(
      false,
    );
  });
});

describe("finishing a session", () => {
  it("finishes a complete session", async () => {
    const service = makeService();
    const second = await seedTwoShips(service);
    await service.startReview();
    await service.updateShip(BELFAST, { level: 120, skills: [], observedAt: clock });
    await service.confirmShip(second, clock);

    clock = at("2026-07-12T12:00:00.000Z");
    const summary = await service.finishReview();

    expect(summary.session.status).toBe("finished");
    expect(summary.session.finishedAt).toBe("2026-07-12T12:00:00.000Z");
    expect(summary.complete).toBe(true);
    expect(summary.pendingShipIds).toEqual([]);
    expect(await service.getActiveReview()).toBeNull();
  });

  it("finishes an incomplete session without modifying unchecked ships", async () => {
    const service = makeService();
    const second = await seedTwoShips(service);
    const before = (await service.get(second))!;

    await service.startReview();
    await service.updateShip(BELFAST, { level: 120, skills: [], observedAt: clock });

    clock = at("2026-07-12T12:00:00.000Z");
    const summary = await service.finishReview();

    // Identifiable as incomplete.
    expect(summary.session.status).toBe("finished");
    expect(summary.complete).toBe(false);
    expect(summary.pendingShipIds).toEqual([second]);

    // The unchecked ship is byte-for-byte untouched: no confirm, no new history.
    const after = (await service.get(second))!;
    expect(after).toEqual(before);
    expect(after.lastConfirmedAt).toBeNull();
    expect(after.history).toHaveLength(1);
  });

  it("allows a new session after finishing, and preserves the completed one", async () => {
    const service = makeService();
    await seedTwoShips(service);
    const first = await service.startReview();
    await service.finishReview();

    clock = at("2026-07-13T08:00:00.000Z");
    const second = await service.startReview();

    const sessions = await service.listReviews();
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.sessionId).toBe(first.sessionId);
    expect(sessions[0]!.status).toBe("finished"); // old session kept, not deleted
    expect(sessions[1]!.sessionId).toBe(second.sessionId);
    expect(sessions[1]!.status).toBe("active");
  });
});

describe("backward compatibility", () => {
  it("loads a pre-review account file that has no `reviews` key", async () => {
    const path = join(dir, "legacy", "account.json");
    await mkdir(dirname(path), { recursive: true });

    // Exactly the shape the previous implementation wrote: no `reviews`, and
    // no `sessionId` on history entries.
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        createdAt: "2026-07-01T10:00:00.000Z",
        ships: [
          {
            recordId: "r1",
            shipId: BELFAST,
            level: 100,
            skills: [{ skillId: BURN_ORDER, level: 5 }],
            addedAt: "2026-07-01T10:00:00.000Z",
            observedAt: "2026-07-01T10:00:00.000Z",
            recordedAt: "2026-07-01T10:00:00.000Z",
            lastConfirmedAt: null,
            history: [
              {
                entryId: "h1",
                kind: "added",
                observedAt: "2026-07-01T10:00:00.000Z",
                recordedAt: "2026-07-01T10:00:00.000Z",
                changes: [{ field: "level", from: null, to: 100 }],
              },
            ],
          },
        ],
      }),
      "utf8",
    );

    const legacy = new JsonFileAccountStorage(path);
    const doc = await legacy.load();

    expect(doc.schemaVersion).toBe(1);
    expect(doc.ships).toHaveLength(1);
    expect(doc.ships[0]!.level).toBe(100);
    expect(doc.reviews).toEqual([]); // defaulted, not rejected

    // And it still works: a session can be started against it.
    const service = new AccountService({
      storage: legacy,
      master,
      now: () => clock,
      newId: () => `id-${++idCounter}`,
    });
    const session = await service.startReview();
    expect(session.snapshotShipIds).toEqual([BELFAST]);

    await service.confirmShip(BELFAST, clock);
    const status = await service.reviewStatus();
    expect(status.confirmedCount).toBe(1);
    expect(status.complete).toBe(true);
  });

  it("still rejects an unsupported future schema version", async () => {
    const path = join(dir, "future", "account.json");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 2,
        createdAt: "2026-07-01T10:00:00.000Z",
        ships: [],
        reviews: [],
      }),
      "utf8",
    );

    const storageV2 = new JsonFileAccountStorage(path);
    await expect(storageV2.load()).rejects.toMatchObject({
      code: "unsupported-schema-version",
    });
  });

  it("does not copy master display data into the account file", async () => {
    const service = makeService();
    await seedTwoShips(service);
    await service.startReview();
    await service.confirmShip(BELFAST, clock);
    await service.finishReview();

    const raw = await readFile(storage.location, "utf8");
    expect(raw).not.toContain("Belfast");
    expect(raw).not.toContain("Ayanami");
    expect(raw).not.toContain("Burn Order");
    expect(raw).not.toContain("super_rare");
    expect(raw).toContain(BELFAST); // canonical id only
  });
});

describe("unused constant guard", () => {
  it("AYANAMI id constant matches master data", () => {
    // Keeps the test file honest: the id is resolved, never assumed.
    expect(master.searchShips("Ayanami")[0]!.id).toBe(AYANAMI);
  });
});
