import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AssetError } from "../errors.ts";
import type { AssetCandidate } from "../schemas.ts";

/**
 * Lycoris image provider — ship thumbnails and default paintings.
 *
 * All knowledge of the Lycoris file shape lives here. Nothing outside this
 * module reads `data/ships.json` or builds an azurlane-images URL.
 *
 * Verified against @lycoristech/azurapi 0.1.0:
 *   - The file is keyed by CANONICAL ship id (the master gid), so no name or
 *     iconRef join is needed.
 *   - `thumbnail` is a complete https URL (752/752 records).
 *   - `skins[0]` is the Default skin for all 752 records
 *     (`skins[0].info.obtainedFrom === "Default"`), and `skins[0].image` is a
 *     complete https URL — that is the ship's default painting.
 *
 * Deliberately NOT joined on master `iconRef`: only 501 of 752 Lycoris painting
 * filenames equal the master iconRef (the rest differ by case, e.g. "HDN101" vs
 * "hdn101", or by suffix, e.g. "bote_rw" vs "bote"). Keying by canonical id is
 * exact; keying by iconRef would silently lose 251 ships.
 */

interface LycorisSkin {
  readonly image?: unknown;
  readonly info?: { readonly obtainedFrom?: unknown } | undefined;
}

interface LycorisShip {
  readonly thumbnail?: unknown;
  readonly skins?: unknown;
}

const REL_PATH = "data/ships.json";

export interface LycorisImageSource {
  thumbnail(shipId: string): AssetCandidate | null;
  painting(shipId: string): AssetCandidate | null;
}

function httpsUrl(v: unknown): string | null {
  return typeof v === "string" && v.startsWith("https://") ? v : null;
}

export function loadLycorisImageSource(projectRoot: string): LycorisImageSource {
  const path = resolve(projectRoot, "node_modules/@lycoristech/azurapi", REL_PATH);
  if (!existsSync(path)) {
    throw new AssetError(
      "missing-inputs",
      `Lycoris ship data not found at ${path}. Run \`npm install\` first.`,
    );
  }

  const ships = JSON.parse(readFileSync(path, "utf8")) as Record<string, LycorisShip>;

  return {
    thumbnail(shipId) {
      const url = httpsUrl(ships[shipId]?.thumbnail);
      if (url === null) return null;
      return {
        provider: "lycoris-images",
        url,
        sourceRef: `@lycoristech/azurapi:${REL_PATH}#${shipId}.thumbnail`,
      };
    },

    painting(shipId) {
      const skins = ships[shipId]?.skins;
      if (!Array.isArray(skins) || skins.length === 0) return null;
      const first = skins[0] as LycorisSkin;
      // Only treat it as the default painting if Lycoris says it is one.
      if (first.info?.obtainedFrom !== "Default") return null;
      const url = httpsUrl(first.image);
      if (url === null) return null;
      return {
        provider: "lycoris-images",
        url,
        sourceRef: `@lycoristech/azurapi:${REL_PATH}#${shipId}.skins[0].image`,
      };
    },
  };
}
