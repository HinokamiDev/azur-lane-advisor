import { readFile, mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AccountApi, statusForError } from "../../src/web-api/handlers.ts";
import { ApiEquipmentDetailResponse, ApiInventorySummary } from "../../src/web-api/schemas.ts";
import { AccountError } from "../../src/account/errors.ts";
import { JsonFileAccountStorage } from "../../src/account/json-file-storage.ts";
import { ACCOUNT_PATH_ENV_VAR } from "../../src/account/storage.ts";
import { loadMasterData } from "../../src/account/master.ts";
import { AssetResolver } from "../../src/assets/resolver.ts";
import { loadCatalog } from "../../src/assets/loader.ts";
import { ASSETS_DIR_REL } from "../../src/assets/schemas.ts";
import { buildWebEquipmentCatalog } from "../../src/web-catalog/build-equipment.ts";
import { parseEquipmentCatalog } from "../../web/src/lib/equipment-catalog.ts";
import { CatalogError } from "../../web/src/lib/catalog.ts";
import { searchItems } from "../../web/src/lib/search.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const TWIN_410 = "34100"; // maxLevel 3, has a Fernando icon
const TWIN_410_SR = "34160"; // maxLevel 13
const UNCOVERED_ICON = "11280"; // real equipment with NO Fernando icon
const BELFAST = "20212";

let dir: string;
let accountPath: string;
let previousEnv: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-eq-"));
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

function realResolver(): AssetResolver {
  return new AssetResolver(loadCatalog(resolve(projectRoot, ASSETS_DIR_REL)));
}

describe("equipment icon resolution", () => {
  it("resolves an icon for a real covered equipment item", () => {
    const icons = realResolver().equipmentIcons(TWIN_410);
    expect(icons).toHaveLength(1);
    expect(icons[0]!.provider).toBe("fernando");
    expect(icons[0]!.url).toContain(`/equipment/${TWIN_410}.png`);
    expect(icons[0]!.sourceRef).toContain("equipment_icon.json");
  });

  it("returns an empty result for a known uncovered item", () => {
    // Missing art is a normal result, not an error.
    expect(realResolver().equipmentIcons(UNCOVERED_ICON)).toEqual([]);
    expect(realResolver().equipmentIcons("99999999")).toEqual([]);
  });

  it("leaves existing ship and skill asset resolution unchanged", () => {
    const r = realResolver();
    expect(r.shipThumbnails(BELFAST)).toHaveLength(1);
    expect(r.shipPaintings(BELFAST)).toHaveLength(2);
    expect(r.skillIcons("10610")).toHaveLength(1);
  });
});

describe("browser equipment catalog", () => {
  const build = () => buildWebEquipmentCatalog(loadMasterData(projectRoot), realResolver());

  it("includes every normalized equipment record, deterministically", () => {
    const master = z
      .array(z.object({ id: z.string() }))
      .parse(
        JSON.parse(readFileSync(resolve(projectRoot, "data/generated/master/equipment.json"), "utf8")),
      );

    const a = build();
    const b = build();

    expect(a.equipment).toHaveLength(928);
    expect(a.equipment).toHaveLength(master.length);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/); // no timestamp
  });

  it("carries the real per-item enhancement cap and hull compatibility", () => {
    const catalog = build();
    const gun = catalog.equipment.find((e) => e.id === TWIN_410)!;

    expect(gun.name).toBe("Twin 410mm Naval Gun Mount");
    expect(gun.rarity).toBe("Common");
    expect(gun.type).toBe("BB Gun");
    expect(gun.maxEnhancement).toBe(3); // NOT an assumed +10/+13
    expect(gun.equippableMain).toContain("BB");
    expect(gun.icons[0]).toContain(`/equipment/${TWIN_410}.png`);

    // The same gun's super-rare variant is a separate master record.
    const sr = catalog.equipment.find((e) => e.id === TWIN_410_SR)!;
    expect(sr.maxEnhancement).toBe(13);
  });

  it("keeps an item with no icon, with an empty candidate list", () => {
    const item = build().equipment.find((e) => e.id === UNCOVERED_ICON)!;
    expect(item).toBeDefined();
    expect(item.icons).toEqual([]); // -> placeholder, card still renders
  });

  it("contains no personal inventory data, image body, or base64", () => {
    const body = JSON.stringify(build());
    expect(body).not.toContain("data:image");
    expect(body).not.toContain("base64");
    for (const banned of ["copyId", "enhancement\"", "ownedCount", "provenance", "iconRef"]) {
      expect(body).not.toContain(banned);
    }
    expect(body).toContain(`"${TWIN_410}"`); // canonical id IS the join key
  });

  it("rejects an unsupported browser catalog schema version", () => {
    try {
      parseEquipmentCatalog({ schemaVersion: 99, equipment: [] });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(CatalogError);
      expect((err as CatalogError).kind).toBe("unsupported-version");
    }
  });

  it("rejects a malformed browser catalog", () => {
    expect(() => parseEquipmentCatalog({ nope: true })).toThrow(CatalogError);
    expect(() => parseEquipmentCatalog({ schemaVersion: 1, equipment: [{ id: "1" }] })).toThrow(
      CatalogError,
    );
  });
});

describe("equipment search", () => {
  const items = () => buildWebEquipmentCatalog(loadMasterData(projectRoot), realResolver()).equipment;

  it("finds equipment by name", () => {
    const hits = searchItems(items(), "Twin 410mm");
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.map((h) => h.id)).toContain(TWIN_410);
  });

  it("finds equipment by canonical identity", () => {
    expect(searchItems(items(), TWIN_410).map((h) => h.id)).toEqual([TWIN_410]);
  });

  it("normalizes case and whitespace", () => {
    const all = items();
    expect(searchItems(all, "  TWIN 410MM  ").map((h) => h.id)).toContain(TWIN_410);
    // The whitespace-insensitive rule applies here too.
    expect(searchItems(all, "twin410mm").map((h) => h.id)).toContain(TWIN_410);
    expect(searchItems(all, "notarealitemxyz")).toEqual([]);
  });

  it("finds equipment by alias where master data has one", () => {
    const gun = items().find((e) => e.id === TWIN_410)!;
    expect(gun.aliases.length).toBeGreaterThan(0);
    const alias = gun.aliases[0]!;
    expect(searchItems(items(), alias).map((h) => h.id)).toContain(TWIN_410);
  });
});

describe("inventory API", () => {
  it("initially reports zero copies, without creating a file", async () => {
    expect(existsSync(accountPath)).toBe(false);

    const body = ApiInventorySummary.parse((await api().inventory()).body);
    expect(body.exists).toBe(false);
    expect(body.totalCopies).toBe(0);
    expect(body.distinctEquipment).toBe(0);
    expect(body.byEquipmentId).toEqual({});
    expect(existsSync(accountPath)).toBe(false);
  });

  it("returns equipment detail with master data, icons and no copies", async () => {
    const { equipment } = ApiEquipmentDetailResponse.parse((await api().equipmentDetail(TWIN_410)).body);

    expect(equipment.name).toBe("Twin 410mm Naval Gun Mount");
    expect(equipment.type).toBe("BB Gun");
    expect(equipment.maxEnhancement).toBe(3);
    expect(equipment.equippableMain).toContain("BB");
    expect(equipment.icons[0]).toContain(`/equipment/${TWIN_410}.png`);
    expect(equipment.stats.length).toBeGreaterThan(0);
    expect(equipment.copies).toEqual([]);
  });

  it("404s for an unknown equipment id", async () => {
    await expect(api().equipmentDetail("99999999")).rejects.toMatchObject({
      code: "equipment-not-found",
    });
    expect(statusForError("equipment-not-found")).toBe(404);
  });

  it("first write initializes the account and adds a copy", async () => {
    expect(existsSync(accountPath)).toBe(false);

    const { equipment } = ApiEquipmentDetailResponse.parse(
      (await api().addEquipmentCopies(TWIN_410, { enhancement: 3 })).body,
    );

    expect(existsSync(accountPath)).toBe(true);
    expect(equipment.copies).toHaveLength(1);
    expect(equipment.copies[0]!.enhancement).toBe(3);

    // Persisted through the real storage adapter — the same file the CLI uses.
    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.schemaVersion).toBe(1);
    expect(doc.equipment).toHaveLength(1);
    expect(doc.equipment[0]!.equipmentId).toBe(TWIN_410);
  });

  it("adds, updates and removes exact copies through the same account file", async () => {
    // Three copies at three different enhancement levels.
    await api().addEquipmentCopies(TWIN_410_SR, { enhancement: 10 });
    await api().addEquipmentCopies(TWIN_410_SR, { enhancement: 6 });
    await api().addEquipmentCopies(TWIN_410_SR, { enhancement: 0 });

    let { equipment } = ApiEquipmentDetailResponse.parse(
      (await api().equipmentDetail(TWIN_410_SR)).body,
    );
    expect(equipment.copies).toHaveLength(3);
    expect(new Set(equipment.copies.map((c) => c.copyId)).size).toBe(3);
    expect(equipment.copies.map((c) => c.enhancement).sort((a, b) => a - b)).toEqual([0, 6, 10]);

    // Update ONE exact copy.
    const target = equipment.copies.find((c) => c.enhancement === 6)!;
    ({ equipment } = ApiEquipmentDetailResponse.parse(
      (await api().updateEquipmentCopy(target.copyId, { enhancement: 13 })).body,
    ));
    expect(equipment.copies.map((c) => c.enhancement).sort((a, b) => a - b)).toEqual([0, 10, 13]);

    // Remove ONE exact copy; the others are untouched.
    const doomed = equipment.copies.find((c) => c.enhancement === 0)!;
    ({ equipment } = ApiEquipmentDetailResponse.parse(
      (await api().removeEquipmentCopy(doomed.copyId)).body,
    ));
    expect(equipment.copies).toHaveLength(2);
    expect(equipment.copies.map((c) => c.enhancement).sort((a, b) => a - b)).toEqual([10, 13]);

    // The account file the CLI reads agrees.
    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.equipment).toHaveLength(2);
    expect(doc.equipment.every((c) => c.equipmentId === TWIN_410_SR)).toBe(true);
  });

  it("summarises the inventory by canonical id, with no master data copied out", async () => {
    await api().addEquipmentCopies(TWIN_410, { enhancement: 0, count: 2 });
    await api().addEquipmentCopies(TWIN_410_SR, { enhancement: 13 });

    const body = ApiInventorySummary.parse((await api().inventory()).body);
    expect(body.exists).toBe(true);
    expect(body.totalCopies).toBe(3);
    expect(body.distinctEquipment).toBe(2);
    expect(body.byEquipmentId[TWIN_410]).toHaveLength(2);
    expect(body.byEquipmentId[TWIN_410_SR]).toHaveLength(1);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("Twin 410mm");
    expect(raw).not.toContain("bb_gun");
    expect(raw).not.toContain("githubusercontent");
  });

  it("rejects malformed request bodies safely", async () => {
    await expect(api().addEquipmentCopies(TWIN_410, { enhancement: "three" })).rejects.toBeInstanceOf(
      AccountError,
    );
    await expect(api().addEquipmentCopies(TWIN_410, null)).rejects.toBeInstanceOf(AccountError);
    await expect(api().addEquipmentCopies(TWIN_410, { enhancement: -1 })).rejects.toBeInstanceOf(
      AccountError,
    );
    await expect(api().updateEquipmentCopy("x", { nope: 1 })).rejects.toBeInstanceOf(AccountError);
  });

  it("rejects an enhancement above the item's real maximum", async () => {
    // +10 is fine for many items but NOT for this one, which caps at +3.
    await expect(
      api().addEquipmentCopies(TWIN_410, { enhancement: 10 }),
    ).rejects.toMatchObject({ code: "invalid-enhancement" });
    expect(statusForError("invalid-enhancement")).toBe(400);
  });

  it("404s when updating or removing an unknown copy", async () => {
    await api().addEquipmentCopies(TWIN_410, { enhancement: 0 });

    await expect(api().updateEquipmentCopy("nope", { enhancement: 1 })).rejects.toMatchObject({
      code: "equipment-copy-not-found",
    });
    await expect(api().removeEquipmentCopy("nope")).rejects.toMatchObject({
      code: "equipment-copy-not-found",
    });
  });

  it("leaves ship Dock data working alongside equipment", async () => {
    await api().saveProgress(BELFAST, { level: 100, skills: [], observedAt: "2026-07-11" });
    await api().addEquipmentCopies(TWIN_410, { enhancement: 3 });

    const account = await api().accountStatus();
    expect((account.body as { shipCount: number }).shipCount).toBe(1);

    const inv = ApiInventorySummary.parse((await api().inventory()).body);
    expect(inv.totalCopies).toBe(1);

    // Both live in the same file, side by side.
    const doc = await new JsonFileAccountStorage(accountPath).load();
    expect(doc.ships).toHaveLength(1);
    expect(doc.equipment).toHaveLength(1);
  });

  it("does not write icon URLs or display names into the account file", async () => {
    await api().addEquipmentCopies(TWIN_410, { enhancement: 3 });
    const raw = await readFile(accountPath, "utf8");

    expect(raw).not.toContain("Twin 410mm");
    expect(raw).not.toContain("githubusercontent");
    expect(raw).not.toContain("bb_gun");
    expect(raw).toContain(`"${TWIN_410}"`); // canonical id only
  });
});
