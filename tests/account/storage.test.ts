import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JsonFileAccountStorage } from "../../src/account/json-file-storage.ts";
import { AccountError } from "../../src/account/errors.ts";
import { emptyAccount, type AccountDocument } from "../../src/account/schemas.ts";
import { ACCOUNT_PATH_ENV_VAR, resolveAccountPath } from "../../src/account/storage.ts";

// Storage tests use throwaway temp dirs — never .local/.
let dir: string;
let accountPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-account-"));
  accountPath = join(dir, "nested", "account.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function docWithShip(level: number): AccountDocument {
  return {
    schemaVersion: 1,
    createdAt: "2026-07-11T10:00:00.000Z",
    ships: [
      {
        recordId: "r1",
        shipId: "20212",
        level,
        skills: [{ skillId: "10610", level: 5 }],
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
}

describe("account path resolution", () => {
  it("defaults to .local/account.json", () => {
    expect(resolveAccountPath("/project", {})).toBe(resolve("/project/.local/account.json"));
  });

  it("honours the AZUR_LANE_ACCOUNT_PATH override", () => {
    const env = { [ACCOUNT_PATH_ENV_VAR]: "/tmp/custom/account.json" };
    expect(resolveAccountPath("/project", env)).toBe(resolve("/tmp/custom/account.json"));
  });
});

describe("JSON file storage", () => {
  it("saves and loads through the adapter, creating the directory", async () => {
    const storage = new JsonFileAccountStorage(accountPath);
    expect(await storage.exists()).toBe(false);

    const doc = docWithShip(100);
    await storage.save(doc);

    expect(await storage.exists()).toBe(true);
    expect(await storage.load()).toEqual(doc);
  });

  it("writes deterministically (same document, same bytes)", async () => {
    const storage = new JsonFileAccountStorage(accountPath);
    await storage.save(docWithShip(100));
    const first = await readFile(accountPath, "utf8");
    await storage.save(docWithShip(100));
    const second = await readFile(accountPath, "utf8");
    expect(second).toBe(first);
    expect(first).toContain(`"schemaVersion": 1`);
  });

  it("persists an empty account", async () => {
    const storage = new JsonFileAccountStorage(accountPath);
    await storage.save(emptyAccount("2026-07-11T10:00:00.000Z"));
    const loaded = await storage.load();
    expect(loaded.ships).toEqual([]);
    expect(loaded.schemaVersion).toBe(1);
  });

  it("reports a missing account file clearly", async () => {
    const storage = new JsonFileAccountStorage(accountPath);
    await expect(storage.load()).rejects.toMatchObject({ code: "account-not-found" });
  });

  it("rejects a malformed (non-JSON) account file", async () => {
    await mkdir(join(dir, "nested"), { recursive: true });
    await writeFile(accountPath, "{ this is not json", "utf8");

    const storage = new JsonFileAccountStorage(accountPath);
    await expect(storage.load()).rejects.toMatchObject({ code: "malformed-account-file" });
  });

  it("rejects a structurally invalid account file", async () => {
    await mkdir(join(dir, "nested"), { recursive: true });
    // schemaVersion is right, but level is negative — must not load.
    await writeFile(
      accountPath,
      JSON.stringify({
        schemaVersion: 1,
        createdAt: "2026-07-11T10:00:00.000Z",
        ships: [{ recordId: "r1", shipId: "20212", level: -3, skills: [] }],
      }),
      "utf8",
    );

    const storage = new JsonFileAccountStorage(accountPath);
    await expect(storage.load()).rejects.toMatchObject({ code: "malformed-account-file" });
  });

  it("rejects an unsupported schema version with a clear error", async () => {
    await mkdir(join(dir, "nested"), { recursive: true });
    await writeFile(
      accountPath,
      JSON.stringify({ schemaVersion: 99, createdAt: "2026-07-11T10:00:00.000Z", ships: [] }),
      "utf8",
    );

    const storage = new JsonFileAccountStorage(accountPath);
    await expect(storage.load()).rejects.toMatchObject({ code: "unsupported-schema-version" });
    await expect(storage.load()).rejects.toThrow(/only supports 1/);
  });

  it("preserves the previous valid file when an atomic write fails", async () => {
    const good = new JsonFileAccountStorage(accountPath);
    await good.save(docWithShip(100));
    const before = await readFile(accountPath, "utf8");

    // Simulate a failing write (e.g. disk full) at the temp-file stage.
    const failing = new JsonFileAccountStorage(accountPath, {
      writeFileImpl: () => Promise.reject(new Error("ENOSPC: simulated disk full")),
    });

    await expect(failing.save(docWithShip(999))).rejects.toBeInstanceOf(AccountError);
    await expect(failing.save(docWithShip(999))).rejects.toMatchObject({ code: "write-failed" });

    // The old file is byte-for-byte intact, and no temp file is left behind.
    expect(await readFile(accountPath, "utf8")).toBe(before);
    expect((await good.load()).ships[0]!.level).toBe(100);
    expect(existsSync(`${accountPath}.tmp-${process.pid}`)).toBe(false);
  });
});
