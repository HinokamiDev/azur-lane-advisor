import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { AssetError } from "./errors.ts";
import {
  ASSET_CATALOG_SCHEMA_VERSION,
  AssetCatalogEnvelope,
  AssetCatalogManifest,
  CATALOG_FILES,
  EquipmentAssets,
  ShipAssets,
  SkillAssets,
  type AssetCatalog,
} from "./schemas.ts";

function readJson(path: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (cause) {
    throw new AssetError("malformed-catalog", `could not read ${path}.`, { cause });
  }
  try {
    return JSON.parse(raw);
  } catch (cause) {
    throw new AssetError("malformed-catalog", `${path} is not valid JSON.`, { cause });
  }
}

function issues(err: z.ZodError): string {
  return err.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

/** Load and validate a generated catalog. Never mutates it. */
export function loadCatalog(dir: string): AssetCatalog {
  const manifestPath = resolve(dir, CATALOG_FILES.manifest);
  if (!existsSync(manifestPath)) {
    throw new AssetError(
      "catalog-not-found",
      `no asset catalog at ${dir}. Run \`npm run assets:sync\` first.`,
    );
  }

  const rawManifest = readJson(manifestPath);

  // Version first, so an unsupported version reports as such rather than as a
  // pile of confusing schema errors.
  const envelope = AssetCatalogEnvelope.safeParse(rawManifest);
  if (!envelope.success) {
    throw new AssetError(
      "malformed-catalog",
      `${manifestPath} has no numeric schemaVersion.`,
    );
  }
  if (envelope.data.schemaVersion !== ASSET_CATALOG_SCHEMA_VERSION) {
    throw new AssetError(
      "unsupported-schema-version",
      `asset catalog at ${dir} has schemaVersion ${envelope.data.schemaVersion}, but this build ` +
        `only supports ${ASSET_CATALOG_SCHEMA_VERSION}. Regenerate it with \`npm run assets:sync\`.`,
    );
  }

  const manifest = AssetCatalogManifest.safeParse(rawManifest);
  if (!manifest.success) {
    throw new AssetError(
      "malformed-catalog",
      `${manifestPath} failed validation — ${issues(manifest.error)}`,
    );
  }

  const ships = z.array(ShipAssets).safeParse(readJson(resolve(dir, CATALOG_FILES.ships)));
  if (!ships.success) {
    throw new AssetError(
      "malformed-catalog",
      `${CATALOG_FILES.ships} failed validation — ${issues(ships.error)}`,
    );
  }

  const skills = z.array(SkillAssets).safeParse(readJson(resolve(dir, CATALOG_FILES.skills)));
  if (!skills.success) {
    throw new AssetError(
      "malformed-catalog",
      `${CATALOG_FILES.skills} failed validation — ${issues(skills.error)}`,
    );
  }

  const equipment = z
    .array(EquipmentAssets)
    .safeParse(readJson(resolve(dir, CATALOG_FILES.equipment)));
  if (!equipment.success) {
    throw new AssetError(
      "malformed-catalog",
      `${CATALOG_FILES.equipment} failed validation — ${issues(equipment.error)}`,
    );
  }

  return {
    manifest: manifest.data,
    ships: ships.data,
    skills: skills.data,
    equipment: equipment.data,
  };
}
