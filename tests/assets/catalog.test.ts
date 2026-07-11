import { mkdtemp, readFile, rm, mkdir, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCatalog, loadBuildInputs, type BuildInputs } from "../../src/assets/build.ts";
import { writeCatalog } from "../../src/assets/writer.ts";
import { loadCatalog } from "../../src/assets/loader.ts";
import { AssetResolver } from "../../src/assets/resolver.ts";
import { runAssetsLookupCli } from "../../src/assets/cli.ts";
import { AssetError } from "../../src/assets/errors.ts";
import { ASSETS_DIR_REL, CATALOG_FILES, type AssetCatalog } from "../../src/assets/schemas.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Real canonical identities, verified against the generated master data.
const BELFAST = "20212";
const BURN_ORDER = "10610"; // a real Belfast skill
const UNCOVERED_SHIP = "1020001"; // "22" (Bilibili collab) — in neither provider
const UNCOVERED_SKILL = "10"; // "Repair I" — not in Fernando's skill_icon.json

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "azur-assets-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Real master data, fake providers — fixed inputs, no network, no upstream reads. */
function stubInputs(base: BuildInputs, shipCount = 5): BuildInputs {
  const ships = base.ships.slice(0, shipCount);
  return {
    ...base,
    ships,
    skills: base.skills.slice(0, 3),
    lycoris: {
      thumbnail: (id) =>
        id === ships[0]?.id
          ? { provider: "lycoris-images", url: `https://example.test/t/${id}.png`, sourceRef: `stub#${id}` }
          : null,
      painting: (id) =>
        id === ships[0]?.id
          ? { provider: "lycoris-images", url: `https://example.test/p/${id}.webp`, sourceRef: `stub#${id}` }
          : null,
    },
    fernando: {
      painting: (id) =>
        id === ships[0]?.id
          ? { provider: "fernando", url: `https://example.test/f/${id}.png`, sourceRef: `stub#${id}` }
          : null,
      skillIcon: (id) =>
        id === base.skills[0]?.id
          ? { provider: "fernando", url: `https://example.test/s/${id}.png`, sourceRef: `stub#${id}` }
          : null,
      equipmentIcon: (id) =>
        id === base.equipment[0]?.id
          ? { provider: "fernando", url: `https://example.test/e/${id}.png`, sourceRef: `stub#${id}` }
          : null,
    },
    equipment: base.equipment.slice(0, 3),
  };
}

describe("catalog generation", () => {
  it("produces deterministic output from fixed inputs", () => {
    const inputs = stubInputs(loadBuildInputs(projectRoot));
    const a = buildCatalog(inputs);
    const b = buildCatalog(inputs);

    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // No timestamp anywhere: identical inputs must give identical bytes.
    expect(JSON.stringify(a)).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
  });

  it("is deterministic over the REAL inputs too", () => {
    const inputs = loadBuildInputs(projectRoot);
    const a = buildCatalog(inputs);
    const b = buildCatalog(inputs);
    expect(JSON.stringify(a.ships)).toBe(JSON.stringify(b.ships));
    expect(JSON.stringify(a.skills)).toBe(JSON.stringify(b.skills));
    // Deterministic ordering, not master-file order.
    const ids = a.ships.map((s) => s.shipId);
    expect(ids).toEqual([...ids].sort((x, y) => x.localeCompare(y)));
  });

  it("maps a real canonical ship to a thumbnail candidate", () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));
    const belfast = catalog.ships.find((s) => s.shipId === BELFAST)!;

    expect(belfast.thumbnails).toHaveLength(1);
    expect(belfast.thumbnails[0]!.provider).toBe("lycoris-images");
    expect(belfast.thumbnails[0]!.url).toContain("azurlane-images");
    expect(belfast.thumbnails[0]!.url).toContain(`/thumbnails/${BELFAST}.png`);
  });

  it("maps a real canonical ship to one or more painting candidates", () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));
    const belfast = catalog.ships.find((s) => s.shipId === BELFAST)!;

    expect(belfast.paintings.length).toBeGreaterThanOrEqual(1);
    expect(belfast.paintings.every((p) => p.url.startsWith("https://"))).toBe(true);
  });

  it("maps a real ship-attached skill to an icon candidate", () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));
    const skill = catalog.skills.find((s) => s.skillId === BURN_ORDER)!;

    expect(skill.icons).toHaveLength(1);
    expect(skill.icons[0]!.provider).toBe("fernando");
    expect(skill.icons[0]!.url).toContain(`/skill/${BURN_ORDER}.png`);
  });

  it("preserves multiple providers without collapsing them", () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));
    const belfast = catalog.ships.find((s) => s.shipId === BELFAST)!;

    const providers = belfast.paintings.map((p) => p.provider);
    expect(providers).toEqual(["lycoris-images", "fernando"]); // both kept, in priority order
    expect(new Set(providers).size).toBe(2);
  });

  it("returns no candidate for a known uncovered asset, without failing", () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));

    // Omitted from the catalog entirely — missing art is a normal result.
    expect(catalog.ships.find((s) => s.shipId === UNCOVERED_SHIP)).toBeUndefined();
    expect(catalog.skills.find((s) => s.skillId === UNCOVERED_SKILL)).toBeUndefined();

    // ...and the resolver reports an empty result rather than throwing.
    const resolver = new AssetResolver(catalog);
    expect(resolver.shipThumbnails(UNCOVERED_SHIP)).toEqual([]);
    expect(resolver.shipPaintings(UNCOVERED_SHIP)).toEqual([]);
    expect(resolver.skillIcons(UNCOVERED_SKILL)).toEqual([]);
    expect(catalog.manifest.counts.shipsWithNoAsset).toBeGreaterThan(0);
  });

  it("degrades coverage rather than failing when Fernando is absent", () => {
    const base = loadBuildInputs(projectRoot);
    const catalog = buildCatalog({ ...base, fernando: null, fernandoCommit: null });

    const belfast = catalog.ships.find((s) => s.shipId === BELFAST)!;
    expect(belfast.thumbnails).toHaveLength(1); // Lycoris still there
    expect(belfast.paintings.map((p) => p.provider)).toEqual(["lycoris-images"]);
    expect(catalog.skills).toHaveLength(0); // skill icons are Fernando-only
    expect(catalog.equipment).toHaveLength(0); // equipment icons are Fernando-only
    expect(catalog.manifest.sourcePins.fernandoCommit).toBeNull();
  });
});

describe("catalog content boundaries", () => {
  it("stores canonical identities but no copied master display data", async () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));
    await writeCatalog(dir, catalog);

    const ships = await readFile(join(dir, CATALOG_FILES.ships), "utf8");
    const skills = await readFile(join(dir, CATALOG_FILES.skills), "utf8");

    // Canonical ids ARE the join key...
    expect(ships).toContain(`"${BELFAST}"`);
    expect(skills).toContain(`"${BURN_ORDER}"`);

    // ...and no master display data is duplicated in.
    for (const banned of ["Belfast", "Burn Order", "super_rare", "royal_navy", '"names"', '"rarity"']) {
      expect(ships).not.toContain(banned);
      expect(skills).not.toContain(banned);
    }
  });

  it("writes references only — no image body or base64 data", async () => {
    const catalog = buildCatalog(loadBuildInputs(projectRoot));
    await writeCatalog(dir, catalog);

    for (const f of Object.values(CATALOG_FILES)) {
      const body = await readFile(join(dir, f), "utf8");
      expect(body).not.toContain("data:image");
      expect(body).not.toContain("base64");
      expect(body).not.toContain("�"); // no binary sneaking in
      expect(body).not.toMatch(/\x89PNG|RIFF|GIF8/);
    }

    // Every candidate is a plain remote URL.
    const all = [
      ...catalog.ships.flatMap((s) => [...s.thumbnails, ...s.paintings]),
      ...catalog.skills.flatMap((s) => s.icons),
    ];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((c) => c.url.startsWith("https://"))).toBe(true);
  });
});

describe("writing and loading", () => {
  it("round-trips through the writer and loader", async () => {
    const catalog = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, catalog);

    const loaded = loadCatalog(dir);
    expect(loaded.ships).toEqual(catalog.ships);
    expect(loaded.skills).toEqual(catalog.skills);
    expect(loaded.manifest.schemaVersion).toBe(2);
    // Manifest records the pins and a hash per payload file.
    expect(loaded.manifest.sourcePins.lycorisPackageVersion).toBeTruthy();
    expect(Object.keys(loaded.manifest.files).sort()).toEqual([
      "equipment.json",
      "ships.json",
      "skills.json",
    ]);
  });

  it("writes byte-identical output for identical input", async () => {
    const catalog = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, catalog);
    const first = await readFile(join(dir, CATALOG_FILES.ships), "utf8");
    await writeCatalog(dir, catalog);
    const second = await readFile(join(dir, CATALOG_FILES.ships), "utf8");
    expect(second).toBe(first);
  });

  it("reports a missing catalog clearly", () => {
    expect(() => loadCatalog(join(dir, "nope"))).toThrow(/assets:sync/);
    try {
      loadCatalog(join(dir, "nope"));
    } catch (err) {
      expect((err as AssetError).code).toBe("catalog-not-found");
    }
  });

  it("rejects a malformed catalog", async () => {
    const catalog = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, catalog);
    await writeFile(join(dir, CATALOG_FILES.ships), "{ not json", "utf8");

    expect(() => loadCatalog(dir)).toThrow(AssetError);
    try {
      loadCatalog(dir);
    } catch (err) {
      expect((err as AssetError).code).toBe("malformed-catalog");
    }
  });

  it("rejects a structurally invalid catalog", async () => {
    const catalog = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, catalog);
    // A candidate with no url is not a candidate.
    await writeFile(
      join(dir, CATALOG_FILES.ships),
      JSON.stringify([{ shipId: "1", thumbnails: [{ provider: "fernando" }], paintings: [] }]),
      "utf8",
    );
    try {
      loadCatalog(dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as AssetError).code).toBe("malformed-catalog");
    }
  });

  it("rejects an unsupported catalog schema version", async () => {
    const catalog = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, catalog);

    const manifestPath = join(dir, CATALOG_FILES.manifest);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    manifest["schemaVersion"] = 99;
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");

    try {
      loadCatalog(dir);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as AssetError).code).toBe("unsupported-schema-version");
      expect((err as AssetError).message).toMatch(/only supports 2/);
    }
  });

  it("preserves the previous valid catalog when writing fails", async () => {
    const good = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, good);
    const before = await readFile(join(dir, CATALOG_FILES.ships), "utf8");

    // Simulate a disk failure part-way through the write.
    const next = buildCatalog(stubInputs(loadBuildInputs(projectRoot), 2));
    await expect(
      writeCatalog(dir, next, {
        writeFileImpl: () => Promise.reject(new Error("ENOSPC: simulated disk full")),
      }),
    ).rejects.toMatchObject({ code: "catalog-write-failed" });

    // Old catalog intact and still loadable; no temp files left behind.
    expect(await readFile(join(dir, CATALOG_FILES.ships), "utf8")).toBe(before);
    expect(loadCatalog(dir).ships).toEqual(good.ships);
  });

  it("never writes a catalog that fails validation", async () => {
    const good = buildCatalog(stubInputs(loadBuildInputs(projectRoot)));
    await writeCatalog(dir, good);
    const before = await readFile(join(dir, CATALOG_FILES.ships), "utf8");

    const broken = {
      ...good,
      ships: [{ shipId: "", thumbnails: [], paintings: [] }],
    } as unknown as AssetCatalog;

    await expect(writeCatalog(dir, broken)).rejects.toThrow();
    // Validation happens before anything is replaced.
    expect(await readFile(join(dir, CATALOG_FILES.ships), "utf8")).toBe(before);
  });
});

describe("resolver boundaries", () => {
  it("returns catalog URLs verbatim and never reconstructs provider URLs", () => {
    // Deliberately fabricated URLs that match no provider's real pattern. If the
    // resolver built URLs itself, these could not survive.
    const catalog: AssetCatalog = {
      manifest: buildCatalog(stubInputs(loadBuildInputs(projectRoot))).manifest,
      ships: [
        {
          shipId: "999",
          thumbnails: [
            { provider: "lycoris-images", url: "https://nowhere.invalid/x.png", sourceRef: "s" },
          ],
          paintings: [
            { provider: "fernando", url: "https://nowhere.invalid/y.png", sourceRef: "s" },
          ],
        },
      ],
      skills: [
        { skillId: "888", icons: [{ provider: "fernando", url: "https://nowhere.invalid/z.png", sourceRef: "s" }] },
      ],
      equipment: [
        {
          equipmentId: "777",
          icons: [{ provider: "fernando", url: "https://nowhere.invalid/e.png", sourceRef: "s" }],
        },
      ],
    };

    const resolver = new AssetResolver(catalog);
    expect(resolver.shipThumbnails("999")[0]!.url).toBe("https://nowhere.invalid/x.png");
    expect(resolver.shipPaintings("999")[0]!.url).toBe("https://nowhere.invalid/y.png");
    expect(resolver.skillIcons("888")[0]!.url).toBe("https://nowhere.invalid/z.png");
    expect(resolver.equipmentIcons("777")[0]!.url).toBe("https://nowhere.invalid/e.png");
  });

  it("keeps provider-specific URL construction out of the resolver source", async () => {
    const source = await readFile(resolve(projectRoot, "src/assets/resolver.ts"), "utf8");
    // The resolver must know nothing about where images live.
    expect(source).not.toContain("githubusercontent");
    expect(source).not.toContain("azurlane-images");
    expect(source).not.toContain("Fernando2603");
    expect(source).not.toContain("skin/");
    expect(source).not.toContain("https://");
  });

  it("exposes provider licensing status and flags it as unresolved", () => {
    const resolver = new AssetResolver(buildCatalog(loadBuildInputs(projectRoot)));

    // Both current providers have no established image license.
    expect(resolver.licenseUnresolved("lycoris-images")).toBe(true);
    expect(resolver.licenseUnresolved("fernando")).toBe(true);
    expect(resolver.provider("fernando")?.licenseStatus).toBe("license-not-found");
    expect(resolver.provider("lycoris-images")?.licenseNote).toMatch(/no license file/i);
  });
});

describe("CLI", () => {
  /** A temp project root whose master data is symlinked, so lookup() works. */
  async function tempProjectRoot(withCatalog: boolean): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "azur-assets-root-"));
    await mkdir(join(root, "data/generated"), { recursive: true });
    await symlink(
      resolve(projectRoot, "data/generated/master"),
      join(root, "data/generated/master"),
    );
    if (withCatalog) {
      const catalog = buildCatalog(loadBuildInputs(projectRoot));
      await writeCatalog(resolve(root, ASSETS_DIR_REL), catalog);
    }
    return root;
  }

  it("lists candidates instead of choosing arbitrarily for an ambiguous ship name", async () => {
    const root = await tempProjectRoot(true);
    const err: string[] = [];
    const out: string[] = [];

    const code = runAssetsLookupCli(["ship", "Enterprise"], root, {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });

    expect(code).toBe(1);
    const text = err.join("");
    expect(text).toMatch(/matches 2 ships/);
    expect(text).toContain("10706");
    expect(text).toContain("20232");
    expect(out.join("")).not.toContain("Thumbnails"); // never resolved one arbitrarily

    await rm(root, { recursive: true, force: true });
  });

  it("tells the user to run assets:sync when no catalog exists", async () => {
    const root = await tempProjectRoot(false);
    const err: string[] = [];

    const code = runAssetsLookupCli(["ship", "Belfast"], root, {
      out: () => undefined,
      err: (s) => err.push(s),
    });

    expect(code).toBe(1);
    expect(err.join("")).toContain("npm run assets:sync");

    await rm(root, { recursive: true, force: true });
  });

  it("reports a missing asset clearly and still exits successfully", async () => {
    const root = await tempProjectRoot(true);
    const out: string[] = [];

    const code = runAssetsLookupCli(["ship", UNCOVERED_SHIP], root, {
      out: (s) => out.push(s),
      err: () => undefined,
    });

    // Missing art is a normal catalog result, not an error.
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("Thumbnails (0)");
    expect(text).toContain("no candidate");

    await rm(root, { recursive: true, force: true });
  });

  it("shows candidates and a license warning for a covered ship", async () => {
    const root = await tempProjectRoot(true);
    const out: string[] = [];

    const code = runAssetsLookupCli(["ship", "Belfast"], root, {
      out: (s) => out.push(s),
      err: () => undefined,
    });

    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("Belfast"); // name resolved from CURRENT master data
    expect(text).toContain(`[${BELFAST}]`);
    expect(text).toContain("Thumbnails (1)");
    expect(text).toContain("Paintings (2)");
    expect(text).toContain("license: UNRESOLVED");
    expect(text).toMatch(/NOT covered by this project's GPL/);

    await rm(root, { recursive: true, force: true });
  });

  it("resolves a skill icon by canonical id", async () => {
    const root = await tempProjectRoot(true);
    const out: string[] = [];

    const code = runAssetsLookupCli(["skill", BURN_ORDER], root, {
      out: (s) => out.push(s),
      err: () => undefined,
    });

    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("Burn Order");
    expect(text).toContain("Icons (1)");
    expect(text).toContain(`/skill/${BURN_ORDER}.png`);

    await rm(root, { recursive: true, force: true });
  });
});
