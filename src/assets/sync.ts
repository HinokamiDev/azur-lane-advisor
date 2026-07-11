import { resolve } from "node:path";
import { buildCatalog, loadBuildInputs } from "./build.ts";
import { writeCatalog, type CatalogWriterOptions } from "./writer.ts";
import { ASSETS_DIR_REL, type AssetCatalog } from "./schemas.ts";

export interface SyncResult {
  readonly dir: string;
  readonly catalog: AssetCatalog;
  readonly files: Record<string, string>;
}

/**
 * Regenerate the asset-reference catalog from master data + local upstream
 * sources. Reads references only — no image is fetched, and nothing here
 * touches the network.
 */
export async function syncAssets(
  projectRoot: string,
  options: CatalogWriterOptions = {},
): Promise<SyncResult> {
  const dir = resolve(projectRoot, ASSETS_DIR_REL);
  const catalog = buildCatalog(loadBuildInputs(projectRoot));
  const { files } = await writeCatalog(dir, catalog, options);
  return { dir, catalog, files };
}
