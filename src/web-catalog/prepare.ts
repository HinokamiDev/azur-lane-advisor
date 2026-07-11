import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { Ship } from "../normalization/schemas.ts";
import { MASTER_DIR_REL } from "../normalization/sync.ts";
import { stringifyDeterministic } from "../normalization/writer.ts";
import { AssetError } from "../assets/errors.ts";
import { loadCatalog } from "../assets/loader.ts";
import { AssetResolver } from "../assets/resolver.ts";
import { syncAssets } from "../assets/sync.ts";
import { ASSETS_DIR_REL, CATALOG_FILES } from "../assets/schemas.ts";
import { loadMasterData } from "../account/master.ts";
import { buildWebCatalog } from "./build.ts";
import { buildWebEquipmentCatalog } from "./build-equipment.ts";
import {
  WebCatalog,
  WebEquipmentCatalog,
  WEB_CATALOG_REL,
  WEB_EQUIPMENT_REL,
} from "./schemas.ts";

export class WebPrepareError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WebPrepareError";
  }
}

/** Injectable purely so tests can force a write failure. */
export interface PrepareOptions {
  readonly writeFileImpl?: (path: string, contents: string) => Promise<void>;
}

export interface PrepareResult {
  readonly path: string;
  readonly equipmentPath: string;
  readonly shipCount: number;
  readonly withThumbnail: number;
  readonly withPainting: number;
  readonly withoutImage: number;
  readonly equipmentCount: number;
  readonly equipmentWithIcon: number;
  readonly assetCatalogGenerated: boolean;
}

/**
 * Generate the browser-readable ship catalog.
 *
 * - Requires the normalized master data. It NEVER runs data:bootstrap or
 *   data:sync automatically — regenerating master data is an explicit,
 *   user-initiated act.
 * - If the asset-reference catalog is missing, it is produced by calling the
 *   existing asset sync implementation rather than reimplementing it.
 * - The browser only ever fetches this one generated file; it never reads
 *   external/ or data/generated/ directly.
 */
export async function prepareWebCatalog(
  projectRoot: string,
  options: PrepareOptions = {},
): Promise<PrepareResult> {
  const shipsPath = resolve(projectRoot, MASTER_DIR_REL, "ships.json");
  if (!existsSync(shipsPath)) {
    throw new WebPrepareError(
      `Normalized master ship data not found at ${shipsPath}.\n\n` +
        `The web catalog is built from existing generated master data. To create it:\n` +
        `  npm run data:bootstrap    # fetch the upstream sources (first time only)\n` +
        `  npm run data:sync         # generate the normalized master data\n\n` +
        `web:prepare will not run either of these for you.`,
    );
  }

  const ships = z.array(Ship).parse(JSON.parse(readFileSync(shipsPath, "utf8")));

  // Reuse the existing asset sync; do not duplicate its provider logic. A
  // missing OR stale (older-schema) catalog is regenerated the same way.
  const assetsDir = resolve(projectRoot, ASSETS_DIR_REL);
  let assetCatalogGenerated = false;

  const generateAssets = async (why: string): Promise<void> => {
    try {
      await syncAssets(projectRoot);
      assetCatalogGenerated = true;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new WebPrepareError(
        `The asset-reference catalog ${why} and could not be generated.\n\n${detail}\n\n` +
          `Generate it yourself with:\n  npm run assets:sync`,
        { cause },
      );
    }
  };

  if (!existsSync(resolve(assetsDir, CATALOG_FILES.manifest))) {
    await generateAssets("is missing");
  }

  let resolver: AssetResolver;
  try {
    resolver = new AssetResolver(loadCatalog(assetsDir));
  } catch (first) {
    // Most likely an older catalog schema. Regenerate once, then retry.
    await generateAssets("is unreadable");
    try {
      resolver = new AssetResolver(loadCatalog(assetsDir));
    } catch (cause) {
      const detail = cause instanceof AssetError ? cause.message : String(cause);
      throw new WebPrepareError(
        `The asset-reference catalog could not be loaded.\n\n${detail}\n\n` +
          `Regenerate it with:\n  npm run assets:sync`,
        { cause: first },
      );
    }
  }

  const catalog = buildWebCatalog(ships, resolver);

  // Validate BEFORE replacing the previous file, so a bad catalog is never written.
  const validated = WebCatalog.parse(catalog);
  const body = stringifyDeterministic(validated);

  const path = resolve(projectRoot, WEB_CATALOG_REL);
  await writeAtomic(path, body, options.writeFileImpl);

  // Equipment catalog — a separate generated file, same rules.
  const equipmentCatalog = buildWebEquipmentCatalog(loadMasterData(projectRoot), resolver);
  const validatedEquipment = WebEquipmentCatalog.parse(equipmentCatalog);
  const equipmentBody = stringifyDeterministic(validatedEquipment);

  const equipmentPath = resolve(projectRoot, WEB_EQUIPMENT_REL);
  await writeAtomic(equipmentPath, equipmentBody, options.writeFileImpl);

  const withThumbnail = validated.ships.filter((s) => s.thumbnails.length > 0).length;
  const withPainting = validated.ships.filter((s) => s.paintings.length > 0).length;
  const withoutImage = validated.ships.filter(
    (s) => s.thumbnails.length === 0 && s.paintings.length === 0,
  ).length;

  return {
    path,
    equipmentPath,
    shipCount: validated.ships.length,
    withThumbnail,
    withPainting,
    withoutImage,
    equipmentCount: validatedEquipment.equipment.length,
    equipmentWithIcon: validatedEquipment.equipment.filter((e) => e.icons.length > 0).length,
    assetCatalogGenerated,
  };
}

/** Temp file + rename, so a failed write leaves any previous catalog intact. */
async function writeAtomic(
  path: string,
  contents: string,
  writeFileImpl?: (path: string, contents: string) => Promise<void>,
): Promise<void> {
  const write = writeFileImpl ?? ((p: string, c: string) => writeFile(p, c, "utf8"));
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    await mkdir(dirname(path), { recursive: true });
    await write(tmp, contents);
    await rename(tmp, path);
  } catch (cause) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw new WebPrepareError(
      `Failed to write the browser catalog to ${path}. Any existing catalog is unchanged.`,
      { cause },
    );
  }
}
