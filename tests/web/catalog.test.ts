import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Ship } from "../../src/normalization/schemas.ts";
import { AssetResolver } from "../../src/assets/resolver.ts";
import { loadCatalog } from "../../src/assets/loader.ts";
import { ASSETS_DIR_REL, CATALOG_FILES } from "../../src/assets/schemas.ts";
import { buildWebCatalog } from "../../src/web-catalog/build.ts";
import { prepareWebCatalog, WebPrepareError } from "../../src/web-catalog/prepare.ts";
import { WEB_CATALOG_REL, type WebShip } from "../../src/web-catalog/schemas.ts";
import { parseCatalog, CatalogError } from "../../web/src/lib/catalog.ts";
import { searchShips, normalizeSearchText } from "../../web/src/lib/search.ts";
import { imageCandidates } from "../../web/src/lib/image-candidates.ts";
import { PAGE_SIZE, remainingCount, visibleSlice } from "../../web/src/lib/paging.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const BELFAST = "20212";
const UNCOVERED_SHIP = "1020001"; // "22" — covered by neither image provider

function masterShips(): Ship[] {
  const raw = readFileSync(resolve(projectRoot, "data/generated/master/ships.json"), "utf8");
  return z.array(Ship).parse(JSON.parse(raw));
}

function realResolver(): AssetResolver {
  return new AssetResolver(loadCatalog(resolve(projectRoot, ASSETS_DIR_REL)));
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-web-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp project root with the heavy inputs symlinked, so nothing is copied. */
async function tempProjectRoot(opts: { master: boolean; assets: boolean }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "azur-web-root-"));
  await mkdir(join(root, "data/generated"), { recursive: true });
  await mkdir(join(root, "data/manifests"), { recursive: true });

  // Everything assets:sync needs, borrowed from the real project.
  await symlink(join(projectRoot, "node_modules"), join(root, "node_modules"));
  await symlink(join(projectRoot, "external"), join(root, "external"));
  await symlink(
    join(projectRoot, "data/manifests/upstream-sources.json"),
    join(root, "data/manifests/upstream-sources.json"),
  );
  if (opts.master) {
    await symlink(
      join(projectRoot, "data/generated/master"),
      join(root, "data/generated/master"),
    );
  }
  if (opts.assets) {
    await symlink(
      join(projectRoot, "data/generated/assets"),
      join(root, "data/generated/assets"),
    );
  }
  return root;
}

describe("browser catalog generation", () => {
  it("is deterministic for identical inputs", () => {
    const ships = masterShips();
    const resolver = realResolver();
    const a = buildWebCatalog(ships, resolver);
    const b = buildWebCatalog(ships, resolver);

    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // No timestamp may leak in.
    expect(JSON.stringify(a)).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
  });

  it("includes every canonical ship from master data", () => {
    const ships = masterShips();
    const catalog = buildWebCatalog(ships, realResolver());

    expect(catalog.ships).toHaveLength(877);
    expect(catalog.ships).toHaveLength(ships.length);
    expect(new Set(catalog.ships.map((s) => s.id)).size).toBe(ships.length);
    expect(catalog.schemaVersion).toBe(1);
  });

  it("orders Belfast's image candidates, thumbnails available", () => {
    const catalog = buildWebCatalog(masterShips(), realResolver());
    const belfast = catalog.ships.find((s) => s.id === BELFAST)!;

    expect(belfast.name).toBe("Belfast");
    expect(belfast.faction).toBe("Royal Navy");
    expect(belfast.hull).toBe("CL");
    expect(belfast.rarity).toBe("Super Rare");
    expect(belfast.thumbnails.length).toBeGreaterThanOrEqual(1);
    expect(belfast.paintings.length).toBeGreaterThanOrEqual(1);

    // Thumbnails come before paintings in the render sequence.
    const ordered = imageCandidates(belfast);
    expect(ordered[0]).toBe(belfast.thumbnails[0]);
    expect(ordered.slice(0, belfast.thumbnails.length)).toEqual(belfast.thumbnails);
    expect(ordered.slice(belfast.thumbnails.length)).toEqual(belfast.paintings);
  });

  it("keeps a known uncovered ship in the output with no candidates", () => {
    const catalog = buildWebCatalog(masterShips(), realResolver());
    const uncovered = catalog.ships.find((s) => s.id === UNCOVERED_SHIP);

    // The card must still exist — a missing image never removes a ship.
    expect(uncovered).toBeDefined();
    expect(uncovered!.name).toBeTruthy();
    expect(uncovered!.thumbnails).toEqual([]);
    expect(uncovered!.paintings).toEqual([]);
    expect(imageCandidates(uncovered!)).toEqual([]); // -> placeholder
  });

  it("contains no image bodies, base64, or personal information", async () => {
    const catalog = buildWebCatalog(masterShips(), realResolver());
    const body = JSON.stringify(catalog);

    expect(body).not.toContain("data:image");
    expect(body).not.toContain("base64");
    expect(body).not.toMatch(/\x89PNG|RIFF|GIF8/);

    // No personal / account data, no skills, no provenance, no stats.
    for (const banned of [
      "lastConfirmedAt",
      "observedAt",
      "recordedAt",
      "provenance",
      "skillIds",
      "baseStats",
      "sourceIds",
      "history",
      "reviews",
    ]) {
      expect(body).not.toContain(banned);
    }

    // Every image value is a plain remote URL reference.
    const urls = catalog.ships.flatMap((s) => [...s.thumbnails, ...s.paintings]);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith("https://"))).toBe(true);
  });
});

describe("web:prepare", () => {
  it("generates the missing asset catalog through the existing asset sync", async () => {
    const root = await tempProjectRoot({ master: true, assets: false });
    const assetManifest = resolve(root, ASSETS_DIR_REL, CATALOG_FILES.manifest);
    expect(existsSync(assetManifest)).toBe(false);

    const result = await prepareWebCatalog(root);

    // It reused assets:sync rather than reimplementing provider logic.
    expect(result.assetCatalogGenerated).toBe(true);
    expect(existsSync(assetManifest)).toBe(true);
    expect(existsSync(resolve(root, ASSETS_DIR_REL, CATALOG_FILES.ships))).toBe(true);

    expect(result.shipCount).toBe(877);
    expect(result.withThumbnail).toBeGreaterThan(0);
    expect(result.withoutImage).toBeGreaterThan(0);

    await rm(root, { recursive: true, force: true });
  });

  it("does not regenerate the asset catalog when one already exists", async () => {
    const root = await tempProjectRoot({ master: true, assets: true });
    const result = await prepareWebCatalog(root);

    expect(result.assetCatalogGenerated).toBe(false);
    expect(result.shipCount).toBe(877);

    await rm(root, { recursive: true, force: true });
  });

  it("writes a valid catalog file that the browser loader accepts", async () => {
    const root = await tempProjectRoot({ master: true, assets: true });
    await prepareWebCatalog(root);

    const body = await readFile(resolve(root, WEB_CATALOG_REL), "utf8");
    const parsed = parseCatalog(JSON.parse(body));
    expect(parsed.ships).toHaveLength(877);

    // Byte-identical on a second run.
    const first = body;
    await prepareWebCatalog(root);
    expect(await readFile(resolve(root, WEB_CATALOG_REL), "utf8")).toBe(first);

    await rm(root, { recursive: true, force: true });
  });

  it("gives actionable guidance when master data is missing, touching nothing else", async () => {
    const root = await tempProjectRoot({ master: false, assets: false });

    await expect(prepareWebCatalog(root)).rejects.toBeInstanceOf(WebPrepareError);
    await expect(prepareWebCatalog(root)).rejects.toThrow(/npm run data:sync/);

    // It must NOT have quietly run data generation or created unrelated output.
    expect(existsSync(resolve(root, ASSETS_DIR_REL))).toBe(false);
    expect(existsSync(resolve(root, WEB_CATALOG_REL))).toBe(false);
    expect(existsSync(resolve(root, "data/generated/master"))).toBe(false);

    await rm(root, { recursive: true, force: true });
  });

  it("preserves the previous catalog when the write fails", async () => {
    const root = await tempProjectRoot({ master: true, assets: true });
    await prepareWebCatalog(root);
    const before = await readFile(resolve(root, WEB_CATALOG_REL), "utf8");

    await expect(
      prepareWebCatalog(root, {
        writeFileImpl: () => Promise.reject(new Error("ENOSPC: simulated disk full")),
      }),
    ).rejects.toBeInstanceOf(WebPrepareError);

    expect(await readFile(resolve(root, WEB_CATALOG_REL), "utf8")).toBe(before);

    await rm(root, { recursive: true, force: true });
  });
});

describe("browser catalog loading", () => {
  it("rejects an unsupported catalog schema version", () => {
    try {
      parseCatalog({ schemaVersion: 99, ships: [] });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(CatalogError);
      expect((err as CatalogError).kind).toBe("unsupported-version");
      expect((err as CatalogError).hint).toMatch(/web:prepare/);
    }
  });

  it("rejects a malformed catalog", () => {
    expect(() => parseCatalog({ nope: true })).toThrow(CatalogError);
    // Right version, wrong shape.
    try {
      parseCatalog({ schemaVersion: 1, ships: [{ id: "1" }] });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as CatalogError).kind).toBe("malformed");
    }
  });
});

describe("search", () => {
  const ships: WebShip[] = [
    {
      id: "20212",
      name: "Belfast",
      aliases: ["Bel"],
      faction: "Royal Navy",
      hull: "CL",
      rarity: "Super Rare",
      rarityCode: "super_rare",
      thumbnails: ["https://example.test/t.png"],
      paintings: ["https://example.test/p.webp"],
    },
    {
      id: "30105",
      name: "Ayanami",
      aliases: [],
      faction: "Sakura Empire",
      hull: "DD",
      rarity: "Elite",
      rarityCode: "elite",
      thumbnails: [],
      paintings: [],
    },
  ];

  it("finds a ship by name, case-insensitively", () => {
    expect(searchShips(ships, "belfast").map((s) => s.id)).toEqual(["20212"]);
    expect(searchShips(ships, "BELFAST").map((s) => s.id)).toEqual(["20212"]);
    expect(searchShips(ships, "bel").map((s) => s.id)).toEqual(["20212"]);
  });

  it("finds a ship by alias", () => {
    expect(searchShips(ships, "Bel").map((s) => s.id)).toEqual(["20212"]);
    // Ayanami has no alias, so it must not match one.
    expect(searchShips(ships, "aya").map((s) => s.id)).toEqual(["30105"]);
  });

  it("finds a ship by canonical id", () => {
    expect(searchShips(ships, "20212").map((s) => s.id)).toEqual(["20212"]);
    expect(searchShips(ships, "30105").map((s) => s.id)).toEqual(["30105"]);
  });

  it("normalizes case and repeated whitespace", () => {
    expect(normalizeSearchText("   BEL   fast  ")).toBe("bel fast");
    expect(searchShips(ships, "  BELFAST  ").map((s) => s.id)).toEqual(["20212"]);
    expect(searchShips(ships, "\t ayanami \n").map((s) => s.id)).toEqual(["30105"]);
  });

  it("returns everything for an empty query and nothing for no match", () => {
    expect(searchShips(ships, "")).toHaveLength(2);
    expect(searchShips(ships, "   ")).toHaveLength(2);
    expect(searchShips(ships, "notashipxyz")).toEqual([]);
  });

  it("searches the real catalog by alias and id", () => {
    const catalog = buildWebCatalog(masterShips(), realResolver());
    expect(searchShips(catalog.ships, "Bel").some((s) => s.id === BELFAST)).toBe(true);
    expect(searchShips(catalog.ships, BELFAST).map((s) => s.id)).toEqual([BELFAST]);
    // Ambiguous names legitimately return several ships here — this is a filter,
    // not the CLI's canonical resolution.
    expect(searchShips(catalog.ships, "Enterprise").length).toBeGreaterThanOrEqual(2);
  });
});

describe("progressive display", () => {
  const items = Array.from({ length: 877 }, (_, i) => i);

  it("slices to a fixed first page instead of rendering everything", () => {
    expect(PAGE_SIZE).toBeGreaterThanOrEqual(48);
    expect(PAGE_SIZE).toBeLessThanOrEqual(60);

    const first = visibleSlice(items, PAGE_SIZE);
    expect(first).toHaveLength(PAGE_SIZE);
    expect(first[0]).toBe(0);
    expect(remainingCount(items.length, PAGE_SIZE)).toBe(877 - PAGE_SIZE);
  });

  it("grows by a fixed group and never overruns the result set", () => {
    expect(visibleSlice(items, PAGE_SIZE * 2)).toHaveLength(PAGE_SIZE * 2);
    expect(visibleSlice(items, 10_000)).toHaveLength(877);
    expect(remainingCount(877, 10_000)).toBe(0);
    expect(visibleSlice(items, 0)).toEqual([]);
    expect(visibleSlice(items, -5)).toEqual([]);
  });

  it("slices a short result set without padding", () => {
    expect(visibleSlice([1, 2, 3], PAGE_SIZE)).toEqual([1, 2, 3]);
    expect(remainingCount(3, PAGE_SIZE)).toBe(0);
  });
});

describe("image candidates", () => {
  it("puts every thumbnail before any painting", () => {
    const ship = {
      thumbnails: ["https://example.test/t1.png", "https://example.test/t2.png"],
      paintings: ["https://example.test/p1.webp"],
    };
    expect(imageCandidates(ship)).toEqual([
      "https://example.test/t1.png",
      "https://example.test/t2.png",
      "https://example.test/p1.webp",
    ]);
  });

  it("falls back to paintings when there is no thumbnail", () => {
    expect(imageCandidates({ thumbnails: [], paintings: ["https://example.test/p.webp"] })).toEqual([
      "https://example.test/p.webp",
    ]);
  });

  it("returns an empty list when there is no image at all (placeholder case)", () => {
    expect(imageCandidates({ thumbnails: [], paintings: [] })).toEqual([]);
  });
});
