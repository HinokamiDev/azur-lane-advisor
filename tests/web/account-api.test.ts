import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountApi, clientMessage, statusForError } from "../../src/web-api/handlers.ts";
import {
  ApiAccountStatus,
  ApiShipDetail,
  ApiProgressResponse,
  ApiConfirmResponse,
} from "../../src/web-api/schemas.ts";
import { AccountError } from "../../src/account/errors.ts";
import { JsonFileAccountStorage } from "../../src/account/json-file-storage.ts";
import { ACCOUNT_PATH_ENV_VAR } from "../../src/account/storage.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const BELFAST = "20212";
const BURN_ORDER = "10610"; // Belfast skill, maxLevel 10
const AOA_II = "29102"; // Belfast skill, maxLevel 1
const NOT_BELFAST_SKILL = "4102"; // a real skill, but not Belfast's

let dir: string;
let accountPath: string;
let previousEnv: string | undefined;

// Every test drives the API against a THROWAWAY account file, never .local/.
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-api-"));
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

const today = "2026-07-11";

describe("account status", () => {
  it("reports an uninitialized account as a normal 200, not a failure", async () => {
    expect(existsSync(accountPath)).toBe(false);

    const res = await api().accountStatus();
    expect(res.status).toBe(200);

    const body = ApiAccountStatus.parse(res.body);
    expect(body.exists).toBe(false);
    expect(body.shipCount).toBe(0);
    expect(body.ships).toEqual([]);

    // Reading status must not create the file.
    expect(existsSync(accountPath)).toBe(false);
  });

  it("summarises canonical identity and personal values, copying no master data", async () => {
    await api().saveProgress(BELFAST, { level: 100, skills: [], observedAt: today });

    const body = ApiAccountStatus.parse((await api().accountStatus()).body);
    expect(body.exists).toBe(true);
    expect(body.shipCount).toBe(1);
    expect(body.ships[0]!.shipId).toBe(BELFAST);
    expect(body.ships[0]!.level).toBe(100);

    // No master display data leaks into the summary.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("Belfast");
    expect(raw).not.toContain("super_rare");
    expect(raw).not.toContain("Burn Order");
  });
});

describe("ship detail", () => {
  it("resolves skill names and maximum levels from master data", async () => {
    const detail = ApiShipDetail.parse((await api().shipDetail(BELFAST)).body);

    expect(detail.id).toBe(BELFAST);
    expect(detail.name).toBe("Belfast");
    expect(detail.faction).toBe("Royal Navy");
    expect(detail.hull).toBe("CL");
    expect(detail.rarity).toBe("Super Rare");
    expect(detail.dock).toBeNull(); // not owned yet

    const burn = detail.skills.find((s) => s.id === BURN_ORDER)!;
    expect(burn.name).toBe("Burn Order");
    expect(burn.maxLevel).toBe(10);
    expect(burn.savedLevel).toBeNull();

    const aoa = detail.skills.find((s) => s.id === AOA_II)!;
    expect(aoa.maxLevel).toBe(1); // the real master maximum
  });

  it("includes ordered skill-icon references", async () => {
    const detail = ApiShipDetail.parse((await api().shipDetail(BELFAST)).body);
    const burn = detail.skills.find((s) => s.id === BURN_ORDER)!;

    expect(burn.icons.length).toBeGreaterThanOrEqual(1);
    expect(burn.icons[0]).toContain(`/skill/${BURN_ORDER}.png`);
    expect(burn.icons.every((u) => u.startsWith("https://"))).toBe(true);

    // Ship portrait candidates keep thumbnails-before-paintings order.
    expect(detail.thumbnails.length).toBeGreaterThan(0);
    expect(detail.paintings.length).toBeGreaterThan(0);
  });

  it("404s for a ship that is not in master data", async () => {
    await expect(api().shipDetail("99999999")).rejects.toMatchObject({ code: "ship-not-found" });
    expect(statusForError("ship-not-found")).toBe(404);
  });
});

describe("first web save", () => {
  it("initializes the account and adds the ship — no CLI needed first", async () => {
    expect(existsSync(accountPath)).toBe(false);

    const res = await api().saveProgress(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: today,
    });

    const body = ApiProgressResponse.parse(res.body);
    expect(body.outcome).toBe("added");
    expect(existsSync(accountPath)).toBe(true);

    expect(body.ship.dock).not.toBeNull();
    expect(body.ship.dock!.level).toBe(100);
    expect(body.ship.dock!.skills).toEqual([{ skillId: BURN_ORDER, level: 5 }]);
    expect(body.ship.dock!.history[0]!.kind).toBe("added");

    // Persisted through the real AccountService / storage — the file is a valid
    // account document, and it stores canonical ids only.
    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.schemaVersion).toBe(1);
    expect(doc.ships[0]!.shipId).toBe(BELFAST);
    expect(JSON.stringify(doc)).not.toContain("Belfast");
  });

  it("observation date is stored as a UTC instant by the domain", async () => {
    const res = await api().saveProgress(BELFAST, { level: 1, skills: [], observedAt: "2026-07-01" });
    const body = ApiProgressResponse.parse(res.body);
    expect(body.ship.dock!.observedAt).toBe("2026-07-01T00:00:00.000Z");
  });
});

describe("updating", () => {
  beforeEach(async () => {
    await api().saveProgress(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: today,
    });
  });

  it("updates level and valid skill levels", async () => {
    const body = ApiProgressResponse.parse(
      (
        await api().saveProgress(BELFAST, {
          level: 120,
          skills: [
            { skillId: BURN_ORDER, level: 10 },
            { skillId: AOA_II, level: 1 },
          ],
          observedAt: today,
        })
      ).body,
    );

    expect(body.outcome).toBe("updated");
    expect(body.ship.dock!.level).toBe(120);
    expect(body.changes.map((c) => c.label)).toContain("Level");
    expect(body.changes.map((c) => c.label)).toContain("Burn Order");

    // Skill savedLevel is projected back onto the master skill list.
    expect(body.ship.skills.find((s) => s.id === BURN_ORDER)!.savedLevel).toBe(10);
  });

  it("rejects a skill that does not belong to the ship", async () => {
    await expect(
      api().saveProgress(BELFAST, {
        level: 100,
        skills: [{ skillId: NOT_BELFAST_SKILL, level: 3 }],
        observedAt: today,
      }),
    ).rejects.toMatchObject({ code: "skill-not-on-ship" });
    expect(statusForError("skill-not-on-ship")).toBe(400);
  });

  it("rejects a skill level above the real master maximum", async () => {
    await expect(
      api().saveProgress(BELFAST, {
        level: 100,
        skills: [{ skillId: AOA_II, level: 10 }], // max is 1
        observedAt: today,
      }),
    ).rejects.toMatchObject({ code: "invalid-level" });
  });

  it("rejects a non-positive ship level", async () => {
    await expect(
      api().saveProgress(BELFAST, { level: -5, skills: [], observedAt: today }),
    ).rejects.toBeInstanceOf(AccountError);
  });

  it("does not fabricate an update when nothing changed", async () => {
    const before = await readFile(accountPath, "utf8");

    const body = ApiProgressResponse.parse(
      (
        await api().saveProgress(BELFAST, {
          level: 100,
          skills: [{ skillId: BURN_ORDER, level: 5 }],
          observedAt: "2026-08-01",
        })
      ).body,
    );

    expect(body.outcome).toBe("unchanged");
    expect(body.changes).toEqual([]);
    // Nothing was written at all.
    expect(await readFile(accountPath, "utf8")).toBe(before);
    expect(body.ship.dock!.history).toHaveLength(1); // still just "added"
  });
});

describe("confirm unchanged", () => {
  it("creates a confirmation history entry, not a fake change", async () => {
    await api().saveProgress(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: today,
    });

    const body = ApiConfirmResponse.parse((await api().confirm(BELFAST, { observedAt: today })).body);
    const dock = body.ship.dock!;

    // Values untouched.
    expect(dock.level).toBe(100);
    expect(dock.skills).toEqual([{ skillId: BURN_ORDER, level: 5 }]);

    // History (newest first) records a confirmation with NO changes.
    expect(dock.history[0]!.kind).toBe("confirmed");
    expect(dock.history[0]!.changes).toEqual([]);
    expect(dock.lastConfirmedAt).not.toBeNull();
  });

  it("404s when the ship is not in the Dock", async () => {
    await expect(api().confirm(BELFAST, { observedAt: today })).rejects.toMatchObject({
      code: "ship-not-in-dock",
    });
  });
});

describe("request-body validation and safe errors", () => {
  it("rejects a malformed request body", async () => {
    await expect(api().saveProgress(BELFAST, { level: "one hundred" })).rejects.toBeInstanceOf(
      AccountError,
    );
    await expect(api().saveProgress(BELFAST, null)).rejects.toBeInstanceOf(AccountError);
    await expect(api().confirm(BELFAST, { observedAt: 42 })).rejects.toBeInstanceOf(AccountError);
  });

  it("returns a safe error for a malformed account file, leaking no path", async () => {
    await writeFile(accountPath, "{ not json", "utf8");

    try {
      await api().accountStatus();
      expect.unreachable("should have thrown");
    } catch (err) {
      const e = err as AccountError;
      expect(e.code).toBe("malformed-account-file");
      expect(statusForError(e.code)).toBe(422);

      // The message sent to the browser must not contain the filesystem path.
      const safe = clientMessage(e);
      expect(safe).not.toContain(accountPath);
      expect(safe).not.toContain(dir);
      expect(safe).toMatch(/left untouched/i);
    }
  });

  it("returns a safe error for an unsupported account schema version", async () => {
    await writeFile(
      accountPath,
      JSON.stringify({ schemaVersion: 99, createdAt: "2026-07-11T00:00:00.000Z", ships: [] }),
      "utf8",
    );

    try {
      await api().accountStatus();
      expect.unreachable("should have thrown");
    } catch (err) {
      const e = err as AccountError;
      expect(e.code).toBe("unsupported-schema-version");
      expect(statusForError(e.code)).toBe(422);
      expect(clientMessage(e)).not.toContain(accountPath);
    }
  });
});

describe("CLI and API share one account file", () => {
  it("the API writes a file the CLI's own storage adapter loads unchanged", async () => {
    await api().saveProgress(BELFAST, {
      level: 100,
      skills: [{ skillId: BURN_ORDER, level: 5 }],
      observedAt: today,
    });
    await api().saveProgress(BELFAST, {
      level: 120,
      skills: [{ skillId: BURN_ORDER, level: 10 }],
      observedAt: today,
    });
    await api().confirm(BELFAST, { observedAt: today });

    // The exact adapter the CLI uses, pointed at the exact same path.
    const doc = await new JsonFileAccountStorage(accountPath).load();

    expect(doc.schemaVersion).toBe(1);
    expect(doc.ships).toHaveLength(1);
    const ship = doc.ships[0]!;
    expect(ship.shipId).toBe(BELFAST);
    expect(ship.level).toBe(120);
    expect(ship.skills).toEqual([{ skillId: BURN_ORDER, level: 10 }]);
    expect(ship.lastConfirmedAt).not.toBeNull();
    expect(ship.history.map((h) => h.kind)).toEqual(["added", "updated", "confirmed"]);
  });
});
