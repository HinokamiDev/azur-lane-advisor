import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { z } from "zod";
import { sha256, stringifyDeterministic } from "../normalization/writer.ts";
import { AssetError } from "./errors.ts";
import {
  AssetCatalogManifest,
  CATALOG_FILES,
  EquipmentAssets,
  ShipAssets,
  SkillAssets,
  type AssetCatalog,
} from "./schemas.ts";

/** Injectable purely so tests can force a write failure. */
export interface CatalogWriterOptions {
  readonly writeFileImpl?: (path: string, contents: string) => Promise<void>;
}

const defaultWriteFile = (path: string, contents: string): Promise<void> =>
  writeFile(path, contents, "utf8");

/**
 * Validate, then write the catalog atomically.
 *
 * Order matters:
 *   1. Validate the whole catalog in memory. A catalog that fails validation is
 *      never written, so an existing valid catalog is never replaced by a bad one.
 *   2. Serialize deterministically (sorted keys) and hash each file.
 *   3. Write EVERY file to a temp path first. Only once all temps are written do
 *      we rename them into place — so a failure part-way through leaves the
 *      previous catalog completely intact.
 */
export async function writeCatalog(
  dir: string,
  catalog: AssetCatalog,
  options: CatalogWriterOptions = {},
): Promise<{ files: Record<string, string> }> {
  const write = options.writeFileImpl ?? defaultWriteFile;

  // 1. Validate before touching anything on disk.
  const ships = z.array(ShipAssets).parse(catalog.ships);
  const skills = z.array(SkillAssets).parse(catalog.skills);
  const equipment = z.array(EquipmentAssets).parse(catalog.equipment);

  // 2. Serialize + hash the payload files, then fold the hashes into the manifest.
  const shipsBody = stringifyDeterministic(ships);
  const skillsBody = stringifyDeterministic(skills);
  const equipmentBody = stringifyDeterministic(equipment);
  const files: Record<string, string> = {
    [CATALOG_FILES.ships]: sha256(shipsBody),
    [CATALOG_FILES.skills]: sha256(skillsBody),
    [CATALOG_FILES.equipment]: sha256(equipmentBody),
  };
  const manifest = AssetCatalogManifest.parse({ ...catalog.manifest, files });
  const manifestBody = stringifyDeterministic(manifest);

  const payload: ReadonlyArray<readonly [string, string]> = [
    [CATALOG_FILES.manifest, manifestBody],
    [CATALOG_FILES.ships, shipsBody],
    [CATALOG_FILES.skills, skillsBody],
    [CATALOG_FILES.equipment, equipmentBody],
  ];

  // 3. All temps first, then rename.
  const temps: string[] = [];
  try {
    await mkdir(dir, { recursive: true });
    for (const [name, body] of payload) {
      const tmp = `${dir}/${name}.tmp-${process.pid}`;
      await write(tmp, body);
      temps.push(tmp);
    }
    for (const [i, [name]] of payload.entries()) {
      await rename(temps[i]!, `${dir}/${name}`);
    }
  } catch (cause) {
    await Promise.all(temps.map((t) => rm(t, { force: true }).catch(() => undefined)));
    throw new AssetError(
      "catalog-write-failed",
      `failed to write the asset catalog to ${dir}. Any existing catalog is unchanged.`,
      { cause },
    );
  }

  return { files };
}
